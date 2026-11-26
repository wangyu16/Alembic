/**
 * A1 reset (runbook §The switch) on PGlite: the old production built from 0001..0035 with accounts (including the odd
 * auth rows 0097/0102 repair) and course data, the reset run as Supabase's non-superuser owner, then compared with a
 * fresh build of every migration. The harness is the web app's (the same Supabase stub every *.sql.test.ts uses).
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDatabase, MIGRATIONS_DIR, seedUser } from "../../web/src/lib/discovery-pglite";
import {
  AUTH_TOKEN_COLUMNS, buildProgram, checksSql, checkTargetUrl, collectReport, describeTarget, EXPECTED_OLD_HASH, fingerprint,
  fingerprintSql, hashLines, KEPT, parseCli, plan, readMigrations, refsFromGuard, reset, stateOf, type A1Db, type Migration,
} from "./a1-reset";
import { EXPECTED_OLD_SCHEMA } from "./a1-old-schema";
import { parseArgs as drillArgs } from "./restore-drill";

const migrations = readMigrations(MIGRATIONS_DIR);
/** PGlite, typed through the harness (this package doesn't depend on PGlite itself). */
type PGlite = Awaited<ReturnType<typeof freshDatabase>>;

/** A1Db over PGlite (the program in one transaction, rolled back unless commit). */
function pgliteDb(db: PGlite): A1Db {
  return {
    async rows(q) {
      return await db.transaction(async (tx) => {
        await tx.exec("set transaction read only; set local search_path = ''");
        return (await tx.query<Record<string, unknown>>(q)).rows;
      });
    },
    async runProgram(program, commit, inspect) {
      return await db.transaction(async (tx) => {
        const lines = collectReport(await tx.exec(program));
        if (inspect) {
          await tx.exec("set local search_path = ''");
          lines.push(...(await tx.query<{ line: string }>(inspect)).rows.map((r) => `A1-INSPECT|${r.line}`));
        }
        if (!commit) await tx.rollback();
        return lines;
      });
    },
  };
}

async function oldLines(db: PGlite): Promise<string[]> {
  return (await pgliteDb(db).rows(`select line from (${fingerprintSql("old")}) f`)).map((r) => String(r["line"]));
}

const one = async <T = unknown>(db: PGlite, sql: string, p: unknown[] = []) => Object.values((await db.query<Record<string, unknown>>(sql, p)).rows[0] ?? {})[0] as T;
const n = async (db: PGlite, sql: string, p: unknown[] = []) => Number(await one(db, sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }

const SECRET_NAME = "Zelda Quintessence-Marker"; // a display name: must never appear in a plan or report

/** The old production: 0001..0035, migrations recorded as testing's script records them, accounts and course data. */
async function oldProduction(): Promise<{ db: PGlite; users: Record<string, string> }> {
  const db = await freshDatabase({ before: "0036" });
  await db.exec(`create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text)`);
  for (const m of migrations.filter((x) => x.file < "0036")) {
    await db.query(`insert into supabase_migrations.schema_migrations (version, name) values ($1, $2) on conflict do nothing`, [m.version, m.name]);
  }
  const users: Record<string, string> = {};
  for (const h of ["wangyu16", "alice", "bob", "carol", "odd-tokens", "odd-meta", "odd-string", "odd-identity", "no-profile"]) users[h] = await seedUser(db, h);
  // As the sign-in service writes them: empty token strings.
  await db.exec(`update auth.users set ${AUTH_TOKEN_COLUMNS.map((c) => `${c} = ''`).join(", ")}`);
  await db.query(`update public.profiles set display_name = $2, github_installation_id = 4242, ai_status = 'approved', ai_requested_at = now() - interval '9 days',
                  ai_decided_at = now() - interval '8 days', ai_decided_by = $3 where id = $1`, [users["alice"], SECRET_NAME, users["wangyu16"]]);
  await db.query(`update public.profiles set ai_status = 'requested', ai_requested_at = now() where id = $1`, [users["bob"]]);
  await db.query(`update auth.users set banned_until = now() + interval '30 days' where id = $1`, [users["carol"]]);
  // The odd rows 0097 and 0102 repair (accounts written by raw SQL, never by the sign-in service).
  await db.query(`update auth.users set ${AUTH_TOKEN_COLUMNS.map((c) => `${c} = null`).join(", ")}, created_at = null, updated_at = null where id = $1`, [users["odd-tokens"]]);
  await db.query(`update auth.users set raw_app_meta_data = null, raw_user_meta_data = null where id = $1`, [users["odd-meta"]]);
  await db.query(`update auth.users set raw_user_meta_data = to_jsonb('{"user_name":"odd-string","full_name":"Odd String"}'::text),
                  raw_app_meta_data = to_jsonb('{"provider":"github"}'::text) where id = $1`, [users["odd-string"]]);
  await db.query(`update auth.identities set created_at = null, updated_at = null, identity_data = to_jsonb('{"sub":"1"}'::text) where user_id = $1`, [users["odd-identity"]]);
  await db.query(`delete from public.profiles where id = $1`, [users["no-profile"]]);
  await db.query(`insert into public.admin_bootstrap_logins (login) values ('second-admin')`);
  await db.query(`delete from public.admin_bootstrap_logins where login = 'wangyu16'`); // removed on production: 0017's seed must not bring it back
  await db.query(`insert into public.admin_audit (actor_id, target_id, action, reason) values ($1, $2, 'disable_user', 'spam'), ($1, $3, 'approve_ai', null)`,
    [users["wangyu16"], users["carol"], users["alice"]]);
  // Course data, left behind by the reset.
  for (const [owner, id] of [["alice", "pkg-a1"], ["bob", "pkg-b1"]] as const) {
    await db.query(`insert into public.packages (id, owner_id, title, manifest) values ($1, $2, $3, '{}'::jsonb)`, [id, users[owner], `Course ${id}`]);
  }
  await db.query(`insert into public.research_events (type, user_id, package_id, occurred_at) values ('test', $1, 'pkg-a1', now())`, [users["alice"]]);
  await db.exec(`create schema a1_rehearsal; create table a1_rehearsal.marker (made_at timestamptz not null default now()); insert into a1_rehearsal.marker default values;`);
  return { db, users };
}

const kept = async (db: PGlite) => ({
  profiles: (await db.query<Record<string, unknown>>(`select ${KEPT.profiles.join(", ")} from public.profiles order by id`)).rows,
  bootstrap: (await db.query(`select login from public.admin_bootstrap_logins order by login`)).rows,
  audit: (await db.query(`select ${KEPT.admin_audit.join(", ")} from public.admin_audit order by id`)).rows,
  users: (await db.query(`select id, banned_until, email from auth.users order by id`)).rows,
  identities: (await db.query(`select id, user_id, provider, provider_id from auth.identities order by id`)).rows,
});

describe("[A1] the expected old schema", () => {
  it("matches what 0001..0035 build (regenerate with A1_WRITE_EXPECTED=1)", async () => {
    const db = await freshDatabase({ before: "0036" });
    try {
      const lines = (await oldLines(db)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      if (process.env["A1_WRITE_EXPECTED"] === "1") {
        const file = fileURLToPath(new URL("./a1-old-schema.ts", import.meta.url));
        writeFileSync(file, `/**
 * GENERATED by \`A1_WRITE_EXPECTED=1 pnpm --filter @alembic/backup exec vitest run src/a1-reset.sql.test.ts\`: the coarse
 * fingerprint (fingerprintSql("old")) of the schema migrations 0001..0035 build: the old production's expected shape.
 * The test fails when this no longer matches the migrations.
 */
export const EXPECTED_OLD_SCHEMA: readonly string[] = ${JSON.stringify(lines, null, 2)};
`);
      }
      expect(lines).toEqual([...EXPECTED_OLD_SCHEMA]);
      // The SQL hash and the TypeScript hash agree.
      const [{ h }] = (await pgliteDb(db).rows(`select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce((select pg_catalog.string_agg(line, E'\\n' order by line collate "C") from (${fingerprintSql("old")}) x), ''), 'UTF8')), 'hex') as h`)) as [{ h: string }];
      expect(h).toBe(EXPECTED_OLD_HASH);
      expect(hashLines(lines)).toBe(EXPECTED_OLD_HASH);
    } finally {
      await db.close();
    }
  }, 240_000);

  it("the kept columns are the same in the 0035 and the v3 schema", async () => {
    // Columns v3 migrations added to a kept table after the old schema: nullable, so the kept rows land with them empty
    // (0105: profile details). A new one needs review: a NOT NULL one without a default would refuse the restore.
    const ADDED: Partial<Record<string, readonly string[]>> = { profiles: ["title", "affiliation", "bio", "website"] };
    const all = await freshDatabase();
    try {
      for (const [t, cols] of Object.entries(KEPT)) {
        const have = (await all.query<{ c: string }>(`select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1`, [t])).rows.map((r) => r.c);
        expect(have.sort()).toEqual([...cols, ...(ADDED[t] ?? [])].sort());
      }
    } finally {
      await all.close();
    }
  }, 240_000);
});

describe("[A1] the reset", () => {
  let db: PGlite;
  let users: Record<string, string>;
  let before: Awaited<ReturnType<typeof kept>>;
  let report: string[];
  let planLines: string[];

  beforeAll(async () => {
    ({ db, users } = await oldProduction());
    before = await kept(db);
    const p = await plan(pgliteDb(db), { mode: "rehearsal", migrations });
    planLines = p.lines;
    report = (await reset(pgliteDb(db), { mode: "rehearsal", migrations, commit: true })).report;
  }, 600_000);
  afterAll(async () => { await db?.close(); });

  it("the dry run: every check ok, counts and names, never a value", () => {
    const text = planLines.join("\n");
    expect(text).toContain("=> the reset would run");
    expect(text).not.toContain("REFUSE]");
    expect(text).toContain("public.profiles: 8");
    expect(text).toContain("accounts without a profile (the reset makes one): 1");
    expect(text).toMatch(/null token columns: 1/);
    expect(text).toMatch(/metadata stored as a JSON string: 1/);
    expect(text).toMatch(/identity data as a JSON string: 1/);
    expect(text).toContain("public.packages: 2");
    expect(text).toContain("trigger on_auth_user_created on table auth.users");
    expect(text).not.toContain(SECRET_NAME);
    for (const id of Object.values(users)) expect(text).not.toContain(id);
    expect(report.join("\n")).not.toContain(SECRET_NAME);
  });

  it("the report: every migration applied, accounts verified", () => {
    expect(report.filter((l) => l.startsWith("applied ")).length).toBe(migrations.length);
    expect(report).toContain("profiles made for accounts without one: 1");
    expect(report.some((l) => l.startsWith("verified: 9 accounts, 9 identities, 9 profiles (8 kept), 2 audit rows"))).toBe(true);
  });

  it("the schema is exactly a fresh build of every migration", async () => {
    const fresh = await freshDatabase();
    try {
      const a = await fingerprint(pgliteDb(db));
      const b = await fingerprint(pgliteDb(fresh));
      expect(a.lines.filter((l) => !b.lines.includes(l))).toEqual([]);
      expect(b.lines.filter((l) => !a.lines.includes(l))).toEqual([]);
      expect(a.hash).toBe(b.hash);
      expect(report.some((l) => l === `schema fingerprint ${a.hash}`)).toBe(true);
    } finally {
      await fresh.close();
    }
  }, 240_000);

  it("accounts kept: profiles, admin rows, auth rows identical; the missing profile made", async () => {
    const after = await kept(db);
    expect(after.users).toEqual(before.users);
    expect(after.identities).toEqual(before.identities);
    expect(after.bootstrap).toEqual(before.bootstrap);
    expect(after.audit).toEqual(before.audit);
    expect(after.profiles.filter((p) => p["id"] !== users["no-profile"])).toEqual(before.profiles);
    const made = after.profiles.find((p) => p["id"] === users["no-profile"])!;
    expect(made).toMatchObject({ github_username: "no-profile", display_name: "no-profile", is_admin: false, ai_status: "none" });
    // The identity sequence continues after the kept audit rows.
    await db.query(`insert into public.admin_audit (action) values ('enable_user')`);
    expect(await n(db, `select max(id) from public.admin_audit`)).toBe(3);
  });

  it("the sign-in repairs ran (0097, 0102) and the meta is objects again", async () => {
    expect(await n(db, `select count(*) from auth.users where ${AUTH_TOKEN_COLUMNS.map((c) => `${c} is null`).join(" or ")} or created_at is null or updated_at is null`)).toBe(0);
    expect(await n(db, `select count(*) from auth.users where jsonb_typeof(raw_user_meta_data) <> 'object' or jsonb_typeof(raw_app_meta_data) <> 'object'`)).toBe(0);
    expect(await one(db, `select raw_user_meta_data ->> 'full_name' from auth.users where id = $1`, [users["odd-string"]])).toBe("Odd String");
    expect(await n(db, `select count(*) from auth.identities where created_at is null or jsonb_typeof(identity_data) <> 'object'`)).toBe(0);
  });

  it("courses and other data are gone; every migration recorded", async () => {
    expect(await n(db, `select count(*) from public.packages`)).toBe(0);
    expect(await n(db, `select count(*) from public.research_events`)).toBe(0);
    const versions = new Set(migrations.map((m) => m.version));
    expect(await n(db, `select count(*) from supabase_migrations.schema_migrations`)).toBe(versions.size);
    expect(await one(db, `select max(version) from supabase_migrations.schema_migrations`)).toBe(migrations[migrations.length - 1]!.version);
  });

  it("a new sign-up still gets its profile (the trigger was made again)", async () => {
    const id = await seedUser(db, "after-a1");
    expect(await n(db, `select count(*) from public.profiles where id = $1`, [id])).toBe(1);
    await db.query(`delete from auth.users where id = $1`, [id]);
  });

  it("the state check after a failure tells old from v3", async () => {
    expect(await stateOf(pgliteDb(db))).toBe("v3");
    const old = await freshDatabase({ before: "0036" });
    try { expect(await stateOf(pgliteDb(old))).toBe("old"); } finally { await old.close(); }
  }, 120_000);

  it("a second run is refused, and changes nothing", async () => {
    const fp = (await fingerprint(pgliteDb(db))).hash;
    const p = await plan(pgliteDb(db), { mode: "rehearsal", migrations });
    expect(p.ok).toBe(false);
    expect(p.checks.find((c) => c.name === "not v3 yet")).toMatchObject({ ok: false });
    expect(p.checks.find((c) => c.name === "not v3 yet")!.detail).toMatch(/A1 has already run here/);
    expect(await attempt(() => reset(pgliteDb(db), { mode: "rehearsal", migrations, commit: true }))).toMatch(/A1 refused: .*not v3 yet/);
    // Even the program alone (skipping the runner's checks) refuses inside its transaction.
    expect(await attempt(() => pgliteDb(db).runProgram(buildProgram({ mode: "rehearsal", migrations }), true))).toMatch(/A1 refused:[\s\S]*not v3 yet/);
    expect((await fingerprint(pgliteDb(db))).hash).toBe(fp);
  });
});

describe("[A1] refusals and atomicity", () => {
  let db: PGlite;
  beforeAll(async () => { ({ db } = await oldProduction()); }, 600_000);
  afterAll(async () => { await db?.close(); });

  const snapshot = async () => ({ fp: hashLines(await oldLines(db)), k: await kept(db), pk: await n(db, `select count(*) from public.packages`) });
  const refusal = async (o: Parameters<typeof reset>[1]) => attempt(() => reset(pgliteDb(db), o));
  const programRefusal = async (o: Parameters<typeof buildProgram>[0]) => attempt(() => pgliteDb(db).runProgram(buildProgram(o), true));

  it("production mode on a database that isn't Supabase's (or with the rehearsal marker) is refused", async () => {
    const s = await snapshot();
    expect(await refusal({ mode: "production", migrations, commit: true })).toMatch(/target: production mode; not a Supabase database; rehearsal marker present/);
    expect(await programRefusal({ mode: "production", migrations })).toMatch(/A1 refused:[\s\S]*target/);
    expect(await snapshot()).toEqual(s);
  });

  it("rehearsal mode without the marker, or with Supabase's roles, is refused", async () => {
    await db.exec(`alter table a1_rehearsal.marker rename to marker_off`);
    try {
      expect(await refusal({ mode: "rehearsal", migrations, commit: true })).toMatch(/target: rehearsal mode; not a Supabase database; rehearsal marker absent/);
      expect(await programRefusal({ mode: "rehearsal", migrations })).toMatch(/A1 refused:[\s\S]*target/);
    } finally {
      await db.exec(`alter table a1_rehearsal.marker_off rename to marker`);
    }
  });

  it("an old schema that differs is refused until its exact fingerprint is accepted", async () => {
    await db.exec(`alter table public.packages add column stray text`);
    try {
      const p = await plan(pgliteDb(db), { mode: "rehearsal", migrations });
      expect(p.ok).toBe(false);
      expect(p.lines.join("\n")).toContain("+ col packages.stray text");
      expect(await refusal({ mode: "rehearsal", migrations, commit: true })).toMatch(/old schema: fingerprint [0-9a-f]{64} differs/);
      expect(await refusal({ mode: "rehearsal", migrations, commit: true, acceptOldSchema: EXPECTED_OLD_HASH.replace(/^./, "0") })).toMatch(/old schema/);
      // Accepted, but rolled back (a trial): the program runs through and verifies; its fingerprint lines can be read before the rollback.
      const r = await reset(pgliteDb(db), { mode: "rehearsal", migrations, commit: false, acceptOldSchema: p.oldHash, inspectFingerprint: true });
      expect(r.report.some((l) => l.startsWith("verified:"))).toBe(true);
      expect(r.fingerprintLines.length).toBeGreaterThan(1000);
      expect(r.report).toContain(`schema fingerprint ${hashLines(r.fingerprintLines)}`);
      expect(await n(db, `select count(*) from public.packages`)).toBe(2); // the trial changed nothing
      expect(await one(db, `select to_regclass('public.course_members')`)).toBeNull();
    } finally {
      await db.exec(`alter table public.packages drop column stray`);
    }
  }, 120_000);

  it("v3 versions in the migration records are refused; records in another format are only listed", async () => {
    await db.exec(`insert into supabase_migrations.schema_migrations (version, name) values ('20250101120000', 'cli_style')`);
    try {
      const p = await plan(pgliteDb(db), { mode: "rehearsal", migrations });
      expect(p.checks.find((c) => c.name === "migration records")).toMatchObject({ ok: true });
      expect(p.lines.join("\n")).toMatch(/records in another format \(left as they are\): 1/);
      await db.exec(`insert into supabase_migrations.schema_migrations (version, name) values ('0036', 'v3_course_members')`);
      expect(await refusal({ mode: "rehearsal", migrations, commit: true })).toMatch(/migration records: .*v3 versions recorded: 1/);
    } finally {
      await db.exec(`delete from supabase_migrations.schema_migrations where version in ('0036', '20250101120000')`);
    }
  });

  it("an unknown object outside public that depends on public is refused (it would be lost)", async () => {
    await db.exec(`create schema reporting; create view reporting.people as select id from public.profiles;`);
    try {
      const p = await plan(pgliteDb(db), { mode: "rehearsal", migrations });
      expect(p.lines.join("\n")).toContain("NOT KNOWN: rule _RETURN on view reporting.people");
      expect(await refusal({ mode: "rehearsal", migrations, commit: true })).toMatch(/would be lost: rule _RETURN on view reporting\.people/);
    } finally {
      await db.exec(`drop schema reporting cascade`);
    }
  });

  it("a failure half-way (in a v3 migration, and in the verification) leaves the old database exactly as it was", async () => {
    const s = await snapshot();
    const broken = (file: string, sql: string) => (file.startsWith("0090_") ? `${sql}\nselect 1/0;` : sql);
    expect(await attempt(() => reset(pgliteDb(db), { mode: "rehearsal", migrations, commit: true, transform: broken }))).toMatch(/division by zero/);
    expect(await snapshot()).toEqual(s);
    // The verification compares with an expected fingerprint: a wrong one rolls everything back.
    expect(await attempt(() => reset(pgliteDb(db), { mode: "rehearsal", migrations, commit: true, expectSchema: "0".repeat(64) }))).toMatch(/schema fingerprint .* is not the expected/);
    expect(await snapshot()).toEqual(s);
    // A migration that changes the session (search_path) is caught.
    const sneaky = (file: string, sql: string) => (file.startsWith("0050_") ? `${sql}\nset search_path = extensions, public;` : sql);
    expect(await attempt(() => reset(pgliteDb(db), { mode: "rehearsal", migrations, commit: true, transform: sneaky }))).toMatch(/0050_.*changed the session/);
    expect(await snapshot()).toEqual(s);
  }, 300_000);
});

describe("[A1] the runner's guard (no database)", () => {
  const refs = { production: "jmvflrhboiflqaiolloh", testing: "whbhiqnzknxnaxlulqga" };
  const prodPooler = `postgresql://postgres.${refs.production}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres`;
  const prodDirect = `postgresql://postgres:pw@db.${refs.production}.supabase.co:5432/postgres`;
  const g = (url: string, mode: "production" | "rehearsal", write = true, confirm?: string) => { try { checkTargetUrl(url, mode, refs, { write, confirm }); return "ok"; } catch (e) { return (e as Error).message; } };

  it("production: the production ref in the pooler user or the direct host, and the confirmation", () => {
    expect(g(prodPooler, "production", true, refs.production)).toBe("ok");
    expect(g(prodDirect, "production", true, refs.production)).toBe("ok");
    expect(g(prodPooler, "production", true)).toMatch(/needs --confirm/);
    expect(g(prodPooler, "production", true, refs.testing)).toMatch(/needs --confirm/);
    expect(g(prodPooler, "production", false)).toBe("ok"); // the dry run needs no confirmation
    expect(g(prodPooler.replace(refs.production, refs.testing), "production", true, refs.production)).toMatch(/testing project/);
    expect(g(`postgresql://postgres.${refs.production}:${refs.testing}@x.pooler.supabase.com:5432/postgres`, "production", true, refs.production)).toMatch(/testing project/);
    expect(g(`postgresql://postgres:pw@somewhere.example:5432/${refs.production}`, "production", true, refs.production)).toMatch(/not the production project/);
    expect(g(`postgresql://postgres.${refs.production}:pw@db.aaaaaaaaaaaaaaaaaaaa.supabase.co:5432/postgres`, "production", true, refs.production)).toMatch(/not the production project/);
    expect(g("mysql://x", "production", false)).toMatch(/not a postgres address/);
  });

  it("rehearsal: only a local address that names neither project", () => {
    expect(g("postgresql://postgres@127.0.0.1:5432/postgres", "rehearsal")).toBe("ok");
    expect(g("postgresql://postgres@localhost:6000/copy", "rehearsal")).toBe("ok");
    expect(g("postgresql://postgres@[::1]:5432/postgres", "rehearsal")).toBe("ok");
    expect(g("postgresql:///postgres?host=/tmp/sock", "rehearsal")).toBe("ok");
    expect(g(prodPooler, "rehearsal")).toMatch(/names the production project/);
    expect(g(prodDirect, "rehearsal")).toMatch(/names the production project/);
    expect(g(`postgresql://postgres.${refs.testing}:pw@x.pooler.supabase.com:5432/postgres`, "rehearsal")).toMatch(/testing project/);
    expect(g("postgresql://postgres:pw@db.aaaaaaaaaaaaaaaaaaaa.supabase.co:5432/postgres", "rehearsal")).toMatch(/not a Supabase host/);
    expect(g("postgresql://postgres:pw@10.0.0.5:5432/postgres", "rehearsal")).toMatch(/needs a local address/);
  });

  it("the refs come from guard.sh; the address never from argv; values never printed", () => {
    expect(refsFromGuard(`PRODUCTION_REF="${refs.production}"\nTESTING_REF="${refs.testing}"\n`)).toEqual(refs);
    expect(() => refsFromGuard(`PRODUCTION_REF=""\nTESTING_REF="${refs.testing}"`)).toThrow(/refusing/);
    expect(() => refsFromGuard(`PRODUCTION_REF="${refs.testing}"\nTESTING_REF="${refs.testing}"`)).toThrow(/same/);
    expect(() => parseCli([prodPooler])).toThrow(/A1_DATABASE_URL, never on the command line/);
    expect(() => parseCli(["--dry-run", "--trial"])).toThrow(/choose one/);
    expect(() => parseCli(["--accept-old-schema", "abc"])).toThrow(/sha256/);
    expect(() => parseCli(["--confirm"])).toThrow(/needs a value/);
    expect(parseCli(["--rehearsal", "--dry-run"])).toMatchObject({ mode: "rehearsal", action: "dry-run" });
    expect(parseCli(["--confirm", refs.production])).toMatchObject({ mode: "production", action: "reset", confirm: refs.production });
    expect(describeTarget(prodPooler)).toBe(`postgres.${refs.production}@aws-0-us-east-1.pooler.supabase.com:5432/postgres`);
    expect(describeTarget(prodPooler)).not.toContain("pw");
  });

  it("the drill's --then takes only a1-reset, with the migrations folder", () => {
    expect(drillArgs(["--identity", "/k", "--then", "a1-reset"], { A1_MIGRATIONS_DIR: "/m" })).toMatchObject({ then: "a1-reset", migrationsDir: "/m" });
    expect(() => drillArgs(["--identity", "/k", "--then", "a1-reset"], {})).toThrow(/A1_MIGRATIONS_DIR/);
    expect(() => drillArgs(["--identity", "/k", "--then", "rm -rf"], { A1_MIGRATIONS_DIR: "/m" })).toThrow(/only a1-reset/);
    expect(drillArgs(["--identity", "/k"], { A1_MIGRATIONS_DIR: "/m" })).not.toHaveProperty("then");
  });

  it("the checks and the program refuse bad inputs before any SQL is made", () => {
    expect(() => checksSql({ mode: "staging" as "production" })).toThrow(/mode/);
    expect(() => buildProgram({ mode: "rehearsal", migrations, expectSchema: "x'; drop table y; --" })).toThrow(/sha256/);
    expect(() => buildProgram({ mode: "rehearsal", migrations: migrations.filter((m: Migration) => m.file < "0036") })).toThrow(/old set and the v3 set/);
  });
});
