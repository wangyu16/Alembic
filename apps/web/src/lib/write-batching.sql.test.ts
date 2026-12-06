/**
 * Write batching (docs/specs/v3/write-batching-v3.md rule 1) over the real queue SQL (PGlite, service role, every
 * migration): `nextInBatch` claims only the row `committer_next` would return once the batch's rows are finished, and
 * only when it is a queued (or due) `sync` row; it claims it exactly as committer_next does, fenced on the lease. The
 * committer's batch then lands end to end over this SQL with one branch move.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { drainCourse, SqlQueueStore, type QueueStore, type WorkingRepo } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

let db: PGlite;
let owner: string;
const sql = { query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)) };

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
}, 180_000);
afterAll(async () => { await db?.close(); });

const syncRow = (pkg: string, idem: string, path: string, text: string, baseText: string | null = null) =>
  new SqlQueueStore(sql).insert({ packageId: pkg, kind: "sync", idem, actorId: owner, payload: { files: [{ path, baseVersion: baseText === null ? null : h(baseText), text }] } });
const statusOf = async (pkg: string) =>
  (await db.query<{ idem_key: string; status: string; attempts: number }>(`select idem_key, status, attempts from public.write_queue where package_id = $1 order by seq`, [pkg])).rows
    .map((r) => [r.idem_key, r.status, r.attempts]);

describe("the queue's batch claim (write-batching-v3 rule 1)", () => {
  it("[WB.6] claims consecutive queued saves in order, as committer_next would, and stops at any other kind of row", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    await syncRow(pkg, "b", "study-guide/b.md", "b\n");
    await store.insert({ packageId: pkg, kind: "courseop", idem: "op", actorId: owner, payload: { files: [], op: { op: "setDetails" } } });
    await syncRow(pkg, "c", "study-guide/c.md", "c\n");
    const fence = (await store.acquire(pkg, "w"))!;
    const first = (await store.next(pkg, "w", fence))!;
    const second = (await store.nextInBatch(pkg, "w", fence, [first.id]))!;
    expect(second.payload.files[0]!.path).toBe("study-guide/b.md");
    expect(second.attempts).toBe(1);
    expect(second.afterOutage).toBe(false);
    expect(await store.nextInBatch(pkg, "w", fence, [first.id, second.id])).toBeUndefined(); // the operation ends the batch
    expect(await statusOf(pkg)).toEqual([["sync:a", "processing", 1], ["sync:b", "processing", 1], ["courseop:op", "queued", 0], ["sync:c", "queued", 0]]);
  });

  it("[WB.6] a row that jumps the queue (priority) ends the batch; a stale lease claims nothing", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    await syncRow(pkg, "b", "study-guide/b.md", "b\n");
    const fence = (await store.acquire(pkg, "w"))!;
    const first = (await store.next(pkg, "w", fence))!;
    await store.insert({ packageId: pkg, kind: "system", idem: "urgent", payload: { files: [] }, priority: 1 });
    expect(await store.nextInBatch(pkg, "w", fence, [first.id])).toBeUndefined();
    await db.query(`update public.write_queue set status = 'done' where package_id = $1 and kind = 'system'`, [pkg]);
    expect(await store.nextInBatch(pkg, "w", String(Number(fence) + 1), [first.id])).toBeUndefined(); // not the live fence
    expect(await store.nextInBatch(pkg, "other", fence, [first.id])).toBeUndefined(); // not the holder
    expect((await statusOf(pkg))[1]).toEqual(["sync:b", "queued", 0]);
    expect((await store.nextInBatch(pkg, "w", fence, [first.id]))?.payload.files[0]!.path).toBe("study-guide/b.md");
  });

  it("[WB.6] a save waiting for a retry that isn't due, or one still marked as being processed, ends the batch", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    const b = await syncRow(pkg, "b", "study-guide/b.md", "b\n");
    const fence = (await store.acquire(pkg, "w"))!;
    const first = (await store.next(pkg, "w", fence))!;
    await db.query(`update public.write_queue set status = 'retry', next_attempt_at = now() + interval '1 hour' where id = $1`, [b]);
    expect(await store.nextInBatch(pkg, "w", fence, [first.id])).toBeUndefined();
    await db.query(`update public.write_queue set status = 'processing' where id = $1`, [b]);
    expect(await store.nextInBatch(pkg, "w", fence, [first.id])).toBeUndefined();
    await db.query(`update public.write_queue set status = 'retry', next_attempt_at = now() - interval '1 second' where id = $1`, [b]);
    expect((await store.nextInBatch(pkg, "w", fence, [first.id]))?.id).toBe(b);
  });

  it("[WB.10] an upload (a blob by id) or a move ends the batch; a save that deletes text still joins", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    await store.insert({ packageId: pkg, kind: "sync", idem: "up", actorId: owner, payload: { files: [{ path: "study-guide/figures/x.png", baseVersion: null, text: null, blob: { sha: "b".repeat(40), size: 9 }, baseBlob: null }] } });
    const fence = (await store.acquire(pkg, "w"))!;
    const first = (await store.next(pkg, "w", fence))!;
    expect(await store.nextInBatch(pkg, "w", fence, [first.id])).toBeUndefined();
    await db.query(`update public.write_queue set status = 'done' where package_id = $1 and idem_key = 'sync:up'`, [pkg]);
    await store.insert({ packageId: pkg, kind: "sync", idem: "mv", actorId: owner, payload: { files: [{ path: "study-guide/b.md", baseVersion: null, text: null, movedFrom: "study-guide/a.md", baseBlob: "c".repeat(40) }] } });
    expect(await store.nextInBatch(pkg, "w", fence, [first.id])).toBeUndefined();
    await db.query(`update public.write_queue set status = 'done' where package_id = $1 and idem_key = 'sync:mv'`, [pkg]);
    await store.insert({ packageId: pkg, kind: "sync", idem: "del", actorId: owner, payload: { files: [{ path: "study-guide/c.md", baseVersion: h("c\n"), text: null }] } });
    expect((await store.nextInBatch(pkg, "w", fence, [first.id]))?.payload.files[0]!.path).toBe("study-guide/c.md");
  });

  it("[WB.8] a claim given back is not counted: the row is queued again with its attempts as before; only this attempt's own claim", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    await syncRow(pkg, "a", "study-guide/a.md", "a\n");
    const b = await syncRow(pkg, "b", "study-guide/b.md", "b\n");
    const fence = (await store.acquire(pkg, "w"))!;
    const first = (await store.next(pkg, "w", fence))!;
    const second = (await store.nextInBatch(pkg, "w", fence, [first.id]))!;
    await store.release(second.id, "w", fence, second.attempts + 1); // not this attempt's: left alone
    await store.release(second.id, "w", String(Number(fence) + 1), second.attempts); // not the live fence: left alone
    expect((await statusOf(pkg))[1]).toEqual(["sync:b", "processing", 1]);
    await store.release(second.id, "w", fence, second.attempts);
    expect((await statusOf(pkg))[1]).toEqual(["sync:b", "queued", 0]);
    const { rows } = await db.query<{ abandons: number }>(`select abandons from public.write_queue where id = $1`, [b]);
    expect(rows[0]!.abandons).toBe(0);
  });

  it("[Door C] Alembic's last commit is the newest finished row's own last commit, never a head someone else made", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    expect(await store.lastOwnCommit(pkg)).toBeNull();
    const put = async (idem: string, result: unknown, ago: number) => {
      const id = await syncRow(pkg, idem, `study-guide/${idem}.md`, "x\n");
      await db.query(`update public.write_queue set status = 'done', result = $2::text::jsonb, finished_at = now() - make_interval(secs => $3) where id = $1`, [id, JSON.stringify(result), ago]);
    };
    await put("nochange", { head: "h-only", commits: [], files: [] }, 30);
    expect(await store.lastOwnCommit(pkg)).toBe("h-only"); // no row has commits: the old answer
    await put("own", { head: "h-batch", commits: ["k1", "t1"], files: [] }, 20);
    await put("recovered", { head: "someone-elses-push", at: "r1", commits: ["r1"], files: [], recovered: true }, 10);
    await put("later-nochange", { head: "someone-elses-push", commits: [], files: [] }, 5);
    expect(await store.lastOwnCommit(pkg)).toBe("r1");
    // The newest is a recovered row: the newest other row's commit comes with it (Door C keeps the newer on the branch).
    expect(await store.lastOwnCommits(pkg)).toEqual(["r1", "t1"]);
    await put("system-on-top", { head: "s1", commits: ["s1"], files: [] }, 2);
    expect(await store.lastOwnCommits(pkg)).toEqual(["s1"]);
  });

  it("[WB.1] a batch lands end to end over the queue SQL: one branch move, every row done with the batch's head and its own commit", async () => {
    const pkg = await seedPackage(db, { owner });
    const raw = new SqlQueueStore(sql);
    for (const x of ["a", "b", "c"]) await syncRow(pkg, x, `study-guide/${x}.md`, `${x}\n`);
    const commits = [{ sha: "c0", parent: null as string | null, files: new Map<string, string>(), message: "init" }];
    let head = "c0";
    let moves = 0;
    const by = (s: string) => commits.find((c) => c.sha === s)!;
    const repo: WorkingRepo = {
      async head() { return head; },
      async readFile(ref, p) { return by(ref).files.get(p) ?? null; },
      async recentCommits(n) { const out = []; for (let c: string | null = head; c && out.length < n; c = by(c).parent) out.push({ sha: c, message: by(c).message }); return out; },
      async commitChain() { throw new Error("a batch never moves the branch per row"); },
      async buildChain({ parent, steps }) {
        const shas: string[] = [];
        for (const s of steps) {
          const files = new Map(by(parent).files);
          for (const f of s.files) if ("content" in f) f.content === null ? files.delete(f.path) : files.set(f.path, f.content);
          const sha = `c${commits.length}`;
          commits.push({ sha, parent, files, message: s.message });
          shas.push(sha);
          parent = sha;
        }
        return { commitShas: shas, head: parent, tree: `t-${parent}` };
      },
      async moveRef({ expectedHead, to }) { if (head !== expectedHead) throw new Error("moved"); head = to; moves++; },
    };
    const store: QueueStore = { ...(raw as unknown as QueueStore), acquire: raw.acquire.bind(raw), next: raw.next.bind(raw), nextInBatch: raw.nextInBatch.bind(raw), finish: raw.finish.bind(raw), roleOf: raw.roleOf.bind(raw), claimCurrent: raw.claimCurrent.bind(raw), recordPlanned: raw.recordPlanned.bind(raw), changesetBlocked: raw.changesetBlocked.bind(raw), baseText: async () => undefined };
    expect(await drainCourse(pkg, "w", store, repo)).toBe(3);
    expect(moves).toBe(1);
    const { rows } = await db.query<{ status: string; result: { head: string; commits: string[]; at: string }; planned_shas: string[] }>(
      `select status, result, planned_shas from public.write_queue where package_id = $1 order by seq`, [pkg]);
    expect(rows.map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect(rows.map((r) => r.result.head)).toEqual([head, head, head]);
    expect(rows.map((r) => r.result.commits)).toEqual([["c1"], ["c2"], ["c3"]]);
    expect(rows.map((r) => r.result.at)).toEqual(["c1", "c2", "c3"]);
    expect(rows.map((r) => r.planned_shas)).toEqual([["c1"], ["c2"], ["c3"]]); // recorded before the move
  });
});
