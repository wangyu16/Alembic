/* AUDIT ROUND 3 (independent, adversarial) of write-batching-v3. Fakes copied verbatim from course-committer.batch.test.ts (lines 9-285). Each test asserts the CORRECT behaviour; a failing test is a finding. */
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

describe("AUDIT round 3 write-batching-v3", () => {
  it("[C1] a 422 caused by ONE row's content (a push ruleset on a path) refuses only that row, as one by one", async () => {
    const BLOCKED = "study-guide/blocked.md";
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      q.add(sync("r2", "owner", BLOCKED, null, "x\n"));
      q.add(sync("r3", "owner", "study-guide/new.md", null, "n\n"));
      // GitHub rejects the ref update when the new head contains a restricted path (repository rule violation: 422).
      wrapMove(repo, async (real, e, t, s) => {
        if (repo.byId(t).files.has(BLOCKED)) throw Object.assign(new Error("Repository rule violations found"), { status: 422 });
        return real(e, t, s);
      });
      await drainCourse(P, "w", q, repo);
      return statuses(q);
    };
    const one = await run(false);
    expect(one).toEqual(["done", "refused", "done"]);
    expect(await run(true)).toEqual(one); // FAILS: ["refused","refused","refused"]: r1's and r3's saves refused for r2's file
  });

  it("[C2] the client's own 20 s limit on the ref update (a TimeoutError, not the batch's budget) after the update reached GitHub never fails a landed save", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.row("r1").attempts = MAX_ATTEMPTS - 1; // its 8th try (it waited through an outage)
    // What GitHubClient.moveRef throws when its internal AbortSignal.timeout(20_000) fires (see commit-chain.audit3.test.ts):
    wrapMove(repo, async (real, e, t, s) => { await real(e, t, s); throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
    await drainCourse(P, "w", q, repo);
    expect(onBranch(repo, "r1")).toBe(true); // the save IS in the course
    expect(q.row("r1").status).not.toBe("failed"); // FAILS: "failed" (classified as a generic error at its last attempt)
  });

  it("[C2b] same in one by one (pre-existing): the landed save is marked failed", async () => {
    const { repo, q } = setup(false);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.row("r1").attempts = MAX_ATTEMPTS - 1;
    wrapMove(repo, async (real, e, t, s) => { await real(e, t, s); throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
    await drainCourse(P, "w", q, repo);
    expect(onBranch(repo, "r1")).toBe(true);
    expect(q.row("r1").status).not.toBe("failed"); // FAILS too: "failed"
  });

  it("[C3] a move that landed but answered with an error: a put-back row is decided again on top of LATER rows of the batch (out of order)", async () => {
    const A = sg("ONE", "two", "three");
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      q.add(sync("A", "owner", G, base, A));
      q.add(sync("N", "co", G, base, A, false)); // a repeat of A's text from another tab: nothing to change after A
      q.add(sync("C", "owner", G, A, sg("ONE!", "two", "three")));
      let once = true;
      wrapMove(repo, async (real, e, t, s) => {
        await real(e, t, s);
        if (once) { once = false; throw Object.assign(new Error("Bad Gateway"), { status: 502 }); } // the update reached GitHub
      });
      await drainCourse(P, "w", q, repo);
      for (let i = 0; i < 4; i++) { q.due(); await drainCourse(P, "w", q, repo); }
      return { rows: q.rows.map((r) => [r.id, r.status, (r.result as { files?: Array<{ outcome: string }> } | undefined)?.files?.[0]?.outcome]), kept: repo.history().filter((c) => c.message.startsWith("Kept version")).length, file: repo.file(G) };
    };
    const one = await run(false);
    expect(one.rows).toEqual([["A", "done", "landed"], ["N", "done", "landed"], ["C", "done", "landed"]]);
    expect(await run(true)).toEqual(one); // FAILS: N decided on A+C: both-changed, a spurious kept version (and a Needs-you item)
  });

  it("[C4] a batch decided again whose head read then fails: rows never decided in that round are not failed by it", async () => {
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      for (const id of ["r1", "r2", "r3"]) { q.add(sync(id, "owner", `study-guide/${id}.md`, null, `${id}\n`)); q.row(id).attempts = MAX_ATTEMPTS - 1; }
      let pushed = false;
      let broken = false;
      wrapMove(repo, async (real, e, t, s) => {
        if (!pushed) { pushed = true; repo.push({ "study-guide/other.md": "o\n" }); broken = true; } // someone pushes: decide again
        return real(e, t, s);
      });
      const head = repo.head.bind(repo);
      repo.head = async () => {
        if (broken) { broken = false; throw new SyntaxError("Unexpected end of JSON input"); } // one bad answer
        return head();
      };
      await drainCourse(P, "w", q, repo);
      return statuses(q);
    };
    const one = await run(false);
    // one by one: r1 alone meets the bad answer (at its last attempt it fails); r2 and r3 land.
    // [corrected by the implementer, round 4: the one bad head answer is now met by the landed check after the moved
    // head (round-4 D1 fix), which reads it as "not landed", so one by one r1 may now land too; the finding is about r2, r3]
    expect(one.slice(1)).toEqual(["done", "done"]);
    const all = await run(true);
    expect(all.slice(1)).not.toContain("failed"); // FAILS: ["failed","failed","failed"]
  });

  it("[C5 sound] the tightening: a refusal decided on top of uncommitted batch commits is not kept when the move fails", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", "study-guide/a.md", null, "a\n"));
    q.add(sync("r2", "owner", "study-guide/a.md", null, "b\n")); // create-exists on r1's commit only
    q.add(sync("r3", "nobody", "study-guide/x.md", null, "x\n")); // refused for its own reason, after r1
    repo.moveError = Object.assign(new Error("Bad Gateway"), { status: 502 });
    await drainCourse(P, "w", q, repo);
    expect(statuses(q)).toEqual(["retry", "retry", "queued"]);
    expect(q.row("r3").attempts).toBe(0);
    repo.moveError = undefined;
    for (let i = 0; i < 3; i++) { q.due(); await drainCourse(P, "w", q, repo); }
    expect(statuses(q)).toEqual(["done", "done", "refused"]);
  });
});
