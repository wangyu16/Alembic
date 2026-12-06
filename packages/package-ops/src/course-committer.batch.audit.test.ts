/* AUDIT (independent, adversarial) of write-batching-v3. Fakes copied verbatim from course-committer.batch.test.ts. Each test asserts the CORRECT behaviour; a failing test is a finding. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Role } from "@alembic/package-contract";
import { drainCourse, HeadMoved, MAX_ATTEMPTS, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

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
    // [audit fake corrected by the implementer] as the store's contract (QueueStore.nextInBatch) and its SQL: an
    // upload or a move never joins a batch. The committer's own check of what it is handed is tested in WB.10.
    if (r && r.payload.files.some((f) => f.blob || f.movedFrom)) return undefined;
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


/** A queue whose lease really runs out (committer_acquire: 60 s, renewed only by acquire; committer_holds checks lease_until). */
function leased(q: MemQueue, leaseMs: number) {
  let until = 0;
  const qq = q as unknown as { holder: string | null; fence: number; holds: (h: string, f: string) => boolean; acquire: (p: string, h: string) => Promise<string | null> };
  qq.holds = (hh, f) => hh === qq.holder && f === String(qq.fence) && Date.now() < until;
  qq.acquire = async (_p, hh) => {
    if (qq.holder && qq.holder !== hh && Date.now() < until) return null;
    if (qq.holder !== hh || Date.now() >= until) qq.fence++; // an expired lease is taken afresh, fence + 1 (0037)
    qq.holder = hh;
    until = Date.now() + leaseMs;
    return String(qq.fence);
  };
}

describe("AUDIT write-batching-v3", () => {
  it("[A1] a move GitHub refuses for good (422, e.g. a protected branch) is refused as one by one, not retried forever", async () => {
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      repo.moveError = Object.assign(new Error("Protected branch update failed"), { status: 422 });
      await drainCourse(P, "w", q, repo);
      return q.row("r1").status;
    };
    const one = await run(false);
    const all = await run(true);
    expect(one).toBe("refused");
    expect(all).toBe(one); // FAILS: "retry" (every 60 s, forever; the course's queue waits behind it)
  });

  it("[A1b] a move that keeps failing ends as failed after MAX_ATTEMPTS, as one by one (strict order: the course is otherwise wedged)", async () => {
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
      q.add(sync("r2", "owner", "study-guide/other.md", null, "x\n"));
      repo.moveError = new Error("ref update request aborted");
      for (let k = 0; k < MAX_ATTEMPTS + 2; k++) { q.due(); await drainCourse(P, "w", q, repo).catch(() => 0); }
      return q.row("r1").status;
    };
    expect(await run(false)).toBe("failed");
    expect(await run(true)).toBe("failed"); // FAILS: "retry" — retryFor() never applies MAX_ATTEMPTS
  });

  it("[A2] a row timing out while a batch is decided AGAIN (after a push) leaves no claimed row behind in 'processing'", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", "study-guide/slow.md", null, "s\n"));
    q.add(sync("r3", "co", "study-guide/after.md", null, "a\n"));
    let pushed = false;
    repo.onMove = () => {
      if (pushed) return;
      pushed = true;
      repo.push({ "concepts/gases.md": "plan pushed\n" }); // Door C, between build and move
      repo.readDelay.set("study-guide/slow.md", 300); // r2 is slow the second time round
    };
    await drainCourse(P, "w", q, repo, 50, { deadlineMs: 150 });
    await sleep(350);
    expect(q.row("r1").status).toBe("done");
    expect(q.row("r2").status).toBe("retry");
    // r3 was claimed in round 0 and never finished in round 1: it stays 'processing' with no worker on it.
    expect(q.row("r3").status).not.toBe("processing"); // FAILS: "processing"
  });

  it("[A2b] ...and the next pass counts r3 as abandoned (a worker 'died'), though none did", async () => {
    const { repo, q } = setup(true);
    q.add(sync("r1", "owner", G, base, sg("ONE", "two", "three")));
    q.add(sync("r2", "co", "study-guide/slow.md", null, "s\n"));
    q.add(sync("r3", "co", "study-guide/after.md", null, "a\n"));
    let pushed = false;
    repo.onMove = () => { if (!pushed) { pushed = true; repo.push({ "concepts/gases.md": "plan pushed\n" }); repo.readDelay.set("study-guide/slow.md", 300); } };
    await drainCourse(P, "w", q, repo, 50, { deadlineMs: 150 });
    await sleep(350);
    repo.readDelay.clear();
    q.due();
    await drainCourse(P, "w", q, repo, 50, { deadlineMs: 150 });
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect(q.row("r3").abandons).toBe(0); // FAILS: 1
  });

  it("[A3] the lease is renewed while a batch is decided again: a push during the move doesn't cost the whole batch its lease", async () => {
    const run = async (batching: boolean) => {
      const { repo, q } = setup(batching);
      leased(q, 250);
      for (let i = 0; i < 4; i++) {
        q.add(sync(`r${i}`, "owner", `study-guide/p${i}.md`, null, `${i}\n`));
        repo.readDelay.set(`study-guide/p${i}.md`, 100); // each save takes ~0.1 s of GitHub reads; the lease is 0.25 s
      }
      let pushed = false;
      repo.onMove = () => { if (!pushed) { pushed = true; repo.push({ "concepts/gases.md": "plan pushed\n" }); } };
      const err = await drainCourse(P, "w", q, repo).then(() => null, (e: Error) => e.message);
      return { err, statuses: q.rows.map((r) => r.status) };
    };
    const one = await run(false);
    expect(one).toEqual({ err: null, statuses: ["done", "done", "done", "done"] });
    const all = await run(true);
    expect(all).toEqual(one); // FAILS: { err: "lease lost", statuses: all "processing" } — round 1 re-decides 4 rows with no renewal
  });

  it("[A4] a crash after the batch's move: every row is still recognised as landed when the branch moved on a little (Door C)", async () => {
    const { repo, q } = setup(true);
    let text = base;
    for (let i = 0; i < 20; i++) {
      const next = sg(`one ${i}`, "two", "three");
      q.add(sync(`r${i}`, "owner", G, text, next)); // one person typing: each save made on the one before
      text = next;
    }
    const realMove = repo.moveRef.bind(repo);
    repo.moveRef = async (i) => { await realMove(i); q.dead = true; throw new Error("worker killed"); }; // crash right after the move, before any row is recorded
    await drainCourse(P, "w", q, repo);
    repo.moveRef = realMove;
    for (let k = 0; k < 31; k++) repo.push({ [`notes/n${k}.md`]: `${k}\n` }); // e.g. one push of 31 commits made on GitHub meanwhile
    q.dead = false;
    q.holder = null;
    expect(q.rows.every((r) => r.status === "processing" && r.abandons === 0)).toBe(true);
    for (let k = 0; k < 25; k++) { q.due(); await drainCourse(P, "w2", q, repo); }
    // Before batching the unrecorded row was at most 2 commits deep (49 commits of margin); now r0 is 19 deep (31).
    expect(repo.history().filter((c) => c.message.includes("Alembic-Write: r0\n")).length).toBe(1); // FAILS: 3 — r0 re-decided as both-changed (same-block) against its own author's later save: a stale kept version + a top commit + a spurious Needs-you item
    expect(q.row("r0").result).toMatchObject({ recovered: true });
  });

  it("[A5] uploads (sync rows with a blob) keep going one at a time (spec rule 1)", async () => {
    const { repo, q } = setup(true);
    (q as unknown as { blobKnown: () => Promise<boolean> }).blobKnown = async () => true;
    q.add(sync("s1", "owner", G, base, sg("ONE", "two", "three")));
    q.add({ id: "up", packageId: P, kind: "sync", actorId: "owner", invokerId: null, payload: { files: [{ path: "study-guide/figures/a.png", baseVersion: null, text: null, blob: { sha: "b".repeat(40), size: 10 }, baseBlob: null }], fromOpenEditor: false } });
    const batched: string[] = [];
    const orig = q.nextInBatch.bind(q);
    q.nextInBatch = async (...a) => { const r = await orig(...a); if (r) batched.push(r.id); return r; };
    await drainCourse(P, "w", q, repo);
    expect(batched).not.toContain("up"); // FAILS: the upload joins the batch (only kind is checked)
  });
});
