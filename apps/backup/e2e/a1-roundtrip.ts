/**
 * The A1 reset end to end on Postgres 17 (a1-local.sh starts a throwaway cluster), both ways it will run:
 *   1. the rehearsal: the old production (Supabase stub + 0001..0035 applied as the non-superuser owner, accounts with
 *      the odd auth rows, course data) dumped, encrypted, and put through the real restore drill with --then a1-reset
 *      (psql in the throwaway "container", through the docker stand-in);
 *   2. the switch: ops/production/a1-reset.ts itself (postgres.js, as the non-superuser owner) on the same old database:
 *      --dry-run, --trial, the reset, and a second run refused;
 * then the result is compared with a fresh build of every migration (the full fingerprint) and the kept rows with what
 * they were. Nothing real is touched: every address is 127.0.0.1 or a unix socket in a temp folder.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postgres from "postgres";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { AUTH_TOKEN_COLUMNS, EXPECTED_OLD_HASH, fingerprint, KEPT, plan, postgresJsDb, readMigrations } from "../src/a1-reset";
import { encryptFile } from "../src/crypt";
import { drill } from "../src/restore-drill";
import { stampOf } from "../src/retention";

const WORK = process.env["E2E_WORK"]!;
const PGPORT = process.env["E2E_PGPORT"]!;
const REPO = resolve(process.env["E2E_REPO"]!);
const MIGRATIONS = resolve(REPO, "supabase/migrations");
const pgweb = readFileSync(resolve(REPO, "apps/web/src/lib/discovery-pglite.ts"), "utf8");
const STUB = /const SUPABASE_STUB = `([\s\S]*?)`;/.exec(pgweb)![1]!.replaceAll("${OWNER_ROLE}", "supa_postgres");
const migrations = readMigrations(MIGRATIONS);

function check(cond: unknown, what: string): void {
  if (!cond) throw new Error(`CHECK FAILED: ${what}`);
  console.log(`  ok  ${what}`);
}
const url = (db: string, user = "postgres") => `postgresql://${user}@127.0.0.1:${PGPORT}/${db}`;

/** A database with the platform stub and the given migrations, applied as the non-superuser owner (as on Supabase). */
async function build(name: string, files: typeof migrations, firstInCluster: boolean): Promise<void> {
  const admin = postgres(url("postgres"), { onnotice: () => {}, max: 1 });
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  const db = postgres(url(name), { onnotice: () => {}, max: 1 });
  await db.unsafe(firstInCluster ? STUB : STUB.split("\n").filter((l) => !/^create role /.test(l)).join("\n"));
  await db.unsafe(`alter database ${name} owner to supa_postgres`);
  await db.unsafe(`create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text)`);
  // On Supabase the postgres role reads and writes the migration records (testing's own script inserts them as postgres).
  await db.unsafe(`grant usage, create on schema supabase_migrations to supa_postgres; grant all on supabase_migrations.schema_migrations to supa_postgres`);
  for (const m of files) {
    await db.begin(async (tx) => {
      await tx.unsafe(`set local role supa_postgres`);
      await tx.unsafe(m.sql);
      await tx.unsafe(`reset role`);
      await tx`insert into supabase_migrations.schema_migrations (version, name) values (${m.version}, ${m.name}) on conflict do nothing`;
    });
  }
  await db.end();
}

async function seed(name: string): Promise<void> {
  const db = postgres(url(name), { onnotice: () => {}, max: 1 });
  const ids: Record<string, string> = {};
  for (const h of ["wangyu16", "alice", "bob", "odd-tokens", "odd-meta", "odd-string", "odd-identity", "no-profile"]) {
    const [{ id }] = (await db`insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), ${`${h}@example.test`}, ${db.json({ user_name: h })}) returning id::text`) as unknown as [{ id: string }];
    ids[h] = id as string;
    await db`insert into auth.identities (user_id, provider, provider_id, identity_data) values (${id}, 'github', ${String(1000 + Object.keys(ids).length)}, ${db.json({ user_name: h })})`;
  }
  await db.unsafe(`update auth.users set ${AUTH_TOKEN_COLUMNS.map((c) => `${c} = ''`).join(", ")}`);
  await db.unsafe(`update auth.users set ${AUTH_TOKEN_COLUMNS.map((c) => `${c} = null`).join(", ")}, created_at = null where id = '${ids["odd-tokens"]}'`);
  await db.unsafe(`update auth.users set raw_app_meta_data = null, raw_user_meta_data = null where id = '${ids["odd-meta"]}'`);
  await db.unsafe(`update auth.users set raw_user_meta_data = to_jsonb('{"user_name":"odd-string"}'::text) where id = '${ids["odd-string"]}'`);
  await db.unsafe(`update auth.identities set created_at = null, identity_data = to_jsonb('{"sub":"9"}'::text) where user_id = '${ids["odd-identity"]}'`);
  await db.unsafe(`delete from public.profiles where id = '${ids["no-profile"]}'`);
  await db.unsafe(`update public.profiles set github_installation_id = 77, ai_status = 'approved', ai_decided_by = '${ids["wangyu16"]}' where id = '${ids["alice"]}'`);
  await db.unsafe(`insert into public.admin_audit (actor_id, target_id, action, reason) values ('${ids["wangyu16"]}', '${ids["bob"]}', 'disable_user', 'x')`);
  await db.unsafe(`insert into public.packages (id, owner_id, title, manifest) values ('pkg-e2e', '${ids["alice"]}', 'A course', '{}')`);
  await db.end();
}

async function keptRows(name: string) {
  const db = postgres(url(name), { onnotice: () => {}, max: 1 });
  try {
    return JSON.stringify({
      p: await db.unsafe(`select ${KEPT.profiles.join(", ")} from public.profiles where id in (select id from auth.users where email <> 'no-profile@example.test') order by id`),
      a: await db.unsafe(`select ${KEPT.admin_audit.join(", ")} from public.admin_audit order by id`),
      b: await db.unsafe(`select login from public.admin_bootstrap_logins order by login`),
      u: await db.unsafe(`select id, email, banned_until from auth.users order by id`),
    });
  } finally {
    await db.end();
  }
}

function cli(args: string[], db: string): { code: number; out: string } {
  const r = spawnSync(join(REPO, "node_modules/.bin/tsx"), [join(REPO, "ops/production/a1-reset.ts"), ...args], {
    env: { ...process.env, A1_DATABASE_URL: url(db, "supa_postgres") }, encoding: "utf8",
  });
  const out = `${r.stdout}${r.stderr}`;
  for (const l of out.trim().split("\n")) console.log(`      [a1] ${l}`);
  return { code: r.status ?? 1, out };
}

async function main() {
  console.log("A1 on Postgres 17");
  await build("oldprod", migrations.filter((m) => m.file < "0036"), true);
  await seed("oldprod");
  await build("fresh", migrations, false);
  console.log(`  ok  old production (0001..0035, seeded) and a fresh build (${migrations.length} migrations)`);
  const before = await keptRows("oldprod");

  {
    const c = postgres(url("oldprod", "supa_postgres"), { onnotice: () => {}, max: 1 });
    const p = await plan(postgresJsDb(c), { mode: "rehearsal", migrations });
    await c.end();
    check(p.oldHash === EXPECTED_OLD_HASH, "on Postgres 17 the old schema's fingerprint equals the one PGlite generated");
  }

  // 1. The rehearsal through the real restore drill.
  const dump = join(WORK, "old.dump");
  const r = spawnSync("pg_dump", ["--format=custom", `--file=${dump}`, url("oldprod")], { encoding: "utf8" });
  check(r.status === 0, `pg_dump of the old production (${r.stderr.trim() || "no errors"})`);
  const identity = await generateIdentity();
  writeFileSync(join(WORK, "a1.agekey"), `${identity}\n`, { mode: 0o600 });
  const enc = join(WORK, `${stampOf(new Date())}.dump.age`);
  await encryptFile(dump, enc, await identityToRecipient(identity));
  const lines: string[] = [];
  const pass = await drill({ identity: join(WORK, "a1.agekey"), file: enc, maxAgeHours: 26, image: "postgres:17-alpine", then: "a1-reset", migrationsDir: MIGRATIONS },
    (m) => { lines.push(m); console.log(`      [drill] ${m}`); });
  check(pass, "the restore drill with --then a1-reset passed");
  check(lines.some((l) => /A1 rehearsal: PASSED/.test(l)), "the A1 rehearsal passed on the restored copy");
  check(lines.some((l) => /verified: 8 accounts, 8 identities, 8 profiles \(7 kept\)/.test(l)), "its verification: 8 accounts, 7 profiles kept, 1 made");
  check(lines.some((l) => /a second run: refused/.test(l)), "a second run on the copy was refused");
  check(!lines.some((l) => /@example\.test/.test(l)), "no value (e-mail) in the drill's output");

  // 2. The switch's runner, on the old database itself, as the non-superuser owner (as on Supabase).
  let x = cli(["--rehearsal", "--dry-run"], "oldprod");
  check(x.code === 2 && /target: rehearsal mode; not a Supabase database; rehearsal marker absent/.test(x.out), "the runner refuses a copy that isn't marked");
  const admin = postgres(url("oldprod"), { onnotice: () => {}, max: 1 });
  await admin.unsafe(`create schema a1_rehearsal authorization supa_postgres; create table a1_rehearsal.marker (made_at timestamptz default now()); grant select on a1_rehearsal.marker to supa_postgres`);
  await admin.end();
  x = cli(["--rehearsal", "--dry-run"], "oldprod");
  check(x.code === 0 && /=> the reset would run/.test(x.out), "--dry-run: every check ok");
  x = cli(["--rehearsal", "--trial"], "oldprod");
  check(x.code === 0 && /TRIAL PASSED/.test(x.out), "--trial: ran, verified, rolled back");
  check(await keptRows("oldprod") === before, "the trial changed nothing");
  x = cli(["--rehearsal"], "oldprod");
  check(x.code === 0 && /A1 DONE/.test(x.out) && /\[REFUSE\] not v3 yet/.test(x.out), "the reset committed, and a second run is refused");
  x = cli(["--rehearsal"], "oldprod");
  check(x.code === 1 && /A1 refused: not v3 yet/.test(x.out), "running it again: refused before the program is sent");
  check(!/@example\.test/.test(x.out), "no value in the runner's output");

  // 3. The result.
  const o = postgres(url("oldprod", "supa_postgres"), { onnotice: () => {}, max: 1 });
  const f = postgres(url("fresh", "supa_postgres"), { onnotice: () => {}, max: 1 });
  const [a, b] = [await fingerprint(postgresJsDb(o)), await fingerprint(postgresJsDb(f))];
  const onlyA = a.lines.filter((l) => !b.lines.includes(l)), onlyB = b.lines.filter((l) => !a.lines.includes(l));
  for (const l of [...onlyA.map((l) => `+ ${l}`), ...onlyB.map((l) => `- ${l}`)].slice(0, 20)) console.log(`      ${l}`);
  check(a.hash === b.hash, `the reset schema equals a fresh build of every migration (full fingerprint ${a.hash.slice(0, 16)}…, ${a.lines.length} lines)`);
  check(await keptRows("oldprod") === before, "accounts, profiles, admin rows kept exactly");
  const [{ n }] = (await o`select count(*)::int as n from public.packages`) as unknown as [{ n: number }];
  check(n === 0, "course data left behind");
  await o.end();
  await f.end();
  console.log("A1 e2e PASSED");
}

main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
