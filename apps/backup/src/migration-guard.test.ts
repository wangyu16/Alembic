/**
 * The deploy scripts' migration guard (migration-guard.ts, ops/check-migrations.ts; found 2026-11-30: a testing worker
 * deploy needed 0107/0108 before they were applied and crash-looped). The decision and the SQL-editor form; the one
 * query and the SQL it hands the owner, run on PGlite against a fake supabase_migrations.schema_migrations; the CLI;
 * and a static check that every deploy script calls the guard before anything is built or sent. The scripts' runs
 * against fixtures are in production-guard.test.ts. No real database, VM or network.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../web/src/lib/discovery-pglite";
import {
  applySql, describeReadError, judge, listMigrations, main, parseAllow, parseCli, pendingMigrations, RECORDED_SQL, recordSql,
  saysCodeFirst, type MigrationFile,
} from "./migration-guard";

vi.setConfig({ testTimeout: 60_000 });

const REPO = resolve(__dirname, "../../..");
const MIGRATIONS = join(REPO, "supabase/migrations");

const mf = (file: string): MigrationFile => ({ file, version: file.slice(0, 4), name: file.slice(5, -4) });
const FILES = ["0001_a.sql", "0002_b_1_x.sql", "0002_b_2_y.sql", "0003_c.sql"].map(mf);

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "alembic-migration-guard-"));
  writeFileSync(join(dir, "0001_a.sql"), "create table public.mg_a (id int);\n");
  writeFileSync(join(dir, "0002_b_1_x.sql"), "-- the first of two files sharing 0002\ncreate table public.mg_b (id int, note text default 'it''s');\n");
  writeFileSync(join(dir, "0002_b_2_y.sql"), "alter table public.mg_b add column kind text;\n");
  writeFileSync(join(dir, "0003_c.sql"), "-- DEPLOY ORDER: CODE FIRST (drops what the old code reads)\nalter table public.mg_a add column c int;\n");
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe("what counts as applied (as the owner records them)", () => {
  it("reads the repo's migrations: every .sql is NNNN_name.sql, in file order", () => {
    const ms = listMigrations(MIGRATIONS);
    expect(ms.length).toBe(readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).length);
    expect(ms.map((m) => m.file)).toEqual([...ms.map((m) => m.file)].sort());
    expect(ms.find((m) => m.file.startsWith("0107_"))).toMatchObject({ version: "0107", name: "v3_assistant_conversations" });
  });

  it("refuses a .sql file whose version can't be read, and an empty folder", () => {
    const d = mkdtempSync(join(tmpdir(), "mg-bad-"));
    writeFileSync(join(d, "20250101_cli_style.sql"), "");
    expect(() => listMigrations(d)).toThrow(/not named NNNN_name\.sql/);
    rmSync(join(d, "20250101_cli_style.sql"));
    expect(() => listMigrations(d)).toThrow(/no migrations/);
    rmSync(d, { recursive: true });
  });

  it("a shared number is recorded once, under the first file's name, and counts for all its files", () => {
    expect(pendingMigrations(FILES, ["0001", "0002"])).toEqual([{ version: "0003", name: "c", files: ["0003_c.sql"] }]);
    expect(pendingMigrations(FILES, ["0001"])).toEqual([
      { version: "0002", name: "b_1_x", files: ["0002_b_1_x.sql", "0002_b_2_y.sql"] },
      { version: "0003", name: "c", files: ["0003_c.sql"] },
    ]);
  });

  it("a gap is missing even when a later number is recorded; records in another format count for nothing", () => {
    expect(pendingMigrations(FILES, ["0001", "0003", "20250101120000", "0002 "]).map((p) => p.version)).toEqual([]);
    expect(pendingMigrations(FILES, ["0001", "0003", "20250101120000"]).map((p) => p.version)).toEqual(["0002"]);
    expect(pendingMigrations(FILES, []).map((p) => p.version)).toEqual(["0001", "0002", "0003"]);
  });
});

describe("what it says", () => {
  it("all recorded: one line, the deploy goes on", () => {
    const v = judge(FILES, ["0001", "0002", "0003"], { target: "testing" });
    expect(v.ok).toBe(true);
    expect(v.out).toEqual(["migrations: every one in supabase/migrations is recorded in testing (3 versions, newest 0003)"]);
    expect(v.err).toEqual([]);
  });

  it("missing: refuses, lists the files in order, then the SQL-editor form (begin; file; insert; commit;) per version", () => {
    const v = judge(FILES, ["0001"], { target: "production", sqlFile: "/tmp/x.sql" });
    expect(v.ok).toBe(false);
    const text = v.err.join("\n");
    expect(text).toMatch(/^refusing: production's database is missing 3 migrations this code may need/);
    expect(text.indexOf("  0002_b_1_x.sql")).toBeLessThan(text.indexOf("  0002_b_2_y.sql"));
    expect(text.indexOf("  0002_b_2_y.sql")).toBeLessThan(text.indexOf("  0003_c.sql"));
    expect(text).toContain([
      "begin;",
      "-- paste the whole of supabase/migrations/0002_b_1_x.sql here",
      "-- paste the whole of supabase/migrations/0002_b_2_y.sql here",
      "insert into supabase_migrations.schema_migrations (version, name) values ('0002', 'b_1_x');",
      "commit;",
      "",
      "begin;",
      "-- paste the whole of supabase/migrations/0003_c.sql here",
      "insert into supabase_migrations.schema_migrations (version, name) values ('0003', 'c');",
      "commit;",
    ].join("\n"));
    expect(text).toContain("ready to paste: /tmp/x.sql");
    expect(text).toMatch(/Nothing was built or sent\.$/);
  });

  it("a migration whose header says CODE FIRST is pointed at the narrow escape", () => {
    expect(saysCodeFirst("-- DEPLOY ORDER: CODE FIRST. The r2 code writes…")).toBe(true);
    expect(saysCodeFirst("-- DEPLOY ORDER: deploy the loop-r1 web code FIRST, then apply this file.")).toBe(true);
    expect(saysCodeFirst("-- DEPLOY ORDER: either order with the code")).toBe(false);
    expect(saysCodeFirst("-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: before the gateway build that writes it.")).toBe(false);
    const v = judge(FILES, ["0001", "0002"], { target: "testing", codeFirst: (f) => f === "0003_c.sql" });
    expect(v.err.join("\n")).toMatch(/0003_c\.sql {3}\(its header says: deploy the code FIRST; if so, deploy with --allow-pending-migrations=0003, then apply it\)/);
  });

  it("--allow-pending-migrations: exactly the named versions may wait; any other missing one still refuses", () => {
    const ok = judge(FILES, ["0001", "0002"], { target: "testing", allow: ["0003"] });
    expect(ok.ok).toBe(true);
    expect(ok.out.join("\n")).toMatch(/except 0003, left pending on purpose[\s\S]*apply 0003_c\.sql right after this deploy/);
    const still = judge(FILES, ["0001"], { target: "testing", allow: ["0003"] });
    expect(still.ok).toBe(false);
    expect(still.err.join("\n")).toMatch(/missing 2 migrations/);
    expect(still.err.join("\n")).not.toMatch(/0003_c\.sql/);
    expect(judge(FILES, ["0001", "0002", "0003"], { target: "testing", allow: ["0003"] }).out.join("\n")).toMatch(/0003 is recorded now; drop it/);
    expect(judge(FILES, ["0001", "0002", "0003"], { target: "testing", allow: ["0999"] }).err.join("\n")).toMatch(/0999, which is not a migration/);
    expect(parseAllow("0003,0004,0003")).toEqual(["0003", "0004"]);
    for (const bad of ["", "all", "3", "0003,", "0003;drop", "0003 0004"]) expect(() => parseAllow(bad), bad).toThrow(/migration numbers/);
  });

  it("names are quoted for SQL", () => {
    expect(recordSql({ version: "0001", name: "o'x" })).toBe("insert into supabase_migrations.schema_migrations (version, name) values ('0001', 'o''x');");
  });
});

describe("the one query and the SQL it hands the owner, on PGlite with a fake schema_migrations", () => {
  type DB = Awaited<ReturnType<typeof freshDatabase>>;
  let db: DB;
  /** RECORDED_SQL as readRecorded runs it: in a read-only transaction. */
  const recorded = async () => db.transaction(async (tx) => {
    await tx.exec("set transaction read only");
    return (await tx.query<{ version: string }>(RECORDED_SQL)).rows.map((r) => r.version);
  });

  beforeAll(async () => {
    db = await freshDatabase({ before: "0001" }); // the Supabase stub only, as Supabase's non-superuser owner
    await db.exec(`create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text)`);
    await db.exec(readFileSync(join(dir, "0001_a.sql"), "utf8"));
    await db.exec(`insert into supabase_migrations.schema_migrations (version, name) values ('0001', 'a'), ('20250101120000', 'cli_style')`);
  });
  afterAll(async () => { await db?.close(); });

  it("reads the versions; the query writes nothing (it runs in a read-only transaction)", async () => {
    expect((await recorded()).sort()).toEqual(["0001", "20250101120000"]);
    expect(RECORDED_SQL).toMatch(/^select version from supabase_migrations\.schema_migrations$/);
  });

  it("the ready-to-paste SQL applies the missing ones and records them as the owner does; then the check passes", async () => {
    const files = listMigrations(dir);
    const pending = pendingMigrations(files, await recorded());
    expect(pending.map((p) => p.version)).toEqual(["0002", "0003"]);
    await db.exec(applySql(pending, (f) => readFileSync(join(dir, f), "utf8")));
    expect(judge(files, await recorded(), { target: "testing" }).ok).toBe(true);
    expect((await db.query<{ version: string; name: string }>(`select version, name from supabase_migrations.schema_migrations where version ~ '^[0-9]{4}$' order by 1`)).rows)
      .toEqual([{ version: "0001", name: "a" }, { version: "0002", name: "b_1_x" }, { version: "0003", name: "c" }]);
    expect((await db.query(`select kind from public.mg_b`)).rows).toEqual([]);
  });
});

describe("the CLI (ops/check-migrations.ts → main)", () => {
  const io = () => { const lines: string[] = []; return { lines, io: { out: (s: string) => lines.push(`out ${s}`), err: (s: string) => lines.push(`err ${s}`) } }; };
  const ADDR = "postgresql://postgres.abcdefghijklmnopqrst:sekrit-pw@127.0.0.1:1/postgres";
  const fixture = (versions: string[]) => { const f = join(dir, `rec-${versions.length}-${Math.random()}`); writeFileSync(f, versions.join("\n")); return f; };

  it("the address comes from a variable, never the command line; arguments are checked", () => {
    expect(() => parseCli(["--migrations", dir, "--address-from", "DATABASE_URL_POOLER", "--target", "testing", ADDR])).toThrow(/an address\? name its variable/);
    expect(() => parseCli(["--migrations", dir, "--address-from", ADDR, "--target", "testing"])).toThrow(/variable name/);
    expect(() => parseCli(["--migrations", dir, "--target", "testing"])).toThrow(/--address-from is required/);
    expect(parseCli(["--migrations", dir, "--address-from", "X", "--target", "production", "--allow", "0003"])).toEqual({ migrations: dir, addressFrom: "X", target: "production", allow: ["0003"] });
  });

  it("fixture: says it is one; refuses with the list and writes the ready-to-paste file (mode 600)", async () => {
    const { lines, io: o } = io();
    const code = await main(["--migrations", dir, "--address-from", "X", "--target", "mgtest"], { X: ADDR, ALEMBIC_MIGRATIONS_RECORDED: fixture(["0001", "0002"]) }, o);
    expect(code).toBe(1);
    const text = lines.join("\n");
    expect(text).toMatch(/^out migrations: TEST FIXTURE/);
    expect(text).toMatch(/err refusing: mgtest's database is missing a migration/);
    expect(text).toMatch(/0003_c\.sql {3}\(its header says: deploy the code FIRST/);
    expect(text).not.toMatch(/sekrit|127\.0\.0\.1/);
    const sqlFile = join(tmpdir(), "alembic-pending-migrations-mgtest.sql");
    expect(readFileSync(sqlFile, "utf8")).toContain("alter table public.mg_a add column c int;\ninsert into supabase_migrations.schema_migrations (version, name) values ('0003', 'c');\ncommit;");
    rmSync(sqlFile);
    const ok = io();
    expect(await main(["--migrations", dir, "--address-from", "X", "--target", "mgtest", "--allow", "0003"], { X: ADDR, ALEMBIC_MIGRATIONS_RECORDED: fixture(["0001", "0002"]) }, ok.io)).toBe(0);
  });

  it("refuses without the address, and when the database can't be read: the reason by code only, never the address", async () => {
    const a = io();
    expect(await main(["--migrations", dir, "--address-from", "X", "--target", "testing"], {}, a.io)).toBe(1);
    expect(a.lines.join("\n")).toMatch(/X is not set to a postgres address/);
    const b = io();
    expect(await main(["--migrations", dir, "--address-from", "X", "--target", "testing"], { X: ADDR }, b.io)).toBe(1);
    expect(b.lines.join("\n")).toMatch(/could not read testing's migration records: the database could not be reached \(ECONNREFUSED\)\. Nothing was built or sent\./);
    expect(b.lines.join("\n")).not.toMatch(/sekrit|127\.0\.0\.1|abcdefghijklmnopqrst/);
    expect(describeReadError({ code: "42P01", message: "relation … postgres.abcdefghijklmnopqrst" })).toMatch(/no supabase_migrations\.schema_migrations table/);
    expect(describeReadError(new Error("connect to db.abcdefghijklmnopqrst.supabase.co failed"))).toBe("the read failed");
  });
});

describe("every deploy script calls the guard before anything is built or sent (static)", () => {
  const PRODUCTION = ["web", "worker", "gateway", "fetch-proxy", "backup"].map((a) => `apps/${a}/scripts/deploy-production.sh`);
  const TESTING = ["web", "worker", "gateway", "fetch-proxy"].map((a) => `apps/${a}/scripts/deploy-testing.sh`);
  /** A line that builds, bundles, installs or reaches the VM. */
  const SENDS = /\besbuild\b|next build|\bnpm (install|ci)\b|\bon_vm\b|\$\{SSH\[@\]\}|^\s*SSH=|\bssh\b|\btar\b|\bdocker\b|\bmktemp\b/;
  const code = (t: string) => t.split("\n").map((l, i) => ({ l, i })).filter(({ l }) => l.trim() && !l.trimStart().startsWith("#"));

  it("the set of deploy scripts is exactly these (a new one must be added here, and call the guard)", () => {
    const found = ["web", "worker", "gateway", "fetch-proxy", "backup"].flatMap((a) =>
      readdirSync(join(REPO, "apps", a, "scripts")).filter((f) => /^deploy-.*\.sh$/.test(f)).map((f) => `apps/${a}/scripts/${f}`));
    expect(found.sort()).toEqual([...PRODUCTION, ...TESTING].sort());
  });

  for (const s of [...PRODUCTION, ...TESTING]) {
    it(`${s}: migration_guard once, after the env is loaded, before any build or send${s.includes("production") ? " and before the dry-run branch" : ""}`, () => {
      const lines = code(readFileSync(join(REPO, s), "utf8"));
      const calls = lines.filter(({ l }) => /^migration_guard\b/.test(l));
      expect(calls.length).toBe(1);
      const at = calls[0]!.i;
      const loaded = lines.find(({ l }) => (s.includes("production") ? /^production_guard$/ : /^\. \.\.\/\.\.\/ops\/testing\/guard\.sh/).test(l));
      expect(loaded && loaded.i < at).toBe(true);
      const firstSend = lines.find(({ l }) => SENDS.test(l));
      expect(firstSend, "a build/send line").toBeTruthy();
      expect(at, `first build/send: ${firstSend!.l}`).toBeLessThan(firstSend!.i);
      if (s.includes("production")) expect(at).toBeLessThan(lines.find(({ l }) => /^if is_dry_run; then$/.test(l))!.i);
    });
  }

  it("both guards define migration_guard: the checker, the migrations folder, DATABASE_URL_POOLER by name; the test fixture never from an env file", () => {
    for (const [g, target] of [["ops/production/guard.sh", "production"], ["ops/testing/guard.sh", "testing"]] as const) {
      const t = readFileSync(join(REPO, g), "utf8");
      const fn = t.slice(t.indexOf("migration_guard() {"), t.indexOf("\n}\n", t.indexOf("migration_guard() {")));
      expect(fn, g).toMatch(/node_modules\/\.bin\/tsx/);
      expect(fn, g).toMatch(/ops\/check-migrations\.ts" --migrations "\$root\/supabase\/migrations" --address-from DATABASE_URL_POOLER/);
      expect(fn, g).toContain(`--target ${target}`);
      expect(fn, g).toMatch(/\|\| exit 1/);
      expect(fn, g).not.toMatch(/\$DATABASE_URL_POOLER|\$\{DATABASE_URL_POOLER/);
    }
    expect(readFileSync(join(REPO, "ops/production/guard.sh"), "utf8")).toMatch(/GUARD_VARS="[^"]*\bALEMBIC_MIGRATIONS_RECORDED\b/);
    expect(readFileSync(join(REPO, "ops/production/guard.sh"), "utf8")).toMatch(/readonly -f [^\n]*\bmigration_guard\b/);
    expect(readFileSync(join(REPO, "ops/check-migrations.ts"), "utf8")).toMatch(/from "\.\.\/apps\/backup\/src\/migration-guard"/);
  });
});

describe("records written as NNNN_name (testing's early migrations)", () => {
  it("count as that version", () => {
    const files = [{ file: "0001_init.sql", version: "0001", name: "init" }, { file: "0002_x.sql", version: "0002", name: "x" }];
    expect(pendingMigrations(files, ["0001_init", "0002"])).toEqual([]);
    expect(pendingMigrations(files, ["0001_init"]).map((p) => p.version)).toEqual(["0002"]);
  });
});
