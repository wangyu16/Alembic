/**
 * The course committer against an in-memory queue and a fake working repo
 * (claims A4.1–A4.4, A4.6, A4.7, A4.9, A4.13, A4.14, Q.3 orchestration).
 * Real multi-connection contention (A4.5, Q.4) runs against real Postgres on
 * the testing database.
 */
import { applyCourseOp } from "./course-ops";
import type { ChainEntry, RowFile } from "./course-committer";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Role } from "@alembic/package-contract";
import {
  drainCourse,
  HeadMoved,
  MAX_ATTEMPTS,
  processRow,
  RepoUnavailableError,
  type QueueRow,
  type QueueStore,
  type RowStatus,
  type WorkingRepo,
} from "./course-committer";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const sg = (...s: string[]) => "# T\n\n" + s.map((x, i) => `## S${i}\n\n${x}\n\n`).join("");

class FakeRepo implements WorkingRepo {
  commits: Array<{ sha: string; parent: string | null; files: Map<string, string>; message: string; alembic?: boolean }> = [];
  refMoves = 0;
  beforeMove?: () => void;
  failWith?: Error;
  constructor(initial: Record<string, string>) {
    this.commits.push({ sha: "c0", parent: null, files: new Map(Object.entries(initial)), message: "init" });
  }
  headSha = "c0";
  /** Commit ids are never reused, as on GitHub: commits built for a move that failed still took theirs. */
  private lastId = 0;
  private newId() { return `c${++this.lastId}`; }
  private byId(sha: string) {
    return this.commits.find((c) => c.sha === sha)!;
  }
  async head() {
    if (this.failWith) throw this.failWith;
    return this.headSha;
  }
  async readFile(ref: string, path: string) {
    if (!this.commits.some((c) => c.sha === ref)) throw Object.assign(new Error("Not Found"), { status: 404 }); // as GitHub answers
    return this.byId(ref).files.get(path) ?? null;
  }
  async listPaths(ref: string) {
    return [...this.byId(ref).files.keys()];
  }
  blobs = new Map<string, Uint8Array>();
  async readBlob(sha: string) {
    const b = this.blobs.get(sha);
    if (!b) throw Object.assign(new Error("Not Found"), { status: 404 });
    return b;
  }
  async treeAt(ref: string) {
    const out = new Map<string, { sha: string; mode: string }>();
    for (const [p, t] of this.byId(ref).files) out.set(p, { sha: t.startsWith("blob:") ? t.slice(5) : createHash("sha1").update(t).digest("hex"), mode: "100644" });
    return out;
  }
  async recentCommits(limit: number) {
    const out = [];
    let c: string | null = this.headSha;
    while (c && out.length < limit) {
      const x = this.byId(c);
      out.push({ sha: x.sha, message: x.message, byAlembic: x.alembic === true });
      c = x.parent;
    }
    return out;
  }
  /** Simulate someone pushing on GitHub. */
  push(files: Record<string, string>) {
    const prev = this.byId(this.headSha);
    const next = new Map(prev.files);
    for (const [p, t] of Object.entries(files)) next.set(p, t);
    const sha = this.newId();
    this.commits.push({ sha, parent: this.headSha, files: next, message: "outside" });
    this.headSha = sha;
  }
  async commitChain(input: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }>; beforeMove?: (shas: string[]) => Promise<void> }) {
    let parent = input.expectedHead;
    let files = new Map(this.byId(parent).files);
    const shas: string[] = [];
    const staged: typeof this.commits = [];
    for (const step of input.steps) {
      files = new Map(files);
      for (const f of step.files) {
        if ("blobSha" in f) files.set(f.path, `blob:${f.blobSha}`);
        else if (f.content === null) files.delete(f.path);
        else files.set(f.path, f.content);
      }
      const sha = this.newId();
      staged.push({ sha, parent, files, message: step.message, alembic: true });
      shas.push(sha);
      parent = sha;
    }
    this.beforeMove?.();
    await input.beforeMove?.(staged.map((x) => x.sha));
    if (this.headSha !== input.expectedHead) throw new HeadMoved();
    this.commits.push(...staged);
    this.headSha = parent;
    this.refMoves++;
    return { commitShas: shas, head: parent };
  }
  file(path: string) {
    return this.byId(this.headSha).files.get(path) ?? null;
  }
}

class MemQueue implements QueueStore {
  async changesetBlocked(): Promise<string | null> { return null; }
  rows: Array<QueueRow & { status: string; seq: number; nextAt: number; result?: unknown; error?: string }> = [];
  roles = new Map<string, Role>();
  versions = new Map<string, string>(); // sha256 → text (what Alembic can still find)
  holder: string | null = null;
  fence = 0;
  seq = 0;
  add(row: Omit<QueueRow, "attempts">) {
    this.rows.push({ ...row, attempts: 0, status: "queued", seq: ++this.seq, nextAt: 0 });
  }
  remember(text: string) {
    this.versions.set(h(text), text);
  }
  async acquire(_p: string, holder: string) {
    if (this.holder && this.holder !== holder) return null;
    if (this.holder !== holder) this.fence++;
    this.holder = holder;
    return String(this.fence);
  }
  async next(p: string, holder: string, fence: string) {
    if (holder !== this.holder || fence !== String(this.fence)) throw new Error("lease lost");
    const open = this.rows.filter((r) => r.packageId === p && ["queued", "processing", "retry"].includes(r.status)).sort((a, b) => a.seq - b.seq);
    const r = open[0];
    if (!r || (r.status === "retry" && r.nextAt > Date.now())) return undefined;
    r.status = "processing";
    r.attempts++;
    return { ...r };
  }
  async finish(i: { id: string; status: RowStatus; result?: unknown; error?: string; retryAfterSeconds?: number }) {
    const r = this.rows.find((x) => x.id === i.id)!;
    r.status = i.status;
    r.result = i.result;
    r.error = i.error;
    if (i.status === "retry") r.nextAt = Date.now() + (i.retryAfterSeconds ?? 60) * 1000;
  }
  async roleOf(_p: string, user: string) {
    return this.roles.get(user) ?? "none";
  }
  async baseText(_p: string, _path: string, version: string) {
    return this.versions.get(version);
  }
  status(id: string) {
    return this.rows.find((r) => r.id === id)!.status;
  }
}

const P = "pkg-1";
const base = sg("one", "two", "three");

function setup() {
  const repo = new FakeRepo({ "study-guide/gases.md": base, "concepts/gases.md": "plan\n" });
  const q = new MemQueue();
  q.roles.set("owner", "owner");
  q.roles.set("co", "co-author");
  q.remember(base);
  q.remember("plan\n");
  return { repo, q };
}
const sync = (id: string, actor: string, path: string, baseText: string | null, text: string | null, fromOpenEditor = true): Omit<QueueRow, "attempts"> => ({
  id, packageId: P, kind: "sync", actorId: actor, invokerId: null,
  payload: { files: [{ path, baseVersion: baseText === null ? null : h(baseText), text }], fromOpenEditor },
});

describe("course committer", () => {
  it("A4.1 a sync from the current version lands in one commit with trailers", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    expect(await drainCourse(P, "w", q, repo)).toBe(1);
    expect(q.status("r1")).toBe("done");
    expect(repo.file("study-guide/gases.md")).toBe(sg("ONE", "two", "three"));
    expect(repo.refMoves).toBe(1);
    const msg = (await repo.recentCommits(1))[0]!.message;
    expect(msg).toContain("Alembic-Write: r1");
    expect(msg).toContain("Alembic-Actor: owner");
  });

  it("A4.2 two people editing different sections: both edits land", async () => {
    const { repo, q } = setup();
    q.add(sync("a", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    q.add(sync("b", "co", "study-guide/gases.md", base, sg("one", "two", "THREE")));
    await drainCourse(P, "w", q, repo);
    expect(repo.file("study-guide/gases.md")).toBe(sg("ONE", "two", "THREE"));
    expect((q.rows[1]!.result as { files: Array<{ outcome: string }> }).files[0]!.outcome).toBe("combined");
  });

  it("A4.3 same section from an open editor: the typist's text is on top, the other version is in history", async () => {
    const { repo, q } = setup();
    q.add(sync("a", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    q.add(sync("b", "co", "study-guide/gases.md", base, sg("uno", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(repo.file("study-guide/gases.md")).toBe(sg("uno", "two", "three"));
    const texts = repo.commits.map((c) => c.files.get("study-guide/gases.md"));
    expect(texts).toContain(sg("ONE", "two", "three"));
  });

  it("A4.3 same section from Replace (not an open editor): current stays on top; kept commit then restore, one ref move", async () => {
    const { repo, q } = setup();
    q.add(sync("a", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    q.add(sync("b", "co", "study-guide/gases.md", base, sg("uno", "two", "three"), false));
    await drainCourse(P, "w", q, repo);
    expect(repo.file("study-guide/gases.md")).toBe(sg("ONE", "two", "three"));
    const last = (await repo.recentCommits(2)).map((c) => c.message);
    expect(last[1]).toContain("Alembic-Kept: true");
    expect(repo.commits.at(-2)!.files.get("study-guide/gases.md")).toBe(sg("uno", "two", "three"));
    expect(repo.refMoves).toBe(2); // one per row
  });

  it("[blind A H2] a change kept as the other version is named so in History, never as taken", async () => {
    const { repo, q } = setup();
    q.add(sync("a", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    const b = sync("b", "co", "study-guide/gases.md", base, sg("uno", "two", "three"), false);
    q.add({ ...b, payload: { ...b.payload, summary: "Suggestion from Bo accepted", keptSummary: "Suggestion from Bo kept as the other version" } });
    const c = sync("c", "co", "study-guide/gases.md", sg("ONE", "two", "three"), sg("ONE", "two", "THREE"), false);
    q.add({ ...c, payload: { ...c.payload, summary: "Suggestion from Cy accepted", keptSummary: "Suggestion from Cy kept as the other version" } });
    await drainCourse(P, "w", q, repo);
    const msgs = (await repo.recentCommits(5)).map((m) => m.message.split("\n")[0]);
    expect(msgs).toContain("Suggestion from Bo kept as the other version");
    expect(msgs).not.toContain("Suggestion from Bo accepted");
    expect(msgs[0]).toBe("Suggestion from Cy accepted"); // landed: named as taken
  });

  it("[audit round 3 LOW] History names per file what was kept when only some files of a change were", async () => {
    const { repo, q } = setup();
    repo.push({ "study-guide/liquids.md": base });
    q.add(sync("a", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    const b = sync("b", "co", "study-guide/gases.md", base, sg("uno", "two", "three"), false);
    q.add({ ...b, payload: { ...b.payload, files: [...b.payload.files, { path: "study-guide/liquids.md", baseVersion: h(base), text: sg("L", "two", "three") }],
      summary: "Suggestion from Bo accepted", keptSummary: "Suggestion from Bo kept as the other version" } });
    await drainCourse(P, "w", q, repo);
    // Since blind round 4 T3: the summary is the change's own (it shows on every page); the page whose version was
    // kept aside is named on a line that only that page's History reads.
    const message = (await repo.recentCommits(1))[0]!.message;
    expect(message.split("\n")[0]).toBe("Suggestion from Bo accepted");
    expect(message).toContain("\nAlembic-Kept-Aside: study-guide/gases.md");
    expect(message).not.toContain("Alembic-Kept-Aside: study-guide/liquids.md");
    const { historyOf } = await import("./history");
    const commit = (await repo.recentCommits(1))[0]!;
    const info = [{ sha: "x".repeat(40), message: commit.message, date: "2026-11-08T00:00:00Z" }];
    expect(historyOf(info, new Set(["x".repeat(40)]), () => "Bo", "study-guide/gases.md")[0]).toMatchObject({ summary: "Suggestion from Bo accepted", keptAside: true });
    expect(historyOf(info, new Set(["x".repeat(40)]), () => "Bo", "study-guide/liquids.md")[0]!.keptAside).toBeUndefined();
  });

  it("A4.4 course-plan file: current stays on top even from an open editor", async () => {
    const { repo, q } = setup();
    q.add(sync("a", "owner", "concepts/gases.md", "plan\n", "plan A\n"));
    q.add(sync("b", "co", "concepts/gases.md", "plan\n", "plan B\n"));
    await drainCourse(P, "w", q, repo);
    expect(repo.file("concepts/gases.md")).toBe("plan A\n");
    expect(repo.commits.some((c) => c.files.get("concepts/gases.md") === "plan B\n")).toBe(true);
  });

  it("A4.6 a row that already landed (crash after the ref move) is recorded, not committed again", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    const row = (await q.next(P, (await q.acquire(P, "w"), "w"), String(q.fence)))!;
    await processRow(row, q, repo); // commits
    const moves = repo.refMoves;
    const again = await processRow(row, q, repo); // replay after a crash
    expect(again).toMatchObject({ status: "done", result: { recovered: true } });
    expect(repo.refMoves).toBe(moves);
  });

  it("A4.7 a GitHub push between the decision and the ref move: decided again, nothing overwritten", async () => {
    const { repo, q } = setup();
    let pushed = false;
    repo.beforeMove = () => {
      if (!pushed) {
        pushed = true;
        repo.push({ "study-guide/gases.md": sg("one", "TWO", "three") });
      }
    };
    q.add(sync("r1", "owner", "study-guide/gases.md", base, sg("ONE", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(repo.file("study-guide/gases.md")).toBe(sg("ONE", "TWO", "three"));
  });

  it("A4.13 records and the manifest are refused; server-only paths are refused at execution", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "owner", ".github/workflows/x.yml", null, "x"));
    q.add(sync("r2", "owner", "study-guide/gases.md", base, sg("ok", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(q.status("r1")).toBe("refused");
    expect(q.status("r2")).toBe("done");
  });

  it("A2.8 a member removed after queueing is refused at execution", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "co", "study-guide/gases.md", base, sg("x", "two", "three")));
    q.roles.delete("co");
    await drainCourse(P, "w", q, repo);
    expect(q.status("r1")).toBe("refused");
    expect(repo.file("study-guide/gases.md")).toBe(base);
  });

  it("A2.9 an agent changeset is capped by its invoker", async () => {
    const { repo, q } = setup();
    q.add({ id: "c1", packageId: P, kind: "changeset", actorId: null, invokerId: "co", payload: { files: [{ path: "README.md", baseVersion: null, text: "x" }] } });
    q.add({ id: "c2", packageId: P, kind: "changeset", actorId: null, invokerId: "co", payload: { files: [{ path: "study-guide/gases.md", baseVersion: h(base), text: sg("agent", "two", "three") }] } });
    await drainCourse(P, "w", q, repo);
    expect(q.status("c1")).toBe("refused");
    expect(q.status("c2")).toBe("done");
    expect((await repo.recentCommits(1))[0]!.message).toContain("Alembic-On-Behalf-Of: co");
  });

  it("Q.3 outages retry and hold the course; access problems flag a reconnect; repeated errors fail", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "owner", "study-guide/gases.md", base, sg("x", "two", "three")));
    q.add(sync("r2", "owner", "study-guide/gases.md", base, sg("y", "two", "three")));
    repo.failWith = new RepoUnavailableError("outage", "GitHub is down");
    expect(await drainCourse(P, "w", q, repo)).toBe(0);
    expect(q.status("r1")).toBe("retry");
    expect(q.status("r2")).toBe("queued");

    const { repo: r2, q: q2 } = setup();
    q2.add(sync("a", "owner", "study-guide/gases.md", base, sg("x", "two", "three")));
    r2.failWith = new RepoUnavailableError("access", "installation removed");
    await drainCourse(P, "w", q2, r2);
    expect(q2.rows[0]!.result).toEqual({ needsReconnect: true });

    const { repo: r3, q: q3 } = setup();
    r3.failWith = new Error("boom");
    q3.add(sync("z", "owner", "study-guide/gases.md", base, sg("x", "two", "three")));
    const row = { ...q3.rows[0]!, attempts: MAX_ATTEMPTS };
    expect(await processRow(row, q3, r3)).toMatchObject({ status: "failed" });
  });

  it("an abandoned row is failed after MAX_ABANDONS only if it did not land; a landed one is recorded done", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "owner", "study-guide/gases.md", base, sg("x", "two", "three")));
    const row = { ...q.rows[0]!, attempts: 9, abandons: 8 };
    expect(await processRow(row, q, repo)).toMatchObject({ status: "failed" });
    const landedRow = { ...q.rows[0]!, attempts: 1 };
    await processRow(landedRow, q, repo); // lands
    expect(await processRow({ ...landedRow, attempts: 10, abandons: 9 }, q, repo)).toMatchObject({ status: "done", result: { recovered: true } });
  });

  it("GitHub errors are classified by status: outage, lost access, deterministic refusal", async () => {
    const err = (status: number, rateLimited = false) => Object.assign(new Error("gh"), { status, rateLimited });
    for (const [e, expected] of [
      [err(502), { status: "retry" }],
      [err(403, true), { status: "retry" }],
      [err(401), { status: "retry", access: true }],
      [err(404), { status: "retry", access: true }],
      [err(422), { status: "refused" }],
    ] as const) {
      const { repo, q } = setup();
      repo.failWith = e;
      q.add(sync("r", "owner", "study-guide/gases.md", base, sg("x", "two", "three")));
      expect(await processRow({ ...q.rows[0]!, attempts: 1 }, q, repo), String(e)).toMatchObject(expected);
    }
  });

  it("A4.0 a duplicate sync of identical text commits nothing", async () => {
    const { repo, q } = setup();
    q.add(sync("r1", "owner", "study-guide/gases.md", base, base));
    await drainCourse(P, "w", q, repo);
    expect(q.status("r1")).toBe("done");
    expect(repo.refMoves).toBe(0);
  });
});

describe("manifest by compare-and-swap (W-10)", () => {
  const M = (mode: "draft" | "package") => `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "T", license: "CC-BY-4.0", createdAt: "2026-10-28T00:00:00Z", chapters: [{ slug: "gases", title: "Gases", mode }] }, null, 2)}\n`;
  const sys = (id: string, baseText: string | null, text: string | null): Omit<QueueRow, "attempts"> => ({
    id, packageId: P, kind: "system", actorId: "owner", invokerId: null,
    payload: { files: [{ path: "alembic.json", baseVersion: baseText === null ? null : h(baseText), text }] },
  });
  const withManifest = () => {
    const { repo, q } = setup();
    return { repo: new FakeRepo({ "alembic.json": M("draft"), "study-guide/gases.md": base }), q };
  };

  it("lands on exactly the version it was made from", async () => {
    const { repo, q } = withManifest();
    q.add(sys("m1", M("draft"), M("package")));
    await drainCourse(P, "w", q, repo);
    expect(q.status("m1")).toBe("done");
    expect(repo.file("alembic.json")).toBe(M("package"));
  });

  it("is refused when the manifest changed meanwhile (no merge)", async () => {
    const { repo, q } = withManifest();
    q.add(sys("m2", M("package"), M("draft").replace('"T"', '"T2"')));
    await drainCourse(P, "w", q, repo);
    expect(q.status("m2")).toBe("refused");
    expect(repo.file("alembic.json")).toBe(M("draft"));
  });

  it("is refused when the new text isn't a valid manifest", async () => {
    const { repo, q } = withManifest();
    q.add(sys("m3", M("draft"), "{\"schemaVersion\": 3}\n"));
    q.add(sys("m4", M("draft"), null));
    await drainCourse(P, "w", q, repo);
    expect(q.status("m3")).toBe("refused");
    expect(q.status("m4")).toBe("refused");
    expect(repo.file("alembic.json")).toBe(M("draft"));
  });

  it("a sync row still can't touch it", async () => {
    const { repo, q } = withManifest();
    q.add(sync("m5", "owner", "alembic.json", M("draft"), M("package")));
    await drainCourse(P, "w", q, repo);
    expect(q.status("m5")).toBe("refused");
  });
});

describe("course operations in the committer (contract v3 §13.3)", () => {
  const M = (chapters: Array<{ slug: string; title: string }>) =>
    `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", chapters: chapters.map((c) => ({ ...c, mode: "package" })) }, null, 2)}\n`;
  const op = (id: string, actor: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op: o } });
  function course() {
    const repo = new FakeRepo({ "alembic.json": M([{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }]), "study-guide/gases.md": base, "study-guide/atoms.md": base });
    const q = new MemQueue();
    q.roles.set("owner", "owner");
    q.roles.set("dep", "deputy");
    q.roles.set("co", "co-author");
    return { repo, q };
  }
  const chapters = (repo: FakeRepo) => (JSON.parse(repo.file("alembic.json")!) as { units: Array<{ slug: string; title: string }> }).units;

  it("[K1.15] two deputies' operations queued at the same moment both land, in order, each in its own commit", async () => {
    const { repo, q } = course();
    q.add(op("o1", "owner", { op: "renameChapter", slug: "gases", title: "The Gas Laws" }));
    q.add(op("o2", "dep", { op: "renameChapter", slug: "atoms", title: "Atomic Structure" }));
    expect(await drainCourse(P, "w", q, repo)).toBe(2);
    expect([q.status("o1"), q.status("o2")]).toEqual(["done", "done"]);
    expect(chapters(repo).map((c) => c.title)).toEqual(["The Gas Laws", "Atomic Structure"]);
    expect(repo.refMoves).toBe(2);
    expect((await repo.recentCommits(1))[0]!.message).toMatch(/^Renamed chapter 2 to “Atomic Structure” \(was “Atoms”\)/);
  });
  it("[K1.15] the actor's right is re-checked when the operation runs: a co-author's, or a removed member's, is refused and nothing changes", async () => {
    const { repo, q } = course();
    q.add(op("o1", "co", { op: "removeChapter", slug: "gases" }));
    q.add(op("o2", "gone", { op: "removeChapter", slug: "gases" }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("o1"), q.status("o2")]).toEqual(["refused", "refused"]);
    expect(repo.refMoves).toBe(0);
  });
  it("[K1.15] a sync queued before an operation lands first (no queue jumping), and the operation applies on top of it", async () => {
    const { repo, q } = course();
    q.add(sync("s1", "co", "study-guide/gases.md", base, sg("ONE", "two", "three"), true));
    q.add(op("o1", "owner", { op: "addChapters", titles: ["Kinetics"], startParts: false }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("s1"), q.status("o1")]).toEqual(["done", "done"]);
    expect(repo.file("study-guide/gases.md")).toBe(sg("ONE", "two", "three"));
    expect(repo.file("study-guide/kinetics.md")).toMatch(/^\{\{nyml/);
    expect(chapters(repo).map((c) => c.slug)).toEqual(["gases", "atoms", "kinetics"]);
  });
  it("[K1.16] removing a chapter removes its parts in the same commit; an operation on it afterwards is refused with a reason", async () => {
    const { repo, q } = course();
    q.add(op("o1", "owner", { op: "removeChapter", slug: "gases" }));
    q.add(op("o2", "dep", { op: "renameChapter", slug: "gases", title: "Too late" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("o1")).toBe("done");
    expect(repo.file("study-guide/gases.md")).toBeNull();
    expect(q.status("o2")).toBe("refused");
    expect(q.rows.find((r) => r.id === "o2")!.result).toMatchObject({ reason: "that chapter is no longer in the course" });
  });
  it("[K1.15] a head that moves under an operation (a push on GitHub) makes it decide again on the new head", async () => {
    const { repo, q } = course();
    let once = true;
    repo.beforeMove = () => { if (once) { once = false; repo.push({ "study-guide/atoms.md": sg("pushed") }); } };
    q.add(op("o1", "owner", { op: "renameChapter", slug: "atoms", title: "Atoms again" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("o1")).toBe("done");
    expect(repo.file("study-guide/atoms.md")).toBe(sg("pushed"));
    expect((JSON.parse(repo.file("alembic.json")!) as { units: Array<{ title: string }> }).units[1]!.title).toBe("Atoms again");
  });

  it("[K1.16] restoreChapter (from the removal's parent) brings the chapter and its parts back; a reused slug comes back under a free one, marked restored", async () => {
    const { repo, q } = course();
    q.add(op("o1", "owner", { op: "removeChapter", slug: "gases" }));
    await drainCourse(P, "w", q, repo);
    const removal = repo.headSha;
    const parent = repo.commits.find((c) => c.sha === removal)!.parent!;
    q.add(op("o2", "dep", { op: "addChapters", titles: ["Gases"], startParts: false })); // the slug is reused meanwhile
    q.add(op("o3", "dep", { op: "restoreChapter", slug: "gases", fromCommit: parent.padEnd(40, "0") }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("o3")).toBe("refused"); // no such commit in the fake: nothing restored, a reason given
    // With the real parent id (the fake's ids aren't 40 hex), apply the operation directly.
    const r = applyCourseOp(repo.file("alembic.json"), new Set(["alembic.json", "study-guide/atoms.md", "study-guide/gases.md"]),
      { op: "restoreChapter", slug: "gases", fromCommit: "a".repeat(40) }, () => "doc-x",
      { snapshot: { chapter: { slug: "gases", title: "Gases" }, files: [{ path: "study-guide/gases.md", content: base }] } });
    // Parts the snapshot lacked but the profile now requires are started (concept map and assessment guide: owner 2026-10-30).
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json", "study-guide/gases-restored.md", "concepts/gases-restored.md", "assessment-support/gases-restored.md"]);
    expect(r.ok && r.manifest.units.at(-1)).toEqual({ slug: "gases-restored", title: "Gases (restored)" });
  });
  it("[audit r1 L7] a course adapted from another keeps a licence the original's allows; a course not adapted is unaffected", async () => {
    const { repo, q } = course();
    const store = q as typeof q & { upstreamLicences(p: string): Promise<string[] | null> };
    store.upstreamLicences = async () => ["CC-BY-SA-4.0"];
    q.add(op("o1", "owner", { op: "setLicense", license: "CC-BY-4.0" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("o1")).toBe("refused");
    // Adapted under BY-SA, the original now BY: both bound it (audit r2 M-C), so NonCommercial is refused.
    store.upstreamLicences = async () => ["CC-BY-SA-4.0", "CC-BY-4.0"];
    q.add(op("o1b", "owner", { op: "setLicense", license: "CC-BY-NC-4.0" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("o1b")).toBe("refused");
    store.upstreamLicences = async () => ["CC-BY-4.0"];
    q.add(op("o2", "owner", { op: "setLicense", license: "CC-BY-NC-4.0" }));
    await drainCourse(P, "w", q, repo);
    store.upstreamLicences = async () => null;
    q.add(op("o3", "owner", { op: "setLicense", license: "CC0-1.0" }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("o2"), q.status("o3")]).toEqual(["done", "done"]);
    expect(JSON.parse(repo.file("alembic.json")!).license).toBe("CC0-1.0");
  });
  it("[K1.18] only the owner changes the licence, and LICENSE and the citation's licence line follow in the same commit", async () => {
    const { repo, q } = course();
    repo.push({ "CITATION.cff": 'cff-version: 1.2.0\ntitle: "Chem"\nlicense: CC-BY-4.0\nauthors: []' });
    q.add(op("o1", "dep", { op: "setLicense", license: "CC-BY-SA-4.0" }));
    q.add(op("o2", "owner", { op: "setLicense", license: "CC-BY-SA-4.0" }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("o1"), q.status("o2")]).toEqual(["refused", "done"]);
    expect(JSON.parse(repo.file("alembic.json")!).license).toBe("CC-BY-SA-4.0");
    expect(repo.file("LICENSE")).toMatch(/ShareAlike|Share-?Alike|BY-SA/i);
    expect(repo.file("CITATION.cff")).toContain("license: CC-BY-SA-4.0");
    expect(repo.file("CITATION.cff")).not.toContain("CC-BY-4.0\n");
  });
});

describe("files that aren't text, deletes and moves (contract v3 §11)", () => {
  const SHA = (n: number) => String(n).repeat(40).slice(0, 40);
  const M = `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", chapters: [{ slug: "gases", title: "Gases", mode: "package" }] })}\n`;
  function files() {
    const repo = new FakeRepo({ "alembic.json": M, "study-guide/gases.md": base, "assets/gases/old.png": `blob:${SHA(1)}`, "private/instructor/key.md": "answers\n" });
    const q = new MemQueue() as MemQueue & { ledger: Set<string>; blobKnown(p: string, sha: string, kind: string): Promise<boolean> };
    q.ledger = new Set([`${SHA(2)}:png`, `${SHA(3)}:png`]);
    q.blobKnown = async (_p, sha, kind) => q.ledger.has(`${sha}:${kind}`);
    q.roles.set("owner", "owner");
    q.roles.set("co", "co-author");
    return { repo, q };
  }
  const row = (id: string, actor: string, f: RowFile): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "sync", actorId: actor, invokerId: null, payload: { files: [f], fromOpenEditor: false } });
  const reason = (q: MemQueue, id: string) => (q.rows.find((r) => r.id === id)!.result as { reason?: string } | undefined)?.reason;

  it("[K1.10] a picture lands only as a blob in this course's upload ledger with the path's kind; a sha queued directly, or a PNG blob at an SVG path, is refused", async () => {
    const { repo, q } = files();
    q.add(row("b1", "co", { path: "assets/gases/new.png", baseVersion: null, text: null, blob: { sha: SHA(2), size: 10 }, baseBlob: null }));
    q.add(row("b2", "co", { path: "assets/gases/x.png", baseVersion: null, text: null, blob: { sha: SHA(9), size: 10 }, baseBlob: null }));
    q.add(row("b3", "co", { path: "assets/gases/x.svg", baseVersion: null, text: null, blob: { sha: SHA(3), size: 10 }, baseBlob: null }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("b1"), q.status("b2"), q.status("b3")]).toEqual(["done", "refused", "refused"]);
    expect(repo.file("assets/gases/new.png")).toBe(`blob:${SHA(2)}`);
    expect(reason(q, "b2")).toMatch(/wasn't uploaded to this course/);
  });
  it("[K1.12] a picture replaced since the uploader's base keeps both: the incoming one as a kept version, the current one on top", async () => {
    const { repo, q } = files();
    q.add(row("b1", "owner", { path: "assets/gases/old.png", baseVersion: null, text: null, blob: { sha: SHA(2), size: 10 }, baseBlob: SHA(1) }));
    q.add(row("b2", "co", { path: "assets/gases/old.png", baseVersion: null, text: null, blob: { sha: SHA(3), size: 10 }, baseBlob: SHA(1) }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("b1"), q.status("b2")]).toEqual(["done", "done"]);
    expect(repo.file("assets/gases/old.png")).toBe(`blob:${SHA(2)}`);
    const keptCommit = repo.commits.find((c) => c.files.get("assets/gases/old.png") === `blob:${SHA(3)}`);
    expect(keptCommit?.message).toMatch(/^Kept version/);
    expect((q.rows.find((r) => r.id === "b2")!.result as { files: Array<{ outcome: string }> }).files[0]!.outcome).toBe("both-changed");
  });
  it("a person removes a picture by its blob: only the version they saw, never through the text rule", async () => {
    const { repo, q } = files();
    q.add(row("d1", "co", { path: "assets/gases/old.png", baseVersion: null, text: null, baseBlob: SHA(7) }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("d1")).toBe("refused");
    expect(reason(q, "d1")).toMatch(/changed meanwhile/);
    expect(repo.file("assets/gases/old.png")).toBe(`blob:${SHA(1)}`);
    q.add(row("d2", "co", { path: "assets/gases/old.png", baseVersion: null, text: null, baseBlob: SHA(1) }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("d2")).toBe("done");
    expect(repo.file("assets/gases/old.png")).toBeNull();
    // Nothing was written back as text along the way.
    expect(repo.commits.some((c) => { const v = c.files.get("assets/gases/old.png"); return typeof v === "string" && !v.startsWith("blob:"); })).toBe(false);
  });
  it("[K1.13] a move takes the file from the head and removes the source in one commit; a stale base, a kind change or an occupied target is refused", async () => {
    const { repo, q } = files();
    q.add(row("m1", "co", { path: "assets/gases/moved.png", baseVersion: null, text: null, movedFrom: "assets/gases/old.png", baseBlob: SHA(1) }));
    q.add(row("m2", "co", { path: "assets/gases/again.png", baseVersion: null, text: null, movedFrom: "assets/gases/moved.png", baseBlob: SHA(7) }));
    q.add(row("m3", "co", { path: "study-guide/x.md", baseVersion: null, text: null, movedFrom: "assets/gases/moved.png", baseBlob: SHA(1) }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("m1"), q.status("m2"), q.status("m3")]).toEqual(["done", "refused", "refused"]);
    expect(repo.file("assets/gases/old.png")).toBeNull();
    expect(repo.file("assets/gases/moved.png")).toBe(`blob:${SHA(1)}`);
  });
  describe("moves into and out of Private (course-map-v3 V6)", () => {
    const sha1 = (t: string) => createHash("sha1").update(t).digest("hex");
    const NOTES = "# Notes\n\n![p](../../assets/gases/old.png)\n";
    it("[V6] a page moves into Private with the picture only it uses and its links rewritten, in one commit; nothing is left at the old places", async () => {
      const { repo, q } = files();
      repo.push({ "current/fall-2026/notes.md": NOTES });
      const rewritten = "# Notes\n\n![p](figures/notes/old.png)\n";
      q.add({ id: "mv", packageId: P, kind: "sync", actorId: "co", invokerId: null, payload: { fromOpenEditor: false, files: [
        { path: "private/instructor/notes.md", baseVersion: null, text: rewritten, movedFrom: "current/fall-2026/notes.md", baseBlob: sha1(NOTES) },
        { path: "private/instructor/figures/notes/old.png", baseVersion: null, text: null, movedFrom: "assets/gases/old.png", baseBlob: SHA(1) },
      ] } });
      await drainCourse(P, "w", q, repo);
      expect(q.status("mv")).toBe("done");
      expect(repo.file("current/fall-2026/notes.md")).toBeNull();
      expect(repo.file("assets/gases/old.png")).toBeNull();
      expect(repo.file("private/instructor/notes.md")).toBe(rewritten);
      expect(repo.file("private/instructor/figures/notes/old.png")).toBe(`blob:${SHA(1)}`);
      const commit = repo.commits.find((c) => c.files.has("private/instructor/notes.md"))!;
      expect(commit.files.has("current/fall-2026/notes.md") || commit.files.has("assets/gases/old.png"), "one commit: both moved, nothing left behind").toBe(false);
      // Where each file came from is kept with the result (it is never compacted).
      const out = (q.rows.find((r) => r.id === "mv")!.result as { files: Array<{ path: string; movedFrom?: string }> }).files;
      expect(out).toEqual(expect.arrayContaining([expect.objectContaining({ path: "private/instructor/notes.md", movedFrom: "current/fall-2026/notes.md" }), expect.objectContaining({ path: "private/instructor/figures/notes/old.png", movedFrom: "assets/gases/old.png" })]));
    });
    it("[V6] the course type's own pages never move into Private (a course-wide page, a chapter's part), whoever asks", async () => {
      const { repo, q } = files();
      repo.push({ "concepts/course.md": "map\n" });
      q.add(row("m1", "owner", { path: "private/instructor/course.md", baseVersion: null, text: null, movedFrom: "concepts/course.md", baseBlob: sha1("map\n") }));
      q.add(row("m2", "owner", { path: "private/instructor/gases.md", baseVersion: null, text: null, movedFrom: "study-guide/gases.md", baseBlob: sha1(base) }));
      await drainCourse(P, "w", q, repo);
      expect([q.status("m1"), q.status("m2")]).toEqual(["refused", "refused"]);
      expect(reason(q, "m1")).toMatch(/course type's own pages can't be moved into Private/);
      expect(repo.file("concepts/course.md")).toBe("map\n");
      expect(repo.file("study-guide/gases.md")).toBe(base);
    });
    it("[V6] moving out of Private is the owner's or deputy's: a co-author's and the assistant's are refused, and nothing private leaves", async () => {
      const { repo, q } = files();
      q.add(row("o1", "co", { path: "current/fall-2026/notes.md", baseVersion: null, text: null, movedFrom: "private/instructor/key.md", baseBlob: sha1("answers\n") }));
      q.add({ id: "o2", packageId: P, kind: "changeset", actorId: null, invokerId: "owner", payload: { files: [{ path: "current/fall-2026/notes.md", baseVersion: null, text: null, movedFrom: "private/instructor/key.md", baseBlob: sha1("answers\n") }] } });
      await drainCourse(P, "w", q, repo);
      expect([q.status("o1"), q.status("o2")]).toEqual(["refused", "refused"]);
      expect(repo.file("current/fall-2026/notes.md")).toBeNull();
      expect(repo.file("private/instructor/key.md")).toBe("answers\n");
      q.add(row("o3", "owner", { path: "current/fall-2026/notes.md", baseVersion: null, text: null, movedFrom: "private/instructor/key.md", baseBlob: sha1("answers\n") }));
      await drainCourse(P, "w", q, repo);
      expect(q.status("o3")).toBe("done");
      expect(repo.file("current/fall-2026/notes.md")).toBe(`blob:${sha1("answers\n")}`); // the same bytes (the fake keeps a moved file by its blob)
    });
    it("[V6] a save to the old place from an editor still open there after a move doesn't bring the page back (the version rule keeps the edit in History)", async () => {
      const { repo, q } = files();
      repo.push({ "current/fall-2026/notes.md": NOTES });
      q.remember(NOTES);
      q.add(row("mv", "owner", { path: "private/instructor/notes.md", baseVersion: null, text: null, movedFrom: "current/fall-2026/notes.md", baseBlob: sha1(NOTES) }));
      q.add({ id: "stale", packageId: P, kind: "sync", actorId: "co", invokerId: null, payload: { files: [{ path: "current/fall-2026/notes.md", baseVersion: h(NOTES), text: `${NOTES}\nedited later\n` }], fromOpenEditor: true } });
      await drainCourse(P, "w", q, repo);
      expect(q.status("mv")).toBe("done");
      expect(repo.file("current/fall-2026/notes.md"), "the old place stays empty").toBeNull();
      expect(repo.file("private/instructor/notes.md")).toBe(`blob:${sha1(NOTES)}`); // the moved version, untouched
    });
    it("[V6] a move can carry text only for a text file; a stale source refuses the whole move", async () => {
      const { repo, q } = files();
      repo.push({ "current/fall-2026/notes.md": NOTES });
      q.add(row("p", "owner", { path: "private/instructor/figures/x/old.png", baseVersion: null, text: "not a picture", movedFrom: "assets/gases/old.png", baseBlob: SHA(1) }));
      q.add(row("s", "owner", { path: "private/instructor/notes.md", baseVersion: null, text: "new", movedFrom: "current/fall-2026/notes.md", baseBlob: sha1("an older version") }));
      await drainCourse(P, "w", q, repo);
      expect([q.status("p"), q.status("s")]).toEqual(["refused", "refused"]);
      expect(repo.file("current/fall-2026/notes.md")).toBe(NOTES);
      expect(repo.file("assets/gases/old.png")).toBe(`blob:${SHA(1)}`);
    });
  });
  it("[K1.22] a status follows its file in the same commit: a move carries it, a delete drops it", async () => {
    const { repo, q } = files();
    const withStatus = (status: Record<string, string>) => `${JSON.stringify({ ...JSON.parse(repo.file("alembic.json")!), status }, null, 2)}\n`;
    repo.push({ "alembic.json": withStatus({ "assets/gases/old.png": "withdrawn", "study-guide/notes.md": "completed" }), "study-guide/notes.md": "notes\n" });
    q.remember("notes\n");
    q.add(row("s1", "co", { path: "assets/gases/moved.png", baseVersion: null, text: null, movedFrom: "assets/gases/old.png", baseBlob: SHA(1) }));
    q.add(row("s2", "owner", { path: "study-guide/notes.md", baseVersion: h("notes\n"), text: null }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("s1"), q.status("s2")]).toEqual(["done", "done"]);
    expect(JSON.parse(repo.file("alembic.json")!).status).toEqual({ "assets/gases/moved.png": "withdrawn" });
    const moveCommit = repo.commits.find((c) => c.files.get("assets/gases/moved.png") === `blob:${SHA(1)}` && c.files.has("alembic.json"));
    expect(moveCommit, "the status moved in the same commit as the file").toBeTruthy();
  });
  it("[K1.26] with the course option on, a saved edit to a completed page makes it a draft again, in the same commit; with it off, the status stays", async () => {
    for (const on of [true, false]) {
      const { repo, q } = files();
      const m = JSON.parse(repo.file("alembic.json")!);
      repo.push({ "alembic.json": `${JSON.stringify({ ...m, status: { "study-guide/gases.md": "completed" }, ...(on ? { options: { editReturnsToDraft: true } } : {}) }, null, 2)}\n` });
      q.remember(base);
      q.add(row(`e-${on}`, "co", { path: "study-guide/gases.md", baseVersion: h(base), text: sg("edited", "two", "three") }));
      await drainCourse(P, "w", q, repo);
      expect(q.status(`e-${on}`)).toBe("done");
      expect(JSON.parse(repo.file("alembic.json")!).status, String(on)).toEqual(on ? undefined : { "study-guide/gases.md": "completed" });
    }
  });
  it("[K1.26] a page whose links follow a move keeps its status: the rewrite isn't an edit", async () => {
    const { repo, q } = files();
    const m = JSON.parse(repo.file("alembic.json")!);
    repo.push({ "alembic.json": `${JSON.stringify({ ...m, status: { "study-guide/gases.md": "completed" }, options: { editReturnsToDraft: true } }, null, 2)}\n` });
    q.remember(base);
    q.add({ id: "mv", packageId: P, kind: "sync", actorId: "owner", invokerId: null, payload: { files: [
      { path: "private/instructor/key2.md", baseVersion: null, text: null, movedFrom: "private/instructor/key.md", baseBlob: createHash("sha1").update("answers\n").digest("hex") },
      { path: "study-guide/gases.md", baseVersion: h(base), text: sg("linked", "two", "three") },
    ] } });
    await drainCourse(P, "w", q, repo);
    expect(q.status("mv")).toBe("done");
    expect(JSON.parse(repo.file("alembic.json")!).status).toEqual({ "study-guide/gases.md": "completed" });
  });
  it("[K1.22] marking pages draft or completed is for anyone who may edit them; taking files off the website is the owner's or deputy's, and a withdrawn page stays theirs", async () => {
    const { repo, q } = files();
    const op = (id: string, actor: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op: o } });
    q.add(op("t1", "co", { op: "setStatus", paths: ["study-guide/gases.md"], status: "completed" }));
    q.add(op("t2", "co", { op: "setStatus", paths: ["assets/gases/old.png"], status: "withdrawn" }));
    q.add(op("t3", "owner", { op: "setStatus", paths: ["study-guide/gases.md"], status: "withdrawn" }));
    q.add(op("t4", "co", { op: "setStatus", paths: ["study-guide/gases.md"], status: "completed" }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("t1"), q.status("t2"), q.status("t3"), q.status("t4")]).toEqual(["done", "refused", "done", "refused"]);
    expect(reason(q, "t4")).toMatch(/off the website; the owner or deputy brings it back/);
    expect(JSON.parse(repo.file("alembic.json")!).status).toEqual({ "study-guide/gases.md": "withdrawn" });
  });
  it("[K1.13] a listed chapter's part can't be deleted or moved away; deleting in private/ needs the owner or deputy", async () => {
    const { repo, q } = files();
    q.add(row("d1", "owner", { path: "study-guide/gases.md", baseVersion: h(base), text: null }));
    q.add(row("d2", "co", { path: "private/instructor/key.md", baseVersion: h("answers\n"), text: null }));
    q.add(row("d3", "owner", { path: "private/instructor/key.md", baseVersion: h("answers\n"), text: null }));
    q.remember(base);
    q.remember("answers\n");
    await drainCourse(P, "w", q, repo);
    expect([q.status("d1"), q.status("d2"), q.status("d3")]).toEqual(["refused", "refused", "done"]);
    expect(reason(q, "d1")).toMatch(/removed with the chapter/);
    expect(repo.file("study-guide/gases.md")).toBe(base);
  });
  it("[K1.13] the course settings, licence files and harness records can't be moved or deleted through file entries, by people or by the assistant (G7 r3 H1)", async () => {
    const { repo, q } = files();
    repo.push({ LICENSE: "license text\n" });
    q.remember("license text\n");
    q.add({ id: "a1", packageId: P, kind: "changeset", actorId: null, invokerId: "owner", payload: { files: [{ path: "private/coursewerk/alembic.json", baseVersion: null, text: null, movedFrom: "alembic.json", baseBlob: null }] } });
    q.add(row("a2", "owner", { path: "LICENSE", baseVersion: h("license text\n"), text: null }));
    q.add(row("a3", "owner", { path: "assets/x.json", baseVersion: null, text: null, movedFrom: "alembic.json", baseBlob: null }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("a1"), q.status("a2"), q.status("a3")]).toEqual(["refused", "refused", "refused"]);
    expect(repo.file("alembic.json")).toBe(M);
    expect(repo.file("LICENSE")).toBe("license text\n");
  });
  it("[K1.11] text with a script can't be saved to an SVG path, and text can't be saved to a picture's path", async () => {
    const { repo, q } = files();
    q.add(row("s1", "co", { path: "assets/gases/mol.ketcher.svg", baseVersion: null, text: '<svg onload="x()"></svg>' }));
    q.add(row("s2", "co", { path: "assets/gases/fake.png", baseVersion: null, text: "not a picture" }));
    q.add(row("s3", "co", { path: "assets/gases/ok.plot.svg", baseVersion: null, text: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>' }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("s1"), q.status("s2"), q.status("s3")]).toEqual(["refused", "refused", "done"]);
  });
  it("[K1.11] Door C's undo puts back what the course had even if today's check would refuse it (the rest of the undo isn't lost)", async () => {
    const { repo, q } = files();
    const old = '<!DOCTYPE svg [<!ENTITY a "x">]><svg>&a;</svg>';
    q.add({ id: "u1", packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, files: [{ path: "assets/legacy.svg", baseVersion: null, text: old }, { path: "assets/gases/old.png", baseVersion: null, text: null, blob: { sha: SHA(1), size: 0 } }] } });
    await drainCourse(P, "w", q, repo);
    expect(q.status("u1")).toBe("done");
    expect(repo.file("assets/legacy.svg")).toBe(old);
  });
});

describe("source pointers (module B4)", () => {
  it("the server's mirror of a source lands as given and replaces the earlier one; a person's write there is refused", async () => {
    const { repo, q } = setup();
    const path = "private/sources/src_abcdefghijklmnopqrstuvwxyz.json";
    const v1 = JSON.stringify({ schema: "alembic.source/1", sharedWithCourse: false }) + "\n";
    const v2 = JSON.stringify({ schema: "alembic.source/1", sharedWithCourse: true }) + "\n";
    q.add({ id: "m1", packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, files: [{ path, baseVersion: null, text: v1 }] } });
    q.add({ id: "m2", packageId: P, kind: "system", actorId: null, invokerId: null, payload: { force: true, files: [{ path, baseVersion: null, text: v2 }] } });
    q.add(sync("forge", "owner", path, v2, JSON.stringify({ forged: true }), false));
    await drainCourse(P, "w", q, repo);
    expect([q.status("m1"), q.status("m2"), q.status("forge")]).toEqual(["done", "done", "refused"]);
    expect(repo.file(path)).toBe(v2);
  });
});

describe("restores (history-v3 §3)", () => {
  const SHA = (n: number) => String(n).repeat(40).slice(0, 40);
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  const restore = (id: string, actor: string, f: RowFile): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "restore", actorId: actor, invokerId: null, payload: { files: [f] } });
  it("[H.3] a restore made from the current version lands as the newest version; one made from an older one keeps both, current on top, never combined", async () => {
    const { repo, q } = setup();
    const v2 = sg("ONE", "two", "three");
    repo.push({ "study-guide/gases.md": v2 });
    q.add(restore("r1", "co", { path: "study-guide/gases.md", baseVersion: h(v2), text: base, restoreOf: "c0" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("r1")).toBe("done");
    expect(repo.file("study-guide/gases.md")).toBe(base);
    // Someone edits a different section after the person looked; the stale restore is kept, not merged in.
    const v3 = sg("one", "two", "THREE");
    repo.push({ "study-guide/gases.md": v3 });
    q.add(restore("r2", "co", { path: "study-guide/gases.md", baseVersion: h(base), text: sg("ONE", "two", "three"), restoreOf: "c1" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("r2")).toBe("done");
    expect(repo.file("study-guide/gases.md")).toBe(v3);
    expect((q.rows.find((r) => r.id === "r2")!.result as { files: Array<{ outcome: string; reason?: string }> }).files[0]).toMatchObject({ outcome: "both-changed", reason: "restore-vs-edit" });
  });
  it("[H.8] a restored figure must be this path's own blob at the commit named, and pass the upload checks", async () => {
    const { repo, q } = setup();
    repo.push({ "assets/g/fig.png": `blob:${SHA(1)}` });
    const then = repo.headSha;
    repo.blobs.set(SHA(1), PNG);
    repo.push({ "assets/g/fig.png": `blob:${SHA(2)}` });
    q.add(restore("b1", "co", { path: "assets/g/fig.png", baseVersion: null, text: null, blob: { sha: SHA(1), size: 9 }, baseBlob: SHA(2), restoreOf: then }));
    q.add(restore("b2", "co", { path: "assets/g/fig.png", baseVersion: null, text: null, blob: { sha: SHA(9), size: 9 }, baseBlob: SHA(1), restoreOf: then }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("b1"), q.status("b2")]).toEqual(["done", "refused"]);
    expect(repo.file("assets/g/fig.png")).toBe(`blob:${SHA(1)}`);
  });
  it("[adversarial] a file brought back under a free name (restoreFrom): only its own blob, only in its own folder, only as its own kind; never across Private and public", async () => {
    const { repo, q } = setup();
    repo.push({ "assets/g/fig.png": `blob:${SHA(1)}`, "private/files/x/secret.png": `blob:${SHA(3)}` });
    const then = repo.headSha;
    repo.blobs.set(SHA(1), PNG);
    repo.blobs.set(SHA(3), PNG);
    repo.push({ "assets/g/fig.png": `blob:${SHA(2)}` }); // another picture now has the old name
    const back = (id: string, path: string, from: string, sha: string) => restore(id, "owner", { path, baseVersion: null, text: null, blob: { sha, size: 9 }, baseBlob: null, restoreOf: then, restoreFrom: from });
    q.add(back("ok", "assets/g/fig (2).png", "assets/g/fig.png", SHA(1)));
    q.add(back("leak", "assets/g/secret.png", "private/files/x/secret.png", SHA(3))); // out of Private by a restore
    q.add(back("other-folder", "assets/h/fig.png", "assets/g/fig.png", SHA(1)));
    q.add(back("other-kind", "assets/g/fig.gif", "assets/g/fig.png", SHA(1)));
    q.add(back("not-its-blob", "assets/g/fig (3).png", "assets/g/fig.png", SHA(3)));
    q.add(back("traversal", "assets/g/z.png", "assets/g/../g/fig.png", SHA(1)));
    await drainCourse(P, "w", q, repo);
    expect(["ok", "leak", "other-folder", "other-kind", "not-its-blob", "traversal"].map((id) => q.status(id))).toEqual(["done", "refused", "refused", "refused", "refused", "refused"]);
    expect(repo.file("assets/g/fig (2).png")).toBe(`blob:${SHA(1)}`);
    expect(repo.file("assets/g/fig.png")).toBe(`blob:${SHA(2)}`);
    expect(repo.file("assets/g/secret.png")).toBeNull();
  });
});


describe("the agent's changesets: C4 entry conditions (agent-runtime §15)", () => {
  const REC = "provenance/coursewerk/CHECKED.json";
  const LOG = "private/coursewerk/LOG.jsonl";
  const cs = (id: string, files: RowFile[], extra: Partial<QueueRow["payload"]> = {}): Omit<QueueRow, "attempts"> =>
    ({ id, packageId: P, kind: "changeset", actorId: null, invokerId: "owner", payload: { files, ...extra } });

  it("[K1.34] both records folders come from the site type definition; no person may edit them, by any role", async () => {
    const { isRecordsPath, canWritePath, editActionForPath } = await import("@alembic/package-contract");
    for (const p of [REC, LOG]) {
      expect(isRecordsPath(p)).toBe(true);
      expect(editActionForPath(p)).toBeNull();
      for (const r of ["owner", "deputy", "co-author"] as const) expect(canWritePath(r, p)).toBe(false);
    }
    expect(isRecordsPath("provenance/other.md")).toBe(false);
    const { fileKind } = await import("@alembic/package-contract");
    expect([fileKind(LOG), fileKind("assets/gases/x.jsonl")]).toEqual(["text", null]); // .jsonl only under records
    // Saved web pages as rights evidence: only in the private records' evidence folder, never anywhere published.
    expect([fileKind("private/coursewerk/evidence/a.html"), fileKind("provenance/coursewerk/evidence/a.html"), fileKind("study-guide/a.html"), fileKind("private/coursewerk/a.html")]).toEqual(["text", null, null, null]);
    const { repo, q } = setup();
    q.add(sync("s1", "owner", REC, null, "{}", false));
    await drainCourse(P, "w", q, repo);
    expect(q.status("s1")).toBe("refused");
    expect(repo.file(REC)).toBeNull();
  });

  it("[K1.35] records with content: the content lands by the version rule (both versions kept when both changed) and the records land; nothing is sent back", async () => {
    const { repo, q } = setup();
    repo.push({ "study-guide/gases.md": sg("one", "TWO-theirs", "three") });
    q.add(cs("c1", [
      { path: "study-guide/gases.md", baseVersion: h(base), text: sg("one", "TWO-agent", "three") },
      { path: REC, baseVersion: null, text: "{\"checked\":true}" },
    ]));
    await drainCourse(P, "w", q, repo);
    expect(q.status("c1")).toBe("done");
    expect(repo.file(REC)).toBe("{\"checked\":true}");
    expect(repo.file("study-guide/gases.md")).toBe(sg("one", "TWO-theirs", "three")); // current on top, the agent's kept in history
  });

  it("[K1.35] a stale record refuses the whole changeset: nothing is written", async () => {
    const { repo, q } = setup();
    repo.push({ [LOG]: "a\n" });
    repo.push({ [LOG]: "a\nb\n" });
    q.add(cs("c1", [
      { path: "study-guide/gases.md", baseVersion: h(base), text: sg("one", "two", "THREE") },
      { path: LOG, baseVersion: h("a\n"), text: "a\nc\n" },
    ]));
    await drainCourse(P, "w", q, repo);
    expect(q.status("c1")).toBe("refused");
    expect(repo.file("study-guide/gases.md")).toBe(base);
    expect(repo.file(LOG)).toBe("a\nb\n");
  });

  it("[K1.52] a log among the records only grows in an assistant's change: a rewrite of an earlier line is refused, an addition at its end lands", async () => {
    const { repo, q } = setup();
    repo.push({ [LOG]: "a\nb\n" });
    q.add(cs("c1", [{ path: LOG, baseVersion: h("a\nb\n"), text: "a\nB\nc\n" }]));
    await drainCourse(P, "w", q, repo);
    expect(q.status("c1")).toBe("refused");
    expect(JSON.stringify(q.rows.find((r) => r.id === "c1")!.result)).toMatch(/a log only grows/);
    expect(repo.file(LOG)).toBe("a\nb\n");
    q.add(cs("c2", [{ path: LOG, baseVersion: h("a\nb\n"), text: "a\nb\nc\n" }]));
    await drainCourse(P, "w", q, repo);
    expect(q.status("c2")).toBe("done");
    expect(repo.file(LOG)).toBe("a\nb\nc\n");
  });

  it("[K1.36] at execution the asker must still be an editor and the course or session not blocked; automatic jobs are capped at co-author", async () => {
    const { repo, q } = setup();
    const blocked = new Set<string>(["c2"]);
    (q as unknown as { changesetBlocked: (r: QueueRow) => Promise<string | null> }).changesetBlocked = async (r) => (blocked.has(r.id) ? "the course is read-only" : null);
    q.roles.set("gone", "none");
    q.add({ ...cs("c1", [{ path: LOG, baseVersion: null, text: "x\n" }]), invokerId: "gone" });
    q.add(cs("c2", [{ path: LOG, baseVersion: null, text: "x\n" }]));
    q.add(cs("c3", [{ path: LOG, baseVersion: null, text: "x\n" }], { rightsCap: "co-author" }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("c1"), q.status("c2"), q.status("c3")]).toEqual(["refused", "refused", "done"]);
    expect(q.rows.find((r) => r.id === "c2")!.result).toEqual({ reason: "the course is read-only" });
  });

  it("[K1.37] a chapter is restored only from a version in the course's own history", async () => {
    const M = `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", chapters: [{ slug: "atoms", title: "Atoms", mode: "package" }] }, null, 2)}\n`;
    const repo = new FakeRepo({ "alembic.json": M, "study-guide/atoms.md": base });
    const asked: string[] = [];
    (repo as unknown as { isAncestor: (c: string, h: string) => Promise<boolean> }).isAncestor = async (c) => { asked.push(c); return false; };
    const q = new MemQueue();
    q.roles.set("owner", "owner");
    q.add({ id: "o1", packageId: P, kind: "courseop", actorId: "owner", invokerId: null, payload: { files: [], op: { op: "restoreChapter", slug: "gases", fromCommit: "f".repeat(40) } } });
    await drainCourse(P, "w", q, repo);
    expect(q.status("o1")).toBe("refused");
    expect(q.rows[0]!.result).toEqual({ reason: "that version isn't in this course's history" });
    expect(asked).toEqual(["f".repeat(40)]);
  });
});

describe("the course's private files (owner 2026-12-03): any kind, only in private/files/, only from the ledger as 'file'", () => {
  const SHA = (n: number) => String(n).repeat(40).slice(0, 40);
  const M = `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", chapters: [{ slug: "gases", title: "Gases", mode: "package" }] })}\n`;
  function files() {
    const repo = new FakeRepo({ "alembic.json": M, "study-guide/gases.md": base, "private/files/old.pdf": `blob:${SHA(1)}` });
    const q = new MemQueue() as MemQueue & { ledger: Set<string>; blobKnown(p: string, sha: string, kind: string): Promise<boolean> };
    q.ledger = new Set([`${SHA(2)}:file`, `${SHA(3)}:file`, `${SHA(4)}:png`]);
    q.blobKnown = async (_p, sha, kind) => q.ledger.has(`${sha}:${kind}`);
    q.roles.set("owner", "owner");
    q.roles.set("co", "co-author");
    return { repo, q };
  }
  const row = (id: string, actor: string, f: RowFile): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "sync", actorId: actor, invokerId: null, payload: { files: [f], fromOpenEditor: false } });
  const blob = (path: string, sha: string, baseBlob: string | null = null): RowFile => ({ path, baseVersion: null, text: null, blob: { sha, size: 10 }, baseBlob });

  it("[PF.3] any kind lands in private/files/ (text kinds too) when the ledger has it as a private file", async () => {
    const { repo, q } = files();
    q.add(row("a", "co", blob("private/files/Report.docx", SHA(2))));
    q.add(row("b", "co", blob("private/files/data.csv", SHA(3))));
    q.add(row("c", "co", blob("private/files/run.exe", SHA(2))));
    await drainCourse(P, "w", q, repo);
    expect([q.status("a"), q.status("b"), q.status("c")]).toEqual(["done", "done", "done"]);
    expect(repo.file("private/files/Report.docx")).toBe(`blob:${SHA(2)}`);
    expect(repo.file("private/files/data.csv")).toBe(`blob:${SHA(3)}`);
  });

  it("[PF.3] refused: a blob the ledger has only as a picture, one it doesn't have, and a 'file' blob anywhere outside private/files/", async () => {
    const { repo, q } = files();
    q.add(row("p", "co", blob("private/files/pic.png", SHA(4)))); // a figure upload's ledger row can't become a private file
    q.add(row("n", "co", blob("private/files/x.pdf", SHA(9))));
    q.add(row("o1", "co", blob("assets/gases/x.pdf", SHA(2))));
    q.add(row("o2", "co", blob("private/instructor/x.pdf", SHA(2))));
    q.add(row("o3", "co", blob("study-guide/x.docx", SHA(2))));
    q.add(row("o4", "co", blob("private/filesx/x.pdf", SHA(2))));
    await drainCourse(P, "w", q, repo);
    expect(["p", "n", "o1", "o2", "o3", "o4"].map((id) => q.status(id))).toEqual(["refused", "refused", "refused", "refused", "refused", "refused"]);
    for (const p of ["private/files/pic.png", "private/files/x.pdf", "assets/gases/x.pdf", "private/instructor/x.pdf", "study-guide/x.docx", "private/filesx/x.pdf"]) expect(repo.file(p)).toBeNull();
  });

  it("replaced by the version seen; replaced meanwhile keeps both; deleted by its blob, only by the owner or deputy", async () => {
    const { repo, q } = files();
    q.add(row("r1", "co", blob("private/files/old.pdf", SHA(2), SHA(1))));
    q.add(row("r2", "co", blob("private/files/old.pdf", SHA(3), SHA(1))));
    await drainCourse(P, "w", q, repo);
    expect([q.status("r1"), q.status("r2")]).toEqual(["done", "done"]);
    expect(repo.file("private/files/old.pdf")).toBe(`blob:${SHA(2)}`);
    expect((q.rows.find((r) => r.id === "r2")!.result as { files: Array<{ outcome: string }> }).files[0]!.outcome).toBe("both-changed");
    q.add(row("d1", "co", { path: "private/files/old.pdf", baseVersion: null, text: null, baseBlob: SHA(2) }));
    q.add(row("d2", "owner", { path: "private/files/old.pdf", baseVersion: null, text: null, baseBlob: SHA(7) }));
    await drainCourse(P, "w", q, repo);
    expect([q.status("d1"), q.status("d2")]).toEqual(["refused", "refused"]);
    expect(repo.file("private/files/old.pdf")).toBe(`blob:${SHA(2)}`);
    q.add(row("d3", "owner", { path: "private/files/old.pdf", baseVersion: null, text: null, baseBlob: SHA(2) }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("d3")).toBe("done");
    expect(repo.file("private/files/old.pdf")).toBeNull();
  });

  it("[PF.9] moved into a folder and back (owner 2026-12-05): one commit, the same blob, the old place gone; owner or deputy, the version seen", async () => {
    const { repo, q } = files();
    const move = (to: string, from: string, seen: string): RowFile => ({ path: to, baseVersion: null, text: null, movedFrom: from, baseBlob: seen });
    q.add(row("m0", "co", move("private/files/Exams/old.pdf", "private/files/old.pdf", SHA(1)))); // a co-author can't remove it from where it was
    q.add(row("m1", "owner", move("private/files/Exams/old.pdf", "private/files/old.pdf", SHA(7)))); // not the version seen
    await drainCourse(P, "w", q, repo);
    expect([q.status("m0"), q.status("m1")]).toEqual(["refused", "refused"]);
    expect(repo.file("private/files/old.pdf")).toBe(`blob:${SHA(1)}`);
    q.add(row("m2", "owner", move("private/files/Exams/old.pdf", "private/files/old.pdf", SHA(1))));
    await drainCourse(P, "w", q, repo);
    expect(q.status("m2")).toBe("done");
    expect(repo.file("private/files/old.pdf")).toBeNull();
    expect(repo.file("private/files/Exams/old.pdf")).toBe(`blob:${SHA(1)}`);
    q.add(row("m3", "owner", move("private/files/old.pdf", "private/files/Exams/old.pdf", SHA(1))));
    await drainCourse(P, "w", q, repo);
    expect(q.status("m3")).toBe("done");
    expect(repo.file("private/files/Exams/old.pdf")).toBeNull();
    expect(repo.file("private/files/old.pdf")).toBe(`blob:${SHA(1)}`);
  });

  describe("the file drive (file-drive-v3 D1, D2)", () => {
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const move = (to: string, from: string, seen: string): RowFile => ({ path: to, baseVersion: null, text: null, movedFrom: from, baseBlob: seen });
    const reason = (q: MemQueue, id: string) => (q.rows.find((r) => r.id === id)!.result as { reason?: string } | undefined)?.reason;
    const many = (id: string, actor: string, files: RowFile[], summary: string): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "sync", actorId: actor, invokerId: null, payload: { files, fromOpenEditor: false, summary } });

    it("[D1] a batch of moves into nested folders lands as ONE commit with ONE History line; a stale file refuses the whole change", async () => {
      const { repo, q } = files();
      repo.push({ "private/files/a.pdf": `blob:${SHA(2)}`, "private/files/b.docx": `blob:${SHA(3)}`, "private/files/Notes/c.txt": `blob:${SHA(5)}` });
      const before = repo.commits.length;
      q.add(many("stale", "owner", [move("private/files/Exams/2025/a.pdf", "private/files/a.pdf", SHA(2)), move("private/files/Exams/2025/b.docx", "private/files/b.docx", SHA(9))], "Moved 2 files to Exams/2025"));
      await drainCourse(P, "w", q, repo);
      expect(q.status("stale")).toBe("refused");
      expect(repo.file("private/files/a.pdf")).toBe(`blob:${SHA(2)}`); // nothing of it landed
      q.add(many("b", "owner", [
        move("private/files/Exams/2025/a.pdf", "private/files/a.pdf", SHA(2)),
        move("private/files/Exams/2025/b.docx", "private/files/b.docx", SHA(3)),
        move("private/files/Exams/2025/Notes/c.txt", "private/files/Notes/c.txt", SHA(5)),
      ], "Moved 3 files to Exams/2025"));
      await drainCourse(P, "w", q, repo);
      expect(q.status("b")).toBe("done");
      expect(repo.commits.length).toBe(before + 1);
      expect(repo.commits.at(-1)!.message.split("\n")[0]).toBe("Moved 3 files to Exams/2025");
      expect(repo.file("private/files/Exams/2025/a.pdf")).toBe(`blob:${SHA(2)}`);
      expect(repo.file("private/files/Exams/2025/Notes/c.txt")).toBe(`blob:${SHA(5)}`);
      for (const p of ["private/files/a.pdf", "private/files/b.docx", "private/files/Notes/c.txt"]) expect(repo.file(p)).toBeNull();
    });

    it("[D1] 500 moves and deletes in one change are one commit (the write path's tree-entry bound)", async () => {
      const { repo, q } = files();
      const add: Record<string, string> = {};
      for (let k = 0; k < 500; k++) add[`private/files/Big/f${k}.pdf`] = `blob:${SHA(2)}`;
      repo.push(add);
      const before = repo.commits.length;
      q.add(many("big", "owner", Object.keys(add).map((p) => move(p.replace("/Big/", "/Moved/"), p, SHA(2))), "Renamed the folder Big to Moved (500 files)"));
      await drainCourse(P, "w", q, repo);
      expect(q.status("big")).toBe("done");
      expect(repo.commits.length).toBe(before + 1);
      expect(repo.file("private/files/Moved/f499.pdf")).toBe(`blob:${SHA(2)}`);
      expect(repo.file("private/files/Big/f0.pdf")).toBeNull();
    });

    it("[D2] a private picture moves into Pictures & media only when its bytes are the picture its name says; text never changes kind", async () => {
      const { repo, q } = files();
      const real = "8".repeat(40), fake = "6".repeat(40);
      repo.blobs.set(real, PNG);
      repo.blobs.set(fake, new TextEncoder().encode("<html>not a png</html>"));
      repo.push({ "private/files/real.png": `blob:${real}`, "private/files/fake.png": `blob:${fake}`, "private/files/notes.csv": "a,b\n" });
      q.add(row("ok", "owner", move("assets/gases/real.png", "private/files/real.png", real)));
      q.add(row("bad", "owner", move("assets/gases/fake.png", "private/files/fake.png", fake)));
      q.add(row("txt", "owner", move("current/fall-2026/files/hw/notes.png", "private/files/notes.csv", createHash("sha1").update("a,b\n").digest("hex"))));
      await drainCourse(P, "w", q, repo);
      expect([q.status("ok"), q.status("bad"), q.status("txt")]).toEqual(["done", "refused", "refused"]);
      expect(repo.file("assets/gases/real.png")).toBe(`blob:${real}`);
      expect(reason(q, "bad")).toMatch(/isn't a PNG picture/);
      expect(repo.file("private/files/fake.png")).toBe(`blob:${fake}`);
      // Back into Private: any bytes are a private file.
      q.add(row("back", "owner", move("private/files/Pics/real.png", "assets/gases/real.png", real)));
      await drainCourse(P, "w", q, repo);
      expect(q.status("back")).toBe("done");
    });

    it("[D6] out of Private only for the owner or deputy (a co-author can't remove a private file from where it was)", async () => {
      const { repo, q } = files();
      q.add(row("co", "co", move("current/fall-2026/files/hw/old.pdf", "private/files/old.pdf", SHA(1))));
      await drainCourse(P, "w", q, repo);
      expect(q.status("co")).toBe("refused");
      expect(repo.file("private/files/old.pdf")).toBe(`blob:${SHA(1)}`);
    });
  });
});

describe("[R3] This semester's one-time rule in the committer (closed-loop round 3 on course map v3)", () => {
  const TERM_M = (extra: Record<string, unknown> = {}) => `${JSON.stringify({ schemaVersion: 3, packageId: P, title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], addons: ["course-website"],
    terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }, { id: "schedule", kind: "schedule", on: true }] }], currentTerm: "fall-2026", ...extra }, null, 2)}\n`;
  function termSetup(published: () => Promise<string[]>, extra: Record<string, unknown> = { options: { editReturnsToDraft: true } }) {
    const repo = new FakeRepo({ "alembic.json": TERM_M(extra), "current/fall-2026/syllabus.md": base, "current/fall-2026/schedule.md": "# Schedule\n" });
    const q = new MemQueue() as MemQueue & { publishedPaths(p: string): Promise<string[]> };
    q.publishedPaths = published;
    q.roles.set("owner", "owner");
    q.remember(base);
    return { repo, q };
  }
  const PUBLIC = ["current/fall-2026/syllabus.md", "current/fall-2026/schedule.md"];
  const op = (id: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "courseop", actorId: "owner", invokerId: null, payload: { files: [], op: o } });

  it("[R3.L2] an edit returns a term page read as completed by the rule to draft: the rule is written first, the edited page stays a draft", async () => {
    const { repo, q } = termSetup(async () => PUBLIC);
    q.add(sync("e1", "owner", "current/fall-2026/syllabus.md", base, sg("edited", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(q.status("e1")).toBe("done");
    const m = JSON.parse(repo.file("alembic.json")!);
    expect(m.status).toEqual({ "current/fall-2026/schedule.md": "completed" });
    expect(m.options).toEqual({ editReturnsToDraft: true, termPagesStatus: true });
  });
  it("[R3.L2] with the option off the edit keeps the rule as it is (nothing written)", async () => {
    const { repo, q } = termSetup(async () => PUBLIC, {});
    q.add(sync("e2", "owner", "current/fall-2026/syllabus.md", base, sg("edited", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(q.status("e2")).toBe("done");
    expect(repo.file("alembic.json")).toBe(TERM_M({}));
  });
  it("[R3.L3] a save while the public copy can't be read lands, and writes nothing of the rule (no flag)", async () => {
    const { repo, q } = termSetup(async () => { throw new Error("connection reset"); });
    q.add(sync("e3", "owner", "current/fall-2026/syllabus.md", base, sg("edited", "two", "three")));
    await drainCourse(P, "w", q, repo);
    expect(q.status("e3")).toBe("done");
    expect(JSON.parse(repo.file("alembic.json")!).options).toEqual({ editReturnsToDraft: true });
  });
  it("[R3.L3] a term operation or a term page's status while the public copy can't be read: tried again, nothing written", async () => {
    const { repo, q } = termSetup(async () => { throw new Error("connection reset"); });
    q.add(op("s1", { op: "setStatus", paths: ["current/fall-2026/syllabus.md"], status: "draft" }));
    await drainCourse(P, "w", q, repo);
    expect(q.status("s1")).toBe("retry");
    expect(repo.file("alembic.json")).toBe(TERM_M({ options: { editReturnsToDraft: true } }));
    expect(repo.commits.length).toBe(1);
  });
  it("[R3.L3] an empty public copy never sets the flag (a term operation and a term page's status)", async () => {
    for (const o of [{ op: "setStatus", paths: ["current/fall-2026/syllabus.md"], status: "completed" }, { op: "renameTerm", term: "fall-2026", title: "Fall 2026 (MWF)" }]) {
      const { repo, q } = termSetup(async () => []);
      q.add(op("x", o));
      await drainCourse(P, "w", q, repo);
      expect(q.status("x"), o.op).toBe("done");
      expect(JSON.parse(repo.file("alembic.json")!).options, o.op).toEqual({ editReturnsToDraft: true });
    }
  });
});

describe("a page keeps its header through the write path (2026-12-11)", () => {
  const G = "study-guide/gases.md";
  const UID = "doc-aaaaaaaaaaaaaaaa";
  const head = (uid: string, title = "Gases") => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: ${uid}\n}}`;
  const page = head(UID) + "\n\n" + base;
  const withPage = () => {
    const { repo, q } = setup();
    repo.push({ [G]: page });
    q.remember(page);
    return { repo, q };
  };
  const outcome = (q: MemQueue, i = 0) => (q.rows[i]!.result as { files: Array<{ outcome: string }> }).files[0]!.outcome;

  it("select-all and type from the editor: the header comes back, reported as written but not as sent", async () => {
    const { repo, q } = withPage();
    q.add(sync("r1", "owner", G, page, "Hello"));
    await drainCourse(P, "w", q, repo);
    expect(repo.file(G)).toBe(`${head(UID)}\n\nHello`);
    // Never "landed": that says the course holds exactly the text sent (the editor would edit on from a version the
    // course doesn't hold, and the worker would record it without reading it back).
    expect(outcome(q)).toBe("combined");
  });

  it("delete everything: the page keeps its header", async () => {
    const { repo, q } = withPage();
    q.add(sync("r1", "owner", G, page, ""));
    await drainCourse(P, "w", q, repo);
    expect(repo.file(G)).toBe(`${head(UID)}\n`);
  });

  it("paste a different page's text with its header: never adopts that page's header (uid or title)", async () => {
    const { repo, q } = withPage();
    const other = `${head("doc-bbbbbbbbbbbbbbbb", "Liquids")}\n\n# Liquids\n`;
    q.add(sync("r1", "owner", G, page, other));
    await drainCourse(P, "w", q, repo);
    expect(repo.file(G)).toBe(`${head(UID)}\n\n# Liquids\n`);
    expect(outcome(q)).toBe("combined");
  });

  it("the assistant's change without a header: the header is kept", async () => {
    const { repo, q } = withPage();
    q.add({ id: "c1", packageId: P, kind: "changeset", actorId: null, invokerId: "owner", payload: { files: [{ path: G, baseVersion: h(page), text: sg("agent", "two", "three") }] } });
    await drainCourse(P, "w", q, repo);
    expect(q.status("c1")).toBe("done");
    expect(repo.file(G)).toBe(`${head(UID)}\n\n${sg("agent", "two", "three")}`);
  });

  it("restoring a version saved without its header (the damage this fixes) keeps the header", async () => {
    const { repo, q } = withPage();
    q.add({ id: "rest", packageId: P, kind: "restore", actorId: "owner", invokerId: null, payload: { files: [{ path: G, baseVersion: h(page), text: base, restoreOf: "c0" }] } });
    await drainCourse(P, "w", q, repo);
    expect(repo.file(G)).toBe(`${head(UID)}\n\n${base}`);
  });

  it("a headerless save that meets a co-author's change: both versions keep the header", async () => {
    const { repo, q } = withPage();
    const coText = page.replace("three", "THREE");
    q.add(sync("a", "co", G, page, coText));
    q.add(sync("b", "owner", G, page, "Replaced"));
    await drainCourse(P, "w", q, repo);
    for (const c of repo.commits.slice(-2)) expect(c.files.get(G)!.startsWith(head(UID))).toBe(true);
    expect(repo.file(G)!.startsWith(head(UID))).toBe(true);
  });

  it("the same text sent again (a replay) changes nothing more", async () => {
    const { repo, q } = withPage();
    q.add(sync("r1", "owner", G, page, "Hello"));
    await drainCourse(P, "w", q, repo);
    const moves = repo.refMoves;
    const now = repo.file(G)!;
    q.remember(now);
    q.add(sync("r2", "owner", G, now, "Hello"));
    await drainCourse(P, "w", q, repo);
    expect(repo.file(G)).toBe(now);
    expect(repo.refMoves).toBe(moves);
  });

  it("an ordinary save is untouched and still lands as sent", async () => {
    const { repo, q } = withPage();
    const edited = page.replace("one", "ONE");
    q.add(sync("r1", "owner", G, page, edited));
    await drainCourse(P, "w", q, repo);
    expect(repo.file(G)).toBe(edited);
    expect(outcome(q)).toBe("landed");
  });
});
