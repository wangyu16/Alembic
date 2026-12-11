/**
 * Applying a course's waiting saves together (docs/specs/v3/write-batching-v3.md): one claim per test of its
 * Verification section, each adversarial where it can be. The fakes follow course-committer.test.ts (a fake working
 * repo with a guarded ref, an in-memory queue), extended with what batching uses (building commits without moving the
 * branch, one guarded move, claims, planned commits) and a GitHub call counter that charges each repo operation what
 * the real adapter (github-bridge client.ts) spends on it. The queue mirrors the worker: when a row finishes done it
 * records the versions it wrote (doc_versions) at the row's own commit, and baseText answers from those records.
 */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Role } from "@alembic/package-contract";
import { BATCH_MAX, DOOR_C_SUPERSEDED, drainCourse, HeadMoved, MAX_ATTEMPTS, processRow, WAITING_FOR_DOOR_C, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const sg = (...s: string[]) => "# T\n\n" + s.map((x, i) => `## S${i}\n\n${x}\n\n`).join("");
const P = "pkg-1";
const G = "study-guide/gases.md";
const base = sg("one", "two", "three");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Commit = { sha: string; parent: string | null; files: Map<string, string>; message: string };

class FakeRepo implements WorkingRepo {
  commits: Commit[] = [];
  headSha = "c0";
  refMoves = 0;
  /** GitHub calls, charged as client.ts spends them. */
  gh = 0;
  /** Runs right before the branch would move (simulate a push, a crash...). */
  onMove?: () => void | Promise<void>;
  moveError?: Error;
  /** Simulated latency of building commits (ms). */
  buildDelay = 0;
  readDelay = new Map<string, number>();
  constructor(initial: Record<string, string>, batching: boolean) {
    this.commits.push({ sha: "c0", parent: null, files: new Map(Object.entries(initial)), message: "init" });
    if (!batching) {
      // One by one: the committer must not batch (the repo can't build without moving).
      (this as { buildChain?: unknown }).buildChain = undefined;
      (this as { moveRef?: unknown }).moveRef = undefined;
    }
  }
  byId(sha: string) {
    const c = this.commits.find((x) => x.sha === sha);
    if (!c) throw Object.assign(new Error("Not Found"), { status: 404 });
    return c;
  }
  async head() { this.gh++; return this.headSha; }
  async readFile(ref: string, path: string) {
    this.gh++;
    const d = this.readDelay.get(path);
    if (d) await sleep(d);
    return this.byId(ref).files.get(path) ?? null;
  }
  async listPaths(ref: string) { this.gh++; return [...this.byId(ref).files.keys()]; }
  async treeAt(ref: string) {
    this.gh++;
    const out = new Map<string, { sha: string; mode: string }>();
    for (const [p, t] of this.byId(ref).files) out.set(p, { sha: createHash("sha1").update(t).digest("hex"), mode: "100644" });
    return out;
  }
  async recentCommits(limit: number) {
    this.gh++;
    const out = [];
    for (let c: string | null = this.headSha; c && out.length < limit; c = this.byId(c).parent) out.push({ sha: c, message: this.byId(c).message });
    return out; // like the real adapter: never claims byAlembic
  }
  private build(parent: string, steps: Array<{ message: string; files: ChainEntry[] }>) {
    let files = new Map(this.byId(parent).files);
    const shas: string[] = [];
    for (const step of steps) {
      files = new Map(files);
      for (const f of step.files) {
        if ("blobSha" in f) files.set(f.path, `blob:${f.blobSha}`);
        else if (f.content === null) files.delete(f.path);
        else files.set(f.path, f.content);
      }
      const sha = `c${this.commits.length}`;
      this.commits.push({ sha, parent, files, message: step.message }); // a real object, not on the branch yet
      shas.push(sha);
      parent = sha;
    }
    return { shas, head: parent };
  }
  async commitChain(input: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }>; beforeMove?: (shas: string[]) => Promise<void> }) {
    this.gh += 1 + 2 * input.steps.length; // read the base commit; a tree and a commit per step
    const { shas, head } = this.build(input.expectedHead, input.steps);
    await input.beforeMove?.(shas);
    await this.move(input.expectedHead, head);
    return { commitShas: shas, head };
  }
  async buildChain(input: { parent: string; parentTree?: string; steps: Array<{ message: string; files: ChainEntry[] }> }) {
    if (this.buildDelay) await sleep(this.buildDelay);
    if (input.parentTree !== undefined && input.parentTree !== `t-${input.parent}`) throw new Error(`wrong parent tree ${input.parentTree} for ${input.parent}`);
    this.gh += (input.parentTree === undefined ? 1 : 0) + 2 * input.steps.length;
    const { shas, head } = this.build(input.parent, input.steps);
    return { commitShas: shas, head, tree: `t-${head}` };
  }
  async moveRef(input: { expectedHead: string; to: string; signal?: AbortSignal }) {
    await this.move(input.expectedHead, input.to, input.signal);
  }
  private async move(expected: string, to: string, signal?: AbortSignal) {
    this.gh += 2; // re-read the ref, PATCH it
    await this.onMove?.();
    if (this.moveError) throw this.moveError;
    if (this.headSha !== expected) throw new HeadMoved();
    if (signal?.aborted) throw new Error("aborted before the ref move");
    let c: string | null = to; // fast-forward only
    while (c && c !== expected) c = this.byId(c).parent;
    if (c !== expected) throw new HeadMoved();
    this.headSha = to;
    this.refMoves++;
  }
  /** Someone pushes on GitHub. */
  push(files: Record<string, string>) {
    const next = new Map(this.byId(this.headSha).files);
    for (const [p, t] of Object.entries(files)) next.set(p, t);
    const sha = `c${this.commits.length}`;
    this.commits.push({ sha, parent: this.headSha, files: next, message: "outside" });
    this.headSha = sha;
  }
  file(path: string) { return this.byId(this.headSha).files.get(path) ?? null; }
  async isAncestor(commit: string, head: string) {
    this.gh++;
    for (let c: string | null = head; c; c = this.byId(c).parent) if (c === commit) return true;
    return false;
  }
  async commitMessage(sha: string) { this.gh++; return this.byId(sha).message; }
  /** The branch's history, oldest first: what History shows. */
  history() {
    const out: Array<{ message: string; files: Record<string, string> }> = [];
    for (let c: string | null = this.headSha; c; c = this.byId(c).parent) out.unshift({ message: this.byId(c).message, files: Object.fromEntries(this.byId(c).files) });
    return out;
  }
}

type Row = QueueRow & { status: string; seq: number; priority: number; nextAt: number; result?: unknown; error?: string; abandons: number; plannedShas: string[] };

class MemQueue implements QueueStore {
  rows: Row[] = [];
  roles = new Map<string, Role>([["owner", "owner"], ["co", "co-author"]]);
  /** doc_versions: (path, version) → the commit holding it. */
  docVersions = new Map<string, string>();
  known = new Map<string, string>(); // sha256 → text the course had before the test
  holder: string | null = null;
  fence = 0;
  seq = 0;
  /** The worker died: nothing it does is recorded any more. */
  dead = false;
  finishes: Array<{ id: string; status: RowStatus }> = [];
  nextInBatchDelay = 0;
  /** A store that breaks its contract and hands a batch an upload (the committer must still not batch it). */
  handsOverUploads = false;
  blobKnown = async () => true;
  onClaim?: (row: Row) => void;
  onPlanned?: (id: string) => void;
  constructor(readonly repo: FakeRepo, batching: boolean) {
    if (!batching) (this as { nextInBatch?: unknown }).nextInBatch = undefined;
    this.known.set(h(base), base);
  }
  add(row: Omit<QueueRow, "attempts">, priority = 0) {
    this.rows.push({ ...row, attempts: 0, status: "queued", seq: ++this.seq, priority, nextAt: 0, abandons: 0, plannedShas: [] });
  }
  private holds(holder: string, fence: string) { return holder === this.holder && fence === String(this.fence); }
  async acquire(_p: string, holder: string) {
    if (this.holder && this.holder !== holder) return null;
    if (this.holder !== holder) this.fence++;
    this.holder = holder;
    return String(this.fence);
  }
  /** Another worker takes the course over (the lease ran out). */
  steal(holder: string) { this.holder = holder; this.fence++; }
  private open(p: string, except: string[] = []) {
    return this.rows.filter((r) => r.packageId === p && ["queued", "processing", "retry"].includes(r.status) && !except.includes(r.id))
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  }
  private claim(r: Row) {
    if (r.status === "processing") r.abandons++;
    r.status = "processing";
    r.attempts++;
    this.onClaim?.(r);
    return { ...r, plannedShas: [...r.plannedShas] };
  }
  async next(p: string, holder: string, fence: string) {
    if (this.dead) return undefined; // a dead worker claims nothing
    if (!this.holds(holder, fence)) throw new Error("lease lost");
    const r = this.open(p)[0];
    if (!r || (r.status === "retry" && r.nextAt > Date.now())) return undefined;
    return this.claim(r);
  }
  async nextInBatch(p: string, holder: string, fence: string, claimed: string[]) {
    if (this.nextInBatchDelay) await sleep(this.nextInBatchDelay);
    if (this.dead) return undefined;
    if (!this.holds(holder, fence)) return undefined;
    const r = this.open(p, claimed)[0];
    // As the store's contract and SQL: an upload or a move never joins a batch (rule 1).
    if (r && r.payload.files.some((f) => f.blob || f.movedFrom) && !this.handsOverUploads) return undefined;
    if (!r || r.kind !== "sync" || !(r.status === "queued" || (r.status === "retry" && r.nextAt <= Date.now()))) return undefined;
    return this.claim(r);
  }
  /** As SqlQueueStore.nextOver: Door C's own row, out of order. */
  async nextOver(p: string, holder: string, fence: string) {
    if (this.dead || !this.holds(holder, fence)) return undefined;
    const r = this.rows.filter((x) => x.packageId === p && x.kind === "system" && typeof x.payload.over === "string" &&
      (x.status === "queued" || (x.status === "retry" && x.nextAt <= Date.now()))).sort((a, b) => a.seq - b.seq)[0];
    return r ? this.claim(r) : undefined;
  }
  async claimCurrent(id: string, holder: string, fence: string, attempts: number) {
    const r = this.rows.find((x) => x.id === id)!;
    return r.status === "processing" && r.attempts === attempts && this.holds(holder, fence);
  }
  async recordPlanned(id: string, holder: string, fence: string, attempts: number, shas: string[]) {
    if (this.dead) return;
    if (!(await this.claimCurrent(id, holder, fence, attempts))) throw new Error("claim lost");
    this.rows.find((x) => x.id === id)!.plannedShas.push(...shas);
    this.onPlanned?.(id);
  }
  async finish(i: { id: string; holder: string; fence: string; status: RowStatus; result?: unknown; error?: string; retryAfterSeconds?: number }) {
    if (this.dead) return;
    if (!this.holds(i.holder, i.fence)) throw new Error("lease lost");
    const r = this.rows.find((x) => x.id === i.id)!;
    if (r.status !== "processing") throw new Error("row is not being processed");
    r.status = i.status;
    r.result = i.result ?? r.result;
    r.error = i.error;
    r.nextAt = i.status === "retry" ? Date.now() + (i.retryAfterSeconds ?? 60) * 1000 : r.nextAt;
    this.finishes.push({ id: i.id, status: i.status });
    // As the worker does (committer-loop.ts): record each written file's version at the row's own commit.
    const res = i.result as { head?: string; at?: string; files?: Array<{ path: string; outcome: string }> } | undefined;
    const at = res?.at ?? res?.head;
    if (i.status !== "done" || !at) return;
    const outcome = new Map((res?.files ?? []).map((f) => [f.path, f.outcome]));
    for (const f of r.payload.files) {
      if (f.text === null) continue;
      const text = outcome.get(f.path) === "landed" ? f.text : this.repo.byId(at).files.get(f.path) ?? null;
      if (text !== null) this.docVersions.set(`${f.path}\u0000${h(text)}`, at);
    }
  }
  releases: string[] = [];
  async release(id: string, holder: string, fence: string, attempts: number) {
    if (this.dead) return;
    const r = this.rows.find((x) => x.id === id)!;
    if (r.status !== "processing" || r.attempts !== attempts || !this.holds(holder, fence)) return;
    r.status = "queued";
    r.attempts--;
    this.releases.push(id);
  }
  /** As SqlQueueStore.hold: back to wait, the attempt given back (G5 r2 M-C). */
  held: string[] = [];
  async hold(i: { id: string; holder: string; fence: string; attempts: number; error: string; retryAfterSeconds: number }) {
    if (this.dead) return;
    const r = this.rows.find((x) => x.id === i.id)!;
    if (r.status !== "processing" || r.attempts !== i.attempts || !this.holds(i.holder, i.fence)) return;
    r.status = "retry";
    r.attempts--;
    r.error = i.error;
    r.nextAt = Date.now() + i.retryAfterSeconds * 1000;
    this.held.push(i.id);
  }
  async roleOf(_p: string, user: string) { return this.roles.get(user) ?? "none"; }
  async baseText(_p: string, path: string, version: string) {
    const at = this.docVersions.get(`${path}\u0000${version}`);
    if (at) {
      const t = this.repo.byId(at).files.get(path) ?? null; // read back and checked, as the worker does
      return t !== null && h(t) === version ? t : undefined;
    }
    return this.known.get(version);
  }
  async changesetBlocked() { return null; }
  row(id: string) { return this.rows.find((r) => r.id === id)!; }
  due() { for (const r of this.rows) r.nextAt = 0; }
}

const sync = (id: string, actor: string, path: string, baseText: string | null, text: string | null, fromOpenEditor = true): Omit<QueueRow, "attempts"> => ({
  id, packageId: P, kind: "sync", actorId: actor, invokerId: null,
  payload: { files: [{ path, baseVersion: baseText === null ? null : h(baseText), text }], fromOpenEditor },
});

function setup(batching: boolean, initial: Record<string, string> = { [G]: base, "concepts/gases.md": "plan\n" }) {
  const repo = new FakeRepo(initial, batching);
  const q = new MemQueue(repo, batching);
  q.known.set(h("plan\n"), "plan\n");
  return { repo, q };
}

/** What a run leaves behind, without commit ids (they differ only by numbering). */
function outcome(repo: FakeRepo, q: MemQueue) {
  return {
    history: repo.history(),
    rows: q.rows.map((r) => {
      const res = r.result as { files?: unknown; commits?: string[]; reason?: string } | undefined;
      return { id: r.id, status: r.status, files: res?.files, commits: res?.commits?.length ?? 0, reason: res?.reason };
    }),
    // Each version the worker recorded, with the text the commit it names holds (the merge base later saves use).
    versions: [...q.docVersions].map(([k, at]) => [k, repo.byId(at).files.get(k.split("\u0000")[0]!)]).sort(),
  };
}

async function both(rows: Array<Omit<QueueRow, "attempts">>, initial?: Record<string, string>) {
  const one = setup(false, initial);
  const all = setup(true, initial);
  for (const r of rows) { one.q.add(r); all.q.add(r); }
  const n1 = await drainCourse(P, "w", one.q, one.repo);
  const n2 = await drainCourse(P, "w", all.q, all.repo);
  return { one, all, n1, n2 };
}

describe("applying waiting saves together (write-batching-v3)", () => {
  it("[WB.1] a batch gives the same files, commits (count, order, author, trailers) and per-row outcomes as one by one, with one branch move", async () => {
    const rows = [
      sync("r1", "owner", G, base, sg("ONE", "two", "three")),
      sync("r2", "co", G, base, sg("one", "two", "THREE")), // combined with r1
      sync("r3", "owner", G, base, sg("uno", "two", "three"), false), // both changed, current on top: kept + top
      sync("r4", "co", "study-guide/new.md", null, "# New\n"),
      sync("r5", "owner", "concepts/gases.md", "plan\n", "plan A\n"),
      sync("r6", "co", "concepts/gases.md", "plan\n", "plan B\n"), // course plan: never combined, kept
      sync("r7", "owner", G, base, sg("ONE", "two", "THREE")), // identical text: nothing to commit
    ];
    const { one, all, n1, n2 } = await both(rows);
    expect(n2).toBe(n1);
    expect(outcome(all.repo, all.q)).toEqual(outcome(one.repo, one.q));
    expect(all.repo.refMoves).toBe(1);
    expect(one.repo.refMoves).toBe(6); // r1–r6 each moved it; r7 changed nothing
    // Every row's result: the batch's new head, and its own commits, on the branch in queue order.
    const head = all.repo.headSha;
    const chain: string[] = [];
    for (let c: string | null = head; c && c !== "c0"; c = all.repo.byId(c).parent) chain.unshift(c);
    const own = all.q.rows.flatMap((r) => (r.result as { commits?: string[] }).commits ?? []);
    expect(own).toEqual(chain);
    for (const r of all.q.rows) {
      const res = r.result as { head: string; commits: string[]; at: string };
      expect(res.head).toBe(head);
      if (res.commits.length) expect(res.at).toBe(res.commits.at(-1));
      for (const sha of res.commits) expect(all.repo.byId(sha).message).toContain(`Alembic-Write: ${r.id}`);
    }
    expect(all.repo.byId(chain[2]!).message).toContain("Alembic-Kept: true");
  });

  it("[WB.2] a refused row in the middle adds no commit; the rows after it still apply, as one by one", async () => {
    const rows = [
      sync("r1", "owner", G, base, sg("ONE", "two", "three")),
      sync("r2", "gone", G, base, sg("one", "TWO", "three")), // no longer a member
      sync("r3", "owner", ".github/workflows/x.yml", null, "x"), // not a path a person writes
      sync("r4", "co", G, base, sg("one", "two", "THREE")),
    ];
    const { one, all } = await both(rows);
    expect(outcome(all.repo, all.q)).toEqual(outcome(one.repo, one.q));
    expect(all.q.rows.map((r) => r.status)).toEqual(["done", "refused", "refused", "done"]);
    expect(all.repo.file(G)).toBe(sg("ONE", "two", "THREE"));
    expect(all.repo.history().filter((c) => /Alembic-Write: r[23]\b/.test(c.message))).toEqual([]);
    expect(all.repo.refMoves).toBe(1);
  });

  it("[WB.3] two saves to the same page in one batch: the second sees the first, and the version rule decides as one by one", async () => {
    const v1 = sg("ONE", "two", "three");
    const rows = [
      sync("a", "owner", G, base, v1),
      sync("x", "co", G, base, sg("one", "two", "THREE")), // someone else, between: combined
      sync("b", "owner", G, v1, sg("ONE", "TWO", "three")), // made on a (the merge base is a's text): combined again
      sync("c", "owner", G, v1, sg("ONE!", "two", "three")), // same section as b from the same base, open editor: on top
      sync("d", "co", G, sg("ONE!", "TWO", "THREE"), sg("ONE!", "TWO", "THREE.")), // base = c's result
    ];
    const { one, all } = await both(rows);
    expect(outcome(all.repo, all.q)).toEqual(outcome(one.repo, one.q));
    const outcomes = all.q.rows.map((r) => (r.result as { files: Array<{ outcome: string }> }).files[0]!.outcome);
    expect(outcomes[2]).toBe("combined"); // b needed a's text as its base: found within the batch
    expect(all.repo.refMoves).toBe(1);
    // Each recorded version holds at the commit named for it (doc_versions stay a valid merge base).
    for (const [k, text] of outcome(all.repo, all.q).versions) expect(h(text as string)).toBe(String(k).split("\u0000")[1]);
  });

  it("[WB.4] a failed branch move leaves every row queued for retry, nothing done, no version recorded, the branch as it was", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", G, base, sg("one", "two", "THREE")));
    q.add(sync("r3", "gone", G, base, sg("x", "two", "three"))); // refused, but decided on top of commits that didn't land: back, uncounted
    repo.moveError = Object.assign(new Error("Bad gateway"), { status: 502 });
    expect(await drainCourse(P, "w", q, repo)).toBe(0);
    expect(q.rows.map((r) => r.status)).toEqual(["retry", "retry", "queued"]);
    expect(q.finishes.every((f) => f.status === "retry")).toBe(true);
    expect(q.docVersions.size).toBe(0);
    expect(repo.headSha).toBe("c0");
    expect(repo.refMoves).toBe(0);
    expect(q.rows[0]!.plannedShas.length).toBe(1); // built and recorded, never on the branch
    // The outage ends: the batch is decided again; nothing it built before counts as landed.
    repo.moveError = undefined;
    q.due();
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done", "refused"]);
    expect(q.rows.some((r) => (r.result as { recovered?: boolean }).recovered)).toBe(false);
    expect(repo.file(G)).toBe(sg("ONE", "two", "THREE"));
    expect(repo.history().length).toBe(3);
  });

  it("[WB.4] a push on GitHub during the batch: the whole batch is decided again on it; nothing is overwritten", async () => {
    const { repo, q } = setup(true);
    let pushed = false;
    repo.onMove = () => { if (!pushed) { pushed = true; repo.push({ [G]: sg("one", "PUSHED", "three") }); } };
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", G, base, sg("one", "two", "THREE")));
    expect(await drainCourse(P, "w", q, repo)).toBe(2);
    expect(repo.file(G)).toBe(sg("ONE", "PUSHED", "THREE"));
    expect(repo.refMoves).toBe(1);
    expect(repo.history().map((c) => c.message.split("\n")[0])).toEqual(["init", "outside", "Saved gases.md", "Saved gases.md"]);
  });

  it("[WB.5] a row whose claim is lost is not committed: the branch doesn't move and no row is done", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", G, base, sg("one", "two", "THREE")));
    q.add(sync("r3", "owner", "study-guide/new.md", null, "x\n"));
    // After r2's commits are recorded, its claim goes (it is reclaimed elsewhere): the move must not happen.
    q.onPlanned = (id) => { if (id === "r2") q.row("r2").attempts++; };
    expect(await drainCourse(P, "w", q, repo)).toBe(0);
    expect(repo.refMoves).toBe(0);
    expect(repo.headSha).toBe("c0");
    expect(q.finishes.some((f) => f.status === "done")).toBe(false);
    expect(q.docVersions.size).toBe(0);
  });

  it("[WB.5] the lease lost during a batch: nothing moves, nothing is recorded by the old holder, and the new holder redoes it once", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", G, base, sg("one", "two", "THREE")));
    q.onPlanned = (id) => { if (id === "r2") q.steal("w2"); };
    expect(await drainCourse(P, "w", q, repo)).toBe(0); // stops quietly: it may record nothing any more
    expect(repo.refMoves).toBe(0);
    expect(q.finishes).toEqual([]);
    q.onPlanned = undefined;
    q.holder = null;
    await drainCourse(P, "w3", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done"]);
    expect(repo.file(G)).toBe(sg("ONE", "two", "THREE"));
    expect(repo.history().length).toBe(3);
  });

  it("[WB.6] rows that aren't people's saves are never batched, and end a batch where they stand", async () => {
    const { repo, q } = setup(true);
    q.add(sync("s1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("s2", "co", G, base, sg("one", "two", "THREE")));
    q.add({ id: "sys", packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, files: [{ path: "study-guide/sys.md", baseVersion: null, text: "a\n" }] } });
    q.add({ id: "rest", packageId: P, kind: "restore", actorId: "owner", invokerId: null, payload: { files: [{ path: G, baseVersion: h(sg("ONE", "two", "THREE")), text: base, restoreOf: "c0" }] } });
    q.add(sync("s3", "owner", "study-guide/new.md", null, "n\n"));
    q.add(sync("s4", "owner", "study-guide/new2.md", null, "m\n"));
    const claims: Array<{ id: string; batched: boolean }> = [];
    const orig = q.nextInBatch.bind(q);
    q.nextInBatch = async (...a) => { const r = await orig(...a); if (r) claims.push({ id: r.id, batched: true }); return r; };
    let commitChains = 0;
    const cc = repo.commitChain.bind(repo);
    repo.commitChain = async (i) => { commitChains++; return cc(i); };
    await drainCourse(P, "w", q, repo);
    expect(claims.map((c) => c.id)).toEqual(["s2", "s4"]); // only sync rows ever join a batch
    expect(commitChains).toBe(2); // the system row and the restore, one at a time, as before
    expect(repo.refMoves).toBe(4); // [s1 s2] · sys · rest · [s3 s4]
    expect(repo.history().map((c) => /Alembic-Write: (\S+)/.exec(c.message)?.[1] ?? "-")).toEqual(["-", "s1", "s2", "sys", "rest", "s3", "s4"]);
  });

  it("[WB.6] a row that jumps the queue (higher priority) during a batch is not jumped over: the batch ends before it", async () => {
    const { repo, q } = setup(true);
    q.add(sync("s1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("s2", "co", G, base, sg("one", "two", "THREE")));
    q.onClaim = (r) => {
      if (r.id === "s1") q.add({ id: "urgent", packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, files: [{ path: "study-guide/u.md", baseVersion: null, text: "u\n" }] } }, 1);
    };
    await drainCourse(P, "w", q, repo);
    expect(repo.history().map((c) => /Alembic-Write: (\S+)/.exec(c.message)?.[1] ?? "-")).toEqual(["-", "s1", "urgent", "s2"]);
  });

  it("[WB.7] a crash after the batch's commits were built but before the move: the rows are reclaimed and redone correctly, once", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", G, base, sg("one", "two", "THREE")));
    q.add(sync("r3", "owner", "study-guide/new.md", null, "n\n"));
    repo.onMove = () => { q.dead = true; throw new Error("worker killed"); };
    await drainCourse(P, "w", q, repo);
    expect(repo.headSha).toBe("c0");
    expect(q.rows.every((r) => r.status === "processing" && r.plannedShas.length > 0)).toBe(true);
    // Restart: a new worker; the rows are reclaimed (abandoned once) and, not having landed, decided again.
    repo.onMove = undefined;
    q.dead = false;
    q.holder = null;
    await drainCourse(P, "w2", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect(q.rows.some((r) => (r.result as { recovered?: boolean }).recovered)).toBe(false);
    expect(q.rows.map((r) => r.abandons)).toEqual([1, 1, 1]);
    expect(repo.file(G)).toBe(sg("ONE", "two", "THREE"));
    expect(repo.file("study-guide/new.md")).toBe("n\n");
    for (const id of ["r1", "r2", "r3"]) expect(repo.history().filter((c) => c.message.includes(`Alembic-Write: ${id}\n`)).length).toBe(1);
  });

  it("[WB.7] a crash after the move but before the rows were recorded: the rows are recorded from the branch, nothing committed twice", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", G, base, sg("one", "two", "THREE")));
    const realMove = repo.moveRef.bind(repo);
    repo.moveRef = async (i) => { await realMove(i); q.dead = true; };
    await drainCourse(P, "w", q, repo);
    expect(repo.refMoves).toBe(1);
    expect(q.rows.every((r) => r.status === "processing")).toBe(true);
    repo.moveRef = realMove;
    q.dead = false;
    q.holder = null;
    await drainCourse(P, "w2", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done"]);
    expect(q.rows.every((r) => (r.result as { recovered?: boolean }).recovered === true)).toBe(true);
    expect(repo.refMoves).toBe(1);
    expect(repo.history().length).toBe(3);
    // Each recovered row's version is recorded at its own commit, not at a later one.
    expect(q.docVersions.get(`${G}\u0000${h(sg("ONE", "two", "three"))}`)).toBe(q.rows[0]!.plannedShas[0]);
  });

  it("[WB.8] a row past its deadline: the rows before it land with one move, it is retried, nothing after it is claimed", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", "study-guide/slow.md", null, "s\n"));
    q.add(sync("r3", "co", "study-guide/after.md", null, "a\n"));
    repo.readDelay.set("study-guide/slow.md", 300);
    await drainCourse(P, "w", q, repo, 50, { deadlineMs: 100 });
    expect(q.rows.map((r) => r.status)).toEqual(["done", "retry", "queued"]);
    expect(repo.refMoves).toBe(1);
    expect(repo.file(G)).toBe(sg("ONE", "two", "three"));
    await sleep(350); // the abandoned attempt finishes: it may not add to the branch
    expect(repo.file("study-guide/slow.md")).toBe(null);
    expect(repo.refMoves).toBe(1);
  });

  it("[WB.8] a batch that runs past its rows' total time does not move the branch: every row is retried", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", "study-guide/b.md", null, "b\n"));
    q.add(sync("r3", "co", "study-guide/c.md", null, "c\n"));
    q.nextInBatchDelay = 120; // each row is quick, the batch as a whole is not
    await drainCourse(P, "w", q, repo, 50, { deadlineMs: 100 });
    expect(repo.refMoves).toBe(0);
    expect(q.rows.map((r) => r.status)).toEqual(["retry", "retry", "retry"]);
  });

  it("[WB.1] at most BATCH_MAX saves are applied together", async () => {
    const { repo, q } = setup(true);
    for (let i = 0; i < BATCH_MAX + 5; i++) q.add(sync(`r${i}`, "owner", `study-guide/f${i}.md`, null, `${i}\n`));
    await drainCourse(P, "w", q, repo);
    expect(q.rows.every((r) => r.status === "done")).toBe(true);
    expect(repo.refMoves).toBe(2);
  });

  it("[WB.9] GitHub calls per save: a batch of 10 against 10 one by one", async () => {
    const count = async (batching: boolean, samePage: boolean) => {
      const { repo, q } = setup(batching);
      let text = base;
      for (let i = 0; i < 10; i++) {
        if (samePage) {
          const next = sg(`one ${i}`, "two", "three");
          q.add(sync(`r${i}`, "owner", G, text, next));
          text = next;
        } else q.add(sync(`r${i}`, "owner", `study-guide/p${i}.md`, null, `page ${i}\n`));
      }
      await drainCourse(P, "w", q, repo);
      expect(q.rows.map((r) => [r.status, r.error ?? (r.result as { reason?: string })?.reason])).toEqual(q.rows.map(() => ["done", undefined]));
      return repo.gh / 10;
    };
    const r = {
      differentPages: { oneByOne: await count(false, false), batched: await count(true, false) },
      samePage: { oneByOne: await count(false, true), batched: await count(true, true) },
    };
    console.log("[WB.9] GitHub calls per save", JSON.stringify(r));
    expect(r.differentPages.batched).toBeLessThan(r.differentPages.oneByOne / 2);
    expect(r.samePage.batched).toBeLessThan(r.samePage.oneByOne / 2);
  });

  it("[WB.10] a store that hands a batch an upload anyway: it is not batched, but applied alone right after, in order", async () => {
    const { repo, q } = setup(true);
    q.handsOverUploads = true;
    const up = { id: "up", packageId: P, kind: "sync" as const, actorId: "owner", invokerId: null, payload: { files: [{ path: "study-guide/figures/a.png", baseVersion: null, text: null, blob: { sha: "b".repeat(40), size: 10 }, baseBlob: null }], fromOpenEditor: false } };
    q.add(sync("s1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(up);
    q.add(sync("s2", "owner", "study-guide/new.md", null, "n\n"));
    let chains = 0;
    const cc = repo.commitChain.bind(repo);
    repo.commitChain = async (i) => { chains++; return cc(i); };
    expect(await drainCourse(P, "w", q, repo)).toBe(3);
    expect(q.rows.map((r) => [r.id, r.status, r.abandons])).toEqual([["s1", "done", 0], ["up", "done", 0], ["s2", "done", 0]]);
    expect(chains).toBe(1); // the upload, on its own, as before batching
    expect(repo.history().map((c) => /Alembic-Write: (\S+)/.exec(c.message)?.[1] ?? "-")).toEqual(["-", "s1", "up", "s2"]);
  });

  it("[WB.10] an upload or a move at the head of the queue never starts a batch", async () => {
    const { repo, q } = setup(true, { [G]: base, "study-guide/old.md": "o\n" });
    q.add({ id: "mv", packageId: P, kind: "sync", actorId: "owner", invokerId: null, payload: { files: [{ path: "study-guide/moved.md", baseVersion: null, text: null, movedFrom: "study-guide/old.md", baseBlob: createHash("sha1").update("o\n").digest("hex") }] } });
    q.add(sync("s1", "owner", G, base, sg("ONE", "two", "three")));
    const asked: string[] = [];
    const orig = q.nextInBatch.bind(q);
    q.nextInBatch = async (p, hh, f, claimed) => { asked.push(claimed.join(",")); return orig(p, hh, f, claimed); };
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done"]);
    expect(asked).toEqual(["s1"]); // only the save started a batch; the move went alone
    expect(repo.file("study-guide/moved.md")).toMatch(/^blob:/); // moved by its blob id
    expect(repo.file("study-guide/old.md")).toBe(null);
  });

  it("[WB.7] a row deeper than one page of history (a batch, then a long push) is still recognised as landed: nothing committed twice", async () => {
    const { repo, q } = setup(true);
    for (let i = 0; i < 3; i++) q.add(sync(`r${i}`, "owner", `study-guide/p${i}.md`, null, `${i}\n`));
    const realMove = repo.moveRef.bind(repo);
    repo.moveRef = async (i) => { await realMove(i); q.dead = true; throw new Error("worker killed"); };
    await drainCourse(P, "w", q, repo);
    repo.moveRef = realMove;
    for (let k = 0; k < 120; k++) repo.push({ [`notes/n${k}.md`]: `${k}\n` }); // beyond the 100-commit scan
    q.dead = false;
    q.holder = null;
    const before = repo.history().length;
    for (let k = 0; k < 3; k++) { q.due(); await drainCourse(P, "w2", q, repo); }
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect(repo.history().length).toBe(before);
    for (const r of q.rows) {
      const res = r.result as { recovered?: boolean; head: string; at: string; commits: string[]; files: Array<{ outcome: string }> };
      expect(res.recovered).toBe(true);
      expect(res.head).toBe(repo.headSha); // the branch's head now
      expect(res.at).toBe(r.plannedShas[0]); // its own commit
      expect(res.files[0]!.outcome).toBe("landed"); // read from its own commit's trailers
    }
  });

  it("[WB.4] a move GitHub refuses for good (422) refuses every row, as each alone would be; a repeated error fails them after MAX_ATTEMPTS", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", "study-guide/new.md", null, "n\n"));
    repo.moveError = Object.assign(new Error("Protected branch update failed"), { status: 422 });
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["refused", "refused"]);
    expect(repo.refMoves).toBe(0);
  });

  it("[WB.7] a recovered row reports the branch's head now and its own commit, one by one too", async () => {
    const { repo, q } = setup(false);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    const fence = (await q.acquire(P, "w"))!;
    const row = (await q.next(P, "w", fence))!;
    const first = await processRow(row, q, repo, { claim: { holder: "w", fence } }); // records its planned commit
    expect(first.status).toBe("done");
    const own = (first as { result: { commits: string[] } }).result.commits[0]!;
    repo.push({ "notes/later.md": "x\n" });
    const again = await processRow({ ...row, plannedShas: [...q.row("r1").plannedShas] }, q, repo); // a replay after a crash
    expect(again).toMatchObject({ status: "done", result: { recovered: true, head: repo.headSha, at: own, commits: [own] } });
  });

  it("[WB.4] a failed move ends only the rows that needed it; a row decided on top of commits that did not land goes back uncounted", async () => {
    const { repo, q } = setup(true);
    const v = sg("ONE", "two", "three");
    q.add(sync("r0", "owner", G, base, base)); // changed nothing, decided on the branch as it is: done
    q.add(sync("r1", "owner", G, base, v)); // needs the move
    q.add(sync("r2", "co", G, base, v)); // "nothing to change" only because r1 changed it: not a decision that stands
    q.add(sync("r3", "gone", G, base, sg("x", "two", "three"))); // refused, but decided after r1: re-decided later
    repo.moveError = Object.assign(new Error("Protected branch update failed"), { status: 422 });
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => [r.id, r.status, r.attempts])).toEqual([["r0", "done", 1], ["r1", "refused", 1], ["r2", "queued", 0], ["r3", "queued", 0]]);
    expect((q.row("r0").result as { head: string }).head).toBe("c0");
    repo.moveError = undefined;
    await drainCourse(P, "w", q, repo); // r2 is decided again on the real branch: its text lands
    expect(q.rows.map((r) => r.status)).toEqual(["done", "refused", "done", "refused"]);
    expect(repo.file(G)).toBe(v);
    expect(q.row("r3").attempts).toBe(1);
  });

  it("[WB.8] rows put back after a waiting row keep their attempts (no attempt used, not abandoned)", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", "study-guide/slow.md", null, "s\n"));
    q.add(sync("r3", "co", "study-guide/after.md", null, "a\n"));
    let pushed = false;
    repo.onMove = () => { if (!pushed) { pushed = true; repo.push({ "concepts/gases.md": "pushed\n" }); repo.readDelay.set("study-guide/slow.md", 300); } };
    await drainCourse(P, "w", q, repo, 50, { deadlineMs: 150 });
    await sleep(350);
    expect(q.rows.map((r) => [r.id, r.status, r.attempts, r.abandons])).toEqual([["r1", "done", 1, 0], ["r2", "retry", 1, 0], ["r3", "queued", 0, 0]]);
    expect(q.releases).toEqual(["r3"]);
  });

  it("[WB.11] a save joining a batch behind a retried save counts as waiting through an outage (its editor may be gone), as one by one", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.row("r1").attempts = 1; // claimed now as its 2nd attempt: one by one, finishing it moves the outage mark
    q.add(sync("r2", "co", G, base, sg("uno", "two", "three"), true)); // same section, from an open editor
    await drainCourse(P, "w", q, repo);
    expect(repo.refMoves).toBe(1);
    expect(repo.file(G)).toBe(sg("ONE", "two", "three")); // current stays on top: r2's editor is not trusted to be there
    expect(repo.history().some((c) => c.message.startsWith("Kept version"))).toBe(true);
  });

  it("[WB.7] a batch decided again asks GitHub about each row's earlier commits only once", async () => {
    const { repo, q } = setup(true);
    for (let i = 0; i < 5; i++) q.add(sync(`r${i}`, "owner", `study-guide/p${i}.md`, null, `${i}\n`));
    repo.moveError = Object.assign(new Error("Bad Gateway"), { status: 502 });
    await drainCourse(P, "w", q, repo);
    repo.moveError = undefined;
    let pushed = false;
    repo.onMove = () => { if (!pushed) { pushed = true; repo.push({ "notes/x.md": "x\n" }); } }; // decide again once
    let asked = 0;
    const real = repo.isAncestor.bind(repo);
    repo.isAncestor = async (c, hh) => { asked++; return real(c, hh); };
    q.due();
    await drainCourse(P, "w", q, repo);
    expect(q.rows.every((r) => r.status === "done")).toBe(true);
    expect(asked).toBe(6); // once per row in the first round only, plus one landed check of the batch after the moved head
  });

  it("[WB.12] a move that landed but answered with any error is done, one by one and in a batch, even on the last attempt", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      q.row("r1").attempts = MAX_ATTEMPTS - 1;
      const r = repo as unknown as { move: (e: string, t: string, s?: AbortSignal) => Promise<void> };
      const real = r.move.bind(repo);
      r.move = async (e, t, sg2) => { await real(e, t, sg2); throw new Error("socket hang up"); };
      await drainCourse(P, "w", q, repo);
      expect([batching, q.row("r1").status]).toEqual([batching, "done"]);
      expect((q.row("r1").result as { at: string; head: string }).at).toBe(repo.headSha);
    }
  });

  it("[WB.12] a move cut off by a time limit that did NOT land is retried, never failed, one by one and in a batch", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      q.row("r1").attempts = MAX_ATTEMPTS - 1;
      repo.moveError = new DOMException("The operation was aborted due to timeout", "TimeoutError");
      await drainCourse(P, "w", q, repo);
      expect([batching, q.row("r1").status]).toEqual([batching, "retry"]);
      expect(repo.headSha).toBe("c0");
    }
  });

  it("[WB.13] a head read that fails when a batch is decided again: a row already found on the branch is done, the others go back uncounted", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    const r = repo as unknown as { move: (e: string, t: string, s?: AbortSignal) => Promise<void> };
    const real = r.move.bind(repo);
    r.move = async (e, t, sg2) => { await real(e, t, sg2); q.dead = true; throw new Error("worker killed"); };
    await drainCourse(P, "w", q, repo); // r1 landed, nothing recorded
    q.dead = false;
    r.move = real;
    q.row("r1").attempts = MAX_ATTEMPTS - 1;
    q.add(sync("r2", "owner", "study-guide/new.md", null, "n\n"));
    let pushed = false;
    let reads = -1; // reads of the head after the push: #1 the landed check (answers), #2 the next round's start (fails)
    r.move = async (e, t, sg2) => { if (!pushed) { pushed = true; repo.push({ "study-guide/other.md": "o\n" }); reads = 0; } return real(e, t, sg2); };
    const head = repo.head.bind(repo);
    repo.head = async () => { if (reads >= 0 && ++reads === 2) throw new SyntaxError("Unexpected end of JSON input"); return head(); };
    q.holder = null;
    await drainCourse(P, "w2", q, repo);
    expect(q.rows.map((x) => [x.id, x.status, x.attempts])).toEqual([["r1", "done", MAX_ATTEMPTS], ["r2", "queued", 0]]);
    expect((q.row("r1").result as { recovered: boolean }).recovered).toBe(true);
  });

  it("[WB.12] one by one: a move that landed but answered 'moved head' (a replayed update met a push) is done with its own commit", async () => {
    const { repo, q } = setup(false);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    const r = repo as unknown as { move: (e: string, t: string, s?: AbortSignal) => Promise<void> };
    const real = r.move.bind(repo);
    let once = true;
    r.move = async (e, t, sg2) => { await real(e, t, sg2); if (once) { once = false; repo.push({ "notes/x.md": "x\n" }); throw new HeadMoved(); } };
    await drainCourse(P, "w", q, repo);
    const res = q.row("r1").result as { commits: string[]; at: string; head: string };
    expect(q.row("r1").status).toBe("done");
    expect(res.commits).toHaveLength(1);
    expect(res.at).toBe(res.commits[0]);
    expect(res.head).toBe(repo.headSha);
    expect(repo.history().filter((c) => c.message.includes("Alembic-Write: r1\n"))).toHaveLength(1);
  });

  it("[WB.14] a move that landed, answered 422, and whose head can't be read at all: neither refused nor recorded, retried, then found landed", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      const r = repo as unknown as { move: (e: string, t: string, s?: AbortSignal) => Promise<void> };
      const real = r.move.bind(repo);
      let down = false;
      r.move = async (e, t, sg2) => { await real(e, t, sg2); down = true; throw Object.assign(new Error("Reference update failed"), { status: 422 }); };
      const head = repo.head.bind(repo);
      repo.head = async () => { if (down) throw Object.assign(new Error("Bad Gateway"), { status: 502 }); return head(); };
      await drainCourse(P, "w", q, repo);
      expect([batching, q.row("r1").status]).toEqual([batching, "retry"]);
      down = false;
      r.move = real;
      q.due();
      await drainCourse(P, "w", q, repo);
      expect([batching, q.row("r1").status, (q.row("r1").result as { recovered?: boolean }).recovered]).toEqual([batching, "done", true]);
      expect(repo.history().filter((c) => c.message.includes("Alembic-Write: r1\n"))).toHaveLength(1);
    }
  });
});

describe("the line (door-c-v3 §2, G5 r3)", () => {
  /** As SqlQueueStore: line_head, changed only by compare-and-set. */
  const withLine = (q: MemQueue, head: string | null, own: string | null = null) => {
    const l = { head, moves: [] as string[] };
    (q as QueueStore).line = async () => ({ head: l.head, own: l.head ? null : own });
    (q as QueueStore).advanceLine = async (_p: string, from: string | null, to: string) => {
      if (l.head !== from) return false;
      l.head = to;
      l.moves.push(to);
      return true;
    };
    return l;
  };
  const rewrite = (repo: FakeRepo) => {
    repo.commits.push({ sha: "rw", parent: "c0", files: new Map([[G, sg("rewritten", "two", "three")], ["concepts/gases.md", "plan\n"]]), message: "rewrite" });
    repo.headSha = "rw";
  };
  const doorC = (id: string, over: string, text: string): Omit<QueueRow, "attempts"> =>
    ({ id, packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, over, files: [{ path: G, baseVersion: null, text }] } });

  it("[DC.13][DC.24] the line follows every move (one by one and in a batch): it is the row's own newest commit", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      const l = withLine(q, repo.headSha);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      q.add(sync("r2", "co", "study-guide/new.md", null, "# New\n"));
      await drainCourse(P, "w", q, repo);
      expect(l.head).toBe(repo.headSha);
      expect(l.moves).toHaveLength(batching ? 1 : 2);
    }
  });

  it("[DC.13][DC.25] a head that isn't the line is never built on: saves, course operations and forced system rows (a source's pointer) all wait; Door C's own row over that exact head lands and becomes the line; then saves go on (H-2, PC)", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      await drainCourse(P, "w", q, repo);
      const l = withLine(q, repo.headSha);
      rewrite(repo);
      // A forced system row that isn't Door C's (a source's pointer, sources.ts) is held like any other row (H-2).
      q.add({ id: "s1", packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, files: [{ path: "sources/x.json", baseVersion: null, text: "{}" }] } }, 1);
      q.add(sync("r2", "co", "study-guide/new.md", null, "# New\n"));
      q.add(sync("r3", "co", "study-guide/other.md", null, "# Other\n"));
      await drainCourse(P, "w", q, repo);
      expect(repo.headSha).toBe("rw"); // nothing built on it
      expect(q.row("s1")).toMatchObject({ status: "retry", error: WAITING_FOR_DOOR_C });
      // Door C's row over another head (the course moved on again) is refused: Door C judges the newer head.
      q.add(doorC("u0", "c0", sg("ONE", "two", "three")), 1);
      q.due();
      await drainCourse(P, "w", q, repo, 1);
      expect(q.row("u0")).toMatchObject({ status: "refused" });
      expect((q.row("u0").result as { reason: string }).reason).toBe(DOOR_C_SUPERSEDED);
      expect(l.head).not.toBe("rw");
      // Door C's restore over exactly this head lands, and the line is its commit.
      q.add(doorC("u1", "rw", sg("ONE", "two", "three")), 1);
      q.due();
      await drainCourse(P, "w", q, repo, 1);
      expect(q.row("u1").status).toBe("done");
      expect(repo.file(G)).toBe(sg("ONE", "two", "three"));
      expect(l.head).toBe(repo.headSha);
      q.due();
      await drainCourse(P, "w", q, repo);
      expect([q.row("s1").status, q.row("r2").status, q.row("r3").status]).toEqual(["done", "done", "done"]);
      expect(repo.file("study-guide/new.md")).toBe("# New\n");
      expect(l.head).toBe(repo.headSha);
    }
  });

  it("[DC.13] Door C's row with nothing to write makes the head it was over the line; one that fails does too (saves never wait for ever)", async () => {
    const { repo, q } = setup(false);
    const l = withLine(q, "c0");
    repo.push({ "study-guide/x.md": "x" });
    const pushed = repo.headSha;
    q.add(doorC("u1", pushed, base), 1); // the head holds exactly that already
    await drainCourse(P, "w", q, repo, 1);
    expect(q.row("u1").status).toBe("done");
    expect(l.head).toBe(pushed);
    repo.push({ "study-guide/y.md": "y" });
    const p2 = repo.headSha;
    q.add({ ...doorC("u2", p2, base), payload: { force: true, over: p2, line: pushed, files: [{ path: "../bad", baseVersion: null, text: "x" }] } }, 1);
    await drainCourse(P, "w", q, repo, 1);
    expect(q.row("u2").status).toBe("refused");
    expect(l.head).toBe(p2);
    // Only from the line it was judged against (G5 r5 L-A): one judged against an older line leaves the line as it is.
    repo.push({ "study-guide/z.md": "z" });
    const p3 = repo.headSha;
    q.add({ ...doorC("u3", p3, base), payload: { force: true, over: p3, line: pushed, files: [{ path: "../bad", baseVersion: null, text: "x" }] } }, 1);
    await drainCourse(P, "w", q, repo, 1);
    expect(q.row("u3").status).toBe("refused");
    expect(l.head).toBe(p2);
  });

  it("[DC.13] a long wait for Door C uses up no tries: afterwards an ordinary error is retried, never fails the save at once (G5 r2 M-C)", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      q.add(sync("r0", "owner", "study-guide/p0.md", null, "x\n"));
      await drainCourse(P, "w", q, repo);
      const l = withLine(q, repo.headSha);
      repo.commits.push({ sha: "rw", parent: "c0", files: new Map([[G, base]]), message: "rewrite" });
      repo.headSha = "rw";
      q.add(sync("r1", "owner", "study-guide/new.md", null, "# New\n"));
      for (let n = 0; n < 30; n++) { q.due(); await drainCourse(P, "w", q, repo); } // ~15 minutes of 30 s waits
      expect(q.row("r1")).toMatchObject({ status: "retry", attempts: 0, error: WAITING_FOR_DOOR_C });
      expect(q.row("r1").nextAt - Date.now()).toBeLessThanOrEqual(30_000); // the wait never grows
      expect(q.held.length).toBe(30);
      l.head = "rw"; // Door C judged it (reported, the head accepted as the line)
      repo.moveError = new Error("Something unexpected");
      q.due(); await drainCourse(P, "w", q, repo);
      expect(q.row("r1").status).toBe("retry"); // one ordinary error: tried again, as on a first try
      expect(q.row("r1").attempts).toBe(1);
      repo.moveError = undefined;
      q.due(); await drainCourse(P, "w", q, repo);
      expect(q.row("r1").status).toBe("done");
    }
  });

  it("[DC.29] a crash between the branch's move and the line's write: the row found landed takes the line to its commit, one by one and in a batch, with no Door C (G5 r4 M1)", async () => {
    for (const batching of [false, true]) {
      const { repo, q } = setup(batching);
      const l = withLine(q, repo.headSha);
      const qs = q as QueueStore;
      const real = qs.advanceLine!.bind(q);
      // The worker dies right after the move: the line is never written, the rows are never finished.
      qs.advanceLine = async () => { q.dead = true; throw new Error("worker killed"); };
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      q.add(sync("r2", "co", "study-guide/new.md", null, "# New\n"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await drainCourse(P, "w", q, repo);
      expect(warn).toHaveBeenCalled(); // never swallowed silently
      warn.mockRestore();
      expect(l.head).toBe("c0");
      expect(repo.headSha).not.toBe("c0");
      qs.advanceLine = real;
      q.dead = false;
      q.holder = null;
      q.due();
      await drainCourse(P, "w2", q, repo);
      q.due();
      await drainCourse(P, "w2", q, repo);
      expect(q.rows.filter((r) => r.id === "r1" || r.id === "r2").map((r) => r.status)).toEqual(["done", "done"]);
      expect(l.head).toBe(repo.headSha);
      expect(repo.history().filter((c) => c.message.includes("Alembic-Write: r1\n"))).toHaveLength(1);
    }
  });

  it("[DC.24] a failed write of the line is tried again (G5 r4 M1)", async () => {
    const { repo, q } = setup(false);
    const l = withLine(q, repo.headSha);
    const qs = q as QueueStore;
      const real = qs.advanceLine!.bind(q);
    let fails = 1;
    qs.advanceLine = async (p, from, to) => { if (fails-- > 0) throw new Error("connection reset"); return real(p, from, to); };
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(q.row("r1").status).toBe("done");
    expect(l.head).toBe(repo.headSha);
  });

  it("[DC.13] a normal save costs no more GitHub calls with the line than without it (G5 r2 T2a)", async () => {
    const count = async (batching: boolean, line: boolean) => {
      const { repo, q } = setup(batching);
      if (line) withLine(q, repo.headSha);
      q.add(sync("r0", "owner", "study-guide/p0.md", null, "x\n"));
      await drainCourse(P, "w", q, repo);
      const g0 = repo.gh;
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < 5; i++) q.add(sync(`r${round}-${i}`, "owner", `study-guide/p${round}${i}.md`, null, `page ${i}\n`));
        await drainCourse(P, "w", q, repo);
      }
      expect(q.rows.every((r) => r.status === "done")).toBe(true);
      return repo.gh - g0;
    };
    for (const batching of [false, true]) expect(await count(batching, true)).toBe(await count(batching, false));
  });

  it("[DC.13] an ordinary push on GitHub waits until Door C took it into the line; no line yet: built on unless Alembic's newest commit is missing; no line kept: no check", async () => {
    const { repo, q } = setup(false);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    await drainCourse(P, "w", q, repo);
    const mine = repo.headSha;
    const l = withLine(q, mine);
    repo.push({ "study-guide/x.md": "x" });
    q.add(sync("r2", "co", "study-guide/new.md", null, "# New\n"));
    await drainCourse(P, "w", q, repo);
    expect(q.row("r2").status).toBe("retry");
    l.head = repo.headSha; // Door C: an ordinary push, now the line
    q.due(); await drainCourse(P, "w", q, repo);
    expect(q.row("r2").status).toBe("done");
    // No line yet (a course from before the line was kept): Alembic's newest commit in the head's history → built on, and the line is set.
    const n = withLine(q, null, repo.headSha);
    repo.push({ "study-guide/y.md": "y" });
    q.add(sync("r3", "co", "study-guide/other.md", null, "# Other\n"));
    await drainCourse(P, "w", q, repo);
    expect(q.row("r3").status).toBe("done");
    expect(n.head).toBe(repo.headSha);
    // Alembic's newest commit dropped by the head: held for the first look.
    const m = withLine(q, null, mine);
    rewrite(repo);
    q.add(sync("r4", "co", "study-guide/four.md", null, "# Four\n"));
    await drainCourse(P, "w", q, repo);
    expect(q.row("r4").status).toBe("retry");
    expect(m.head).toBeNull();
    // No line kept at all (before migration 0094): no check.
    (q as QueueStore).line = async () => null;
    q.due(); await drainCourse(P, "w", q, repo);
    expect(q.row("r4").status).toBe("done");
  });
});

/* -------------------------------------------------------------------------- *
 * The course's own pages follow a move (owner 2026-12-06): a page moved into pages/ joins the list's end in the same
 * commit (listed by its own title at once); one moved into Private, or deleted, leaves it. Claim CP.15.
 * -------------------------------------------------------------------------- */
describe("[CP.15] the course pages' list follows a move, in the same commit", () => {
  const manifest = (pages: unknown[]) => `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], pages }, null, 2)}\n`;
  const sha1 = (t: string) => createHash("sha1").update(t).digest("hex");
  const move = (id: string, from: string, to: string, text: string): Omit<QueueRow, "attempts"> => ({
    id, packageId: P, kind: "sync", actorId: "owner", invokerId: null, payload: { files: [{ path: to, baseVersion: null, text: null, movedFrom: from, baseBlob: sha1(text) }] },
  });
  const listOf = (repo: FakeRepo) => (JSON.parse(repo.byId(repo.headSha).files.get("alembic.json")!) as { pages?: unknown[] }).pages;

  it("out of Private into pages/: added at the end (an old { path, title } entry written back as its path)", async () => {
    const key = "{{nyml\nkind: document\nformat: 1\ntitle: Field trips\nuid: doc_f\n}}\n\n# Field trips\n";
    const { repo, q } = setup(false, { "alembic.json": manifest([{ path: "pages/a.md", title: "Stale title" }]), "pages/a.md": "# A\n", "private/instructor/field-trips.md": key });
    q.add(move("m1", "private/instructor/field-trips.md", "pages/field-trips.md", key));
    await drainCourse(P, "w", q, repo);
    expect(q.row("m1").status).toBe("done");
    expect(listOf(repo)).toEqual(["pages/a.md", "pages/field-trips.md"]);
    expect(repo.history().length).toBe(2); // init + one commit: the move and the list together
  });
  it("into Private, or deleted: the entry leaves the list; nothing else in the list changes", async () => {
    const { repo, q } = setup(false, { "alembic.json": manifest(["pages/a.md", "pages/b.md", "pages/c.md"]), "pages/a.md": "# A\n", "pages/b.md": "# B\n", "pages/c.md": "# C\n" });
    q.add(move("m2", "pages/b.md", "private/instructor/b.md", "# B\n"));
    await drainCourse(P, "w", q, repo);
    expect(q.row("m2").status).toBe("done");
    expect(listOf(repo)).toEqual(["pages/a.md", "pages/c.md"]);
  });
  it("a move that touches no course page leaves the list (and the settings) alone", async () => {
    const { repo, q } = setup(false, { "alembic.json": manifest(["pages/a.md"]), "pages/a.md": "# A\n", "private/instructor/x.md": "# X\n" });
    const before = repo.byId(repo.headSha).files.get("alembic.json");
    q.add(move("m3", "private/instructor/x.md", "private/instructor/y.md", "# X\n"));
    await drainCourse(P, "w", q, repo);
    expect(q.row("m3").status).toBe("done");
    expect(repo.byId(repo.headSha).files.get("alembic.json")).toBe(before);
  });
});
