/**
 * Save speed, second batch (queue-and-jobs-v3 §3.1, write-path-v3 §13): the trailer scan is skipped for a row without
 * planned commits when the repo recognises landings only by them (the GitHub adapter), the lease is renewed only when
 * less than a step needs is left, and the claim gate is the fenced record. Adversarial: a stale holder after its lease
 * lapsed (landing first, landing second, recording after the new claim), a crash between the ref move and the finish,
 * two workers at once, and a person's push between the decision to skip and the ref move. Plus the cost of one save as
 * bounds (repo calls, store statements).
 *
 * The fakes keep GitHub's and the database's rules that the proof rests on: the branch moves only by a non-force update
 * (fast-forward from the head it finds), after a read of the head; a commit is never flagged as Alembic's; every store
 * write is fenced on a live lease on the database's own clock (which the test moves, the committer's clock doesn't
 * see it), a lease is taken over only after it lapsed, a claim increments `attempts`, and the planned commits are
 * recorded only while the claim is current.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Role } from "@alembic/package-contract";
import { drainCourse, HeadMoved, scanNeeded, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const PATH = "study-guide/gases.md";
const T0 = "# Gases\n\n## Pressure\n\nText.\n";
const T1 = T0.replace("Text.", "Text one.");

type Commit = { sha: string; parent: string | null; files: Map<string, string>; message: string };

/** GitHub, as far as the committer's moves go: commits by id, one branch moved only by fast-forward. */
class Hub {
  commits = new Map<string, Commit>();
  head: string;
  private n = 0;
  constructor(files: Record<string, string>) {
    this.head = this.put(null, new Map(Object.entries(files)), "init");
  }
  put(parent: string | null, files: Map<string, string>, message: string): string {
    const sha = createHash("sha1").update(`${++this.n}`).digest("hex");
    this.commits.set(sha, { sha, parent, files, message });
    return sha;
  }
  isAncestor(a: string, b: string): boolean {
    for (let c: string | null = b; c; c = this.commits.get(c)!.parent) if (c === a) return true;
    return false;
  }
  /** A person pushes on GitHub. */
  push(files: Record<string, string>): string {
    const next = new Map(this.commits.get(this.head)!.files);
    for (const [p, t] of Object.entries(files)) next.set(p, t);
    this.head = this.put(this.head, next, "outside");
    return this.head;
  }
  file(path: string) { return this.commits.get(this.head)!.files.get(path) ?? null; }
  /** The branch's commits carrying this row's trailer. */
  landedFor(id: string): string[] {
    const out: string[] = [];
    for (let c: string | null = this.head; c; c = this.commits.get(c)!.parent) {
      if (this.commits.get(c)!.message.split("\n").some((l) => l.trim() === `Alembic-Write: ${id}`)) out.push(c);
    }
    return out;
  }
}

type Hooks = { afterBuild?: () => Promise<void>; beforePatch?: () => Promise<void>; beforeMoveRef?: () => Promise<void> };
const once = async (hooks: Hooks, k: keyof Hooks) => { const f = hooks[k]; hooks[k] = undefined; await f?.(); };

/** One worker's view of GitHub (its own hooks and call log), like the GitHub adapter: never flags a commit as Alembic's. */
function adapter(hub: Hub, hooks: Hooks = {}, calls: string[] = []): WorkingRepo & { calls: string[]; hooks: Hooks } {
  const at = (ref: string) => {
    const c = hub.commits.get(ref);
    if (!c) throw Object.assign(new Error("Not Found"), { status: 404 });
    return c;
  };
  const build = async (parent: string, steps: Array<{ message: string; files: ChainEntry[] }>) => {
    calls.push("build");
    let p = parent;
    const shas: string[] = [];
    for (const step of steps) {
      const files = new Map(at(p).files);
      for (const f of step.files) {
        if ("blobSha" in f) files.set(f.path, `blob:${f.blobSha}`);
        else if (f.content === null) files.delete(f.path);
        else files.set(f.path, f.content);
      }
      p = hub.put(p, files, step.message);
      shas.push(p);
    }
    await once(hooks, "afterBuild");
    return { commitShas: shas, head: p, tree: `t-${p}` };
  };
  const moveRef = async (i: { expectedHead: string; to: string }) => {
    await once(hooks, "beforeMoveRef");
    calls.push("move");
    if (hub.head !== i.expectedHead) throw new HeadMoved(); // the head read right before the update
    await once(hooks, "beforePatch");
    if (!hub.isAncestor(hub.head, i.to)) throw new HeadMoved(); // a non-force update: fast-forward only
    hub.head = i.to;
  };
  return {
    calls,
    hooks,
    landedByPlanOnly: true,
    async head() { calls.push("head"); return hub.head; },
    async readFile(ref, path) { calls.push("read"); return at(ref).files.get(path) ?? null; },
    async listPaths(ref) { return [...at(ref).files.keys()]; },
    async treeAt(ref) {
      return new Map([...at(ref).files].map(([p, t]) => [p, { sha: createHash("sha1").update(t).digest("hex"), mode: "100644" }]));
    },
    async isAncestor(a, b) { calls.push("isAncestor"); return hub.commits.has(a) && hub.isAncestor(a, b); },
    async commitMessage(sha) { return at(sha).message; },
    async recentCommits(limit) {
      calls.push("recent");
      const out: Array<{ sha: string; message: string }> = [];
      for (let c: string | null = hub.head; c && out.length < limit; c = hub.commits.get(c)!.parent) out.push({ sha: c, message: hub.commits.get(c)!.message });
      return out;
    },
    async buildChain(i) { return build(i.parent, i.steps); },
    moveRef,
    async commitChain(i) {
      const built = await build(i.expectedHead, i.steps);
      await i.beforeMove?.(built.commitShas);
      await moveRef({ expectedHead: i.expectedHead, to: built.head });
      return { commitShas: built.commitShas, head: built.head };
    },
  };
}

type Row = QueueRow & { status: string; seq: number; nextAt: number; planned: string[]; result?: unknown };

/** The queue's database: one lease per course on its own clock, fenced writes, claims that count attempts. */
class Db {
  now = 0;
  lease = { holder: null as string | null, fence: 0, until: -1 };
  rows: Row[] = [];
  versions = new Map<string, string>();
  /** The line (door-c-v3 §2); undefined: not kept. */
  lineHead: string | null | undefined = undefined;
  private seq = 0;
  add(row: Omit<QueueRow, "attempts">) {
    this.rows.push({ ...row, attempts: 0, abandons: 0, status: "queued", seq: ++this.seq, nextAt: 0, planned: [] });
  }
  holds(holder: string, fence: string) {
    return this.lease.holder === holder && String(this.lease.fence) === fence && this.lease.until > this.now;
  }
  row(id: string) { return this.rows.find((r) => r.id === id)!; }
  /** The lease runs out (the database's clock passes it); the committer's own clock doesn't move. */
  lapse() { this.now = this.lease.until + 1; }
}

/** One worker's connection to the queue: every call is one statement. */
class Store implements QueueStore {
  statements: string[] = [];
  crashOnFinish = false;
  leaseMs?: () => number;
  constructor(private readonly db: Db, withLeaseMs = true) {
    if (withLeaseMs) this.leaseMs = () => 60_000;
  }
  private s(name: string) { this.statements.push(name); }
  async changesetBlocked() { return null; }
  async acquire(_p: string, holder: string) {
    this.s("acquire");
    const l = this.db.lease;
    if (l.holder === holder && l.until > this.db.now) { l.until = this.db.now + 60_000; return String(l.fence); }
    if (l.until <= this.db.now || l.holder === holder) { l.holder = holder; l.fence++; l.until = this.db.now + 60_000; return String(l.fence); }
    return null;
  }
  private claim(r: Row): QueueRow {
    if (r.status === "processing") r.abandons = (r.abandons ?? 0) + 1;
    r.status = "processing";
    r.attempts++;
    return { id: r.id, packageId: r.packageId, kind: r.kind, actorId: r.actorId, invokerId: r.invokerId, attempts: r.attempts, abandons: r.abandons ?? 0, payload: r.payload, plannedShas: [...r.planned] };
  }
  private open() { return this.db.rows.filter((r) => ["queued", "processing", "retry"].includes(r.status)).sort((a, b) => a.seq - b.seq); }
  async next(_p: string, holder: string, fence: string) {
    this.s("next");
    if (!this.db.holds(holder, fence)) throw Object.assign(new Error("lease lost"), { code: "40001" });
    const r = this.open()[0];
    if (!r || (r.status === "retry" && r.nextAt > this.db.now)) return undefined;
    return this.claim(r);
  }
  async acquireNext(p: string, holder: string, fence: string | null) {
    const before = this.statements.length;
    const f = await this.acquire(p, holder);
    let out: { fence: string | null; row?: QueueRow } = { fence: f };
    if (f !== null && (fence === null || f === fence)) {
      const row = await this.next(p, holder, f);
      out = { fence: f, ...(row ? { row } : {}) };
    }
    this.statements.splice(before, this.statements.length - before, "take");
    return out;
  }
  async nextInBatch(_p: string, holder: string, fence: string, claimed: string[]) {
    this.s("nextInBatch");
    const r = this.open().find((x) => !claimed.includes(x.id));
    if (!r || r.kind !== "sync" || r.status !== "queued" || !this.db.holds(holder, fence)) return undefined;
    return this.claim(r);
  }
  async finish(i: { id: string; holder: string; fence: string; status: RowStatus; result?: unknown; error?: string; retryAfterSeconds?: number }) {
    this.s("finish");
    if (this.crashOnFinish) throw new Error("the worker died");
    const r = this.db.row(i.id);
    if (!this.db.holds(i.holder, i.fence)) throw Object.assign(new Error("lease lost"), { code: "40001" });
    if (r.status !== "processing") throw new Error("row is not being processed");
    r.status = i.status;
    r.result = i.result ?? r.result;
    if (i.status === "retry") r.nextAt = this.db.now + (i.retryAfterSeconds ?? 60) * 1000;
  }
  async release(id: string, holder: string, fence: string, attempts: number) {
    this.s("release");
    const r = this.db.row(id);
    if (r.status === "processing" && r.attempts === attempts && this.db.holds(holder, fence)) { r.status = "queued"; r.attempts--; }
  }
  private current(id: string, holder: string, fence: string, attempts: number) {
    const r = this.db.row(id);
    return r.status === "processing" && r.attempts === attempts && this.db.holds(holder, fence);
  }
  async claimCurrent(id: string, holder: string, fence: string, attempts: number) { this.s("claimCurrent"); return this.current(id, holder, fence, attempts); }
  async claimsCurrent(claims: Array<{ id: string; attempts: number }>, holder: string, fence: string) {
    this.s("claimsCurrent");
    return claims.every((c) => this.current(c.id, holder, fence, c.attempts));
  }
  async recordPlanned(id: string, holder: string, fence: string, attempts: number, shas: string[]) {
    this.s("recordPlanned");
    if (!this.current(id, holder, fence, attempts)) throw Object.assign(new Error("claim lost"), { code: "40001" });
    this.db.row(id).planned.push(...shas);
  }
  async recordPlannedIfCurrent(id: string, holder: string, fence: string, attempts: number, shas: string[]) {
    this.s("recordPlannedIfCurrent");
    if (!this.current(id, holder, fence, attempts)) return false;
    this.db.row(id).planned.push(...shas);
    return true;
  }
  async roleOf(): Promise<Role> { this.s("roleOf"); return "owner"; }
  async baseText(_p: string, _path: string, version: string) { this.s("baseText"); return this.db.versions.get(version); }
  line?: QueueStore["line"] = async () => { this.s("line"); return this.db.lineHead === undefined ? null : { head: this.db.lineHead, own: null }; };
  advanceLine?: QueueStore["advanceLine"] = async (_p, from, to) => {
    this.s("advanceLine");
    if (this.db.lineHead === undefined || this.db.lineHead !== from) return false;
    this.db.lineHead = to;
    return true;
  };
}

const P = "pkg";
function course(o: { line?: boolean } = {}) {
  const hub = new Hub({ [PATH]: T0, "alembic.json": "{}\n" });
  const db = new Db();
  db.versions.set(h(T0), T0);
  if (o.line) db.lineHead = hub.head;
  return { hub, db };
}
const sync = (id: string, text = T1, from = T0, fromOpenEditor = true): Omit<QueueRow, "attempts"> => ({
  id, packageId: P, kind: "sync", actorId: "u1", invokerId: null, payload: { files: [{ path: PATH, baseVersion: h(from), text }], fromOpenEditor },
});
/** A person's edit of the same section: a row applied again on top of it would add commits of its own (kept version). */
const PERSON = T0.replace("Text.", "Text by a person.");
const restore = (id: string, text = T1, of = "x".repeat(40)): Omit<QueueRow, "attempts"> => ({
  id, packageId: P, kind: "restore", actorId: "u1", invokerId: null, payload: { files: [{ path: PATH, baseVersion: h(T0), text, restoreOf: of }] },
});
const deferred = () => {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
};
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(cond: () => boolean) {
  for (let i = 0; i < 500 && !cond(); i++) await tick();
  if (!cond()) throw new Error("never reached");
}

describe("the trailer scan is asked only when it can find something (queue-and-jobs-v3 §3.1)", () => {
  it("[SP.6] scanNeeded: a GitHub-like repo and a row without planned commits: no; planned commits, or a repo that may flag its own: yes", () => {
    expect(scanNeeded({ plannedShas: [] }, { landedByPlanOnly: true })).toBe(false);
    expect(scanNeeded({}, { landedByPlanOnly: true })).toBe(false);
    expect(scanNeeded({ plannedShas: ["a"] }, { landedByPlanOnly: true })).toBe(true);
    expect(scanNeeded({ plannedShas: [] }, {})).toBe(true);
  });

  it("[SP.6] a save on its first attempt reads no history; a row tried before (planned commits) is scanned and found landed", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const repo = adapter(hub);
    expect(await drainCourse(P, "A", new Store(db), repo)).toBe(1);
    expect(repo.calls).not.toContain("recent");
    expect(hub.landedFor("r1")).toHaveLength(1);

    // A row whose earlier attempt recorded commits that landed: scanned, recognised, not committed again.
    const { hub: hub2, db: db2 } = course();
    db2.add(sync("r2"));
    const a = adapter(hub2);
    const store = new Store(db2);
    store.crashOnFinish = true; // the worker dies after the move, before recording the row
    await expect(drainCourse(P, "A", store, a)).rejects.toThrow("the worker died");
    expect(hub2.landedFor("r2")).toHaveLength(1);
    db2.lapse();
    const b = adapter(hub2);
    expect(await drainCourse(P, "B", new Store(db2), b)).toBe(1);
    expect(b.calls).toContain("recent");
    expect(b.calls).not.toContain("move");
    expect(hub2.landedFor("r2")).toHaveLength(1);
    expect(db2.row("r2").status).toBe("done");
    expect((db2.row("r2").result as { recovered?: boolean }).recovered).toBe(true);
  });
});

describe("double commits stay impossible (adversarial)", () => {
  it("[SP.6] a stale holder records its commits, then its lease lapses; the new holder (its row carries the planned commits: scanned) and the stale one race the move: the stale one lands, the new holder finds it", async () => {
    const { hub, db } = course();
    db.add(sync("r1", T1, T0, false)); // not from an open editor: applied again over a person's edit, it would keep a version
    const pauseA = deferred();
    const a = adapter(hub, { beforePatch: () => pauseA.p });
    const runA = drainCourse(P, "A", new Store(db), a).catch((e: Error) => e);
    await until(() => a.calls.includes("move")); // A recorded its commits and read the head; its update is on its way
    expect(db.row("r1").planned).toHaveLength(1);
    db.lapse();
    const pauseB = deferred();
    const b = adapter(hub, { beforePatch: () => pauseB.p });
    const runB = drainCourse(P, "B", new Store(db), b);
    await until(() => b.calls.includes("move"));
    expect(b.calls).toContain("recent"); // B's row carried A's planned commits: scanned (none on the branch yet)
    pauseA.open(); // A's update lands first
    await runA; // A then can't record anything (its lease is gone)
    hub.push({ [PATH]: PERSON }); // and a person edits the same section right after
    pauseB.open(); // B's update meets a moved head, decides again, and finds A's commit
    expect(await runB).toBe(1);
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(hub.file(PATH)).toBe(PERSON);
    expect(db.row("r1").status).toBe("done");
  });

  it("[SP.6] the same race, the new holder lands first: the stale one's update is refused as a moved head and it records nothing", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const pauseA = deferred();
    const a = adapter(hub, { beforePatch: () => pauseA.p });
    const runA = drainCourse(P, "A", new Store(db), a).catch((e: Error) => e);
    await until(() => a.calls.includes("move"));
    db.lapse();
    const b = adapter(hub);
    expect(await drainCourse(P, "B", new Store(db), b)).toBe(1);
    pauseA.open();
    await runA;
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(db.row("r1").status).toBe("done");
  });

  it("[SP.6] a stale holder that records after the new claim can't move: the new holder skips the scan (no planned commits) and lands once", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const pauseA = deferred();
    const a = adapter(hub, { afterBuild: () => pauseA.p }); // built, not yet recorded
    const runA = drainCourse(P, "A", new Store(db), a).catch((e: Error) => e);
    await until(() => a.calls.includes("build"));
    db.lapse();
    const b = adapter(hub);
    expect(await drainCourse(P, "B", new Store(db), b)).toBe(1);
    expect(b.calls).not.toContain("recent"); // nothing to find: A recorded nothing
    pauseA.open();
    await runA;
    expect(a.calls).not.toContain("move");
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(db.row("r1").status).toBe("done");
    expect(db.row("r1").planned).toHaveLength(1); // B's only
  });

  it("[SP.6] the same for an Undo/Restore (applied alone, commit and move in one): recording after the new claim is refused, one commit", async () => {
    const { hub, db } = course();
    db.add(restore("u1"));
    const pauseA = deferred();
    const a = adapter(hub, { afterBuild: () => pauseA.p });
    const runA = drainCourse(P, "A", new Store(db), a).catch((e: Error) => e);
    await until(() => a.calls.includes("build"));
    db.lapse();
    const b = adapter(hub);
    expect(await drainCourse(P, "B", new Store(db), b)).toBe(1);
    expect(b.calls).not.toContain("recent");
    pauseA.open();
    await runA;
    expect(a.calls).not.toContain("move");
    expect(hub.landedFor("u1")).toHaveLength(1);
  });

  it("[SP.6] an Undo/Restore whose stale attempt recorded and then landed before the new holder's move: found by the scan before the move, one commit", async () => {
    const { hub, db } = course();
    db.add(restore("u1"));
    const pauseA = deferred();
    const a = adapter(hub, { beforePatch: () => pauseA.p });
    const runA = drainCourse(P, "A", new Store(db), a).catch((e: Error) => e);
    await until(() => a.calls.includes("move"));
    db.lapse();
    const pauseB = deferred();
    const b = adapter(hub, { beforeMoveRef: () => pauseB.p });
    const runB = drainCourse(P, "B", new Store(db), b);
    await until(() => b.calls.filter((c) => c === "build").length > 0);
    pauseA.open();
    await runA;
    hub.push({ [PATH]: PERSON }); // applied again over this, a restore would keep a version and put the person's on top
    pauseB.open();
    expect(await runB).toBe(1);
    expect(hub.landedFor("u1")).toHaveLength(1);
    expect(db.row("u1").status).toBe("done");
  });

  it("[SP.6] a crash between the ref move and the finish, then a retry by the same worker: found landed, never committed again", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const store = new Store(db);
    store.crashOnFinish = true;
    await expect(drainCourse(P, "A", store, adapter(hub))).rejects.toThrow("the worker died");
    store.crashOnFinish = false;
    db.lapse();
    const again = adapter(hub);
    expect(await drainCourse(P, "A", store, again)).toBe(1);
    expect(again.calls).not.toContain("move");
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(db.row("r1").abandons).toBe(1);
  });

  it("[SP.6] two workers at once: one holds the course; every row lands exactly once", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    db.add(sync("r2", T1.replace("Pressure", "Volume"), T1));
    db.versions.set(h(T1), T1);
    const [n1, n2] = await Promise.all([drainCourse(P, "A", new Store(db), adapter(hub)), drainCourse(P, "B", new Store(db), adapter(hub))]);
    expect(n1 + n2).toBe(2);
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(hub.landedFor("r2")).toHaveLength(1);
  });

  it("[SP.6] a person pushes between the decision to skip the scan and the move: the move fails, the save is decided again on top (no line kept)", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const repo = adapter(hub, { beforeMoveRef: async () => { hub.push({ "other.md": "theirs\n" }); } });
    expect(await drainCourse(P, "A", new Store(db), repo)).toBe(1);
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(hub.file("other.md")).toBe("theirs\n"); // the person's change kept
    expect(hub.file(PATH)).toBe(T1);
  });

  it("[SP.6] the same with the line kept: the save waits for Door C, nothing written", async () => {
    const { hub, db } = course({ line: true });
    db.add(sync("r1"));
    const repo = adapter(hub, { beforePatch: async () => { hub.push({ "other.md": "theirs\n" }); } });
    await drainCourse(P, "A", new Store(db), repo);
    expect(hub.landedFor("r1")).toHaveLength(0);
    expect(db.row("r1").status).toBe("queued"); // back in the queue uncounted (a batch decided again: write-batching-v3)
    expect(db.row("r1").planned).toHaveLength(1); // its first build stays recorded: the next attempt scans
    expect(hub.file("other.md")).toBe("theirs\n");
  });

  it("[SP.7] a lapse the committer's clock didn't foresee: its claims check and its records are refused by the database, nothing moved", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const pause = deferred();
    const a = adapter(hub, { afterBuild: () => pause.p });
    const sa = new Store(db);
    const runA = drainCourse(P, "A", sa, a).catch((e: Error) => e);
    await until(() => a.calls.includes("build"));
    db.lapse();
    await new Store(db).acquire(P, "B"); // taken over, nothing claimed yet
    pause.open();
    await runA;
    expect(a.calls).not.toContain("move");
    expect(hub.landedFor("r1")).toHaveLength(0);
    expect(db.row("r1").planned).toHaveLength(0);
    expect(sa.statements.filter((s) => s === "acquire")).toHaveLength(0); // it never renewed: the lease looked young
  });
});

describe("a batch decided again keeps a row found landed (self-audit, predates the second batch)", () => {
  it("[SP.6] a row whose landing is deeper than one page of history, found by the direct question, is not applied again when the batch is decided again", async () => {
    const { hub, db } = course();
    db.add(sync("r1", T1, T0, false)); // not from an open editor: applied again over a person's edit, it would keep a version
    const store = new Store(db);
    store.crashOnFinish = true; // r1 lands, the worker dies before recording it
    await expect(drainCourse(P, "A", store, adapter(hub))).rejects.toThrow("the worker died");
    expect(hub.landedFor("r1")).toHaveLength(1);
    // Then a person edits the same section, and 120 more commits follow (Door C keeps no line here).
    hub.push({ [PATH]: PERSON });
    for (let n = 0; n < 120; n++) hub.push({ [`notes/n${n}.md`]: `${n}\n` });
    db.lapse();
    db.versions.set(h(PERSON), PERSON);
    db.add(sync("r2", PERSON.replace("Pressure", "Volume"), PERSON));
    // The batch's first move meets a moved head (a push), so it is decided again: r1 must stay found, not decided anew.
    const b = adapter(hub, { beforeMoveRef: async () => { hub.push({ "other.md": "x\n" }); } });
    expect(await drainCourse(P, "B", new Store(db), b)).toBe(2);
    expect(hub.landedFor("r1")).toHaveLength(1);
    expect(hub.landedFor("r2")).toHaveLength(1);
    expect(db.row("r1").status).toBe("done");
  });
});

describe("what one save costs (bounds)", () => {
  it("[SP.8] a one-file save: GitHub head, 2 reads, build, move, no history; 9 store statements, the lease renewed only with the claims", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const repo = adapter(hub);
    const store = new Store(db);
    expect(await drainCourse(P, "A", store, repo)).toBe(1);
    expect(repo.calls.filter((c) => c !== "read")).toEqual(["head", "build", "move"]);
    expect(repo.calls.filter((c) => c === "read").length).toBeLessThanOrEqual(2);
    // The line (door-c-v3 §2) is read once per batch; this store keeps none, so nothing moves it.
    expect(store.statements).toEqual(["take", "line", "roleOf", "baseText", "recordPlannedIfCurrent", "nextInBatch", "claimsCurrent", "finish", "take"]);
  });

  it("[SP.8] an Undo/Restore: no history read; the settings read with its text", async () => {
    const { hub, db } = course();
    db.add(restore("u1"));
    const repo = adapter(hub);
    const store = new Store(db);
    expect(await drainCourse(P, "A", store, repo)).toBe(1);
    expect(repo.calls).not.toContain("recent");
    expect(repo.calls.filter((c) => c !== "read")).toEqual(["head", "build", "move"]);
    expect(store.statements).toEqual(["take", "roleOf", "line", "recordPlannedIfCurrent", "finish", "take"]);
  });

  it("[SP.7] a store that doesn't say its lease length is renewed before every step, as before", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    const store = new Store(db, false);
    expect(await drainCourse(P, "A", store, adapter(hub))).toBe(1);
    expect(store.statements.filter((s) => s === "acquire").length).toBe(3); // before the next row, the move, the record
  });

  it("[SP.7] a batch of 3 saves: the lease is renewed only when less than a step needs is left (once at the start, once at the end)", async () => {
    const { hub, db } = course();
    db.add(sync("r1"));
    db.add(sync("r2", T1.replace("Pressure", "Volume"), T1));
    db.add(sync("r3", T1.replace("Pressure", "Volume").replace("Text one.", "Text three."), T1.replace("Pressure", "Volume")));
    db.versions.set(h(T1), T1);
    db.versions.set(h(T1.replace("Pressure", "Volume")), T1.replace("Pressure", "Volume"));
    const store = new Store(db);
    const repo = adapter(hub);
    expect(await drainCourse(P, "A", store, repo)).toBe(3);
    expect(store.statements.filter((s) => s === "acquire")).toHaveLength(0);
    expect(store.statements.filter((s) => s === "take")).toHaveLength(2);
    expect(store.statements.filter((s) => s === "claimsCurrent")).toHaveLength(1);
    expect(repo.calls.filter((c) => c === "move")).toHaveLength(1);
    expect(hub.file(PATH)).toBe(T1.replace("Pressure", "Volume").replace("Text one.", "Text three."));
  });
});
