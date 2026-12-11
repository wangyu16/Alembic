/**
 * Write queue retention (migration 0104; queue-and-jobs-v3 §10), claims QR.1–QR.4 — PGlite.
 * (Rows locked by another transaction are skipped: `for update skip locked`, one connection can't show it.)
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { compactQueue, ownLandedVersion, QUEUE_RETENTION } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
const svc = <T>(fn: () => Promise<T>) => asRole(db, "service_role", fn);
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const big = (n: number, c = "x") => c.repeat(n);

/** A row as the committer leaves it: inserted, then set to its status `daysAgo` days ago (the owner's session). */
async function row(pkg: string, o: { kind?: string; status: string; daysAgo?: number; payload: unknown; result?: unknown; depends?: string | null; idem?: string }): Promise<string> {
  const kind = o.kind ?? "sync";
  const { rows } = await svc(() => db.query<{ id: string }>(
    `select public.queue_insert($1, $2, $3, $4::text::jsonb, $5, $6, null, 0::smallint, $7) as id`,
    [pkg, kind, o.idem ?? randomUUID(), JSON.stringify(o.payload), kind === "changeset" ? null : owner, kind === "changeset" ? owner : null, o.depends ?? null]));
  const id = rows[0]!.id;
  const open = ["queued", "processing", "retry"].includes(o.status);
  await db.query(
    `update public.write_queue set status = $2, result = $3::text::jsonb,
            finished_at = case when $4 then null else now() - make_interval(days => $5) end
      where id = $1`,
    [id, o.status, o.result === undefined ? null : JSON.stringify(o.result), open, o.daysAgo ?? 0]);
  return id;
}
const payloadOf = async (id: string) => (await db.query<{ payload: Record<string, unknown>; compacted_at: string | null }>(
  `select payload, compacted_at from public.write_queue where id = $1`, [id])).rows[0]!;
type Out = { rows: number; bytes_before: number; bytes_after: number; more: boolean };
const compact = async (limit?: number, o: { failedDays?: number | null; maxBytes?: number } = {}) => (await svc(() => db.query<{ r: Out }>(
  `select public.write_queue_compact($1, $2, $3, $4, $5) as r`,
  [limit ?? 200, QUEUE_RETENTION.doneDays, QUEUE_RETENTION.endedDays, o.failedDays === undefined ? QUEUE_RETENTION.failedDays : o.failedDays, o.maxBytes ?? null]))).rows[0]!.r;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
}, 120_000);
afterAll(async () => { await db?.close(); });

describe("QR.1 which rows are compacted", () => {
  it("[QR.1] only finished rows past their days: done after 3 days, refused/bounced after 14, failed kept whole unless days are given; open, recent and depended-on rows stay whole", async () => {
    const pkg = await seedPackage(db, { owner });
    const text = big(5000);
    const files = [{ path: "units/u1/notes.md", baseVersion: null, text }];
    const ids = {
      doneOld: await row(pkg, { status: "done", daysAgo: 4, payload: { files } }),
      doneNew: await row(pkg, { status: "done", daysAgo: 1, payload: { files } }),
      refusedMid: await row(pkg, { status: "refused", daysAgo: 5, payload: { files } }),
      refusedOld: await row(pkg, { status: "refused", daysAgo: 15, payload: { files } }),
      bouncedOld: await row(pkg, { status: "bounced", daysAgo: 15, payload: { files } }),
      failedMid: await row(pkg, { status: "failed", daysAgo: 15, payload: { files } }),
      failedOld: await row(pkg, { status: "failed", daysAgo: 31, payload: { files } }),
      queued: await row(pkg, { status: "queued", payload: { files } }),
      retry: await row(pkg, { status: "retry", payload: { files } }),
      processing: await row(pkg, { status: "processing", payload: { files } }),
    };
    // A finished row an open row still depends on stays whole.
    const dep = await row(pkg, { kind: "changeset", status: "done", daysAgo: 9, payload: { files } });
    await row(pkg, { kind: "changeset", status: "queued", payload: { files }, depends: dep });
    const out = await compact();
    expect(out.rows).toBe(3);
    expect(out.more).toBe(false);
    expect(out.bytes_before).toBeGreaterThan(3 * 5000);
    expect(out.bytes_after).toBeLessThan(3 * 400);
    for (const k of ["doneOld", "refusedOld", "bouncedOld"] as const) {
      const p = await payloadOf(ids[k]);
      expect(p.compacted_at, k).not.toBeNull();
      expect(JSON.stringify(p.payload), k).not.toContain(text);
    }
    for (const k of ["doneNew", "refusedMid", "failedMid", "failedOld", "queued", "retry", "processing"] as const) {
      const p = await payloadOf(ids[k]);
      expect(p.compacted_at, k).toBeNull();
      expect((p.payload as { files: Array<{ text: string }> }).files[0]!.text, k).toBe(text);
    }
    expect((await payloadOf(dep)).compacted_at).toBeNull();
    // Failed rows only when days are given for them (the worker gives none: their text is to be offered back).
    expect((await compact(200, { failedDays: 30 })).rows).toBe(1);
    expect((await payloadOf(ids.failedOld)).compacted_at).not.toBeNull();
    expect((await payloadOf(ids.failedMid)).compacted_at).toBeNull();
  });

  it("[QR.1] a call stops at its byte budget (always at least one row), oldest first", async () => {
    const pkg = await seedPackage(db, { owner });
    await compact();
    // Random text: stored about as large as it is (no compression to hide behind).
    const noise = () => Array.from({ length: 6000 }, () => Math.random().toString(36).slice(2, 3)).join("");
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(await row(pkg, { status: "done", daysAgo: 10 - i, payload: { files: [{ path: `units/u1/b${i}.md`, baseVersion: null, text: noise() }] } }));
    const a = await compact(200, { maxBytes: 1 });
    expect([a.rows, a.more]).toEqual([1, true]);
    expect((await payloadOf(ids[0]!)).compacted_at).not.toBeNull();
    expect((await payloadOf(ids[1]!)).compacted_at).toBeNull();
    const b = await compact(200, { maxBytes: 9000 });
    expect([b.rows, b.more]).toEqual([2, true]);
    const c = await compact(200);
    expect([c.rows, c.more]).toEqual([1, false]);
  });

  it("[QR.1] bounded per call and idempotent: twice is once, and `more` says rows are still due", async () => {
    const pkg = await seedPackage(db, { owner });
    await compact(); // anything due from other tests first
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await row(pkg, { status: "done", daysAgo: 4, payload: { files: [{ path: `units/u1/p${i}.md`, baseVersion: null, text: big(4000) }] } }));
    const a = await compact(2);
    expect([a.rows, a.more]).toEqual([2, true]);
    const b = await compact(2);
    expect([b.rows, b.more]).toEqual([2, true]);
    const c = await compact(2);
    expect([c.rows, c.more]).toEqual([1, false]);
    const before = await Promise.all(ids.map(payloadOf));
    const d = await compact(2);
    expect([d.rows, d.more]).toEqual([0, false]);
    expect(await Promise.all(ids.map(payloadOf))).toEqual(before);
    // The stub of a stub is the stub.
    const { rows } = await svc(() => db.query<{ same: boolean }>(
      `select public.write_queue_stub('sync', payload, now()) = payload as same from public.write_queue where id = $1`, [ids[0]]));
    expect(rows[0]!.same).toBe(true);
  });

  it("[QR.1] the worker's run makes at most maxCalls calls and stops when nothing more is due", async () => {
    const pkg = await seedPackage(db, { owner });
    await compact();
    for (let i = 0; i < 7; i++) await row(pkg, { status: "done", daysAgo: 4, payload: { files: [{ path: `units/u1/q${i}.md`, baseVersion: null, text: big(3000) }] } });
    let calls = 0;
    const rpc = async (fn: string, args?: Record<string, unknown>) => {
      calls++;
      return (await svc(() => db.query<{ r: unknown }>(`select public.${fn}($1, $2, $3, $4) as r`, [args!["p_limit"], args!["p_done_days"], args!["p_ended_days"], args!["p_failed_days"]]))).rows[0]!.r;
    };
    const first = await compactQueue(rpc, { batch: 2, maxCalls: 3 });
    expect([first.calls, first.rows, first.more]).toEqual([3, 6, true]);
    calls = 0;
    const second = await compactQueue(rpc, { batch: 2, maxCalls: 3 });
    expect([calls, second.rows, second.more]).toEqual([1, 1, false]);
  });
});

describe("QR.2 the stub keeps what readers of finished rows use", () => {
  it("[QR.2] a save keeps each file's path and the sha256 of its text: the open editor's own-version answer and the page's saved-at lookup are unchanged", async () => {
    const pkg = await seedPackage(db, { owner });
    const t1 = `${big(3000, "é")}\n# Notes ✓\n`;
    const payload = { files: [{ path: "units/u1/notes.md", baseVersion: null, text: t1 }, { path: "units/u1/old.md", baseVersion: sha("x"), text: null }], fromOpenEditor: true, summary: "Edited notes" };
    const result = { head: "a".repeat(40), at: "b".repeat(40), files: [{ path: "units/u1/notes.md", outcome: "landed" }, { path: "units/u1/old.md", outcome: "landed" }] };
    const id = await row(pkg, { status: "done", daysAgo: 4, payload, result });
    const whole = { status: "done", payload: (await payloadOf(id)).payload as never, result };
    const before = await ownLandedVersion(whole, "units/u1/notes.md");
    await compact();
    const p = (await payloadOf(id)).payload as { files: Array<{ path: string; version?: string; text?: unknown }>; compacted: { whole: boolean; files: number; bytes: number }; summary: string; fromOpenEditor: boolean };
    expect(p.files).toEqual([{ path: "units/u1/notes.md", version: sha(t1) }, { path: "units/u1/old.md" }]);
    expect(p.compacted).toMatchObject({ v: 1, whole: false, files: 2 });
    expect(p.compacted.bytes).toBeGreaterThan(6000);
    expect([p.summary, p.fromOpenEditor]).toEqual(["Edited notes", true]);
    const after = await ownLandedVersion({ status: "done", payload: p as never, result }, "units/u1/notes.md");
    expect(after).toEqual(before);
    expect(after).toEqual({ version: sha(t1), commit: "b".repeat(40) });
    expect(await ownLandedVersion({ status: "done", payload: p as never, result }, "units/u1/old.md")).toBeNull();
    // The doc page's "saved at" fallback (doc/[...path]/page.tsx) still finds it.
    const { rows } = await db.query<{ id: string }>(
      `select id from public.write_queue where package_id = $1 and kind = 'sync' and status = 'done'
          and payload->'files' @> jsonb_build_array(jsonb_build_object('path', $2::text))`, [pkg, "units/u1/notes.md"]);
    expect(rows.map((r) => r.id)).toEqual([id]);
  });

  it("[QR.2] Door C's line, over and snapshot, and a course operation's op stay; a large op keeps its name and slug; texts of other kinds go", async () => {
    const pkg = await seedPackage(db, { owner });
    const files = [{ path: "units/u1/a.md", baseVersion: null, text: big(4000) }];
    const undo = await row(pkg, { kind: "system", status: "refused", daysAgo: 20, idem: "undo:abc", payload: { files, force: true, over: "c".repeat(40), line: null, snapshot: "before-github-1" } });
    const op = await row(pkg, { kind: "courseop", status: "done", daysAgo: 4, payload: { op: { op: "removeChapter", slug: "u2" }, pad: big(3000) } });
    const bigOp = await row(pkg, { kind: "courseop", status: "done", daysAgo: 4, payload: { op: { op: "setStatus", slug: "u3", paths: Array.from({ length: 200 }, (_, i) => `units/u3/p${i}.md`), status: "draft" } } });
    const cs = await row(pkg, { kind: "changeset", status: "done", daysAgo: 4, payload: { files, harness: { name: "coursewerk", version: "1.0.0" }, rightsCap: "co-author" } });
    await compact();
    const u = (await payloadOf(undo)).payload;
    expect(u).toMatchObject({ force: true, over: "c".repeat(40), line: null, snapshot: "before-github-1", files: [] });
    // doorCKey's test (door-c-loop.ts): the line is still there, null included.
    const { rows } = await db.query<{ same: boolean }>(`select (payload ? 'line' and (payload->>'line') is not distinct from null::text) as same from public.write_queue where id = $1`, [undo]);
    expect(rows[0]!.same).toBe(true);
    expect((await payloadOf(op)).payload).toMatchObject({ op: { op: "removeChapter", slug: "u2" } });
    expect((await payloadOf(op)).payload["pad"]).toBeUndefined();
    // committer-loop.ts raiseBothChanged's lookup.
    const { rows: rc } = await db.query<{ id: string }>(`select id from public.write_queue where package_id = $1 and kind = 'courseop' and status = 'done'
        and payload->'op'->>'op' = 'removeChapter' and payload->'op'->>'slug' = 'u2'`, [pkg]);
    expect(rc.map((r) => r.id)).toEqual([op]);
    expect((await payloadOf(bigOp)).payload["op"]).toEqual({ op: "setStatus", slug: "u3" });
    const c = (await payloadOf(cs)).payload;
    expect(c).toMatchObject({ files: [], harness: { name: "coursewerk", version: "1.0.0" }, rightsCap: "co-author", compacted: { files: 1, whole: false } });
  });

  it("[QR.2] a small payload is kept whole and only marked", async () => {
    const pkg = await seedPackage(db, { owner });
    const payload = { files: [{ path: "units/u1/s.md", baseVersion: null, text: "short" }], fromOpenEditor: false };
    const id = await row(pkg, { status: "done", daysAgo: 4, payload });
    await compact();
    const p = await payloadOf(id);
    expect(p.compacted_at).not.toBeNull();
    expect(p.payload).toMatchObject({ ...payload, compacted: { v: 1, whole: true, files: 1 } });
  });
});

describe("QR.3 a compacted row is never replayed", () => {
  it("[QR.3] a compacted row can't be made open again (CHECK), so no claim ever returns it", async () => {
    const pkg = await seedPackage(db, { owner });
    const id = await row(pkg, { status: "done", daysAgo: 4, payload: { files: [{ path: "units/u1/r.md", baseVersion: null, text: big(4000) }] } });
    await compact();
    for (const st of ["queued", "processing", "retry"]) {
      await expect(db.query(`update public.write_queue set status = $2 where id = $1`, [id, st])).rejects.toThrow(/write_queue_compacted_finished/);
    }
  });
});

describe("QR.4 authority", () => {
  it("[QR.4] members and anon can't call the retention functions", async () => {
    for (const r of ["authenticated", "anon"] as const) {
      await expect(asRole(db, r, () => db.query(`select public.write_queue_compact()`), owner)).rejects.toThrow();
      await expect(asRole(db, r, () => db.query(`select public.write_queue_stub('sync', '{}'::jsonb, now())`), owner)).rejects.toThrow();
    }
  });
});
