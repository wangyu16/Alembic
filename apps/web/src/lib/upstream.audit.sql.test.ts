/** Adversarial audit probes for migration 0079 (E4). Each `it` states the expected safe behaviour; a failure is a finding. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
let adopter: string;
let up: string;
let copy: string;
const V = (c: string) => c.repeat(64);
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }
const entry = (key: string, path: string) => ({ key, upstreamPath: path, localPath: path, upstreamVersion: V("1"), localVersion: V("1"), binary: false });

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  adopter = await seedUser(db, "adopter");
  up = await seedPackage(db, { owner });
  copy = await seedPackage(db, { owner: adopter });
  await svc(`select public.upstream_link_record($1, $2, 'General Chemistry', $3, $4, $5, 'CC-BY-4.0', $6::jsonb)`,
    [copy, up, owner, adopter, "a".repeat(40), JSON.stringify([entry("uid:doc-a-0001", "study-guide/a.md"), entry("uid:doc-b-0001", "study-guide/b.md")])]);
}, 400_000);
afterAll(async () => { await db?.close(); });

describe("audit: suggestion_send's files match its paths", () => {
  it("refuses a suggestion whose files repeat one path and leave another out (files ≠ paths as a set)", async () => {
    const files = JSON.stringify([
      { path: "study-guide/a.md", baseVersion: V("1"), text: "first a" },
      { path: "study-guide/a.md", baseVersion: V("1"), text: "second a" },
    ]);
    const r = await attempt(() => svc(`select public.suggestion_send($1, $2, '', $3::jsonb, $4::text[])`, [adopter, copy, files, ["study-guide/a.md", "study-guide/b.md"]]));
    expect(r).toMatch(/must match/);
  });
});

describe("audit: the link's licence", () => {
  it("course_upstreams.licence only holds a known licence id (it is later used for relicenceCheck)", async () => {
    // refreshUpstream copies the original's public alembic.json `license` here unvalidated.
    const r = await attempt(() => svc(`update public.course_upstreams set licence = 'Do whatever, see https://x.example' where package_id = $1`, [copy]));
    expect(r).not.toBe("ok");
  });
});

describe("audit: who reads what", () => {
  it("an outsider reads no suggestion, link or lineage", async () => {
    const stranger = await seedUser(db, "stranger");
    for (const t of ["course_suggestions", "course_upstreams", "upstream_files", "suggestion_mutes"]) {
      const n = (await asRole(db, "authenticated", () => db.query(`select 1 from public.${t}`), stranger)).rows.length;
      expect(n, t).toBe(0);
    }
    expect(await attempt(() => asRole(db, "authenticated", () => db.query(`select public.suggestion_decide($1, gen_random_uuid(), 'accepted', null)`, [stranger]), stranger))).not.toBe("ok");
  });
});
