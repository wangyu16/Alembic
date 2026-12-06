/** Publish records (migration 0042); the plan approvals of 0042 were dropped in 0076. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
const V = "a".repeat(64);
async function attempt(fn: () => Promise<unknown>): Promise<"ok" | "refused"> { try { await fn(); return "ok"; } catch { return "refused"; } }
beforeAll(async () => { db = await freshDatabase(); }, 90_000);
afterAll(async () => { await db?.close(); });

describe("publish records", () => {
  it("members read publish records but never write them; the retired plan approvals are gone (0076)", async () => {
    const owner = await seedUser(db, "o"); const out = await seedUser(db, "x");
    const pkg = await seedPackage(db, { owner });
    expect(await attempt(() => asRole(db, "authenticated", () => db.query(`insert into public.published_files (package_id, path, unit, blob_sha, run_id) values ($1, 'x', 'course', 'b', gen_random_uuid())`, [pkg]), owner))).toBe("refused");
    expect((await asRole(db, "authenticated", () => db.query(`select * from public.published_files where package_id = $1`, [pkg]), out)).rows).toHaveLength(0);
    expect(await attempt(() => db.query(`select public.approve_part($1, 'concepts/a.md', $2)`, [pkg, V]))).toBe("refused");
    expect((await db.query<{ t: string | null }>(`select to_regclass('public.approvals')::text as t`)).rows[0]!.t).toBeNull();
  });
});
