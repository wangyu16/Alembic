/**
 * Closed-loop round 1 audit probes for Door E (b) on real Postgres (PGlite, every migration, as handout.sql.test.ts).
 * A failing test is a finding (see the audit report for rank and fix).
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
const begin = async (h: string, s: string) => (await db.query<{ r: { id: string; status: string; repeat: boolean; attempt: number } }>(`select public.handback_begin($1::uuid, $2::uuid, $3) as r`, [h, owner, s])).rows[0]!.r;
// What lib/handout.ts's enqueue does for part k of attempt `attempt` of handback `id` (runHandBack's key, after the
// round 1 fix: `handback:${id}:${attempt}:${k}`).
const enqueuePart = (p: string, id: string, k: number, attempt: number) => new SqlQueueStore(sql).insert({ packageId: p, kind: "system", idem: `handback:${id}:${attempt}:${k}`, payload: { files: [] } });
const status = async (id: string) => (await db.query<{ status: string }>(`select status from public.handbacks where id = $1`, [id])).rows[0]!.status;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
}, 240_000);
afterAll(async () => { await db?.close(); });

describe("audit1: recovery after a change didn't land", () => {
  it("[MEDIUM] the same zip again after a refused change can come back (it isn't refused at once by the old refused queue row)", async () => {
    const p = await seedPackage(db, { owner });
    const h = await start(p);
    const b = await begin(h, V("9"));
    const r1 = await enqueuePart(p, b.id, 0, b.attempt);
    await db.query(`select public.handback_staged($1::uuid, $2::uuid[], '{}'::jsonb)`, [b.id, [r1]]);
    // A transient failure (GitHub down past the retries) or a refusal: the return is refused, the course is out again.
    await db.query(`update public.write_queue set status = 'failed', last_error = 'GitHub unavailable' where id = $1`, [r1]);
    await db.query(`select public.handback_advance()`);
    expect(await status(b.id)).toBe("refused");

    // The owner drops the same zip again, as told: same handback id, so runHandBack enqueues the same keys.
    const again = await begin(h, V("9"));
    expect(again).toMatchObject({ id: b.id, repeat: false });
    const r2 = await enqueuePart(p, again.id, 0, again.attempt);
    await db.query(`select public.handback_staged($1::uuid, $2::uuid[], '{}'::jsonb)`, [again.id, [r2]]);
    await db.query(`select public.handback_advance()`);
    expect(r2).not.toBe(r1);
    expect(await status(again.id)).toBe("landing");
  });
});

describe("audit1: never paused forever", () => {
  it("[MEDIUM] a return whose changes never go in (the course's queue stuck) doesn't hold the course 'being brought back' forever", async () => {
    const p = await seedPackage(db, { owner });
    const h = await start(p);
    const b = await begin(h, V("8"));
    const r = await enqueuePart(p, b.id, 0, b.attempt);
    await db.query(`select public.handback_staged($1::uuid, $2::uuid[], '{}'::jsonb)`, [b.id, [r]]);
    // Three days later the row is still waiting (installation removed, queue blocked by an older row, …).
    await db.query(`update public.handbacks set updated_at = now() - interval '3 days' where id = $1`, [b.id]);
    await db.query(`select public.handback_advance()`);
    const stuck = (await status(b.id)) === "landing";
    // Either the return is ended by the pass, or the owner has a way out (take it back).
    const takeBack = await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]).then(() => "ok", (e: Error) => e.message);
    expect(stuck && takeBack !== "ok").toBe(false);
  });
});

describe("audit1: one writer of the log", () => {
  it("[LOW] a new hand-out waits until the last hand-out's queued log entries are appended (else they land on a log that is out)", async () => {
    const p = await seedPackage(db, { owner });
    const h1 = await start(p);
    await db.query(`select public.handout_queue_log_entry($1, $2::text::jsonb)`, [p, JSON.stringify({ type: "revision", party: { role: "instructor", name: "Ana" }, payload: {} })]);
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    expect((await db.query(`select 1 from public.queued_log_entries where handout_id = $1 and appended_at is null`, [h1])).rows).toHaveLength(1);
    const second = await start(p).then(() => "started", (e: Error) => e.message);
    expect(second).not.toBe("started");
  });

  it("[LOW] a course made read-only can't take a return (handback_begin checks archived_at, as handout_start does)", async () => {
    const p = await seedPackage(db, { owner });
    const h = await start(p);
    await db.query(`select public.handout_take_back($1, $2::uuid)`, [p, owner]);
    await db.query(`update public.packages set archived_at = now() where id = $1`, [p]);
    const r = await begin(h, V("7")).then(() => "claimed", (e: Error) => e.message);
    expect(r).not.toBe("claimed");
  });
});
