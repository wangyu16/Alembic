/**
 * Closed-loop round 2 audit probes for Door E (b) on real Postgres (PGlite, every migration through 0086), commit
 * ca8539b. A failing test is a finding (see the audit report for rank and fix); a passing one records what was
 * verified sound.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { SqlQueueStore, type SqlClient } from "@alembic/package-ops";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

vi.mock("server-only", () => ({}));
let db: PGlite;
const sql: SqlClient = { query: async <T,>(text: string, params?: unknown[]) => ({ rows: (await db.query(text, params ?? [])).rows as T[] }) };
const HEAD = "a".repeat(40);
const V = (c: string) => c.repeat(64);
let owner: string;

async function start(p: string) {
  const { rows } = await db.query<{ r: { id: string } }>(
    `select public.handout_start($1, $2::uuid, $3, $4, 1, '[]'::jsonb, $5::text::jsonb) as r`, [p, owner, HEAD, V("e"), JSON.stringify({ "study-guide/gases.md": `t:${V("1")}` })]);
  return rows[0]!.r.id;
}
const begin = async (h: string, s: string) => (await db.query<{ r: { id: string; status: string; repeat: boolean; attempt: number; late: boolean } }>(`select public.handback_begin($1::uuid, $2::uuid, $3) as r`, [h, owner, s])).rows[0]!.r;
// lib/handout.ts's enqueue for part k of attempt `attempt` (runHandBack's key `handback:${id}:${attempt}:${k}`).
const enqueuePart = (p: string, id: string, k: number, attempt: number, dependsOn: string | null = null) =>
  new SqlQueueStore(sql).insert({ packageId: p, kind: "system", idem: `handback:${id}:${attempt}:${k}`, payload: { files: [] }, dependsOn });
const staged = async (id: string, rows: string[]) => (await db.query<{ ok: boolean }>(`select public.handback_staged($1::uuid, $2::uuid[], '{}'::jsonb) as ok`, [id, rows])).rows[0]!.ok;
const rowStatus = async (id: string) => (await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [id])).rows[0]!.status;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("audit2: a stopped attempt never lands under a later one", () => {
  it("[MEDIUM] take-back during staging, then the same zip again: the first (normal) attempt's staging doesn't become the live (late) attempt's", async () => {
    const p = await seedPackage(db, { owner });
    const h = await start(p);
    // Tab A: the owner confirms; attempt 1 (a normal return: records included) is staging.
    const a1 = await begin(h, V("9"));
    expect(a1.late).toBe(false);
    // The owner takes the course back meanwhile (tab B): the return is stopped.
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    // ...and drops the same zip again at once: attempt 2, a late return (content only), same handback id.
    const a2 = await begin(h, V("9"));
    expect(a2).toMatchObject({ id: a1.id, repeat: false, late: true });
    // Tab A's request is still running: it queues its rows (records too: it was a normal return) and stages them.
    const r1 = await enqueuePart(p, a1.id, 0, a1.attempt);
    const stagedByStale = await staged(a1.id, [r1]);
    // The stopped attempt must learn it was stopped (handback_staged answers false and its rows are bounced) ...
    expect(stagedByStale).toBe(false);
    expect(await rowStatus(r1)).toBe("bounced");
    // ... and the live attempt stages its own rows.
    const r2 = await enqueuePart(p, a2.id, 0, a2.attempt);
    expect(await staged(a2.id, [r2])).toBe(true);
  });

  it("[MEDIUM] a slow staging marked failed after 15 minutes, then the same zip again: the slow one's rows don't land as the new attempt's", async () => {
    const p = await seedPackage(db, { owner });
    const h = await start(p);
    const a1 = await begin(h, V("8"));
    // Attempt 1 is still uploading pictures (storeFigure) after 15 minutes: nothing refreshes updated_at meanwhile.
    await db.query(`update public.handbacks set updated_at = now() - interval '16 minutes' where id = $1`, [a1.id]);
    await db.query(`select public.handback_advance()`);
    const a2 = await begin(h, V("8"));
    expect(a2.attempt).toBe(a1.attempt + 1);
    const r1 = await enqueuePart(p, a1.id, 0, a1.attempt);
    await staged(a1.id, [r1]); // the slow request finishes its staging
    const r2 = await enqueuePart(p, a2.id, 0, a2.attempt);
    expect(await staged(a2.id, [r2])).toBe(true);
    expect(await rowStatus(r1)).toBe("bounced");
  });
});

describe("audit2: nothing of a stopped return lands later", () => {
  it("[MEDIUM] a change being written when the course is taken back, that then fails and is retried, is not written later", async () => {
    const p = await seedPackage(db, { owner });
    const h = await start(p);
    const b = await begin(h, V("7"));
    const r = await enqueuePart(p, b.id, 0, b.attempt);
    expect(await staged(b.id, [r])).toBe(true);
    // The committer picks it up ...
    const fence = (await db.query<{ f: number }>(`select public.committer_acquire($1, 'w1', 60) as f`, [p])).rows[0]!.f;
    const picked = (await db.query<{ id: string }>(`select id from public.committer_next($1, 'w1', $2)`, [p, fence])).rows;
    expect(picked.map((x) => x.id)).toEqual([r]);
    // ... the owner takes the course back (the row is 'processing', so handback_cancel_rows passes it by) ...
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    // ... GitHub answers 502: the committer puts it back to retry, as it does for any transient failure.
    await db.query(`select public.committer_finish($1::uuid, 'w1', $2, 'retry', null, 'GitHub 502', 0)`, [r, fence]);
    await db.query(`select public.handback_advance()`); // the worker's pass
    // The stopped return's row must not be written again.
    const again = (await db.query<{ id: string }>(`select id from public.committer_next($1, 'w1', $2)`, [p, fence])).rows;
    expect(again.map((x) => x.id)).not.toContain(r);
  });

  it("(sound) handback_cancel_rows bounces only this return's rows: not another hand-back of the same course, nor another course's", async () => {
    const p = await seedPackage(db, { owner });
    const q = await seedPackage(db, { owner });
    const hp = await start(p);
    const hq = await start(q);
    const bp = await begin(hp, V("6"));
    const bq = await begin(hq, V("6"));
    const rp = await enqueuePart(p, bp.id, 0, bp.attempt);
    const rq = await enqueuePart(q, bq.id, 0, bq.attempt);
    // A row of this course whose key merely starts like a handback's (another system change).
    const other = await new SqlQueueStore(sql).insert({ packageId: p, kind: "system", idem: `handback-late:${bp.id}`, payload: { files: [] } });
    await db.query(`select public.handback_cancel_rows($1::uuid)`, [bp.id]);
    expect(await rowStatus(rp)).toBe("bounced");
    expect(await rowStatus(rq)).toBe("queued");
    expect(await rowStatus(other)).toBe("queued");
  });
});
