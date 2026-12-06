/**
 * The backup + restore pipeline end to end on throwaway local services (run-local.sh starts them): a Postgres with the
 * Supabase stub and every Alembic migration (0101 included) and some rows; a MinIO standing in for R2; a throwaway age
 * key. Then: old backups seeded in the bucket → runBackup() (real pg_dump, age, upload, retention, backup_record) →
 * checks (objects, retention, the row in backup_runs, monitor_signals' age) → the age CLI decrypts it too (the format is
 * standard) → drill() restores it into another throwaway cluster and must pass with the same row counts.
 * Nothing real is touched: every address is 127.0.0.1 or a unix socket in a temp folder.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postgres from "postgres";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { signHeaders, EMPTY_SHA256 } from "../../web/src/lib/sigv4";
import { runBackup } from "../src/backup";
import { drill } from "../src/restore-drill";
import { dbKey, journalKey, selectRetention, stampOf } from "../src/retention";
import { S3Client } from "../src/s3";

const REF = "abcdefghijklmnopqrst"; // the production ref: in the backup's user, postgres.<ref>, as on Supabase's pooler
const USER = `postgres.${REF}`;
const WORK = process.env["E2E_WORK"]!;
const PGPORT = process.env["E2E_PGPORT"]!;
const S3 = { endpoint: process.env["E2E_S3"]!, bucket: "alembic-backups", accessKeyId: "e2e-access", secretAccessKey: "e2e-secret-key", region: "auto" };
const REPO = process.env["E2E_REPO"]!; // the bundle runs from a temp folder
const MIGRATIONS = resolve(REPO, "supabase/migrations");
const pgweb = readFileSync(resolve(REPO, "apps/web/src/lib/discovery-pglite.ts"), "utf8");

function check(cond: unknown, what: string): void {
  if (!cond) throw new Error(`CHECK FAILED: ${what}`);
  console.log(`  ok  ${what}`);
}

async function main() {
  // 1. The "production" database: the platform stub (as the PGlite harness lays it down), then every migration.
  const admin = postgres(`postgresql://postgres@127.0.0.1:${PGPORT}/postgres`, { onnotice: () => {} });
  await admin.unsafe(`create database ${REF}`);
  await admin.unsafe(`create role "${USER}" login superuser`); // the guard reads the ref from the user (L7), as on the pooler
  await admin.end();
  const db = postgres(`postgresql://postgres@127.0.0.1:${PGPORT}/${REF}`, { onnotice: () => {}, max: 1 });
  const stub = /const SUPABASE_STUB = `([\s\S]*?)`;/.exec(pgweb)![1]!.replaceAll("${OWNER_ROLE}", "supa_postgres");
  await db.unsafe(stub); // a fresh cluster: the roles don't exist yet
  await db.unsafe(`alter database ${REF} owner to supa_postgres`); // Supabase's postgres owns its database
  await db.unsafe(`create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, name text)`);
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    await db.begin(async (tx) => {
      await tx.unsafe(`set local role supa_postgres`);
      await tx.unsafe(readFileSync(join(MIGRATIONS, f), "utf8"));
      await tx.unsafe(`reset role`);
      const [version, ...rest] = f.replace(/\.sql$/, "").split("_");
      await tx`insert into supabase_migrations.schema_migrations (version, name) values (${version!}, ${rest.join("_")}) on conflict do nothing`; // two files share some numbers, as on testing
    });
  }
  console.log(`  ok  ${files.length} migrations applied (last ${files[files.length - 1]})`);
  for (let i = 1; i <= 5; i++) {
    await db`insert into auth.users (id, email) values (gen_random_uuid(), ${`e2e${i}@example.test`})`;
  }
  const users = Number((await db`select count(*)::int as n from auth.users`)[0]!.n);
  const profiles = Number((await db`select count(*)::int as n from public.profiles`)[0]!.n);
  console.log(`  ok  seeded ${users} users, ${profiles} profiles`);

  // 2. The bucket, with 40 old nightly backups and a permanent record that retention must leave alone.
  const host = new URL(S3.endpoint).host;
  const h = signHeaders({ ...S3, service: "s3" }, { method: "PUT", host, path: `/${S3.bucket}`, payloadHash: EMPTY_SHA256 });
  delete (h as Record<string, string>)["host"];
  const mk = await fetch(`${S3.endpoint}/${S3.bucket}`, { method: "PUT", headers: h });
  check(mk.ok, `bucket created (${mk.status})`);
  const store = new S3Client(S3);
  const filler = join(WORK, "filler");
  writeFileSync(filler, "old");
  const now = new Date();
  const seeded: string[] = [];
  for (let i = 1; i <= 40; i++) {
    const s = stampOf(new Date(now.getTime() - i * 86_400_000));
    await store.putFile(dbKey(s), filler);
    await store.putFile(journalKey(s), filler);
    seeded.push(dbKey(s), journalKey(s));
  }
  await store.putFile("keep/old-production-final.dump.age", filler);

  // 3. The nightly backup, for real: pg_dump, age, upload, retention, record.
  const id = await generateIdentity();
  const recipient = await identityToRecipient(id);
  writeFileSync(join(WORK, "backup.agekey"), `# throwaway e2e key\n# public key: ${recipient}\n${id}\n`, { mode: 0o600 });
  writeFileSync(join(WORK, "journal.jsonl"), `{"job":"j1","usd":0.01}\n{"job":"j2","usd":0.02}\n`);
  const env = {
    BACKUP_DATABASE_URL: `postgresql://${encodeURIComponent(USER)}@127.0.0.1:${PGPORT}/${REF}`,
    BACKUP_EXPECTED_REF: REF, BACKUP_REFUSED_REFS: "whbhiqnzknxnaxlulqga", BACKUP_AGE_RECIPIENT: recipient,
    BACKUP_S3_ENDPOINT: S3.endpoint, BACKUP_S3_BUCKET: S3.bucket, BACKUP_S3_ACCESS_KEY_ID: S3.accessKeyId, BACKUP_S3_SECRET_ACCESS_KEY: S3.secretAccessKey,
    BACKUP_JOURNAL: join(WORK, "journal.jsonl"), BACKUP_WORKDIR: WORK, PATH: process.env["PATH"],
  };
  // The guard first: the testing ref as the target is refused before anything runs.
  let refused = "";
  await runBackup({ ...env, BACKUP_EXPECTED_REF: "whbhiqnzknxnaxlulqga" }).catch((e: Error) => { refused = e.message; });
  check(/refused project/.test(refused), "the backup refuses the testing project");
  // A failing store (wrong secret): the failure is recorded, with the error, and nothing is left behind.
  let failed = "";
  await runBackup({ ...env, BACKUP_S3_SECRET_ACCESS_KEY: "wrong" }, new Date(now.getTime() - 3_600_000)).catch((e: Error) => { failed = e.message; });
  check(/backup store refused storing db\//.test(failed), `a wrong store secret fails the run (${failed.slice(0, 60)}…)`);
  const sigFail = (await db`select public.monitor_signals() as s`)[0]!.s as Record<string, unknown>;
  check(sigFail["backup_age_s"] === null && /refused storing/.test(String(sigFail["backup_last_error"])), "monitor_signals shows the failed try's error, no good backup yet");
  const r = await runBackup(env, now, (m) => console.log(`      [backup] ${m}`));
  check(r.key === dbKey(stampOf(now)) && r.bytes > 1000, `backup stored as ${r.key} (${r.bytes} bytes)`);
  check(r.journal, "the gateway journal stored beside it");
  check(r.warnings.length === 0 && r.recorded, "no warnings; recorded");
  const stored = await store.head(r.key);
  check(stored !== null && stored.sha256.length === 64 && stored.etag.length === 32, "the stored object carries its SHA-256 and an MD5 ETag (checked by the run)");

  const keys = [...await store.list("db/"), ...await store.list("journal/"), ...await store.list("keep/")];
  const dbs = keys.filter((k) => k.startsWith("db/"));
  const expected = selectRetention([...seeded, dbKey(r.stamp), journalKey(r.stamp)]);
  check(expected.keep.length >= 30 && dbs.length === expected.keep.length, `retention kept ${dbs.length} of 41 dumps (30 daily + the oldest of a month outside them)`);
  check(JSON.stringify([...r.deleted].sort()) === JSON.stringify(expected.remove) && r.deleted.length >= 18, `deleted the ${r.deleted.length} expected old objects from the store`);
  check(keys.includes("keep/old-production-final.dump.age"), "the permanent record is untouched");

  const runs = await db`select ok, object_key, bytes from public.backup_runs order by id`;
  // The refused try wrote nothing anywhere (its target is not trusted, so not even its failure is recorded).
  check(runs.length === 2 && runs[0]!.ok === false && runs[1]!.ok === true && runs[1]!.object_key === r.key && Number(runs[1]!.bytes) === r.bytes,
    "backup_runs: the failed try and the good run recorded; the refused one left no trace");
  const sig = (await db`select public.monitor_signals() as s`)[0]!.s as Record<string, unknown>;
  check(Number(sig["backup_age_s"]) < 120 && sig["backup_last_error"] === null, `monitor_signals: backup_age_s=${sig["backup_age_s"]}, no error after the good run`);

  // 4. The age CLI reads our files (standard format), with the private key only.
  const enc = join(WORK, "dl.dump.age");
  await store.getToFile(r.key, enc);
  const head = execFileSync("age", ["-d", "-i", join(WORK, "backup.agekey"), enc]).subarray(0, 5).toString();
  check(head === "PGDMP", "age -d decrypts the backup to a pg_dump custom archive");
  const jenc = join(WORK, "dl.journal.age");
  await store.getToFile(journalKey(r.stamp), jenc);
  check(execFileSync("age", ["-d", "-i", join(WORK, "backup.agekey"), jenc]).toString().includes('"job":"j2"'), "the journal decrypts whole");

  // 4b. A kept copy (--keep), and a database before migration 0101 (no backup_record): stored, not recorded, no failure.
  const kept = await runBackup({ ...env, BACKUP_DATABASE_URL: `postgresql://${encodeURIComponent(USER)}@127.0.0.1:${PGPORT}/postgres` }, now, (m) => console.log(`      [keep] ${m}`), {}, { keep: "e2e-pre-v3-final" });
  check(kept.key === "keep/e2e-pre-v3-final.dump.age" && !kept.recorded && (await store.head(kept.key)) !== null, "a pre-0101 database: the kept copy is stored, the run is just not recorded");
  let again = "";
  await runBackup({ ...env, BACKUP_DATABASE_URL: `postgresql://${encodeURIComponent(USER)}@127.0.0.1:${PGPORT}/postgres` }, now, () => undefined, {}, { keep: "e2e-pre-v3-final" }).catch((e: Error) => { again = e.message; });
  check(/already exists/.test(again), "a kept copy is never overwritten");
  check((await db`select count(*)::int as n from public.backup_runs`)[0]!.n === 2, "the kept copies left backup_runs alone (another database)");

  // 5. The restore drill, into another throwaway cluster through the docker stand-in.
  await db`insert into auth.users (id, email) values (gen_random_uuid(), 'after-backup@example.test')`; // must NOT be in the restore
  process.env["BACKUP_S3_ENDPOINT"] = S3.endpoint; process.env["BACKUP_S3_BUCKET"] = S3.bucket;
  process.env["BACKUP_S3_ACCESS_KEY_ID"] = S3.accessKeyId; process.env["BACKUP_S3_SECRET_ACCESS_KEY"] = S3.secretAccessKey;
  const lines: string[] = [];
  const pass = await drill({ identity: join(WORK, "backup.agekey"), maxAgeHours: 26, image: "postgres:17-alpine" }, (m) => { lines.push(m); console.log(`      [drill] ${m}`); });
  check(pass, "the restore drill passed");
  const usersLine = lines.find((l) => l.trim().startsWith("auth.users"))!;
  check(usersLine.trim().endsWith(String(users)), `restored auth.users = ${users} (the row added after the backup is not there)`);
  check(lines.some((l) => /newest migration\s+0101 v3_backup_runs/.test(l)), "restored newest migration is 0101");
  check(lines.some((l) => /public\.profiles\s+5$/.test(l)), "restored profiles = 5");
  await db.end();
  console.log("\nE2E PASSED");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
