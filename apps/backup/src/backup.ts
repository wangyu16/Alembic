/**
 * The nightly backup (S6 minimal-cost production plan; docs/runbooks/production.md). Runs on the production VM in its
 * own small container (node + pg_dump), started by a systemd timer:
 *   0. leftovers of a run that was killed (BACKUP_WORKDIR/run-*) are removed;
 *   1. pg_dump --format=custom of the whole database (auth included) to a work file; `pg_restore --list` reads it back;
 *   2. encrypt it with the owner's age public key, upload as db/<stamp>.dump.age with Content-MD5 and its SHA-256 as
 *      metadata; the stored size, ETag and SHA-256 are read back and must match;
 *   3. the gateway's unrecorded-usage journal, when there is one: encrypted, journal/<stamp>.jsonl.age;
 *   4. optional: new objects of the Supabase storage buckets in BACKUP_STORAGE_BUCKETS (content-addressed, e.g. the
 *      assistant releases), encrypted, storage/<bucket>/<name>.age, each copied once;
 *   5. retention: 30 daily + 12 monthly (./retention), deleting the rest of our own objects only;
 *   6. record the run (backup_record, migration 0101) so /admin/health shows the backup's age.
 * Steps 0-2 decide the run: a failure there is recorded (best effort) and the process exits 1. Steps 3-6 come after a
 * good, checked upload: their failures are warnings in the run's record ("uploaded; journal not copied: …",
 * "uploaded; cleanup failed: …"), never a failed run. A database without backup_record yet (the pre-v3 schema, before
 * migration 0101) is backed up all the same; the run is then not recorded, and the log says so. Work files are always
 * removed.
 *
 *   node backup.mjs                 the nightly run
 *   node backup.mjs --keep <name>   one dump to keep/<name>.dump.age (never deleted by retention; refuses to overwrite),
 *                                   no journal, no retention: e.g. the cut-over's keep/old-production-final-<date>
 *
 * Environment (backup.env, written by apps/backup/scripts/deploy-production.sh):
 *   BACKUP_DATABASE_URL     the production database, owner role, SESSION pooler (port 5432) or direct; pg_dump needs it
 *   BACKUP_EXPECTED_REF     the production project's ref: refused unless the address names it
 *   BACKUP_REFUSED_REFS     refs that are never backed up from here (the testing project's), comma-separated
 *   BACKUP_AGE_RECIPIENT    the owner's age public key (age1…)
 *   BACKUP_S3_*             the backups bucket (see ./s3)
 *   BACKUP_JOURNAL          the gateway journal's path in the container (default /journal/unrecorded-usage.jsonl)
 *   BACKUP_WORKDIR          scratch space (default /work)
 *   BACKUP_PG_DUMP_ARGS     extra pg_dump arguments, space-separated (e.g. --exclude-schema=…), optional
 *   BACKUP_STORAGE_BUCKETS  optional: Supabase storage buckets to copy (comma-separated, top-level objects only), with
 *   BACKUP_STORAGE_URL      https://<BACKUP_EXPECTED_REF>.supabase.co and
 *   BACKUP_STORAGE_KEY      the project's secret key (the job already holds the database owner's address)
 */
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { encryptFile } from "./crypt";
import { dbKey, journalKey, selectRetention, stampOf } from "./retention";
import { S3Client, s3FromEnv, verifiedPut, type BackupStore } from "./s3";

export interface BackupEnv {
  databaseUrl: string;
  expectedRef: string;
  recipient: string;
}

/**
 * The Supabase project ref a database address names, read only where Supabase puts it: the pooler's user
 * (`<role>.<ref>`) or the direct host (`db.<ref>.supabase.co`). Null when neither names one, or they disagree. A ref
 * elsewhere in the address (the password, the database name, a parameter) counts for nothing.
 */
export function refOfDatabaseUrl(address: string): string | null {
  let u: URL;
  try { u = new URL(address); } catch { return null; }
  let user = u.username;
  try { user = decodeURIComponent(user); } catch { /* keep it as written */ }
  const fromUser = /^[A-Za-z_][A-Za-z0-9_-]*\.([a-z]{20})$/.exec(user)?.[1] ?? null;
  const fromHost = /^db\.([a-z]{20})\.supabase\.co$/.exec(u.hostname.toLowerCase())?.[1] ?? null;
  if (fromUser && fromHost && fromUser !== fromHost) return null;
  return fromUser ?? fromHost;
}

/** The guard inside the container: the address must name the production ref (user or host), and no refused one anywhere. */
export function checkDatabaseTarget(env: NodeJS.ProcessEnv): BackupEnv {
  const databaseUrl = env["BACKUP_DATABASE_URL"] ?? "";
  const expectedRef = env["BACKUP_EXPECTED_REF"] ?? "";
  if (!/^[a-z]{20}$/.test(expectedRef)) throw new Error("BACKUP_EXPECTED_REF is not a project ref; refusing");
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new Error("BACKUP_DATABASE_URL is not a postgres address; refusing");
  const refused = (env["BACKUP_REFUSED_REFS"] ?? "").split(",").map((r) => r.trim()).filter(Boolean);
  if (refused.includes(expectedRef)) throw new Error("BACKUP_EXPECTED_REF is a refused project; refusing");
  for (const r of refused) if (databaseUrl.includes(r)) throw new Error("BACKUP_DATABASE_URL names a refused project; refusing");
  if (refOfDatabaseUrl(databaseUrl) !== expectedRef) throw new Error("BACKUP_DATABASE_URL is not the expected project (its user or host); refusing");
  return { databaseUrl, expectedRef, recipient: env["BACKUP_AGE_RECIPIENT"] ?? "" };
}

function run(cmd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...extraEnv } });
    let err = "";
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    p.on("error", reject);
    p.on("close", (code) => code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${err.trim().split("\n").slice(-3).join(" | ")}`)));
  });
}

/**
 * The database address for pg_dump's command line, without its password, and the password for its environment
 * (PGPASSWORD). A command line is readable by every user of the machine (/proc/<pid>/cmdline; production shares its
 * machine with other services), a process's environment only by its own user and root.
 */
export function pgConnection(databaseUrl: string): { dbname: string; env: Record<string, string> } {
  const u = new URL(databaseUrl);
  let password = u.password;
  try { password = decodeURIComponent(password); } catch { /* keep it as written */ }
  u.password = "";
  return { dbname: u.toString(), env: password ? { PGPASSWORD: password } : {} };
}

/** Redact passwords from a message (pg_dump repeats the address in some errors). */
export const redact = (s: string) => s.replace(/(postgres(?:ql)?:\/\/[^:/@\s]+):[^@\s]+@/g, "$1:***@");

/** `--keep <name>`: the name of a permanent copy (keep/<name>.dump.age), or undefined for the nightly run. */
export function parseCli(argv: readonly string[]): { keep?: string } {
  const i = argv.indexOf("--keep");
  if (i < 0) return {};
  const name = argv[i + 1] ?? "";
  if (!/^[a-z0-9][a-z0-9._-]{0,100}$/.test(name) || name.includes("..")) throw new Error("--keep needs a name: lower-case letters, digits, . _ - (e.g. old-production-final-2026-12-01)");
  return { keep: name };
}

/** Records one run (backup_record); a stand-in in tests. */
export type Recorder = (ok: boolean, key: string | null, bytes: number | null, detail: string | null) => Promise<void>;
export interface BackupDeps { store?: BackupStore; record?: Recorder; fetch?: typeof fetch }
export interface BackupOptions { keep?: string }
export interface BackupResult {
  stamp: string; key: string; bytes: number; journal: boolean; deleted: string[];
  /** Objects copied from the storage buckets this run. */
  storage: string[];
  /** What went wrong after the good upload (also in the run's record). */
  warnings: string[];
  /** False when backup_record couldn't be called (e.g. the pre-v3 schema has none). */
  recorded: boolean;
}

/** backup_record doesn't exist yet: the database is before migration 0101 (undefined_function / undefined schema object). */
const missingRecorder = (e: unknown) => {
  const code = (e as { code?: string }).code;
  return code === "42883" || code === "3F000" || /function public\.backup_record.* does not exist/.test(String((e as Error).message));
};

const errText = (e: unknown) => redact((e as Error).message ?? String(e)).slice(0, 200);

export async function runBackup(env: NodeJS.ProcessEnv = process.env, now: Date = new Date(), log = (m: string) => console.log(`[alembic-backup] ${m}`),
  deps: BackupDeps = {}, opts: BackupOptions = {}): Promise<BackupResult> {
  const target = checkDatabaseTarget(env);
  const store: BackupStore = deps.store ?? new S3Client(s3FromEnv(env));
  const base = env["BACKUP_WORKDIR"] || "/work";
  // A run killed mid-way (OOM, a reboot, the timeout) leaves its run-* folder: remove them first, or the scratch
  // space fills up night after night.
  for (const e of readdirSync(base)) {
    if (!e.startsWith("run-")) continue;
    rmSync(join(base, e), { recursive: true, force: true });
    log(`removed a stale work folder ${e}`);
  }
  const work = mkdtempSync(join(base, "run-"));
  const stamp = stampOf(now);
  let sql: ReturnType<typeof postgres> | null = null;
  const recordRun: Recorder = deps.record ?? (async (ok, key, bytes, detail) => {
    sql ??= postgres(target.databaseUrl, { prepare: false, max: 1, connect_timeout: 20, idle_timeout: 5 });
    await sql`select public.backup_record(${ok}, ${key}, ${bytes}, ${detail})`;
  });
  let key: string;
  let bytes: number;
  try {
    // Steps 1-2: these decide the run.
    try {
      key = opts.keep ? `keep/${opts.keep}.dump.age` : dbKey(stamp);
      if (opts.keep && await store.head(key)) throw new Error(`${key} already exists; a kept copy is never overwritten (pick another name)`);
      const dump = join(work, "db.dump");
      const extra = (env["BACKUP_PG_DUMP_ARGS"] ?? "").split(/\s+/).filter(Boolean);
      const conn = pgConnection(target.databaseUrl);
      await run(env["BACKUP_PG_DUMP"] || "pg_dump", ["--format=custom", "--no-password", `--file=${dump}`, ...extra, `--dbname=${conn.dbname}`], conn.env);
      if (statSync(dump).size === 0) throw new Error("pg_dump wrote nothing");
      await run(env["BACKUP_PG_RESTORE"] || "pg_restore", ["--list", dump]); // the dump reads back
      log(`dumped ${statSync(dump).size} bytes`);

      const enc = join(work, "db.dump.age");
      await encryptFile(dump, enc, target.recipient);
      rmSync(dump);
      bytes = (await verifiedPut(store, key, enc)).bytes;
      rmSync(enc);
      log(`stored ${key} (${bytes} bytes, size and checksums checked)`);
    } catch (e) {
      const msg = redact((e as Error).message).slice(0, 500);
      await recordRun(false, null, null, msg).catch((r: unknown) => log(missingRecorder(r)
        ? "the failure is not recorded: backup_record is not in this database (migration 0101 not applied yet)"
        : `could not record the failure: ${errText(r)}`));
      throw new Error(msg);
    }

    // Steps 3-6: the backup is safe in the store; nothing below fails the run.
    const warnings: string[] = [];
    let journal = false;
    const storage: string[] = [];
    const deleted: string[] = [];
    if (!opts.keep) {
      const journalPath = env["BACKUP_JOURNAL"] || "/journal/unrecorded-usage.jsonl";
      try {
        journal = await copyJournal(journalPath, join(work, "journal.jsonl.age"), target.recipient, store, journalKey(stamp));
        if (journal) log(`stored ${journalKey(stamp)}`);
      } catch (e) {
        warnings.push(`journal not copied: ${errText(e)}`);
      }
      try {
        storage.push(...await copyStorage(env, target, store, work, deps.fetch ?? fetch, log));
      } catch (e) {
        warnings.push(`storage not copied: ${errText(e)}`);
      }
      try {
        const keys = [...await store.list("db/"), ...await store.list("journal/")];
        const { remove } = selectRetention(keys, { mustKeep: stamp });
        for (const k of remove) { await store.delete(k); deleted.push(k); }
        if (remove.length) log(`retention: deleted ${remove.length} (${remove.join(", ")})`);
      } catch (e) {
        warnings.push(`cleanup failed: ${errText(e)}`);
      }
    }
    for (const w of warnings) log(`WARNING: ${w}`);

    let recorded = true;
    try {
      await recordRun(true, key, bytes, warnings.length ? `uploaded; ${warnings.join("; ")}`.slice(0, 500) : null);
      log("recorded");
    } catch (e) {
      recorded = false;
      log(missingRecorder(e)
        ? "not recorded: backup_record is not in this database (migration 0101 not applied yet); the backup itself is stored"
        : `WARNING: the good run could not be recorded: ${errText(e)}`);
    }
    return { stamp, key, bytes, journal, deleted, storage, warnings, recorded };
  } finally {
    rmSync(work, { recursive: true, force: true });
    await (sql as ReturnType<typeof postgres> | null)?.end({ timeout: 5 }).catch(() => undefined);
  }
}

/**
 * The gateway journal, encrypted and stored, when there is one with content. Opened first, so a file the job can't
 * read is an error here (and a warning in the run), not a silent empty copy.
 */
export async function copyJournal(path: string, encPath: string, recipient: string, store: BackupStore, key: string): Promise<boolean> {
  let st;
  try { st = statSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
  if (!st.isFile() || st.size === 0) return false;
  closeSync(openSync(path, "r")); // EACCES here, clearly
  await encryptFile(path, encPath, recipient);
  await verifiedPut(store, key, encPath);
  rmSync(encPath, { force: true });
  return true;
}

/**
 * Optional (BACKUP_STORAGE_BUCKETS): copy the top-level objects of Supabase storage buckets that aren't in the backups
 * bucket yet, encrypted, as storage/<bucket>/<name>.age. Meant for content-addressed buckets (the assistant releases,
 * named by their SHA-256), so an object is copied once and never changes; retention never touches storage/.
 */
export async function copyStorage(env: NodeJS.ProcessEnv, target: BackupEnv, store: BackupStore, work: string, fetchImpl: typeof fetch, log: (m: string) => void): Promise<string[]> {
  const buckets = (env["BACKUP_STORAGE_BUCKETS"] ?? "").split(",").map((b) => b.trim()).filter(Boolean);
  if (!buckets.length) return [];
  const url = env["BACKUP_STORAGE_URL"] ?? "", key = env["BACKUP_STORAGE_KEY"] ?? "";
  if (url !== `https://${target.expectedRef}.supabase.co`) throw new Error("BACKUP_STORAGE_URL is not the expected project's address");
  if (!key) throw new Error("BACKUP_STORAGE_KEY is not set");
  const headers = { authorization: `Bearer ${key}`, apikey: key };
  const copied: string[] = [];
  for (const bucket of buckets) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(bucket)) throw new Error(`odd bucket name ${bucket}`);
    const have = new Set(await store.list(`storage/${bucket}/`));
    const r = await fetchImpl(`${url}/storage/v1/object/list/${bucket}`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ prefix: "", limit: 1000, offset: 0, sortBy: { column: "name", order: "asc" } }),
    });
    if (!r.ok) throw new Error(`listing storage bucket ${bucket} answered ${r.status}`);
    const items = (await r.json()) as Array<{ name?: string; id?: string | null }>;
    for (const it of items) {
      const name = it.name ?? "";
      if (!it.id || !/^[A-Za-z0-9._-]{1,200}$/.test(name)) continue; // folders (no id) and odd names are skipped
      const dest = `storage/${bucket}/${name}.age`;
      if (have.has(dest)) continue;
      const g = await fetchImpl(`${url}/storage/v1/object/${bucket}/${encodeURIComponent(name)}`, { headers });
      if (!g.ok) throw new Error(`reading ${bucket}/${name} answered ${g.status}`);
      const plain = join(work, "storage.obj"), enc = join(work, "storage.obj.age");
      writeFileSync(plain, new Uint8Array(await g.arrayBuffer()), { mode: 0o600 });
      await encryptFile(plain, enc, target.recipient);
      await verifiedPut(store, dest, enc);
      rmSync(plain, { force: true }); rmSync(enc, { force: true });
      copied.push(dest);
    }
  }
  if (copied.length) log(`storage: copied ${copied.length} new object(s)`);
  return copied;
}

// Run when started as the bundle's entry (node backup.mjs), not when imported by a test.
if (process.argv[1] && /backup\.(mjs|ts)$/.test(process.argv[1])) {
  (async () => {
    const r = await runBackup(process.env, new Date(), undefined, {}, parseCli(process.argv.slice(2)));
    console.log(`[alembic-backup] done: ${r.key}, ${r.bytes} bytes${r.journal ? ", journal" : ""}${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ""}${r.recorded ? "" : ", not recorded"}`);
  })().catch((e: Error) => { console.error(`[alembic-backup] FAILED: ${e.message}`); process.exitCode = 1; });
}
