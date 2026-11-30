/**
 * The migration guard of every deploy script (docs/runbooks/production.md §Deploying; found 2026-11-30: a testing
 * worker went out with code that needed 0107/0108 before they were applied, crash-looped on "column j.kind does not
 * exist", and saving stopped until it was rolled back).
 *
 * Before anything is built or sent, the deploy script (through its guard: ops/testing/guard.sh or
 * ops/production/guard.sh, function migration_guard) runs ops/check-migrations.ts, which runs main() here: every file in
 * supabase/migrations must be recorded in the target's supabase_migrations.schema_migrations, as the owner records them
 * (`insert into supabase_migrations.schema_migrations (version, name) values ('NNNN', 'name')`: version = the file's
 * number, name = the rest; when several files share a number the first one's name is recorded, and the number being
 * recorded counts for all of them). A1 recorded production's the same way (a1-reset.ts).
 *
 * One read-only query (`select version from supabase_migrations.schema_migrations`, in a read-only transaction) on the
 * address the script already uses, read from the environment variable it names (never from the command line); the
 * address and its parts are never printed, nor are error texts that could carry them (only their codes).
 *
 * Missing migrations: refused with the files in order and the SQL-editor form to apply each (begin; <file>; insert …;
 * commit;), and the same, ready to paste with the files' text in it, written to a file in the temp folder.
 * `--allow NNNN[,NNNN…]` (the scripts' --allow-pending-migrations=NNNN,…) lets exactly those versions stay pending,
 * for a migration whose header says the code must be deployed first (it drops or narrows what the running code still
 * uses); any other missing migration still refuses.
 *
 * Tests only: ALEMBIC_MIGRATIONS_RECORDED names a file of recorded versions (one per line) read instead of the
 * database, and every run that uses it says so. The guards refuse an env file that sets it.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";

/** The one query (read-only). */
export const RECORDED_SQL = "select version from supabase_migrations.schema_migrations";

/** A migration file's name: four digits, an underscore, the name. */
const FILE_RE = /^(\d{4})_([A-Za-z0-9_]+)\.sql$/;

export interface MigrationFile { file: string; version: string; name: string }

/** Every migration in the folder, in file order; refuses a .sql file whose version can't be read. */
export function listMigrations(dir: string): MigrationFile[] {
  const out: MigrationFile[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const m = FILE_RE.exec(file);
    if (!m) throw new Error(`${file} in ${dir} is not named NNNN_name.sql, so its version can't be checked`);
    out.push({ file, version: m[1]!, name: m[2]! });
  }
  if (!out.length) throw new Error(`no migrations in ${dir}`);
  return out;
}

export interface PendingVersion {
  version: string;
  /** The name recorded for the version: the first file's. */
  name: string;
  /** Every file with this number, in order (applied together, recorded once). */
  files: string[];
}

/** The versions not recorded, in file order. */
export function pendingMigrations(files: readonly MigrationFile[], recorded: Iterable<string>): PendingVersion[] {
  // A record's version is the file's number, or (testing's early records) the number with its name ("0001_init"):
  // the leading four digits decide.
  const have = new Set([...recorded].map((v) => { const t = String(v).trim(); return /^\d{4}(?:_|$)/.test(t) ? t.slice(0, 4) : t; }));
  const byVersion = new Map<string, PendingVersion>();
  for (const f of files) {
    if (have.has(f.version)) continue;
    const p = byVersion.get(f.version);
    if (p) p.files.push(f.file);
    else byVersion.set(f.version, { version: f.version, name: f.name, files: [f.file] });
  }
  return [...byVersion.values()];
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The insert the owner runs after a version's files. */
export function recordSql(p: Pick<PendingVersion, "version" | "name">): string {
  return `insert into supabase_migrations.schema_migrations (version, name) values (${lit(p.version)}, ${lit(p.name)});`;
}

/** The SQL-editor form, one block per version; with `text`, each file's whole text in place of the paste line. */
export function applySql(pending: readonly PendingVersion[], text?: (file: string) => string): string {
  return pending.map((p) => [
    "begin;",
    ...p.files.map((f) => (text ? `-- supabase/migrations/${f}\n${text(f).replace(/\s+$/, "")}` : `-- paste the whole of supabase/migrations/${f} here`)),
    recordSql(p),
    "commit;",
  ].join("\n")).join("\n\n") + "\n";
}

/** A migration whose header says the code goes first (DEPLOY ORDER: CODE FIRST / deploy the … code FIRST). */
export function saysCodeFirst(text: string): boolean {
  return /DEPLOY ORDER:[^\n]*(CODE FIRST|deploy the [^\n]*code FIRST)/i.test(text);
}

/** `--allow`'s value: four-digit versions, comma-separated. */
export function parseAllow(value: string): string[] {
  if (!/^\d{4}(,\d{4})*$/.test(value)) throw new Error("--allow-pending-migrations takes migration numbers, e.g. --allow-pending-migrations=0109 or =0109,0110");
  return [...new Set(value.split(","))];
}

export interface Verdict { ok: boolean; out: string[]; err: string[]; pending: PendingVersion[] }

/** The decision and what to say, from the files, the recorded versions and the versions allowed to stay pending. */
export function judge(
  files: readonly MigrationFile[], recorded: Iterable<string>,
  o: { target: string; allow?: readonly string[]; sqlFile?: string; codeFirst?: (file: string) => boolean },
): Verdict {
  const pending = pendingMigrations(files, recorded);
  const allow = new Set(o.allow ?? []);
  const versions = new Set(files.map((f) => f.version));
  const newest = files[files.length - 1]!.version;
  const out: string[] = [];
  const err: string[] = [];
  for (const a of allow) {
    if (!versions.has(a)) err.push(`note: --allow-pending-migrations names ${a}, which is not a migration in supabase/migrations`);
    else if (!pending.some((p) => p.version === a)) out.push(`migrations: ${a} is recorded now; drop it from --allow-pending-migrations`);
  }
  const blocking = pending.filter((p) => !allow.has(p.version));
  const allowed = pending.filter((p) => allow.has(p.version));
  if (!blocking.length) {
    out.push(`migrations: every one in supabase/migrations is recorded in ${o.target} (${versions.size} versions, newest ${newest})${allowed.length ? `, except ${allowed.map((p) => p.version).join(", ")}, left pending on purpose (--allow-pending-migrations)` : ""}`);
    if (allowed.length) out.push(`migrations: apply ${allowed.flatMap((p) => p.files).join(", ")} right after this deploy`);
    return { ok: true, out, err, pending };
  }
  const nFiles = blocking.reduce((n, p) => n + p.files.length, 0);
  err.push(`refusing: ${o.target}'s database is missing ${nFiles === 1 ? "a migration" : `${nFiles} migrations`} this code may need (in supabase/migrations, not recorded in supabase_migrations.schema_migrations):`);
  for (const p of blocking) {
    for (const f of p.files) err.push(`  ${f}${o.codeFirst?.(f) ? "   (its header says: deploy the code FIRST; if so, deploy with --allow-pending-migrations=" + p.version + ", then apply it)" : ""}`);
  }
  err.push("", "Apply them in this order in the Supabase SQL editor (one block each, as below), then run the deploy again:", "");
  err.push(...applySql(blocking).trimEnd().split("\n"));
  if (o.sqlFile) err.push("", `The same with each file's text already in it, ready to paste: ${o.sqlFile}`);
  err.push("Nothing was built or sent.");
  return { ok: false, out, err, pending: blocking };
}

const BAD_ADDRESS = "the database address is not a valid postgres address";

/** The versions recorded in the database at `url`: one read-only query, one connection, TLS unless it is this machine. */
export async function readRecorded(url: string): Promise<string[]> {
  let host = "";
  try { host = new URL(url).hostname; } catch { throw new Error(BAD_ADDRESS); }
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  const sql = postgres(url, {
    max: 1, prepare: false, connect_timeout: 20, idle_timeout: 1, ssl: local ? false : "require",
    onnotice: () => {}, connection: { application_name: "alembic-migration-guard" },
  });
  try {
    const rows = await sql.begin("read only", async (tx) => [...(await tx.unsafe(RECORDED_SQL))]);
    return (rows as unknown as Array<{ version: unknown }>).map((r) => String(r.version));
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
}

/** Why a read failed, from the error's code only (its text may carry the address's host or user). */
export function describeReadError(e: unknown): string {
  const code = String((e as { code?: unknown })?.code ?? "");
  switch (code) {
    case "42P01": case "3F000": return "the database has no supabase_migrations.schema_migrations table (is it a Supabase project with its migrations recorded?)";
    case "42501": return "the database role may not read supabase_migrations.schema_migrations (use the full-privilege address, DATABASE_URL_POOLER)";
    case "28P01": case "28000": return "the database refused the sign-in (password or role)";
    case "ENOTFOUND": case "EAI_AGAIN": return "the database host could not be found (network or DNS)";
    case "ECONNREFUSED": case "ECONNRESET": case "ETIMEDOUT": case "CONNECT_TIMEOUT": return `the database could not be reached (${code})`;
    case "": return e instanceof Error && e.message === BAD_ADDRESS ? BAD_ADDRESS : "the read failed";
    default: return `the read failed (code ${code})`;
  }
}

export interface CliArgs { migrations: string; addressFrom: string; target: string; allow: string[] }

export function parseCli(argv: readonly string[]): CliArgs {
  const vals: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!["--migrations", "--address-from", "--target", "--allow"].includes(a)) {
      throw new Error(`unknown argument ${/^postgres/.test(a) ? "(an address? name its variable with --address-from instead)" : a}`);
    }
    const v = argv[++i];
    if (v === undefined || (v.startsWith("--") && a !== "--allow")) throw new Error(`${a} needs a value`);
    vals[a] = v;
  }
  for (const k of ["--migrations", "--address-from", "--target"]) if (!vals[k]) throw new Error(`${k} is required`);
  if (!/^[A-Z_][A-Z0-9_]*$/.test(vals["--address-from"]!)) throw new Error("--address-from takes a variable name, e.g. DATABASE_URL_POOLER");
  if (!/^[a-z-]+$/.test(vals["--target"]!)) throw new Error("--target is testing or production");
  return { migrations: vals["--migrations"]!, addressFrom: vals["--address-from"]!, target: vals["--target"]!, allow: vals["--allow"] ? parseAllow(vals["--allow"]) : [] };
}

/** The checker: 0 = deploy may go on; 1 = refused (missing migrations, or the records could not be read). */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv, io = { out: (s: string) => console.log(s), err: (s: string) => console.error(s) }): Promise<number> {
  let args: CliArgs;
  let files: MigrationFile[];
  try {
    args = parseCli(argv);
    files = listMigrations(args.migrations);
  } catch (e) {
    io.err(`refusing: migration check: ${(e as Error).message}`);
    return 1;
  }
  const url = env[args.addressFrom] ?? "";
  if (!/^postgres(ql)?:\/\//.test(url)) {
    io.err(`refusing: migration check: ${args.addressFrom} is not set to a postgres address`);
    return 1;
  }
  let recorded: string[];
  const fixture = env["ALEMBIC_MIGRATIONS_RECORDED"];
  if (fixture) {
    io.out(`migrations: TEST FIXTURE: recorded versions read from ${fixture}, not from the database (ALEMBIC_MIGRATIONS_RECORDED)`);
    try { recorded = readFileSync(fixture, "utf8").split("\n").map((l) => l.trim()).filter(Boolean); } catch { io.err("refusing: migration check: the test fixture can't be read"); return 1; }
  } else {
    try { recorded = await readRecorded(url); } catch (e) {
      io.err(`refusing: migration check: could not read ${args.target}'s migration records: ${describeReadError(e)}. Nothing was built or sent.`);
      return 1;
    }
  }
  const text = (f: string) => readFileSync(join(args.migrations, f), "utf8");
  const pendingNow = pendingMigrations(files, recorded).filter((p) => !args.allow.includes(p.version));
  let sqlFile: string | undefined;
  if (pendingNow.length) {
    sqlFile = join(tmpdir(), `alembic-pending-migrations-${args.target}.sql`);
    try {
      writeFileSync(sqlFile, `-- Migrations not yet recorded in ${args.target}, in order. Paste into the Supabase SQL editor and run.\n\n${applySql(pendingNow, text)}`, { mode: 0o600 });
    } catch { sqlFile = undefined; }
  }
  const v = judge(files, recorded, { target: args.target, allow: args.allow, sqlFile, codeFirst: (f) => saysCodeFirst(text(f)) });
  v.out.forEach((l) => io.out(l));
  v.err.forEach((l) => io.err(l));
  return v.ok ? 0 : 1;
}
