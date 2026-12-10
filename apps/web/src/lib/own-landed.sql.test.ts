/**
 * The editor's wait for its save (save speed, 2026-12-08), over the real queue SQL (PGlite): the server waits for the
 * row and answers where it is with the page's version, and asks GitHub only on the fallback paths.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SqlClient } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
// GitHub, counted: the wait never needs it for a landed save; only a Both-changed check or a co-author's newer commit do.
const github = { asked: 0, ancestor: true };
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => {
    github.asked++;
    return { owner: "yu", name: "gc-private", repo: { readFile: async () => null }, client: { isAncestor: async () => github.ancestor } };
  },
}));
const { waitForOwnSync } = await import("./own-landed");

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const PATH = "study-guide/gases.md";
let db: PGlite;
let owner: string;
let other: string;
let sql: SqlClient;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "yu");
  other = await seedUser(db, "ana");
  sql = { query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)).then((r) => ({ rows: r.rows })) };
}, 180_000);
afterAll(async () => { await db?.close(); });

async function course() {
  const pkg = await seedPackage(db, { owner });
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing`, [pkg, owner]);
  return pkg;
}
async function queued(pkg: string, who: string, text: string) {
  const syncId = randomUUID();
  await db.query(`select public.queue_insert($1, 'sync', $2, $3::jsonb, $4::uuid, null, null, 0::smallint, null)`,
    [pkg, syncId, JSON.stringify({ files: [{ path: PATH, baseVersion: null, text }], fromOpenEditor: true }), who]);
  return syncId;
}
const land = (pkg: string, syncId: string, outcome: string, commit: string) =>
  db.query(`update public.write_queue set status = 'done', finished_at = now(), result = $3::jsonb where package_id = $1 and idem_key = $2`,
    [pkg, `sync:${syncId}`, JSON.stringify({ head: commit, at: commit, files: [{ path: PATH, outcome }] })]);

describe("the wait for a save, on the server", () => {
  it("[SP.4] waits while the save is on its way, then answers done with its version in the same answer; GitHub is not asked", async () => {
    const pkg = await course();
    const id = await queued(pkg, owner, "Mine.\n");
    github.asked = 0;
    let slept = 0;
    const r = await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: id, path: PATH }, {
      sleep: async (ms) => { expect(ms).toBe(250); if (++slept === 3) await land(pkg, id, "landed", "a".repeat(40)); },
    });
    expect(slept).toBe(3);
    expect(r).toEqual({ status: "done", own: { version: h("Mine.\n"), commit: "a".repeat(40) } });
    expect(github.asked).toBe(0);
  });

  it("[SP.4] a save still on its way after the wait says pending; someone else's save, or one never sent, says none", async () => {
    const pkg = await course();
    const id = await queued(pkg, owner, "Slow.\n");
    let t = 0;
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: id, path: PATH }, { maxMs: 1000, now: () => t, sleep: async (ms) => { t += ms; } }))
      .toEqual({ status: "pending" });
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: other, syncId: id, path: PATH })).toEqual({ status: "none" });
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: randomUUID(), path: PATH })).toEqual({ status: "none" });
  });

  it("[SP.4] a person removed from the course learns nothing more (audit 1)", async () => {
    const pkg = await course();
    await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, other]);
    const id = await queued(pkg, other, "Theirs.\n");
    await land(pkg, id, "landed", "b".repeat(40));
    await db.query(`delete from public.course_members where package_id = $1 and user_id = $2`, [pkg, other]);
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: other, syncId: id, path: PATH })).toEqual({ status: "none" });
  });

  it("[SP.4] combined: done without a version of its own (the editor then reads the live update); GitHub is asked only past a co-author's commit (LOW-4a)", async () => {
    const pkg = await course();
    const a = await queued(pkg, owner, "A.\n");
    await land(pkg, a, "combined", "c".repeat(40));
    github.asked = 0;
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: a, path: PATH })).toEqual({ status: "done", own: null });
    const b = await queued(pkg, owner, "B.\n");
    await land(pkg, b, "landed", "d".repeat(40));
    github.ancestor = false; // the editor's commit (a co-author's) is not in this save's history: it is past it
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: b, path: PATH, haveCommit: "e".repeat(40) }))
      .toEqual({ status: "done", own: { version: h("B.\n"), commit: "d".repeat(40), behind: true } });
    expect(github.asked).toBe(1);
    github.ancestor = true;
  });

  it("[SP.4] both changed with this text on top: the version recorded at that commit says so without GitHub (LOW-4b's database path)", async () => {
    const pkg = await course();
    const id = await queued(pkg, owner, "Top.\n");
    await land(pkg, id, "both-changed", "f".repeat(40));
    await db.query(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4)`, [pkg, PATH, h("Top.\n"), "f".repeat(40)]);
    github.asked = 0;
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: id, path: PATH }))
      .toEqual({ status: "done", own: { version: h("Top.\n"), commit: "f".repeat(40), both: true } });
    expect(github.asked).toBe(0);
  });

  it("[BV12 D2] both changed with the OTHER version on top: done, no version of its own, and kept (the editor shows the course's text and says this one is kept)", async () => {
    const pkg = await course();
    const id = await queued(pkg, owner, "Kept.\n");
    await land(pkg, id, "both-changed", "9".repeat(40)); // the version at that commit is the other one (none recorded for this text)
    expect(await waitForOwnSync(sql, { packageId: pkg, userId: owner, syncId: id, path: PATH })).toEqual({ status: "done", own: null, kept: true });
  });
});
