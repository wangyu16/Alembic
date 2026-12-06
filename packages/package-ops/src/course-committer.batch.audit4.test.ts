/* AUDIT ROUND 4 (independent, adversarial) of write-batching-v3. Fakes copied verbatim from course-committer.batch.audit3.test.ts (lines 2-290). A failing test is a finding. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Role } from "@alembic/package-contract";
import { BATCH_MAX, drainCourse, HeadMoved, MAX_ATTEMPTS, processRow, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const sg = (...s: string[]) => "# T\n\n" + s.map((x, i) => `## S${i}\n\n${x}\n\n`).join("");
const P = "pkg-1";
const G = "study-guide/gases.md";
const base = sg("one", "two", "three");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
    if (this.dead) return undefined; // a dead worker claims nothing [fake corrected by the implementer, round 3]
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

type Move = (expected: string, to: string, signal?: AbortSignal) => Promise<void>;
/** Wrap the fake's private branch move (used by both commitChain and moveRef). */
function wrapMove(repo: FakeRepo, wrap: (real: Move, expected: string, to: string, signal?: AbortSignal) => Promise<void>) {
  const r = repo as unknown as { move: Move };
  const real = r.move.bind(repo);
  r.move = (e, t, s) => wrap(real, e, t, s);
}
const statuses = (q: MemQueue) => q.rows.map((r) => r.status);
const onBranch = (repo: FakeRepo, id: string) => repo.history().some((c) => c.message.includes(`Alembic-Write: ${id}\n`));

describe("AUDIT round 4 write-batching-v3", () => {
  it("[D1] a replayed ref update that landed but then meets someone's push (422 not-a-fast-forward = HeadMoved): the batch is decided again on top of itself", async () => {
    // GitHubClient.moveRef: PATCH #1 reaches GitHub, its answer is lost (502 / reset); sendWithRetry replays the PATCH
    // (PATCH is replayable); someone pushed in between, so the replay is not a fast-forward -> HeadMovedError.
    const A = sg("ONE", "two", "three");
    const B = sg("ONE-B", "two", "three");
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, A));
      q.add(sync("r2", "owner", G, A, B)); // the same person goes on editing the same section
      let once = true;
      wrapMove(repo, async (real, e, t, s) => {
        await real(e, t, s);
        if (once) { once = false; repo.push({ "concepts/gases.md": "plan, edited on GitHub\n" }); throw new HeadMoved(); }
      });
      await drainCourse(P, "w", q, repo);
      for (let i = 0; i < 3; i++) { q.due(); await drainCourse(P, "w", q, repo); }
      const hist = repo.history();
      return {
        statuses: statuses(q),
        r1Commits: hist.filter((c) => c.message.includes("Alembic-Write: r1\n")).length,
        r2Commits: hist.filter((c) => c.message.includes("Alembic-Write: r2\n")).length,
        kept: hist.filter((c) => c.message.startsWith("Kept version")).length,
        file: repo.file(G),
      };
    };
    const one = await run(false);
    expect(one).toEqual({ statuses: ["done", "done"], r1Commits: 1, r2Commits: 1, kept: 0, file: B });
    expect(await run(true)).toEqual(one);
  });

  it("[D1b] same, one row in the batch: its result loses its own commit (pre-existing in one by one too)", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    let once = true;
    wrapMove(repo, async (real, e, t, s) => {
      await real(e, t, s);
      if (once) { once = false; repo.push({ "concepts/gases.md": "x\n" }); throw new HeadMoved(); }
    });
    await drainCourse(P, "w", q, repo);
    expect(q.row("r1").status).toBe("done");
    expect(onBranch(repo, "r1")).toBe(true);
    expect((q.row("r1").result as { commits: string[] }).commits.length).toBe(1); // its commit is on the branch
  });

  it("[D2] a ref update that always times out (never lands) is never failed: the course waits forever (one by one too; before: failed at MAX_ATTEMPTS)", async () => {
    const { repo, q } = setup(false);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.row("r1").attempts = MAX_ATTEMPTS * 2 - 1; // [corrected by the implementer: the bound chosen for time limits is MAX_ATTEMPTS * 2 (coordinator, round 4); was MAX_ATTEMPTS + 5]
    wrapMove(repo, async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
    await drainCourse(P, "w", q, repo);
    expect(q.row("r1").status).toBe("failed");
  });
  it("[D1c] same race, and the second save's author is removed meanwhile: a save that IS on the branch is marked refused, and the first save's re-application overwrites it", async () => {
    const A = sg("ONE", "two", "three");
    const B = sg("ONE-B", "two", "three");
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, A));
    q.add(sync("r2", "co", G, A, B));
    let once = true;
    wrapMove(repo, async (real, e, t, s) => {
      await real(e, t, s);
      if (once) { once = false; repo.push({ "concepts/gases.md": "x\n" }); q.roles.delete("co"); throw new HeadMoved(); }
    });
    await drainCourse(P, "w", q, repo);
    for (let i = 0; i < 3; i++) { q.due(); await drainCourse(P, "w", q, repo); }
    const r2OnBranch = onBranch(repo, "r2");
    expect(r2OnBranch).toBe(true); // the batch's first move landed with r2's commit
    // a row whose commit is on the branch must not be reported refused, and its text must not be silently overwritten
    expect(q.row("r2").status).toBe("done");
    expect(repo.file(G)).toBe(B);
  });
  it("[D1d] same race, and the second save meets a passing error when decided again: it is later 'recovered' as done while the course holds the FIRST save's older text (a save lost, reported done)", async () => {
    const A = sg("ONE", "two", "three");
    const B = sg("ONE-B", "two", "three");
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, A));
    q.add(sync("r2", "co", G, A, B));
    let once = true;
    let flaky = false;
    const roleOf = q.roleOf.bind(q);
    q.roleOf = async (p: string, u: string) => {
      if (flaky && u === "co") { flaky = false; throw new Error("connection terminated unexpectedly"); } // one passing SQL error
      return roleOf(p, u);
    };
    wrapMove(repo, async (real, e, t, s) => {
      await real(e, t, s);
      if (once) { once = false; repo.push({ "concepts/gases.md": "x\n" }); flaky = true; throw new HeadMoved(); }
    });
    await drainCourse(P, "w", q, repo);
    for (let i = 0; i < 3; i++) { q.due(); await drainCourse(P, "w", q, repo); }
    expect(q.row("r2").status).toBe("done");
    expect(repo.file(G)).toBe(B); // r2 is reported done: the course must hold its text
  });
  it("[D3] C4 path: a row found already landed in round 0 is FAILED when the head read of the next round fails (one by one it is done at once)", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    // r1's move lands and the worker dies before recording anything.
    wrapMove(repo, async (real, e, t, s) => { await real(e, t, s); q.dead = true; throw new Error("worker killed"); });
    await drainCourse(P, "w", q, repo);
    q.dead = false;
    expect(onBranch(repo, "r1")).toBe(true);
    expect(q.row("r1").status).toBe("processing");
    q.row("r1").attempts = MAX_ATTEMPTS - 1; // reclaimed on its last attempt
    q.add(sync("r2", "owner", "study-guide/new.md", null, "n\n"));
    let pushed = false;
    let broken = false;
    (repo as unknown as { move: unknown }).move = (FakeRepo.prototype as unknown as { move: unknown }).move;
    wrapMove(repo, async (real, e, t, s) => {
      if (!pushed) { pushed = true; repo.push({ "study-guide/other.md": "o\n" }); broken = true; }
      return real(e, t, s);
    });
    const head = repo.head.bind(repo);
    repo.head = async () => { if (broken) { broken = false; throw new SyntaxError("Unexpected end of JSON input"); } return head(); };
    q.holder = null; // the lease ran out
    await drainCourse(P, "w2", q, repo);
    expect([q.row("r1").status, q.row("r1").error]).toEqual(["done", undefined]); // it IS on the branch
  });
  it("[D4 sound?] B1b's original path still holds when the head check misses (a stale head read): the landed row is retried, then done in a later failing batch, never refused", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    let stale: string | null = null;
    const head = repo.head.bind(repo);
    repo.head = async () => { if (stale) { const s = stale; stale = null; return s; } return head(); };
    const real = repo.moveRef.bind(repo);
    repo.moveRef = async (i) => { await real(i); repo.moveRef = real; stale = i.expectedHead; throw Object.assign(new Error("Bad Gateway"), { status: 502 }); };
    await drainCourse(P, "w", q, repo);
    expect(q.row("r1").status).toBe("retry");
    q.add(sync("r2", "owner", "study-guide/new.md", null, "n\n"));
    q.add(sync("r3", "owner", "study-guide/new3.md", null, "n\n"));
    repo.moveError = Object.assign(new Error("Protected branch update failed"), { status: 422 });
    q.due();
    await drainCourse(P, "w", q, repo);
    expect(statuses(q)).toEqual(["done", "refused", "refused"]);
  });
});

