/** The backup job's own guard, its redaction, the age round trip, and the restore drill's verdict. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { checkDatabaseTarget, copyStorage, parseCli, pgConnection, redact, refOfDatabaseUrl, runBackup, type Recorder } from "./backup";
import { checkRecipient, decryptFile, encryptFile, identityFromFile } from "./crypt";
import { parseArgs, restoreArchiveAccepted, strictTableErrors, verdict } from "./restore-drill";
import { S3Client, s3FromEnv, type BackupStore, type HeadResult, type PutResult } from "./s3";

const REF = "abcdefghijklmnopqrst";
const TESTING = "whbhiqnzknxnaxlulqga";
const url = (ref: string) => `postgresql://postgres.${ref}:pw@aws-0.pooler.supabase.com:5432/postgres`;

describe("[S6] the backup job's guard (inside the container)", () => {
  const ok = { BACKUP_DATABASE_URL: url(REF), BACKUP_EXPECTED_REF: REF, BACKUP_REFUSED_REFS: TESTING, BACKUP_AGE_RECIPIENT: "age1x" };
  it("accepts the production address", () => {
    expect(checkDatabaseTarget(ok).expectedRef).toBe(REF);
  });
  it("refuses the testing project, another project, a missing or odd expected ref, and a non-postgres address", () => {
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: url(TESTING) })).toThrow(/refused project|not the expected/);
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_EXPECTED_REF: TESTING, BACKUP_DATABASE_URL: url(TESTING) })).toThrow(/refused project/);
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: url("zyxwvutsrqponmlkjihg") })).toThrow(/not the expected project/);
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_EXPECTED_REF: "" })).toThrow(/not a project ref/);
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_EXPECTED_REF: "ABC" })).toThrow(/not a project ref/);
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: "" })).toThrow(/not a postgres address/);
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: `https://${REF}.supabase.co` })).toThrow(/not a postgres address/);
    // The testing ref hidden in the password or a parameter is refused too.
    expect(() => checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: `${url(REF)}?application_name=${TESTING}` })).toThrow(/refused project/);
  });
  it("L7: the expected ref counts only in the address's user (<role>.<ref>) or host (db.<ref>.supabase.co)", () => {
    expect(refOfDatabaseUrl(url(REF))).toBe(REF);
    expect(refOfDatabaseUrl(`postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres`)).toBe(REF);
    expect(refOfDatabaseUrl(`postgresql://postgres.${REF}:pw@db.zyxwvutsrqponmlkjihg.supabase.co:5432/postgres`)).toBeNull();
    expect(checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: `postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres` }).expectedRef).toBe(REF);
    for (const elsewhere of [
      `postgresql://postgres.zyxwvutsrqponmlkjihg:${REF}@pooler:5432/postgres`, // the password
      `postgresql://postgres:pw@pooler.example:5432/${REF}`,                     // the database name
      `postgresql://postgres:pw@pooler.example:5432/postgres?application_name=${REF}`,
      `postgresql://postgres:pw@${REF}.evil.example:5432/postgres`,
    ]) expect(() => checkDatabaseTarget({ ...ok, BACKUP_DATABASE_URL: elsewhere }), elsewhere).toThrow(/not the expected project/);
  });
  it("--keep <name>: a safe name only", () => {
    expect(parseCli([])).toEqual({});
    expect(parseCli(["--keep", "old-production-final-2026-12-01"])).toEqual({ keep: "old-production-final-2026-12-01" });
    expect(() => parseCli(["--keep"])).toThrow(/--keep needs a name/);
    expect(() => parseCli(["--keep", "../db/x"])).toThrow(/--keep needs a name/);
    expect(() => parseCli(["--keep", "a..b"])).toThrow(/--keep needs a name/);
  });
  it("redacts passwords from messages", () => {
    expect(redact(`pg_dump: error: connection to postgresql://postgres.${REF}:hunter2@host:5432/postgres failed`)).toBe(`pg_dump: error: connection to postgresql://postgres.${REF}:***@host:5432/postgres failed`);
  });
});

describe("[S6] the backup store's settings", () => {
  it("R2 from the account id; everything required; no path in the endpoint", () => {
    const base = { BACKUP_S3_BUCKET: "b", BACKUP_S3_ACCESS_KEY_ID: "k", BACKUP_S3_SECRET_ACCESS_KEY: "s" };
    expect(s3FromEnv({ ...base, BACKUP_R2_ACCOUNT_ID: "acc" }).endpoint).toBe("https://acc.r2.cloudflarestorage.com");
    expect(s3FromEnv({ ...base, BACKUP_S3_ENDPOINT: "http://127.0.0.1:9000" }).endpoint).toBe("http://127.0.0.1:9000");
    expect(() => s3FromEnv({ BACKUP_R2_ACCOUNT_ID: "acc" })).toThrow(/BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY missing/);
    expect(() => s3FromEnv({ ...base, BACKUP_S3_ENDPOINT: "https://x/y" })).toThrow(/no path/);
  });
});

describe("[S6] age", () => {
  it("encrypts to the public key and decrypts with the private key only; refuses a private key as the recipient", async () => {
    const id = await generateIdentity();
    const pub = await identityToRecipient(id);
    expect(checkRecipient(pub)).toBe(pub);
    expect(() => checkRecipient(id)).toThrow(/public key/);
    expect(() => checkRecipient("")).toThrow(/public key/);
    const dir = mkdtempSync(join(tmpdir(), "alembic-age-"));
    try {
      const plain = Buffer.concat([Buffer.from("PGDMP"), Buffer.alloc(300_000, 7)]); // spans several age chunks (64 KiB)
      writeFileSync(join(dir, "in"), plain);
      await encryptFile(join(dir, "in"), join(dir, "enc"), pub);
      const enc = readFileSync(join(dir, "enc"));
      expect(enc.subarray(0, 21).toString()).toBe("age-encryption.org/v1");
      expect(enc.includes(Buffer.from("PGDMP"))).toBe(false);
      writeFileSync(join(dir, "key.txt"), `# created: now\n# public key: ${pub}\n${id}\n`);
      await decryptFile(join(dir, "enc"), join(dir, "out"), identityFromFile(join(dir, "key.txt")));
      expect(readFileSync(join(dir, "out")).equals(plain)).toBe(true);
      const other = await generateIdentity();
      await expect(decryptFile(join(dir, "enc"), join(dir, "out2"), other)).rejects.toThrow();
      writeFileSync(join(dir, "nokey.txt"), "# nothing\n");
      expect(() => identityFromFile(join(dir, "nokey.txt"))).toThrow(/no age secret key/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** An honest in-memory store; `tamper` makes HEAD lie, `failDelete` refuses deletes. */
function memStore(opts: { tamper?: Partial<HeadResult>; failDelete?: boolean; failList?: boolean } = {}) {
  const objects = new Map<string, Buffer>();
  const calls: string[] = [];
  const store: BackupStore = {
    async list(prefix) { calls.push(`list ${prefix}`); if (opts.failList) throw new Error("list refused"); return [...objects.keys()].filter((k) => k.startsWith(prefix)); },
    async putFile(key, file): Promise<PutResult> {
      calls.push(`put ${key}`);
      const b = readFileSync(file);
      objects.set(key, b);
      return { bytes: b.length, md5: createHash("md5").update(b).digest("hex"), sha256: createHash("sha256").update(b).digest("hex") };
    },
    async head(key) {
      const b = objects.get(key);
      if (!b) return null;
      return { bytes: b.length, etag: createHash("md5").update(b).digest("hex"), sha256: createHash("sha256").update(b).digest("hex"), ...opts.tamper };
    },
    async delete(key) { calls.push(`delete ${key}`); if (opts.failDelete) throw new Error("bucket lock: object is locked"); objects.delete(key); },
  };
  return { store, objects, calls };
}

describe("[S6] the nightly run (runBackup with a stand-in pg_dump, store and recorder)", () => {
  let dir: string, recipient: string, env: NodeJS.ProcessEnv;
  const NOW = new Date("2026-11-21T03:17:00Z");
  beforeAll(async () => {
    recipient = await identityToRecipient(await generateIdentity());
    dir = mkdtempSync(join(tmpdir(), "alembic-run-"));
    writeFileSync(join(dir, "pg_dump"), `#!/bin/sh\nprintf '%s\\n' "$*" > '${dir}/pg_dump.args'; printf '%s' "\${PGPASSWORD:-}" > '${dir}/pg_dump.pw'\nfor a in "$@"; do case "$a" in --file=*) printf 'PGDMP-fake-dump' > "\${a#--file=}" ;; esac; done\n`);
    chmodSync(join(dir, "pg_dump"), 0o755);
    env = {
      BACKUP_DATABASE_URL: url(REF), BACKUP_EXPECTED_REF: REF, BACKUP_REFUSED_REFS: TESTING, BACKUP_AGE_RECIPIENT: recipient,
      BACKUP_PG_DUMP: join(dir, "pg_dump"), BACKUP_PG_RESTORE: "true", BACKUP_JOURNAL: join(dir, "journal.jsonl"),
    };
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
  const fresh = () => {
    const work = mkdtempSync(join(dir, "work-"));
    const records: Array<Parameters<Recorder>> = [];
    const record: Recorder = async (...a) => { records.push(a); };
    return { work, records, record, e: { ...env, BACKUP_WORKDIR: work } };
  };
  const quiet = () => undefined;

  it("a good run: dump stored with checksums checked, journal beside it, recorded without warnings", async () => {
    const { records, record, e } = fresh();
    writeFileSync(join(dir, "journal.jsonl"), '{"op":"add"}\n', { mode: 0o600 });
    const m = memStore();
    const r = await runBackup(e, NOW, quiet, { store: m.store, record });
    expect(r).toMatchObject({ key: "db/20261121T031700Z.dump.age", journal: true, warnings: [], recorded: true });
    expect(m.objects.has("journal/20261121T031700Z.jsonl.age")).toBe(true);
    expect(records).toEqual([[true, r.key, r.bytes, null]]);
  });

  it("the database password is never on pg_dump's command line (readable by every user of a shared machine): it goes in PGPASSWORD", async () => {
    const { record, e } = fresh();
    await runBackup(e, NOW, quiet, { store: memStore().store, record });
    const args = readFileSync(join(dir, "pg_dump.args"), "utf8");
    expect(args).toContain(`--dbname=postgresql://postgres.${REF}@aws-0.pooler.supabase.com:5432/postgres`);
    expect(args).not.toMatch(/:pw@/);
    expect(readFileSync(join(dir, "pg_dump.pw"), "utf8")).toBe("pw");
  });

  it("pgConnection: an encoded password is decoded for PGPASSWORD; parameters stay; no password, no PGPASSWORD", () => {
    expect(pgConnection(`postgresql://postgres.${REF}:p%40ss%3Aw@h:5432/postgres?sslmode=require`))
      .toEqual({ dbname: `postgresql://postgres.${REF}@h:5432/postgres?sslmode=require`, env: { PGPASSWORD: "p@ss:w" } });
    expect(pgConnection("postgresql://postgres@h:5432/postgres")).toEqual({ dbname: "postgresql://postgres@h:5432/postgres", env: {} });
  });

  it("H1: a journal the job can't read is a warning in a good run, not a failed run", async () => {
    const { records, record, e } = fresh();
    writeFileSync(join(dir, "journal.jsonl"), '{"op":"add"}\n');
    chmodSync(join(dir, "journal.jsonl"), 0o000);
    try {
      const m = memStore();
      const r = await runBackup(e, NOW, quiet, { store: m.store, record });
      expect(r.journal).toBe(false);
      expect(r.warnings.join()).toMatch(/journal not copied: EACCES/);
      expect(m.objects.has(r.key)).toBe(true);
      expect(records).toHaveLength(1);
      expect(records[0]![0]).toBe(true);
      expect(records[0]![3]).toMatch(/^uploaded; journal not copied: EACCES/);
    } finally {
      chmodSync(join(dir, "journal.jsonl"), 0o600);
    }
  });

  it("L3: work folders left by a killed run are removed first", async () => {
    const { work, record, e } = fresh();
    mkdirSync(join(work, "run-stale1/sub"), { recursive: true });
    writeFileSync(join(work, "run-stale1/sub/db.dump"), "old");
    writeFileSync(join(work, "keep-me"), "not ours to remove");
    await runBackup(e, NOW, quiet, { store: memStore().store, record });
    expect(existsSync(join(work, "run-stale1"))).toBe(false);
    expect(existsSync(join(work, "keep-me"))).toBe(true);
  });

  it("L4: retention that fails after a good upload records 'uploaded, cleanup failed', not a failed run", async () => {
    const { records, record, e } = fresh();
    const m = memStore({ failDelete: true });
    // A same-day earlier backup (a --run-now before the nightly): retention removes it; a bucket lock refuses that.
    writeFileSync(join(dir, "x"), "old");
    await m.store.putFile("db/20261101T031700Z.dump.age", join(dir, "x")); // the month's oldest: kept as the monthly
    await m.store.putFile("db/20261121T010000Z.dump.age", join(dir, "x"));
    const r = await runBackup(e, NOW, quiet, { store: m.store, record });
    expect(r.warnings.join()).toMatch(/cleanup failed: bucket lock/);
    expect(records[0]).toEqual([true, r.key, r.bytes, expect.stringMatching(/^uploaded; cleanup failed: bucket lock/)]);
  });

  it("L4: a good upload whose record fails is still a good run (the error is logged)", async () => {
    const { e } = fresh();
    const lines: string[] = [];
    const r = await runBackup(e, NOW, (l) => lines.push(l), { store: memStore().store, record: async () => { throw new Error("connection reset"); } });
    expect(r.recorded).toBe(false);
    expect(lines.join("\n")).toMatch(/could not be recorded: connection reset/);
  });

  it("M4: before migration 0101 (no backup_record) the backup is taken and stored; the run is just not recorded", async () => {
    const { e } = fresh();
    const missing = Object.assign(new Error('function public.backup_record(boolean, unknown, integer, unknown) does not exist'), { code: "42883" });
    const lines: string[] = [];
    const m = memStore();
    const r = await runBackup(e, NOW, (l) => lines.push(l), { store: m.store, record: async () => { throw missing; } });
    expect(r.recorded).toBe(false);
    expect(m.objects.has(r.key)).toBe(true);
    expect(lines.join("\n")).toMatch(/not recorded: backup_record is not in this database \(migration 0101 not applied yet\)/);
    // A failed run there: the failure itself is the error, not the missing recorder.
    await expect(runBackup({ ...e, BACKUP_PG_DUMP: "false" }, NOW, (l) => lines.push(l), { store: m.store, record: async () => { throw missing; } })).rejects.toThrow(/false exited 1/);
  });

  it("L5: an upload whose stored ETag or SHA-256 doesn't match fails the run (recorded as failed)", async () => {
    for (const tamper of [{ etag: "0".repeat(32) }, { sha256: "0".repeat(64) }, { bytes: 1 }]) {
      const { records, record, e } = fresh();
      await expect(runBackup(e, NOW, quiet, { store: memStore({ tamper }).store, record })).rejects.toThrow(/stored (ETag|SHA-256|size)/);
      expect(records[0]![0]).toBe(false);
    }
  });

  it("M4: --keep stores keep/<name>.dump.age once, without journal or retention, and never overwrites", async () => {
    const { record, e } = fresh();
    const m = memStore();
    const r = await runBackup(e, NOW, quiet, { store: m.store, record }, { keep: "old-production-final-2026-12-01" });
    expect(r.key).toBe("keep/old-production-final-2026-12-01.dump.age");
    expect(m.calls.filter((c) => c.startsWith("list") || c.startsWith("delete"))).toEqual([]);
    expect([...m.objects.keys()]).toEqual([r.key]);
    await expect(runBackup(e, NOW, quiet, { store: m.store, record }, { keep: "old-production-final-2026-12-01" })).rejects.toThrow(/already exists/);
  });
});

describe("[S6] L5: uploads carry their checksums", () => {
  it("putFile sends Content-MD5 (signed) and the SHA-256 as metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alembic-put-"));
    const seen: Array<Record<string, string>> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_u, init) => {
      seen.push(Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])));
      return new Response(null, { status: 200 });
    });
    try {
      writeFileSync(join(dir, "f"), "hello");
      const c = new S3Client({ endpoint: "http://127.0.0.1:9", bucket: "b", accessKeyId: "k", secretAccessKey: "s" });
      const put = await c.putFile("db/x", join(dir, "f"));
      expect(put.md5).toBe("5d41402abc4b2a76b9719d911017c592");
      expect(seen[0]!["content-md5"]).toBe(Buffer.from(put.md5, "hex").toString("base64"));
      expect(seen[0]!["x-amz-meta-sha256"]).toBe(createHash("sha256").update("hello").digest("hex"));
      expect(seen[0]!["authorization"]).toMatch(/SignedHeaders=[^,]*content-md5[^,]*x-amz-meta-sha256/);
    } finally {
      spy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("[S6] L8: optional copy of storage buckets", () => {
  it("copies new top-level objects once, encrypted, and refuses another project's address", async () => {
    const recipient = await identityToRecipient(await generateIdentity());
    const work = mkdtempSync(join(tmpdir(), "alembic-st-"));
    const target = { databaseUrl: url(REF), expectedRef: REF, recipient };
    const env = { BACKUP_STORAGE_BUCKETS: "assistant-releases", BACKUP_STORAGE_URL: `https://${REF}.supabase.co`, BACKUP_STORAGE_KEY: "k" };
    const f = (async (u: string) => {
      if (u.includes("/object/list/")) return Response.json([{ name: "aa.tar.gz", id: "1" }, { name: "folder", id: null }, { name: "bb.tar.gz", id: "2" }]);
      return new Response(`bytes of ${u.split("/").pop()}`);
    }) as unknown as typeof fetch;
    try {
      const m = memStore();
      expect(await copyStorage(env, target, m.store, work, f, () => undefined)).toEqual(["storage/assistant-releases/aa.tar.gz.age", "storage/assistant-releases/bb.tar.gz.age"]);
      expect(m.objects.get("storage/assistant-releases/aa.tar.gz.age")!.subarray(0, 21).toString()).toBe("age-encryption.org/v1");
      expect(await copyStorage(env, target, m.store, work, f, () => undefined)).toEqual([]); // already there
      await expect(copyStorage({ ...env, BACKUP_STORAGE_URL: "https://zyxwvutsrqponmlkjihg.supabase.co" }, target, m.store, work, f, () => undefined)).rejects.toThrow(/not the expected project/);
      expect(await copyStorage({}, target, m.store, work, f, () => undefined)).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("[S6] restore drill", () => {
  it("needs the identity file; reads its options", () => {
    expect(() => parseArgs([], {})).toThrow(/--identity/);
    expect(parseArgs(["--identity", "/k"], {})).toMatchObject({ identity: "/k", maxAgeHours: 26, image: "postgres:17-alpine" });
    expect(parseArgs(["--max-age-hours", "50"], { BACKUP_AGE_IDENTITY_FILE: "/k2" })).toMatchObject({ identity: "/k2", maxAgeHours: 50 });
    expect(() => parseArgs(["--identity", "/k", "--max-age-hours", "x"], {})).toThrow(/positive/);
  });
  it("M5: auth.users and profiles must hold rows; an error on a public/auth table fails the drill", () => {
    const good = { restoreRan: true, missingRequired: [], latestMigration: "0101 v3_backup_runs", ageHours: 3, maxAgeHours: 26, counts: { "auth.users": "5", "public.profiles": "5" }, tableErrors: [] };
    expect(verdict(good).pass).toBe(true);
    expect(verdict({ ...good, counts: { "auth.users": "0", "public.profiles": "5" } }).reasons).toEqual(["no rows in: auth.users"]);
    expect(verdict({ ...good, counts: { "auth.users": "5", "public.profiles": "?" } }).reasons).toEqual(["no rows in: public.profiles"]);
    expect(verdict({ ...good, tableErrors: ["public.packages (TABLE DATA): x"] }).pass).toBe(false);
    // A kept copy has no stamp: its age isn't checked.
    expect(verdict({ ...good, ageHours: null, kept: true }).pass).toBe(true);
    const stderr = [
      "pg_restore: while PROCESSING TOC:",
      "pg_restore: from TOC entry 5; 2615 2200 SCHEMA public pg_database_owner",
      "pg_restore: error: could not execute query: ERROR:  schema \"public\" already exists",
      "pg_restore: from TOC entry 3801; 0 17180 TABLE DATA public profiles postgres",
      "pg_restore: error: COPY failed for table \"profiles\": ERROR:  invalid input syntax",
      "pg_restore: from TOC entry 300; 1259 16500 TABLE auth users supabase_auth_admin",
      "pg_restore: error: could not execute query: ERROR:  type \"auth.aal_level\" does not exist",
      "pg_restore: from TOC entry 400; 1259 16600 TABLE storage objects supabase_storage_admin",
      "pg_restore: error: could not execute query: ERROR:  function storage.foldername does not exist",
      "pg_restore: from TOC entry 401; 3079 16700 EXTENSION pg_graphql",
      "pg_restore: error: could not execute query: ERROR:  extension \"pg_graphql\" is not available",
      "pg_restore: warning: errors ignored on restore: 4",
    ].join("\n");
    expect(strictTableErrors(stderr)).toEqual([
      "public.profiles (TABLE DATA): COPY failed for table \"profiles\": ERROR:  invalid input syntax",
      "auth.users (TABLE): could not execute query: ERROR:  type \"auth.aal_level\" does not exist",
    ]);
  });
  it("passes only with the restore run, the required tables, a migration record and a fresh backup", () => {
    const good = { restoreRan: true, missingRequired: [], latestMigration: "0101 v3_backup_runs", ageHours: 3, maxAgeHours: 26, counts: { "auth.users": "5", "public.profiles": "5" }, tableErrors: [] };
    expect(verdict(good)).toEqual({ pass: true, reasons: [] });
    expect(verdict({ ...good, restoreRan: false }).pass).toBe(false);
    expect(verdict({ ...good, missingRequired: ["public.packages"] }).reasons).toEqual(["missing tables: public.packages"]);
    expect(verdict({ ...good, latestMigration: null }).pass).toBe(false);
    expect(verdict({ ...good, ageHours: 27 }).reasons[0]).toMatch(/27\.0 h old \(limit 26 h\)/);
    expect(verdict({ ...good, ageHours: null }).pass).toBe(false);
  });
});

describe("restoreArchiveAccepted: only pg_restore's own archive errors mean the restore did not run", () => {
  it("a missing Supabase extension (its 'Could not open extension control file' detail) is an object error, not a refused archive", () => {
    const stderr = [
      'pg_restore: error: could not execute query: ERROR:  extension "pg_cron" is not available',
      'DETAIL:  Could not open extension control file "/usr/local/share/postgresql/extension/pg_cron.control": No such file or directory.',
      'pg_restore: error: could not execute query: ERROR:  relation "vault.secrets" does not exist',
      "pg_restore: warning: errors ignored on restore: 9",
    ].join("\n");
    expect(restoreArchiveAccepted(stderr)).toBe(true);
  });
  it.each([
    "pg_restore: error: could not open input file \"/x\": No such file or directory",
    "pg_restore: error: input file appears to be a text format dump. Please use psql.",
    "pg_restore: error: did not find magic string in file header",
    "pg_restore: error: unsupported version (1.99) in file header",
    "pg_restore: error: could not read from input file: end of file",
  ])("a refused archive: %s", (line) => {
    expect(restoreArchiveAccepted(`something\n${line}\n`)).toBe(false);
  });
});
