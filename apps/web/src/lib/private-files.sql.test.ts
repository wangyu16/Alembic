/**
 * Migration 0111 on real Postgres (PGlite, every migration): the upload ledger takes private files ("file"), and the
 * operator's "Largest private file" (25 MB while none is set; 1–95; the newest row that sets it wins), read by the
 * web and the worker through `privateFileLimitMb`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { privateFileLimitBytes, privateFileLimitMb, type SqlClient } from "@alembic/package-ops";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let sql: SqlClient;
let owner: string, pkg: string;

beforeAll(async () => {
  db = await freshDatabase();
  sql = { query: async (text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as never[] }) };
  owner = await seedUser(db, "owner");
  pkg = await seedPackage(db, { owner });
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("0111 private files", () => {
  it("the ledger records a private file as 'file'; other kinds are still refused", async () => {
    await db.query(`insert into public.course_blobs (package_id, sha, size, kind, path, uploaded_by) values ($1, $2, 10, 'file', 'private/files/a.pdf', $3)`, [pkg, "a".repeat(40), owner]);
    await expect(db.query(`insert into public.course_blobs (package_id, sha, size, kind, path, uploaded_by) values ($1, $2, 10, 'exe', 'private/files/b.exe', $3)`, [pkg, "b".repeat(40), owner])).rejects.toThrow();
  });

  it("[PF.7] Largest private file: 25 MB until set, the newest setting after, 1–95 only, alongside the other settings", async () => {
    expect(await privateFileLimitMb(sql)).toBe(25);
    await db.query(`insert into public.credit_settings (max_private_file_mb) values (40)`);
    expect(await privateFileLimitMb(sql)).toBe(40);
    expect(await privateFileLimitBytes(sql)).toBe(40 * 1024 * 1024);
    await db.query(`insert into public.credit_settings (max_job_minutes) values (60)`); // another setting's row leaves it as it is
    expect(await privateFileLimitMb(sql)).toBe(40);
    await expect(db.query(`insert into public.credit_settings (max_private_file_mb) values (96)`)).rejects.toThrow();
    await expect(db.query(`insert into public.credit_settings (max_private_file_mb) values (0)`)).rejects.toThrow();
    expect((await db.query<{ m: number }>(`select public.max_job_minutes() as m`)).rows[0]!.m).toBe(60);
  });

  it("a database without 0111 reads the default", async () => {
    const broken: SqlClient = { query: async () => { throw new Error("function public.max_private_file_mb() does not exist"); } };
    const said: string[] = [];
    expect(await privateFileLimitMb(broken, (m) => said.push(m))).toBe(25);
    expect(said[0]).toMatch(/using 25 MB/);
  });
});
