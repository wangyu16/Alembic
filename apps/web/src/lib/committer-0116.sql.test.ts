/**
 * Migration 0116 (save speed, second batch; queue-and-jobs-v3 §3.1): committer_take (the lease and the next claim in
 * one call) and committer_finish_landed (the finish and the row's landed versions in one call), both under the same
 * fences as the calls they merge; the store's one-statement claims check and fenced record; and the store working the
 * old way while 0116 is not applied. PGlite, every migration (and every migration before 0116 for the fallback).
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { forget0116, SqlQueueStore, type SqlClient } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

const V1 = createHash("sha256").update("one").digest("hex");
const V2 = createHash("sha256").update("two").digest("hex");
let db: PGlite;
let owner: string;
let sql: SqlClient;
const clientFor = (d: PGlite): SqlClient => {
  let chain: Promise<unknown> = Promise.resolve();
  return { query: <T,>(text: string, params?: unknown[]) => { const run = chain.then(() => asRole(d, "service_role", () => d.query<T>(text, params))); chain = run.catch(() => {}); return run.then((r) => ({ rows: r.rows })); } };
};

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "yu");
  sql = clientFor(db);
}, 400_000);
afterAll(async () => { await db?.close(); });

async function courseWithRow(d: PGlite, s: SqlClient, user: string) {
  const pkg = await seedPackage(d, { owner: user });
  const store = new SqlQueueStore(s);
  const id = await store.insert({ packageId: pkg, kind: "sync", idem: randomUUID(), actorId: user, payload: { files: [{ path: "pages/a.md", baseVersion: null, text: "a\n" }] } });
  return { pkg, store, id };
}
const expire = (d: PGlite, pkg: string) => d.query(`update public.course_committer set lease_until = now() - interval '1 second' where package_id = $1`, [pkg]);

describe("committer_take (0116)", () => {
  it("[SP.9] takes the lease and claims the next row in one call, as acquire then next; a fence that is no longer the lease's claims nothing", async () => {
    forget0116();
    const { pkg, store, id } = await courseWithRow(db, sql, owner);
    const t = await store.acquireNext(pkg, "w1", null);
    expect(t.fence).toBe("1");
    expect(t.row?.id).toBe(id);
    expect(t.row?.attempts).toBe(1);
    expect(t.row?.afterOutage).toBe(false);
    // Another holder can't take a live lease, and claims nothing.
    expect(await store.acquireNext(pkg, "w2", null)).toEqual({ fence: null });
    // The lease lapses; the same worker comes back with its old fence: a new fence, nothing claimed (it stops).
    await expire(db, pkg);
    const again = await store.acquireNext(pkg, "w1", "1");
    expect(again.fence).toBe("2");
    expect(again.row).toBeUndefined();
    const { rows } = await db.query<{ status: string; attempts: number }>(`select status, attempts from public.write_queue where id = $1`, [id]);
    expect(rows[0]).toEqual({ status: "processing", attempts: 1 });
    // A new drain reclaims the abandoned row: an abandonment counted, the outage mark set (as committer_next).
    await expire(db, pkg);
    const re = await store.acquireNext(pkg, "w3", null);
    expect(re.row?.id).toBe(id);
    expect(re.row?.abandons).toBe(1);
    expect(re.row?.afterOutage).toBe(true);
  });

  it("[SP.9] only the service role may call it", async () => {
    const pkg = await seedPackage(db, { owner });
    await expect(asRole(db, "authenticated", () => db.query(`select * from public.committer_take($1, 'x', null)`, [pkg]))).rejects.toThrow();
    await expect(asRole(db, "authenticated", () => db.query(`select public.committer_finish_landed(gen_random_uuid(), 'x', 1, 'done')`))).rejects.toThrow();
  });
});

describe("committer_finish_landed (0116)", () => {
  it("[SP.9] finishes the row and records its versions in one transaction; a lost lease records neither", async () => {
    forget0116();
    const { pkg, store, id } = await courseWithRow(db, sql, owner);
    const t = await store.acquireNext(pkg, "w1", null);
    const commit = "c".repeat(40);
    // The lease lapsed and was taken: nothing is recorded.
    await expire(db, pkg);
    await store.acquire(pkg, "w2");
    await expect(store.finish({ id, holder: "w1", fence: t.fence!, status: "done", result: { head: commit, commits: [commit], files: [] }, versions: [{ path: "pages/a.md", version: V1, commit }] })).rejects.toThrow(/lease lost/);
    expect((await db.query(`select 1 from public.doc_versions where package_id = $1`, [pkg])).rows).toHaveLength(0);
    expect((await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [id])).rows[0]?.status).toBe("processing");
    // The holder now: done, and both versions recorded (a repeated pair once).
    await expire(db, pkg);
    const t2 = await store.acquireNext(pkg, "w3", null);
    await store.finish({ id, holder: "w3", fence: t2.fence!, status: "done", result: { head: commit, commits: [commit], files: [] },
      versions: [{ path: "pages/a.md", version: V1, commit }, { path: "pages/a.md", version: V1, commit }, { path: "pages/b.md", version: V2, commit }] });
    const { rows } = await db.query<{ path: string; commit_sha: string }>(`select path, commit_sha from public.doc_versions where package_id = $1 order by path`, [pkg]);
    expect(rows).toEqual([{ path: "pages/a.md", commit_sha: commit }, { path: "pages/b.md", commit_sha: commit }]);
    expect((await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [id])).rows[0]?.status).toBe("done");
  });

  it("[SP.9] a version the page had before moves to the new commit (open editors hear of it, §22.6 #1)", async () => {
    forget0116();
    const { pkg, store, id } = await courseWithRow(db, sql, owner);
    await db.query(`insert into public.doc_versions (package_id, path, version, commit_sha, recorded_at) values ($1, 'pages/a.md', $3, $2, now() - interval '1 day')`, [pkg, "a".repeat(40), V1]);
    const t = await store.acquireNext(pkg, "w1", null);
    await store.finish({ id, holder: "w1", fence: t.fence!, status: "done", result: { head: "b".repeat(40), commits: [], files: [] }, versions: [{ path: "pages/a.md", version: V1, commit: "b".repeat(40) }] });
    const { rows } = await db.query<{ commit_sha: string; fresh: boolean }>(`select commit_sha, recorded_at > now() - interval '1 minute' as fresh from public.doc_versions where package_id = $1`, [pkg]);
    expect(rows).toEqual([{ commit_sha: "b".repeat(40), fresh: true }]);
  });

  it("[SP.9] a version that can't be recorded never undoes the finish (self-audit M2): the row is done, the error reaches the worker as before", async () => {
    forget0116();
    const { pkg, store, id } = await courseWithRow(db, sql, owner);
    const t = await store.acquireNext(pkg, "w1", null);
    const commit = "e".repeat(40);
    await expect(store.finish({ id, holder: "w1", fence: t.fence!, status: "done", result: { head: commit, commits: [commit], files: [] }, versions: [{ path: "pages/a.md", version: "not-a-version", commit }] })).rejects.toThrow(/doc_versions/);
    expect((await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [id])).rows[0]?.status).toBe("done");
    const direct = await asRole(db, "service_role", () => db.query<{ ok: boolean }>(`select public.committer_finish_landed($1, 'w1', $2, 'done', null, null, null, $3::jsonb) as ok`, [id, t.fence, JSON.stringify([{ path: "p", version: "bad", commit }])]).catch((e: Error) => e));
    expect(direct).toBeInstanceOf(Error); // finished already: committer_finish refuses a row not being processed (unchanged)
  });

  it("[SP.9] a retry ends a wait for Door C (held_since cleared), as the separate statement did", async () => {
    forget0116();
    const { pkg, store, id } = await courseWithRow(db, sql, owner);
    const t = await store.acquireNext(pkg, "w1", null);
    await db.query(`update public.write_queue set held_since = now() where id = $1`, [id]);
    await store.finish({ id, holder: "w1", fence: t.fence!, status: "retry", error: "x", retryAfterSeconds: 1 });
    const { rows } = await db.query<{ status: string; held: boolean }>(`select status, held_since is not null as held from public.write_queue where id = $1`, [id]);
    expect(rows[0]).toEqual({ status: "retry", held: false });
  });
});

describe("the store's fenced record and claims check (queue-and-jobs-v3 §3.1, Invariant P)", () => {
  it("[SP.6] a stale holder's record after the new claim is refused (false, nothing recorded); one made before it is read by the new claim", async () => {
    forget0116();
    const { pkg, store, id } = await courseWithRow(db, sql, owner);
    const a = await store.acquireNext(pkg, "A", null);
    // Recorded while A's claim is current: the next claim reads it.
    expect(await store.recordPlannedIfCurrent(id, "A", a.fence!, 1, ["1".repeat(40)])).toBe(true);
    await expire(db, pkg);
    const b = await store.acquireNext(pkg, "B", null);
    expect(b.row?.plannedShas).toEqual(["1".repeat(40)]);
    // After B's claim, A's record is refused and nothing is added; A's claims check says no.
    expect(await store.recordPlannedIfCurrent(id, "A", a.fence!, 1, ["2".repeat(40)])).toBe(false);
    expect(await store.claimsCurrent([{ id, attempts: 1 }], "A", a.fence!)).toBe(false);
    const { rows } = await db.query<{ planned_shas: string[] }>(`select planned_shas from public.write_queue where id = $1`, [id]);
    expect(rows[0]?.planned_shas).toEqual(["1".repeat(40)]);
    // B's own claim is current; one stale row among several makes the whole check say no.
    expect(await store.claimsCurrent([{ id, attempts: 2 }], "B", b.fence!)).toBe(true);
    expect(await store.claimsCurrent([{ id, attempts: 2 }, { id, attempts: 1 }], "B", b.fence!)).toBe(false);
    // A lapsed lease (not yet taken by anyone): no claim is current, no record is made.
    await expire(db, pkg);
    expect(await store.claimsCurrent([{ id, attempts: 2 }], "B", b.fence!)).toBe(false);
    expect(await store.recordPlannedIfCurrent(id, "B", b.fence!, 2, ["3".repeat(40)])).toBe(false);
  });
});

describe("before 0116 (the worker deployed first)", () => {
  it("[SP.9] the store takes, records and finishes the old way: same rows, same versions", async () => {
    const old = await freshDatabase({ before: "0116" });
    try {
      forget0116();
      const user = await seedUser(old, "old");
      const s = clientFor(old);
      const { pkg, store, id } = await courseWithRow(old, s, user);
      const t = await store.acquireNext(pkg, "w1", null);
      expect(t.row?.id).toBe(id);
      expect(t.row?.afterOutage).toBe(false);
      const commit = "d".repeat(40);
      await store.finish({ id, holder: "w1", fence: t.fence!, status: "done", result: { head: commit, commits: [commit], files: [] }, versions: [{ path: "pages/a.md", version: V1, commit }] });
      expect((await old.query<{ status: string }>(`select status from public.write_queue where id = $1`, [id])).rows[0]?.status).toBe("done");
      expect((await old.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1`, [pkg])).rows).toEqual([{ commit_sha: commit }]);
      expect(await store.acquireNext(pkg, "w1", t.fence)).toEqual({ fence: t.fence });
    } finally {
      forget0116();
      await old.close();
    }
  }, 400_000);
});
