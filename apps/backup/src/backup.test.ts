/** The backup job's own guard, its redaction, the age round trip, and the restore drill's verdict. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { checkDatabaseTarget, redact } from "./backup";
import { checkRecipient, decryptFile, encryptFile, identityFromFile } from "./crypt";
import { parseArgs, verdict } from "./restore-drill";
import { s3FromEnv } from "./s3";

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

describe("[S6] restore drill", () => {
  it("needs the identity file; reads its options", () => {
    expect(() => parseArgs([], {})).toThrow(/--identity/);
    expect(parseArgs(["--identity", "/k"], {})).toMatchObject({ identity: "/k", maxAgeHours: 26, image: "postgres:17-alpine" });
    expect(parseArgs(["--max-age-hours", "50"], { BACKUP_AGE_IDENTITY_FILE: "/k2" })).toMatchObject({ identity: "/k2", maxAgeHours: 50 });
    expect(() => parseArgs(["--identity", "/k", "--max-age-hours", "x"], {})).toThrow(/positive/);
  });
  it("passes only with the restore run, the required tables, a migration record and a fresh backup", () => {
    const good = { restoreRan: true, missingRequired: [], latestMigration: "0101 v3_backup_runs", ageHours: 3, maxAgeHours: 26 };
    expect(verdict(good)).toEqual({ pass: true, reasons: [] });
    expect(verdict({ ...good, restoreRan: false }).pass).toBe(false);
    expect(verdict({ ...good, missingRequired: ["public.packages"] }).reasons).toEqual(["missing tables: public.packages"]);
    expect(verdict({ ...good, latestMigration: null }).pass).toBe(false);
    expect(verdict({ ...good, ageHours: 27 }).reasons[0]).toMatch(/27\.0 h old \(limit 26 h\)/);
    expect(verdict({ ...good, ageHours: null }).pass).toBe(false);
  });
});
