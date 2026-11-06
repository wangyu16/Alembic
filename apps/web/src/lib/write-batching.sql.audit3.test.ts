/* AUDIT ROUND 3 of write-batching-v3 over the real queue SQL (PGlite, every migration). Each test asserts the CORRECT
 * behaviour; a failing test is a finding. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { SqlQueueStore } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

let db: PGlite;
let owner: string;
const sql = { query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)) };
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
}, 180_000);
afterAll(async () => { await db?.close(); });

const syncRow = (pkg: string, idem: string, path: string, text: string) =>
  new SqlQueueStore(sql).insert({ packageId: pkg, kind: "sync", idem, actorId: owner, payload: { files: [{ path, baseVersion: null, text }], fromOpenEditor: true } });

describe("AUDIT round 3 (SQL)", () => {
  it("[C6] a save queued behind a retried save is 'after an outage' when claimed into a batch, exactly as one by one", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    const fence = (await store.acquire(pkg, "w"))!;
    const a1 = (await store.next(pkg, "w", fence))!;
    await store.finish({ id: a1.id, holder: "w", fence, status: "retry", error: "GitHub is not responding", retryAfterSeconds: 0 }); // the outage
    await pause(30);
    await syncRow(pkg, "b", "study-guide/b.md", "b\n"); // typed during the outage, queued behind a
    await pause(30);
    const a2 = (await store.next(pkg, "w", fence))!; // a's retry is due
    expect(a2.attempts).toBe(2);
    const inBatch = (await store.nextInBatch(pkg, "w", fence, [a2.id]))!;
    // One by one: a finishes first (attempts 2 > 1 moves the outage mark), then b is claimed.
    await store.release(inBatch.id, "w", fence, inBatch.attempts);
    await store.finish({ id: a2.id, holder: "w", fence, status: "done", result: { head: "x", commits: [], files: [] } });
    const alone = (await store.next(pkg, "w", fence))!;
    expect(alone.afterOutage).toBe(true);
    expect(inBatch.afterOutage).toBe(alone.afterOutage); // FAILS: false in a batch → fromOpenEditor kept → the typist's text goes on top
  }, 60_000);

  it("[C7 sound] a claim given back after the lease ran out is left alone (no negative or double decrement); the next holder counts it abandoned", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    await syncRow(pkg, "b", "study-guide/b.md", "b\n");
    const fence = (await store.acquire(pkg, "w"))!;
    const a = (await store.next(pkg, "w", fence))!;
    const b = (await store.nextInBatch(pkg, "w", fence, [a.id]))!;
    await store.release(b.id, "w", fence, b.attempts);
    await store.release(b.id, "w", fence, b.attempts); // twice: the second finds nothing to give back
    let row = (await db.query<{ status: string; attempts: number }>(`select status, attempts from public.write_queue where id = $1`, [b.id])).rows[0]!;
    expect(row).toEqual({ status: "queued", attempts: 0 });
    const b2 = (await store.nextInBatch(pkg, "w", fence, [a.id]))!;
    await db.query(`update public.course_committer set lease_until = now() - interval '1 second' where package_id = $1`, [pkg]);
    await store.release(b2.id, "w", fence, b2.attempts); // lease gone: left alone
    row = (await db.query<{ status: string; attempts: number }>(`select status, attempts from public.write_queue where id = $1`, [b2.id])).rows[0]!;
    expect(row).toEqual({ status: "processing", attempts: 1 });
    const f2 = (await store.acquire(pkg, "w2"))!;
    await store.next(pkg, "w2", f2); // a (abandoned)
    await store.release(b2.id, "w", fence, b2.attempts); // the old holder, after the takeover: left alone
    row = (await db.query<{ status: string; attempts: number }>(`select status, attempts from public.write_queue where id = $1`, [b2.id])).rows[0]!;
    expect(row).toEqual({ status: "processing", attempts: 1 });
  }, 60_000);

  it("[C8 sound] the harness waiting check matches how queue_insert stores the key (kind-prefixed idem_key)", async () => {
    const pkg = await seedPackage(db, { owner });
    await new SqlQueueStore(sql).insert({ packageId: pkg, kind: "system", idem: "harness:oer-course:1.2.3:row-1", payload: { files: [] } });
    const { rows } = await sql.query<{ n: number }>(
      `select count(*)::int as n from public.write_queue where package_id = $1 and kind = 'system' and idem_key like 'system:harness:%' and status in ('queued', 'processing', 'retry')`, [pkg]);
    expect(rows[0]!.n).toBe(1);
  }, 60_000);
});
