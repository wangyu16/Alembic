/**
 * The course's own pages as course operations (owner 2026-12-06; course-map-v3 §2): add, rename, move, remove, each
 * one saved change of the page and its place in the list, decided at the head. Claims CP.6–CP.9. Adversarial: names
 * that try to leave the place, collisions at the head, a move made twice, a rename or removal of a page changed
 * meanwhile, operations that name paths outside the place.
 */
import { describe, expect, it } from "vitest";
import { applyCourseOp, parseCourseOp, withHeaderTitle, type CourseOp } from "./course-ops";
import { coursePageTitleOf, type Role } from "@alembic/package-contract";
import { parseHandIn } from "./agent-api";
import { drainCourse, HeadMoved, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";

const manifest = (extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], ...extra }, null, 2)}\n`;
let n = 0;
const uid = () => `doc-test${String(++n).padStart(8, "0")}`;

/** Apply ops one after another at the head, as the committer does (`texts`: pages' texts the committer would read). */
function run(text: string, paths: Set<string>, ops: CourseOp[], texts: Map<string, string> = new Map()) {
  const results = [];
  for (const op of ops) {
    const named = op.op === "renameCoursePage" || op.op === "moveCoursePage" || op.op === "removeCoursePage";
    const pages = named && texts.has(op.path) ? [{ path: op.path, content: texts.get(op.path)! }] : undefined;
    const r = applyCourseOp(text, paths, op, uid, pages ? { pages } : {});
    results.push(r);
    if (!r.ok) continue;
    for (const w of r.writes) {
      if ("content" in w && w.content === null) { paths.delete(w.path); texts.delete(w.path); continue; }
      paths.add(w.path);
      if ("content" in w && w.path !== "alembic.json") texts.set(w.path, w.content!);
    }
    text = (r.writes.find((w) => w.path === "alembic.json")! as { content: string }).content;
  }
  const m = JSON.parse(text) as { pages?: unknown[]; status?: Record<string, string> };
  // The list holds paths only; each page's title is the one in its header (owner 2026-12-06: one title, one home).
  const pages = m.pages?.map((e) => (typeof e === "string" ? e : (e as { path: string }).path));
  const titles = pages?.map((p) => coursePageTitleOf(texts.get(p)) || null);
  return { text, paths, texts, results, pages, titles, status: m.status, raw: m.pages };
}

describe("[CP.6] add a course page", () => {
  it("one saved change: the page (a draft, its title in its header) and its place at the end of the list", () => {
    const out = run(manifest(), new Set(["README.md"]), [{ op: "addCoursePage", title: "Lab safety" }, { op: "addCoursePage", title: "Field trips" }]);
    expect(out.results.every((r) => r.ok)).toBe(true);
    // The list keeps the order only (paths); the title is in the page's header.
    expect(out.raw).toEqual(["pages/lab-safety.md", "pages/field-trips.md"]);
    expect(out.titles).toEqual(["Lab safety", "Field trips"]);
    expect(out.texts.get("pages/lab-safety.md")).toMatch(/^\{\{nyml\nkind: document\nformat: 1\ntitle: Lab safety\nuid: doc-test\d+\n\}\}\n\n# Lab safety\n/);
    expect(out.status).toBeUndefined(); // a draft
    const r = out.results[0]!;
    expect(r.ok && r.summary).toBe("Added the course page “Lab safety”");
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json", "pages/lab-safety.md"]);
  });
  it("collisions are decided at the head: a file there, or an entry the list still names, gets -2, -3 …", () => {
    const out = run(manifest({ pages: [{ path: "pages/lab-safety-2.md", title: "Old" }] }), new Set(["pages/lab-safety.md"]), [
      { op: "addCoursePage", title: "Lab Safety" }, { op: "addCoursePage", title: "lab   safety!" },
    ]);
    expect(out.results.every((r) => r.ok)).toBe(true);
    // The stale entry (its file gone) is avoided by the first add and dropped from the list; the unlisted page in the
    // folder joins the list; the next add may then take the stale entry's free name.
    expect(out.pages).toEqual(["pages/lab-safety.md", "pages/lab-safety-3.md", "pages/lab-safety-2.md"]);
  });
  it("a title that tries to leave the place stays inside it; an empty one is refused", () => {
    for (const title of ["../../private/instructor/answer-key", "/etc/passwd", "..\\..\\x", "private/exams/final"]) {
      const op = parseCourseOp({ op: "addCoursePage", title })!;
      const out = run(manifest(), new Set(), [op]);
      const w = out.results[0]!.ok ? (out.results[0] as { writes: Array<{ path: string }> }).writes.map((x) => x.path) : [];
      expect(w.length, title).toBe(2);
      for (const p of w) expect(p === "alembic.json" || /^pages\/[a-z0-9-]+\.md$/.test(p), `${title} → ${p}`).toBe(true);
    }
    expect(parseCourseOp({ op: "addCoursePage", title: "  \n " })).toBeNull();
    expect(parseCourseOp({ op: "addCoursePage", title: 7 })).toBeNull();
    expect(parseCourseOp({ op: "addCoursePage", title: "x".repeat(1001) })).toBeNull();
  });
  it("at most 200 pages of one's own", () => {
    const paths = new Set(Array.from({ length: 200 }, (_, k) => `pages/p${k}.md`));
    const out = run(manifest(), paths, [{ op: "addCoursePage", title: "One more" }]);
    expect(out.results[0]).toEqual({ ok: false, reason: "the course already has 200 pages of its own" });
  });
});

describe("[CP.7] rename, move, remove", () => {
  const start = () => ({
    text: manifest({ pages: [{ path: "pages/a.md", title: "Ay" }, { path: "pages/b.md", title: "Bee" }, { path: "pages/c.md", title: "Sea" }], status: { "pages/b.md": "completed" } }),
    paths: new Set(["pages/a.md", "pages/b.md", "pages/c.md"]),
    texts: new Map([
      ["pages/a.md", "{{nyml\nkind: document\nformat: 1\ntitle: Ay\nuid: doc_a\n}}\n\n# Ay\n"],
      ["pages/b.md", "{{nyml\nkind: document\nformat: 1\ntitle: Bee\nuid: doc_b\n}}\n\n# Bee\n\nBody text.\n"],
      ["pages/c.md", "{{nyml\nkind: document\nformat: 1\ntitle: Sea\nuid: doc_c\n}}\n\n# Sea\n"],
    ]),
  });
  it("rename: the title in the page's header, its one home (its body and address unchanged); the same title again is no change", () => {
    const s = start();
    const out = run(s.text, s.paths, [{ op: "renameCoursePage", path: "pages/b.md", title: "Bees and wasps" }, { op: "renameCoursePage", path: "pages/b.md", title: "Bees and wasps" }], s.texts);
    expect(out.results[0]!.ok).toBe(true);
    expect(out.results[1]).toEqual({ ok: false, reason: "that page is already called “Bees and wasps”" });
    expect(out.titles).toEqual(["Ay", "Bees and wasps", "Sea"]);
    // The old entries' stored titles are dropped: the list is paths only now.
    expect(out.raw).toEqual(["pages/a.md", "pages/b.md", "pages/c.md"]);
    expect(out.texts.get("pages/b.md")).toContain("title: Bees and wasps\n");
    // Its first heading said the old title: it says the new one (closed-loop round 1, O-L3); the rest of the body unchanged.
    expect(out.texts.get("pages/b.md")).toContain("# Bees and wasps\n\nBody text.\n");
    expect(out.paths.has("pages/b.md")).toBe(true);
    expect(out.status).toEqual({ "pages/b.md": "completed" });
  });
  it("[CP.8] move: next to the page seen there; the same move twice changes nothing the second time (idempotent)", () => {
    const s = start();
    const out = run(s.text, s.paths, [{ op: "moveCoursePage", path: "pages/c.md", before: "pages/b.md" }, { op: "moveCoursePage", path: "pages/c.md", before: "pages/b.md" }], s.texts);
    expect(out.results[0]!.ok).toBe(true);
    expect(out.results[1]).toMatchObject({ ok: false, reason: "“Sea” is already there" });
    expect(out.pages).toEqual(["pages/a.md", "pages/c.md", "pages/b.md"]);
    const r = out.results[0]!;
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]); // only the list: no page is touched
    expect(r.ok && r.summary).toBe("Moved the course page “Sea” up");
  });
  it("move: a neighbour removed meanwhile refuses it, nothing written", () => {
    const s = start();
    const out = run(s.text, s.paths, [{ op: "removeCoursePage", path: "pages/b.md" }, { op: "moveCoursePage", path: "pages/c.md", before: "pages/b.md" }], s.texts);
    expect(out.results[1]).toMatchObject({ ok: false });
    expect(out.pages).toEqual(["pages/a.md", "pages/c.md"]);
  });
  it("remove: the page, its place and its status in one change; a page renamed since the person looked is not removed", () => {
    const s = start();
    const refused = run(s.text, new Set(s.paths), [{ op: "removeCoursePage", path: "pages/b.md", was: "Old title" }], new Map(s.texts));
    expect(refused.results[0]).toMatchObject({ ok: false });
    const out = run(s.text, s.paths, [{ op: "removeCoursePage", path: "pages/b.md", was: "Bee" }, { op: "removeCoursePage", path: "pages/b.md" }], s.texts);
    expect(out.results[0]!.ok).toBe(true);
    const r = out.results[0]!;
    expect(r.ok && r.writes).toContainEqual({ path: "pages/b.md", content: null });
    expect(out.paths.has("pages/b.md")).toBe(false);
    expect(out.status).toBeUndefined();
    expect(out.pages).toEqual(["pages/a.md", "pages/c.md"]);
    expect(out.results[1]).toEqual({ ok: false, reason: "that page is no longer in the course" });
  });
  it("the last page removed: no list left in the settings", () => {
    const out = run(manifest({ pages: [{ path: "pages/a.md", title: "Ay" }] }), new Set(["pages/a.md"]), [{ op: "removeCoursePage", path: "pages/a.md" }]);
    expect(out.results[0]!.ok).toBe(true);
    expect(out.pages).toBeUndefined();
  });
});

describe("[CP.7a] one title, one home: the page's header", () => {
  it("a stale title in alembic.json is ignored: moves and removals name the page by its header", () => {
    const text = manifest({ pages: [{ path: "pages/a.md", title: "Stale A" }, { path: "pages/b.md", title: "Stale B" }] });
    const texts = new Map([["pages/a.md", "{{nyml\nkind: document\nformat: 1\ntitle: Real A\nuid: a\n}}\n"], ["pages/b.md", "{{nyml\nkind: document\nformat: 1\ntitle: Real B\nuid: b\n}}\n"]]);
    const moved = run(text, new Set(texts.keys()), [{ op: "moveCoursePage", path: "pages/b.md", before: "pages/a.md" }], new Map(texts));
    expect(moved.results[0]).toMatchObject({ ok: true, summary: "Moved the course page “Real B” up" });
    expect(JSON.stringify(moved.raw)).not.toContain("Stale");
    // The person saw the header's title; the stale stored one doesn't match it and doesn't count.
    expect(run(text, new Set(texts.keys()), [{ op: "removeCoursePage", path: "pages/a.md", was: "Stale A" }], new Map(texts)).results[0]).toMatchObject({ ok: false });
    expect(run(text, new Set(texts.keys()), [{ op: "removeCoursePage", path: "pages/a.md", was: "Real A" }], new Map(texts)).results[0]).toMatchObject({ ok: true, summary: "Removed the course page “Real A”" });
  });
  it("a title edited in the editor (a new header) is the title the operations see", () => {
    const texts = new Map([["pages/a.md", "{{nyml\nkind: document\nformat: 1\ntitle: Lab safety\nuid: a\n}}\n\n# Lab safety\n"]]);
    const text = manifest({ pages: ["pages/a.md"] });
    texts.set("pages/a.md", texts.get("pages/a.md")!.replace("title: Lab safety", "title: Safety in the lab"));
    const out = run(text, new Set(texts.keys()), [{ op: "renameCoursePage", path: "pages/a.md", title: "Safety in the lab" }], new Map(texts));
    expect(out.results[0]).toEqual({ ok: false, reason: "that page is already called “Safety in the lab”" });
    expect(run(text, new Set(texts.keys()), [{ op: "removeCoursePage", path: "pages/a.md", was: "Lab safety" }], new Map(texts)).results[0]).toMatchObject({ ok: false });
  });
  it("rename of a page without a header gives it one (the title's only home); its body never changes", () => {
    const texts = new Map([["pages/a.md", "# Old heading\n\nBody.\n"]]);
    const out = run(manifest({ pages: ["pages/a.md"] }), new Set(texts.keys()), [{ op: "renameCoursePage", path: "pages/a.md", title: "New title" }], texts);
    expect(out.results[0]!.ok).toBe(true);
    expect(coursePageTitleOf(out.texts.get("pages/a.md"))).toBe("New title");
    expect(out.texts.get("pages/a.md")).toMatch(/\}\}\n\n# New title\n\nBody\.\n$/); // the heading said the old title (O-L3)
    expect(out.raw).toEqual(["pages/a.md"]);
  });
  it("rename without the page's text (it couldn't be read) changes nothing", () => {
    const out = run(manifest({ pages: ["pages/a.md"] }), new Set(["pages/a.md"]), [{ op: "renameCoursePage", path: "pages/a.md", title: "X" }]);
    expect(out.results[0]).toMatchObject({ ok: false });
  });
});

describe("[CP.9] operations name only course pages", () => {
  it("a path outside pages/<slug>.md is refused before the course is read", () => {
    for (const path of ["pages/../private/instructor/a.md", "private/instructor/a.md", "README.md", "pages/a.slides.md", "pages/sub/a.md", "concepts/course.md"]) {
      expect(parseCourseOp({ op: "renameCoursePage", path, title: "x" }), path).toBeNull();
      expect(parseCourseOp({ op: "removeCoursePage", path }), path).toBeNull();
      expect(parseCourseOp({ op: "moveCoursePage", path, before: "pages/a.md" }), path).toBeNull();
      expect(parseCourseOp({ op: "moveCoursePage", path: "pages/a.md", after: path }), path).toBeNull();
    }
    expect(parseCourseOp({ op: "moveCoursePage", path: "pages/a.md", before: "pages/b.md", after: "pages/c.md" })).toBeNull();
    expect(parseCourseOp({ op: "moveCoursePage", path: "pages/a.md" })).toBeNull();
    expect(parseCourseOp({ op: "moveCoursePage", path: "pages/a.md", before: "pages/a.md" })).toBeNull();
    expect(parseCourseOp({ op: "renameCoursePage", path: "pages/a.md", title: "  " })).toBeNull();
    expect(parseCourseOp({ op: "moveCoursePage", path: "pages/a.md", after: "pages/b.md" })).toEqual({ op: "moveCoursePage", path: "pages/a.md", after: "pages/b.md" });
  });
  it("a header the writer can't take keeps the page's text", () => {
    expect(withHeaderTitle("no header here\n", "X")).toBe("no header here\n");
  });
});

/* -------------------------------------------------------------------------- *
 * In the committer: the owner or deputy only; one commit; the assistant can't propose them
 * -------------------------------------------------------------------------- */


class Repo implements WorkingRepo {
  commits = new Map<string, Map<string, string>>();
  headSha = "c0";
  chains: number[] = [];
  private n = 0;
  constructor(files: Record<string, string>) { this.commits.set("c0", new Map(Object.entries(files))); }
  async head() { return this.headSha; }
  async readFile(ref: string, path: string) { return this.commits.get(ref)!.get(path) ?? null; }
  async listPaths(ref: string) { return [...this.commits.get(ref)!.keys()]; }
  async recentCommits() { return []; }
  async commitChain(input: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }>; beforeMove?: (shas: string[]) => Promise<void> }) {
    const files = new Map(this.commits.get(input.expectedHead)!);
    let count = 0;
    for (const s of input.steps) for (const f of s.files) { count++; if ("content" in f) { if (f.content === null) files.delete(f.path); else files.set(f.path, f.content); } }
    const sha = `c${++this.n}`;
    await input.beforeMove?.([sha]);
    if (this.headSha !== input.expectedHead) throw new HeadMoved();
    this.commits.set(sha, files);
    this.headSha = sha;
    this.chains.push(count);
    return { commitShas: [sha], head: sha };
  }
  file(p: string) { return this.commits.get(this.headSha)!.get(p) ?? null; }
}

class Queue implements QueueStore {
  rows: Array<QueueRow & { status: string; result?: unknown }> = [];
  async changesetBlocked() { return null; }
  async acquire() { return "1"; }
  async next(p: string) {
    const r = this.rows.find((x) => x.packageId === p && x.status === "queued");
    if (!r) return undefined;
    r.status = "processing";
    r.attempts++;
    return { ...r };
  }
  async finish(i: { id: string; status: RowStatus; result?: unknown }) { const r = this.rows.find((x) => x.id === i.id)!; r.status = i.status; r.result = i.result; }
  async roleOf(_p: string, u: string): Promise<Role> { return u === "owner" ? "owner" : u === "deputy" ? "deputy" : u === "co" ? "co-author" : "none"; }
  async baseText() { return undefined; }
  add(row: Omit<QueueRow, "attempts">) { this.rows.push({ ...row, attempts: 0, status: "queued" }); }
}
const P = "pkg-pages";
const qop = (id: string, actor: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op: o } });

describe("[CP.11] in the committer", () => {
  it("the owner or deputy: the page and the list in one commit; the new page's path is in the row's result", async () => {
    const repo = new Repo({ "alembic.json": manifest() });
    const q = new Queue();
    q.add(qop("a1", "owner", { op: "addCoursePage", title: "Lab safety" }));
    q.add(qop("a2", "deputy", { op: "addCoursePage", title: "Lab safety" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done"]);
    expect(repo.chains).toEqual([2, 2]);
    expect((q.rows[1]!.result as { files: Array<{ path: string }> }).files.map((f) => f.path)).toEqual(["alembic.json", "pages/lab-safety-2.md"]);
    expect(JSON.parse(repo.file("alembic.json")!).pages).toEqual(["pages/lab-safety.md", "pages/lab-safety-2.md"]);
    expect(coursePageTitleOf(repo.file("pages/lab-safety-2.md"))).toBe("Lab safety");
  });
  it("a rename carries the page's header in the same commit", async () => {
    const repo = new Repo({ "alembic.json": manifest({ pages: [{ path: "pages/a.md", title: "Ay" }] }), "pages/a.md": "{{nyml\nkind: document\nformat: 1\ntitle: Ay\nuid: doc_a\n}}\n\nText.\n" });
    const q = new Queue();
    q.add(qop("r1", "owner", { op: "renameCoursePage", path: "pages/a.md", title: "Aye aye" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    expect(repo.chains).toEqual([2]);
    expect(repo.file("pages/a.md")).toContain("title: Aye aye\n");
  });
  it("non-editors are refused, nothing written: a co-author, someone not in the course", async () => {
    const files = { "alembic.json": manifest({ pages: [{ path: "pages/a.md", title: "Ay" }, { path: "pages/b.md", title: "Bee" }] }), "pages/a.md": "x\n", "pages/b.md": "y\n" };
    for (const actor of ["co", "stranger"]) {
      const repo = new Repo(files);
      const q = new Queue();
      q.add(qop("x1", actor, { op: "addCoursePage", title: "Mine" }));
      q.add(qop("x2", actor, { op: "renameCoursePage", path: "pages/a.md", title: "Mine" }));
      q.add(qop("x3", actor, { op: "moveCoursePage", path: "pages/b.md", before: "pages/a.md" }));
      q.add(qop("x4", actor, { op: "removeCoursePage", path: "pages/a.md" }));
      await drainCourse(P, "w", q, repo);
      expect(q.rows.map((r) => r.status), actor).toEqual(["refused", "refused", "refused", "refused"]);
      expect(q.rows[0]!.result).toEqual({ reason: "only the owner or deputy changes the course's own pages" });
      expect(repo.chains).toEqual([]);
    }
  });
  it("the assistant can't propose them in a hand-in", () => {
    const handIn = (o: unknown) => parseHandIn({ changesetId: "pages-test-1", courseOps: [o] }, "owner");
    for (const o of [{ op: "addCoursePage", title: "X" }, { op: "removeCoursePage", path: "pages/a.md" }, { op: "renameCoursePage", path: "pages/a.md", title: "Y" }, { op: "moveCoursePage", path: "pages/a.md", after: "pages/b.md" }]) {
      expect(handIn(o)).toEqual({ ok: false, reason: "courseOps[0]: the course's own pages are changed in Course" });
    }
  });
});
