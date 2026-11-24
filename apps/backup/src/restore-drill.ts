/**
 * The restore drill (S6; docs/runbooks/production.md §Restore drill). The owner runs it on the Mac, where the age
 * private key is; it never touches a real database:
 *   1. download the newest db/<stamp>.dump.age from the backups bucket (or use --file);
 *   2. decrypt it with the private key into a private temp folder;
 *   3. start a throwaway Postgres container (no network), restore into it (--no-owner --no-acl, Supabase's roles made
 *      first), run sanity queries: row counts of the main tables, the newest migration, the newest recorded backup;
 *   4. print a report; the container and the decrypted file are always removed.
 * Docker is run through $DRILL_DOCKER (default "docker"); "ssh -i key user@host sudo docker" (or, on a VM with
 * production's own rootless Docker, "ssh -i key user@host DOCKER_HOST=unix:///run/user/<uid>/docker.sock docker") runs
 * the throwaway container on another machine (every file goes over stdin), e.g. the production VM when the Mac has no
 * Docker.
 *
 *   node restore-drill.mjs --identity ~/keys/alembic-backup.agekey [--key db/….dump.age | --file x.dump.age]
 *                          [--max-age-hours 26] [--image postgres:17-alpine]
 * Exit code: 0 passed, 1 failed: the restore didn't run, a required table is missing, auth.users or profiles has no
 * rows, a public/auth table failed to restore, no migration record, or the backup is older than --max-age-hours (not
 * checked for a kept copy, keep/…).
 */
import { spawn } from "node:child_process";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { randomBytes } from "node:crypto";
import { decryptFile, identityFromFile } from "./crypt";
import { dateOfStamp, newestDbKey, stampOfKey } from "./retention";
import { S3Client, s3FromEnv } from "./s3";

/** Tables counted in the report (absent ones are reported as absent, not as a failure, except the required ones). */
export const KEY_TABLES = [
  "auth.users", "public.profiles", "public.packages", "public.sources", "public.write_queue",
  "public.publish_requests", "public.ledger_accounts", "public.ledger_entries", "public.ai_jobs", "public.agent_jobs",
  "public.backup_runs",
] as const;
/** Without these the restore is not a working copy of Alembic. */
export const REQUIRED_TABLES = ["auth.users", "public.profiles", "public.packages"] as const;
/** These must also hold rows: a production backup with no accounts is not a backup of production. */
export const NONEMPTY_TABLES = ["auth.users", "public.profiles"] as const;
/** Schemas whose tables must restore without an error (Supabase's own schemas may log errors: expected). */
export const STRICT_SCHEMAS = ["public", "auth"] as const;

/**
 * The restore's errors on tables of the strict schemas (their definition or their rows), from pg_restore's stderr:
 * each error follows a "from TOC entry <n>; <oid> <oid> <TYPE> <schema> <name> <owner>" line. Returns "auth.users
 * (TABLE DATA): <error>" items.
 */
export function strictTableErrors(stderr: string): string[] {
  const out: string[] = [];
  let entry: string | null = null;
  for (const line of stderr.split("\n")) {
    const toc = /from TOC entry \d+; \d+ \d+ (TABLE DATA|TABLE) (\S+) (\S+)/.exec(line);
    if (toc) { entry = (STRICT_SCHEMAS as readonly string[]).includes(toc[2]!) ? `${toc[2]}.${toc[3]} (${toc[1]})` : null; continue; }
    if (/from TOC entry/.test(line)) { entry = null; continue; }
    if (entry && /error:/i.test(line)) out.push(`${entry}: ${line.replace(/^.*?error:\s*/i, "").slice(0, 160)}`);
  }
  return [...new Set(out)];
}

/** Roles Supabase's schema refers to (policies, grants in function bodies); made first so the restore can resolve them. */
export const SUPABASE_ROLES = ["anon", "authenticated", "service_role", "authenticator", "supabase_admin", "supabase_auth_admin",
  "supabase_storage_admin", "supabase_realtime_admin", "supabase_replication_admin", "supabase_read_only_user", "dashboard_user",
  "pgbouncer", "alembic_fetch_proxy"] as const;

export interface DrillArgs { identity: string; key?: string; file?: string; maxAgeHours: number; image: string }

export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): DrillArgs {
  const get = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const identity = get("--identity") ?? env["BACKUP_AGE_IDENTITY_FILE"];
  if (!identity) throw new Error("--identity <age key file> (or BACKUP_AGE_IDENTITY_FILE) is required");
  const maxAgeHours = Number(get("--max-age-hours") ?? 26);
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) throw new Error("--max-age-hours must be a positive number");
  return { identity, key: get("--key"), file: get("--file"), maxAgeHours, image: get("--image") ?? env["DRILL_PG_IMAGE"] ?? "postgres:17-alpine" };
}

interface Out { code: number; stdout: string; stderr: string }
/** Run docker (through $DRILL_DOCKER) with arguments; stdin from a file when given. */
function docker(args: string[], stdinFile?: string): Promise<Out> {
  const base = (process.env["DRILL_DOCKER"] || "docker").split(/\s+/).filter(Boolean);
  // Through ssh, the remote shell joins the words again: quote each argument.
  const viaSsh = base[0] === "ssh";
  const all = [...base.slice(1), ...(viaSsh ? args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`) : args)];
  return new Promise((resolve, reject) => {
    const p = spawn(base[0]!, all, { stdio: [stdinFile ? "pipe" : "ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    p.stdout!.on("data", (d: Buffer) => { stdout += d.toString(); });
    p.stderr!.on("data", (d: Buffer) => { stderr += d.toString(); });
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    if (stdinFile) createReadStream(stdinFile).pipe(p.stdin!);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The report's verdict from its facts (pure, tested). */
export function verdict(f: {
  restoreRan: boolean; missingRequired: string[]; latestMigration: string | null; ageHours: number | null; maxAgeHours: number;
  /** Row counts of NONEMPTY_TABLES ("absent", "?" or a number as text). */
  counts: Record<string, string>;
  /** strictTableErrors() of the restore. */
  tableErrors: string[];
  /** A kept copy (keep/…) has no stamp: its age is not checked. */
  kept?: boolean;
}): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!f.restoreRan) reasons.push("the restore did not run");
  if (f.missingRequired.length) reasons.push(`missing tables: ${f.missingRequired.join(", ")}`);
  const empty = NONEMPTY_TABLES.filter((t) => !/^\d+$/.test(f.counts[t] ?? "") || Number(f.counts[t]) === 0);
  if (empty.length) reasons.push(`no rows in: ${empty.join(", ")}`);
  if (f.tableErrors.length) reasons.push(`restore errors on ${f.tableErrors.length} public/auth table item(s)`);
  if (!f.latestMigration) reasons.push("no migration record found");
  if (f.kept) { /* no age for a kept copy */ }
  else if (f.ageHours === null) reasons.push("the backup's time is unknown");
  else if (f.ageHours > f.maxAgeHours) reasons.push(`the backup is ${f.ageHours.toFixed(1)} h old (limit ${f.maxAgeHours} h)`);
  return { pass: reasons.length === 0, reasons };
}

export async function drill(args: DrillArgs, log = (m: string) => console.log(m)): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), "alembic-drill-"));
  const name = `alembic-restore-drill-${randomBytes(4).toString("hex")}`;
  let started = false;
  try {
    let enc = args.file;
    let key = args.key ?? (args.file ? `db/${basename(args.file)}` : undefined);
    if (!enc) {
      const store = new S3Client(s3FromEnv());
      key ??= newestDbKey(await store.list("db/")) ?? undefined;
      if (!key) throw new Error("no backup found in the bucket (db/)");
      enc = join(dir, "backup.dump.age");
      log(`downloading ${key}`);
      await store.getToFile(key, enc);
    }
    const stamp = key ? stampOfKey(key) : null;
    const when = stamp ? dateOfStamp(stamp) : null;
    const ageHours = when ? (Date.now() - when.getTime()) / 3_600_000 : null;

    const dump = join(dir, "backup.dump");
    await decryptFile(enc, dump, identityFromFile(args.identity));
    log(`decrypted: ${statSync(dump).size} bytes`);

    // No network, so no password: nothing can reach it but `docker exec` (a password here would only show up in the
    // process list of a shared machine). Capped, as production's own containers are (the drill may run on the VM).
    const up = await docker(["run", "-d", "--rm", "--name", name, "--network", "none", "--memory=768m", "--memory-swap=768m",
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", args.image]);
    if (up.code !== 0) throw new Error(`could not start the scratch Postgres: ${up.stderr.trim()}`);
    started = true;
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      // The image's entrypoint first runs a set-up server on the socket only, then restarts it listening on TCP: only
      // the final server answers on 127.0.0.1.
      ready = (await docker(["exec", name, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres"])).code === 0;
      if (!ready) await sleep(1000);
    }
    if (!ready) throw new Error("the scratch Postgres did not start");
    const roles = SUPABASE_ROLES.map((r) => `do $$ begin create role ${r} nologin; exception when duplicate_object then null; end $$;`).join("\n");
    await docker(["exec", name, "psql", "-U", "postgres", "-q", "-c", roles]);

    const restore = await docker(["exec", "-i", name, "pg_restore", "-U", "postgres", "--dbname=postgres", "--no-owner", "--no-acl"], dump);
    const errors = restore.stderr.split("\n").filter((l) => /error:/i.test(l));
    // Errors on single objects (Supabase-only extensions, event triggers) are expected; a refused archive is not.
    const restoreRan = !/input file|did not find magic|could not open|unsupported version|could not read/i.test(restore.stderr);
    const q = async (sql: string) => {
      const r = await docker(["exec", name, "psql", "-U", "postgres", "-At", "-F", "|", "-c", sql]);
      return r.code === 0 ? r.stdout.trim() : null;
    };
    const counts: Array<[string, string]> = [];
    const missingRequired: string[] = [];
    for (const t of KEY_TABLES) {
      const exists = (await q(`select to_regclass('${t}') is not null`)) === "t";
      if (!exists && (REQUIRED_TABLES as readonly string[]).includes(t)) missingRequired.push(t);
      counts.push([t, exists ? (await q(`select count(*) from ${t}`)) ?? "?" : "absent"]);
    }
    const latestMigration = (await q(`select version || ' ' || coalesce(name, '') from supabase_migrations.schema_migrations order by version desc limit 1`)) || null;
    const lastBackup = await q(`select max(finished_at)::text from public.backup_runs where ok`);
    const tableErrors = strictTableErrors(restore.stderr);
    const kept = (key ?? "").startsWith("keep/");
    const v = verdict({ restoreRan, missingRequired, latestMigration, ageHours, maxAgeHours: args.maxAgeHours, counts: Object.fromEntries(counts), tableErrors, kept });

    log("");
    log("Restore drill report");
    log(`  backup        ${key ?? args.file}${ageHours === null ? (kept ? "  (a kept copy: age not checked)" : "") : `  (${ageHours.toFixed(1)} h old)`}`);
    log(`  restored into a throwaway ${args.image} container (no network), removed afterwards`);
    log(`  restore notes ${errors.length} error line(s)${errors.length ? " (Supabase-only objects are expected here):" : ""}`);
    for (const e of [...new Set(errors.map((l) => l.replace(/^.*?error:\s*/i, "").slice(0, 160)))].slice(0, 8)) log(`                - ${e}`);
    if (tableErrors.length) log(`  errors on public/auth tables (these fail the drill):`);
    for (const e of tableErrors.slice(0, 12)) log(`                - ${e}`);
    log(`  newest migration  ${latestMigration ?? "none found"}`);
    log(`  last backup recorded in it  ${lastBackup || "none"}`);
    log("  rows:");
    for (const [t, n] of counts) log(`    ${t.padEnd(24)} ${n}`);
    log(`  RESULT: ${v.pass ? "PASSED" : `FAILED (${v.reasons.join("; ")})`}`);
    return v.pass;
  } finally {
    if (started) await docker(["rm", "-f", name]).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && /restore-drill\.(mjs|ts)$/.test(process.argv[1])) {
  (async () => {
    try {
      process.exitCode = (await drill(parseArgs(process.argv.slice(2)))) ? 0 : 1;
    } catch (e) {
      console.error(`restore drill FAILED: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  })();
}
