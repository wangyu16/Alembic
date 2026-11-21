/**
 * The nightly backup (S6 minimal-cost production plan; docs/runbooks/production.md). Runs on the production VM in its
 * own small container (node + pg_dump), started by a systemd timer:
 *   1. pg_dump --format=custom of the whole database (auth included) to a work file; `pg_restore --list` reads it back;
 *   2. encrypt it with the owner's age public key, upload as db/<stamp>.dump.age, check the stored size;
 *   3. the gateway's unrecorded-usage journal, when there is one: encrypted, journal/<stamp>.jsonl.age;
 *   4. retention: 30 daily + 12 monthly (./retention), deleting the rest of our own objects only;
 *   5. record the run (backup_record, migration 0101) so /admin/health shows the backup's age.
 * A failure is recorded too (best effort) and the process exits 1; the work files are always removed.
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
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { encryptFile } from "./crypt";
import { dbKey, journalKey, selectRetention, stampOf } from "./retention";
import { S3Client, s3FromEnv } from "./s3";

export interface BackupEnv {
  databaseUrl: string;
  expectedRef: string;
  recipient: string;
}

/** The guard inside the container: the address must name the production ref, and no refused one. */
export function checkDatabaseTarget(env: NodeJS.ProcessEnv): BackupEnv {
  const databaseUrl = env["BACKUP_DATABASE_URL"] ?? "";
  const expectedRef = env["BACKUP_EXPECTED_REF"] ?? "";
  if (!/^[a-z]{20}$/.test(expectedRef)) throw new Error("BACKUP_EXPECTED_REF is not a project ref; refusing");
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new Error("BACKUP_DATABASE_URL is not a postgres address; refusing");
  const refused = (env["BACKUP_REFUSED_REFS"] ?? "").split(",").map((r) => r.trim()).filter(Boolean);
  if (refused.includes(expectedRef)) throw new Error("BACKUP_EXPECTED_REF is a refused project; refusing");
  for (const r of refused) if (databaseUrl.includes(r)) throw new Error("BACKUP_DATABASE_URL names a refused project; refusing");
  if (!databaseUrl.includes(expectedRef)) throw new Error("BACKUP_DATABASE_URL is not the expected project; refusing");
  return { databaseUrl, expectedRef, recipient: env["BACKUP_AGE_RECIPIENT"] ?? "" };
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    p.on("error", reject);
    p.on("close", (code) => code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${err.trim().split("\n").slice(-3).join(" | ")}`)));
  });
}

/** Redact passwords from a message (pg_dump repeats the address in some errors). */
export const redact = (s: string) => s.replace(/(postgres(?:ql)?:\/\/[^:/@\s]+):[^@\s]+@/g, "$1:***@");

export interface BackupResult { stamp: string; key: string; bytes: number; journal: boolean; deleted: string[] }

export async function runBackup(env: NodeJS.ProcessEnv = process.env, now: Date = new Date(), log = (m: string) => console.log(`[alembic-backup] ${m}`)): Promise<BackupResult> {
  const target = checkDatabaseTarget(env);
  const store = new S3Client(s3FromEnv(env));
  const work = mkdtempSync(join(env["BACKUP_WORKDIR"] || "/work", "run-"));
  const stamp = stampOf(now);
  let sql: ReturnType<typeof postgres> | null = null;
  const recordRun = async (ok: boolean, key: string | null, bytes: number | null, detail: string | null) => {
    sql ??= postgres(target.databaseUrl, { prepare: false, max: 1, connect_timeout: 20, idle_timeout: 5 });
    await sql`select public.backup_record(${ok}, ${key}, ${bytes}, ${detail})`;
  };
  try {
    const dump = join(work, "db.dump");
    const extra = (env["BACKUP_PG_DUMP_ARGS"] ?? "").split(/\s+/).filter(Boolean);
    await run(env["BACKUP_PG_DUMP"] || "pg_dump", ["--format=custom", "--no-password", `--file=${dump}`, ...extra, `--dbname=${target.databaseUrl}`]);
    if (statSync(dump).size === 0) throw new Error("pg_dump wrote nothing");
    await run(env["BACKUP_PG_RESTORE"] || "pg_restore", ["--list", dump]); // the dump reads back
    log(`dumped ${statSync(dump).size} bytes`);

    const enc = join(work, "db.dump.age");
    await encryptFile(dump, enc, target.recipient);
    rmSync(dump);
    const key = dbKey(stamp);
    const bytes = await store.putFile(key, enc);
    const stored = await store.size(key);
    if (stored !== bytes) throw new Error(`stored size ${stored} is not the file's ${bytes}`);
    log(`stored ${key} (${bytes} bytes)`);

    const journalPath = env["BACKUP_JOURNAL"] || "/journal/unrecorded-usage.jsonl";
    let journal = false;
    if (existsSync(journalPath) && statSync(journalPath).size > 0) {
      const jenc = join(work, "journal.jsonl.age");
      await encryptFile(journalPath, jenc, target.recipient);
      await store.putFile(journalKey(stamp), jenc);
      journal = true;
      log(`stored ${journalKey(stamp)}`);
    }

    const keys = [...await store.list("db/"), ...await store.list("journal/")];
    const { remove } = selectRetention(keys, { mustKeep: stamp });
    for (const k of remove) await store.delete(k);
    if (remove.length) log(`retention: deleted ${remove.length} (${remove.join(", ")})`);

    await recordRun(true, key, bytes, null);
    log("recorded");
    return { stamp, key, bytes, journal, deleted: remove };
  } catch (e) {
    const msg = redact((e as Error).message).slice(0, 500);
    await recordRun(false, null, null, msg).catch((r: Error) => log(`could not record the failure: ${redact(r.message)}`));
    throw new Error(msg);
  } finally {
    rmSync(work, { recursive: true, force: true });
    await (sql as ReturnType<typeof postgres> | null)?.end({ timeout: 5 }).catch(() => undefined);
  }
}

// Run when started as the bundle's entry (node backup.mjs), not when imported by a test.
if (process.argv[1] && /backup\.(mjs|ts)$/.test(process.argv[1])) {
  runBackup().then(
    (r) => { console.log(`[alembic-backup] done: ${r.key}, ${r.bytes} bytes${r.journal ? ", journal" : ""}`); },
    (e: Error) => { console.error(`[alembic-backup] FAILED: ${e.message}`); process.exitCode = 1; },
  );
}
