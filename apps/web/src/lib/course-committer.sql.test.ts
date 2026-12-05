/**
 * The course committer end to end over the real queue SQL (migrations
 * 0036–0037, PGlite, service role) and a fake working repo: insert → drain →
 * commits → recorded results; removal and bans honoured at execution.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { drainCourse, SqlQueueStore, type QueueStore, type WorkingRepo } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

let db: PGlite;
let owner: string;
let co: string;

/** Every SQL call as the service role, like the worker. */
const sql = {
  query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)),
};

/** `hex`: commit ids as GitHub's (40 hex: the line keeps only such ids). */
const idOf = (n: number, hex: boolean) => (hex ? createHash("sha1").update(`c${n}`).digest("hex") : `c${n}`);
function fakeRepo(initial: Record<string, string>, hex = false): WorkingRepo & { file(p: string): string | null; moves: number; headId(): string } {
  const commits = [{ sha: idOf(0, hex), parent: null as string | null, files: new Map(Object.entries(initial)), message: "init", alembic: false }];
  let head = idOf(0, hex);
  const by = (s: string) => commits.find((c) => c.sha === s)!;
  return {
    moves: 0,
    async head() { return head; },
    async readFile(ref, p) { return by(ref).files.get(p) ?? null; },
    async recentCommits(n) { const out = []; let c: string | null = head; while (c && out.length < n) { const x = by(c); out.push({ sha: x.sha, message: x.message, byAlembic: x.alembic }); c = x.parent; } return out; },
    async commitChain({ expectedHead, steps, beforeMove }) {
      if (expectedHead !== head) throw new Error("moved");
      let parent = head; let files = new Map(by(head).files); const shas: string[] = []; const staged: typeof commits = [];
      for (const s of steps) { files = new Map(files); for (const f of s.files) "blobSha" in f ? files.set(f.path, `blob:${f.blobSha}`) : f.content === null ? files.delete(f.path) : files.set(f.path, f.content); const sha = idOf(commits.length + staged.length, hex); staged.push({ sha, parent, files, message: s.message, alembic: false }); shas.push(sha); parent = sha; }
      await beforeMove?.(shas);
      commits.push(...staged);
      head = parent; this.moves++; return { commitShas: shas, head };
    },
    file(p) { return by(head).files.get(p) ?? null; },
    headId() { return head; },
  };
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  co = await seedUser(db, "co");
}, 90_000);
afterAll(async () => { await db?.close(); });

describe("committer over the real queue SQL", () => {
  it("drains in order, commits, and records results", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    const base = "# A\n\n## S1\n\nx\n\n## S2\n\ny\n";
    const full: QueueStore = { ...store, acquire: store.acquire.bind(store), next: store.next.bind(store), finish: store.finish.bind(store), roleOf: store.roleOf.bind(store), changesetBlocked: store.changesetBlocked.bind(store), baseText: async (_p, _path, v) => (v === h(base) ? base : undefined) };
    const repo = fakeRepo({ "study-guide/a.md": base });
    const a = await store.insert({ packageId: pkg, kind: "sync", idem: "a", actorId: owner, payload: { files: [{ path: "study-guide/a.md", baseVersion: h(base), text: base.replace("x", "X") }], fromOpenEditor: true } });
    const b = await store.insert({ packageId: pkg, kind: "sync", idem: "b", actorId: owner, payload: { files: [{ path: "study-guide/a.md", baseVersion: h(base), text: base.replace("y", "Y") }], fromOpenEditor: true } });
    expect(await drainCourse(pkg, "w1", full, repo)).toBe(2);
    expect(repo.file("study-guide/a.md")).toBe(base.replace("x", "X").replace("y", "Y"));
    const { rows } = await db.query<{ id: string; status: string; result: { files: Array<{ outcome: string }> } }>(
      `select id, status, result from public.write_queue where package_id = $1 order by seq`, [pkg]);
    expect(rows.map((r) => [r.id, r.status])).toEqual([[a, "done"], [b, "done"]]);
    expect(rows[1]!.result.files[0]!.outcome).toBe("combined");
  });

  it("a member removed after queueing is refused at execution; nothing is committed", async () => {
    const pkg = await seedPackage(db, { owner });
    await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'co-author')`, [pkg, co]);
    const store = new SqlQueueStore(sql);
    const repo = fakeRepo({ "study-guide/a.md": "x" });
    await store.insert({ packageId: pkg, kind: "sync", idem: "c", actorId: co, payload: { files: [{ path: "study-guide/a.md", baseVersion: h("x"), text: "y" }] } });
    await db.query(`delete from public.course_members where package_id = $1 and user_id = $2`, [pkg, co]);
    const full: QueueStore = { acquire: store.acquire.bind(store), next: store.next.bind(store), finish: store.finish.bind(store), roleOf: store.roleOf.bind(store), changesetBlocked: store.changesetBlocked.bind(store), baseText: async () => undefined };
    await drainCourse(pkg, "w1", full, repo);
    const { rows } = await db.query<{ status: string }>(`select status from public.write_queue where package_id = $1`, [pkg]);
    expect(rows[0]!.status).toBe("refused");
    expect(repo.moves).toBe(0);
  });

  it("a banned owner has no role at execution", async () => {
    const u = await seedUser(db, "banned-owner");
    const pkg = await seedPackage(db, { owner: u });
    await db.query(`update auth.users set banned_until = now() + interval '1 day' where id = $1`, [u]);
    const store = new SqlQueueStore(sql);
    expect(await store.roleOf(pkg, u)).toBe("none");
    expect(await store.roleOf(pkg, owner)).toBe("none");
  });

  it("a second worker can't drain a course while the first holds the lease", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    expect(await store.acquire(pkg, "w1")).not.toBeNull();
    const repo = fakeRepo({});
    const full: QueueStore = { acquire: store.acquire.bind(store), next: store.next.bind(store), finish: store.finish.bind(store), roleOf: store.roleOf.bind(store), changesetBlocked: store.changesetBlocked.bind(store), baseText: async () => undefined };
    expect(await drainCourse(pkg, "w2", full, repo)).toBe(0);
  });
});

describe("waiting for Door C over the real queue SQL (door-c-v3 §2, G5 r2)", () => {
  it("[DC.13] a held save gives its attempt back, waits 30 s each time, and hurries Door C's look at the course (M-C, L-C)", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    // The line is not the branch's head: a change made on GitHub Door C hasn't judged yet.
    const held: QueueStore = Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined });
    const repo = Object.assign(fakeRepo({ "study-guide/a.md": "# A\n" }), { isAncestor: async () => false });
    await sql.query(`insert into public.course_watch (package_id, swept_at, line_head) values ($1, now() - interval '10 minutes', $2)`, [pkg, "a".repeat(40)]);
    const id = await store.insert({ packageId: pkg, kind: "sync", idem: "held", actorId: owner, payload: { files: [{ path: "study-guide/b.md", baseVersion: null, text: "# B\n" }], fromOpenEditor: true } });
    for (let n = 0; n < 5; n++) {
      await sql.query(`update public.write_queue set next_attempt_at = now() where id = $1`, [id]);
      await drainCourse(pkg, "w1", held, repo);
    }
    const row = (await sql.query<{ status: string; attempts: number; last_error: string; wait: number }>(
      `select status, attempts, last_error, extract(epoch from next_attempt_at - now())::int as wait from public.write_queue where id = $1`, [id])).rows[0]!;
    expect(row).toMatchObject({ status: "retry", attempts: 0, last_error: "waiting while changes made on GitHub are checked" });
    expect(row.wait).toBeGreaterThan(20);
    expect(row.wait).toBeLessThanOrEqual(30);
    expect(repo.moves).toBe(0);
    // Monitoring sees the wait from its first hold (G5 r3 L-1): held_since stays while it is held.
    const since = (await sql.query<{ age: number }>(`select extract(epoch from now() - held_since)::int as age from public.write_queue where id = $1`, [id])).rows[0]!;
    expect(since.age).toBeGreaterThanOrEqual(0);
    // The sweep looks at the course next pass (at most once a minute from holds).
    expect((await sql.query<{ swept_at: string | null }>(`select swept_at from public.course_watch where package_id = $1`, [pkg])).rows[0]!.swept_at).toBeNull();
    await sql.query(`update public.course_watch set swept_at = now() - interval '30 seconds' where package_id = $1`, [pkg]);
    await sql.query(`update public.write_queue set next_attempt_at = now() where id = $1`, [id]);
    await drainCourse(pkg, "w1", held, repo);
    expect((await sql.query<{ swept_at: string | null }>(`select swept_at from public.course_watch where package_id = $1`, [pkg])).rows[0]!.swept_at).not.toBeNull();
  });
});

describe("Door C undo (system rows with force)", () => {
  it("restores exactly the last accepted state, ahead of other rows; the flag does nothing on a sync row", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    const full: QueueStore = { acquire: store.acquire.bind(store), next: store.next.bind(store), finish: store.finish.bind(store), roleOf: store.roleOf.bind(store), changesetBlocked: store.changesetBlocked.bind(store), baseText: async () => undefined };
    const repo = fakeRepo({ "study-guide/a.md": "kept\n", ".alembic/state.json": "{\"pushed\":true}", "random/x.txt": "pushed" });
    // A member's sync claiming force is just a sync (a different base → both changed, not forced).
    await store.insert({ packageId: pkg, kind: "sync", idem: "s1", actorId: owner, payload: { files: [{ path: "study-guide/a.md", baseVersion: h("old\n"), text: "mine\n" }], force: true } });
    // The undo row: restore .alembic/state.json, delete the unclassifiable file.
    await store.insert({ packageId: pkg, kind: "system", idem: "undo:abc", priority: 1, payload: { files: [
      { path: ".alembic/state.json", baseVersion: null, text: "{\"alembic\":true}" },
      { path: "random/x.txt", baseVersion: null, text: null },
    ], force: true } });
    expect(await drainCourse(pkg, "w1", full, repo)).toBe(2);
    expect(repo.file(".alembic/state.json")).toBe("{\"alembic\":true}");
    expect(repo.file("random/x.txt")).toBeNull();
    const { rows } = await db.query<{ kind: string; status: string; outcome: string }>(
      `select kind, status, result->'files'->0->>'outcome' as outcome from public.write_queue where package_id = $1 order by priority desc, seq`, [pkg]);
    expect(rows).toEqual([
      { kind: "system", status: "done", outcome: "landed" },
      { kind: "sync", status: "done", outcome: "both-changed" },
    ]);
  });
});

describe("the line over the real queue SQL (door-c-v3 §2, G5 r3)", () => {
  it("[DC.24] line_head changes only by compare-and-set; a new course's first version is its line; the committer moves it to each row's commit", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    expect(await store.line(pkg)).toEqual({ head: null, own: null });
    const a = "a".repeat(40), b = "b".repeat(40), c = "c".repeat(40);
    await store.recordOwnCommit(pkg, a, "first");
    expect(await store.line(pkg)).toEqual({ head: a, own: null });
    expect(await store.advanceLine(pkg, null, b)).toBe(false); // there is one: not from null
    expect(await store.advanceLine(pkg, b, c)).toBe(false); // not from where it isn't
    expect(await store.advanceLine(pkg, a, b)).toBe(true);
    expect((await store.line(pkg))!.head).toBe(b);
    // The committer builds only on the line, and moves it to its commit.
    const repo = fakeRepo({ "study-guide/a.md": "# A\n" }, true);
    const q: QueueStore = Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined });
    await sql.query(`delete from public.write_queue where package_id = $1`, [pkg]);
    await sql.query(`update public.course_watch set line_head = null where package_id = $1`, [pkg]); // no line yet, no own commit: built on
    await store.insert({ packageId: pkg, kind: "sync", idem: "l1", actorId: owner, payload: { files: [{ path: "study-guide/b.md", baseVersion: null, text: "# B\n" }], fromOpenEditor: true } });
    await drainCourse(pkg, "w1", q, repo);
    expect(repo.moves).toBe(1);
    expect((await store.line(pkg))!.head).toBe(repo.headId());
  });

  it("[DC.25] a held row at the front never keeps Door C's own row (over the head) waiting behind it: that row is claimed out of order and lands", async () => {
    const pkg = await seedPackage(db, { owner });
    const store = new SqlQueueStore(sql);
    const q: QueueStore = Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined });
    const repo = Object.assign(fakeRepo({ "study-guide/a.md": "# A\n" }, true), { isAncestor: async () => false });
    const c0 = repo.headId();
    await sql.query(`insert into public.course_watch (package_id, line_head) values ($1, $2)`, [pkg, "a".repeat(40)]);
    // Publish's drift row (priority 1) first, then Door C's restore over the head the course is at.
    await store.insert({ packageId: pkg, kind: "system", idem: "drift:x", priority: 1, payload: { files: [{ path: "study-guide/a.md", baseVersion: null, text: "# Drift\n" }] } });
    await store.insert({ packageId: pkg, kind: "system", idem: `undo:${c0}`, priority: 1, payload: { files: [{ path: "study-guide/a.md", baseVersion: null, text: "# Put back\n" }], force: true, over: c0 } });
    await drainCourse(pkg, "w1", q, repo);
    const st = (await sql.query<{ idem_key: string; status: string }>(`select idem_key, status from public.write_queue where package_id = $1 order by seq`, [pkg])).rows;
    expect(st).toEqual([{ idem_key: "system:drift:x", status: "retry" }, { idem_key: `system:undo:${c0}`, status: "done" }]);
    expect(repo.file("study-guide/a.md")).toBe("# Put back\n");
    expect((await store.line(pkg))!.head).toBe(repo.headId());
    // Now on the line: the drift row goes.
    await sql.query(`update public.write_queue set next_attempt_at = now() where package_id = $1`, [pkg]);
    await drainCourse(pkg, "w1", q, repo);
    expect((await sql.query<{ status: string }>(`select status from public.write_queue where idem_key = 'system:drift:x' and package_id = $1`, [pkg])).rows[0]!.status).toBe("done");
  });
});
