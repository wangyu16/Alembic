/**
 * This semester as a catalogue (course-map-v3 §5, step 4): the term operations (one saved change each, decided at the
 * head), the committer's role check, the assistant's hand-in, and Publish. Claims TS.10–TS.19. Adversarial: non-leads
 * can't start or move a term or switch an item; an item off is never published, nor a term moved to Private or its
 * files; earlier terms publish; an older term's layout migrates with no file lost; the same request twice changes
 * nothing; order operations decided by neighbour, never by position.
 */
import { describe, expect, it } from "vitest";
import { applyCourseOp, parseCourseOp, type CourseOp } from "./course-ops";
import { coursePageTitleOf, termItemsOf, type Role } from "@alembic/package-contract";
import { parseHandIn } from "./agent-api";
import { drainCourse, HeadMoved, type ChainEntry, type QueueRow, type QueueStore, type RowStatus, type WorkingRepo } from "./course-committer";
import { FakePublic, FakeStore, manifestJson, working } from "./publish-fakes";
import { runPublish } from "./publish-job";
import { publishPlan } from "./publisher";

const manifest = (extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], addons: ["course-website"], ...extra }, null, 2)}\n`;
let n = 0;
const uid = () => `doc-test${String(++n).padStart(8, "0")}`;
const it_ = (id: string, on: boolean, kind = ["syllabus", "schedule", "announcements", "assignments", "office-hours", "links", "past-exams"].includes(id) ? id : "page", title = id) => ({ id, kind, title, on });
const FALL = { slug: "fall-2026", title: "Fall 2026", items: [it_("syllabus", true, "syllabus", "Syllabus"), it_("lab-safety", false, "page", "Lab safety"), it_("past-exams", true, "past-exams", "Past exams")] };
const FILES = ["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/lab-safety.md", "current/fall-2026/past-exams.md", "current/fall-2026/files/past-exams/mt1.pdf"];

/** Apply ops one after another at the head, as the committer does. */
function run(text: string, paths: Set<string>, ops: CourseOp[], ctx: Parameters<typeof applyCourseOp>[4] = {}) {
  const results = [];
  for (const op of ops) {
    const r = applyCourseOp(text, paths, op, uid, ctx);
    results.push(r);
    if (!r.ok) continue;
    for (const w of r.writes) { if ("content" in w && w.content === null) paths.delete(w.path); else paths.add(w.path); }
    text = (r.writes.find((w) => w.path === "alembic.json")! as { content: string }).content;
  }
  const m = JSON.parse(text) as { terms?: Array<{ slug: string; title: string; items?: Array<{ id: string; on: boolean; title: string }> }>; currentTerm?: string; status?: Record<string, string> };
  return { text, paths, results, m };
}

describe("[TS.10] switching items on and off; the common items", () => {
  it("off then on again; the same switch twice changes nothing the second time (nothing written)", () => {
    const out = run(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), [
      { op: "setTermItem", term: "fall-2026", id: "syllabus", on: false },
      { op: "setTermItem", term: "fall-2026", id: "syllabus", on: false },
      { op: "setTermItem", term: "fall-2026", id: "syllabus", on: true },
    ]);
    expect(out.results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(out.results[1]).toEqual({ ok: false, reason: "“Syllabus” is already off" });
    expect(out.m.terms![0]!.items!.find((i) => i.id === "syllabus")!.on).toBe(true);
  });
  it("a common item not listed joins the end when switched on, its page started in its documented form; never twice", () => {
    const out = run(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), [
      { op: "setTermItem", term: "fall-2026", id: "office-hours", on: true },
      { op: "setTermItem", term: "fall-2026", id: "office-hours", on: true },
    ]);
    expect(out.results.map((r) => r.ok)).toEqual([true, false]);
    expect(out.m.terms![0]!.items!.map((i) => i.id)).toEqual(["syllabus", "lab-safety", "past-exams", "office-hours"]);
    expect(out.paths.has("current/fall-2026/office-hours.md")).toBe(true);
    // An own page that isn't there can't be switched on; an unknown id can't be added.
    expect(run(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), [{ op: "setTermItem", term: "fall-2026", id: "made-up", on: true }]).results[0]!.ok).toBe(false);
  });
  it("switching on never writes over a page that is there", () => {
    const r = applyCourseOp(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), { op: "setTermItem", term: "fall-2026", id: "lab-safety", on: true }, uid);
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
  });
});

describe("[TS.11] own pages, rename, order, remove", () => {
  it("add: a page with a free id (never a common kind's), on; rename keeps its address; the header follows", () => {
    const out = run(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), [
      { op: "addTermItem", term: "fall-2026", title: "Syllabus" },
      { op: "addTermItem", term: "fall-2026", title: "Lab safety" },
    ]);
    expect(out.m.terms![0]!.items!.slice(3).map((i) => [i.id, i.on])).toEqual([["syllabus-page", true], ["lab-safety-2", true]]);
    const page = "current/fall-2026/lab-safety.md";
    const r = applyCourseOp(out.text, out.paths, { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "Safety in the lab" }, uid,
      { pages: [{ path: page, content: "{{nyml\nkind: document\nformat: 1\ntitle: Lab safety\nuid: doc_a\n}}\n\nText.\n" }] });
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json", page]);
    expect(r.ok && (r.writes[1] as { content: string }).content).toContain("title: Safety in the lab\n");
    const again = applyCourseOp(r.ok ? (r.writes[0] as { content: string }).content : "", out.paths, { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "Safety in the lab" }, uid);
    expect(again.ok).toBe(false);
  });
  it("[TS.12] move next to the item seen there; the same move twice is no change; a neighbour gone refuses it", () => {
    const out = run(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), [
      { op: "moveTermItem", term: "fall-2026", id: "past-exams", before: "syllabus" },
      { op: "moveTermItem", term: "fall-2026", id: "past-exams", before: "syllabus" },
      { op: "moveTermItem", term: "fall-2026", id: "syllabus", after: "gone-meanwhile" },
    ]);
    expect(out.results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(out.m.terms![0]!.items!.map((i) => i.id)).toEqual(["past-exams", "syllabus", "lab-safety"]);
    // Shapes refused before the course is read: both neighbours, itself, ids that try to leave.
    for (const bad of [{ op: "moveTermItem", term: "fall-2026", id: "a", before: "b", after: "c" }, { op: "moveTermItem", term: "fall-2026", id: "a", before: "a" },
      { op: "moveTermItem", term: "fall-2026", id: "../x", before: "a" }, { op: "setTermItem", term: "../private", id: "a", on: true }, { op: "setTermItem", term: "fall-2026", id: "files", on: true }]) {
      expect(parseCourseOp(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("remove: its page and its files go in one change with their statuses; a renamed item is not removed", () => {
    const text = manifest({ terms: [FALL], currentTerm: "fall-2026", status: { "current/fall-2026/past-exams.md": "completed" } });
    const stale = applyCourseOp(text, new Set(FILES), { op: "removeTermItem", term: "fall-2026", id: "past-exams", was: "Old name" }, uid);
    expect(stale.ok).toBe(false);
    const r = applyCourseOp(text, new Set(FILES), { op: "removeTermItem", term: "fall-2026", id: "past-exams", was: "Past exams" }, uid);
    expect(r.ok && r.writes.map((w) => [w.path, "content" in w ? w.content : "blob"])).toEqual([["alembic.json", expect.any(String)], ["current/fall-2026/past-exams.md", null], ["current/fall-2026/files/past-exams/mt1.pdf", null]]);
    expect(r.ok && r.manifest.status).toBeUndefined();
    expect(r.ok && r.manifest.terms![0]!.items!.map((i) => i.id)).toEqual(["syllabus", "lab-safety"]);
  });
});

describe("[TS.13] terms: start, rename, make current, move to Private", () => {
  it("start from the current term: items' pages copied, all off, no uploaded files; the earlier term stays as it is", () => {
    const out = run(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), [{ op: "addTerm", title: "Spring 2027", copyFrom: "fall-2026", makeCurrent: true }],
      { termFiles: [{ path: "current/fall-2026/syllabus.md", content: "{{nyml\nuid: doc-old\n}}\n# S\n" }, { path: "current/fall-2026/past-exams.md", content: "P" }] });
    expect(out.m.currentTerm).toBe("spring-2027");
    expect(out.m.terms![1]!.items!.map((i) => [i.id, i.on])).toEqual([["syllabus", false], ["lab-safety", false], ["past-exams", false]]);
    expect([...out.paths].filter((p) => p.startsWith("current/spring-2027/")).sort()).toEqual(["current/spring-2027/past-exams.md", "current/spring-2027/syllabus.md"]);
    expect(out.m.terms![0]).toEqual(FALL);
    // The same start twice: refused (the term is there), nothing written.
    expect(applyCourseOp(out.text, out.paths, { op: "addTerm", title: "Spring 2027" }, uid).ok).toBe(false);
  });
  it("rename keeps the folder; make current; the current term can't move to Private", () => {
    const out = run(manifest({ terms: [FALL, { slug: "spring-2027", title: "Spring 2027", items: [] }], currentTerm: "fall-2026" }), new Set(FILES), [
      { op: "renameTerm", term: "fall-2026", title: "Autumn 2026" },
      { op: "moveTermToPrivate", term: "fall-2026" },
      { op: "setCurrentTerm", slug: "spring-2027" },
      { op: "setCurrentTerm", slug: "spring-2027" },
    ], { termBlobs: FILES.filter((p) => p.startsWith("current/")).map((p) => ({ path: p, blobSha: "b".repeat(40) })) });
    expect(out.results.map((r) => r.ok)).toEqual([true, false, true, false]);
    expect(out.results[1]).toEqual({ ok: false, reason: "the current term can't be moved to Private; make another term current first" });
    expect(out.m.terms![0]!.slug).toBe("fall-2026");
    expect(out.m.terms![0]!.title).toBe("Autumn 2026");
  });
  it("[TS.14] move to Private: pages to the private pages' place (a folder per term), files to Private → Files, kinds kept, statuses drop, the term leaves the list; a taken place gets -2", () => {
    const blobs = FILES.filter((p) => p.startsWith("current/")).map((p, k) => ({ path: p, blobSha: String(k).repeat(40) }));
    const pages = FILES.filter((p) => p.startsWith("current/") && p.endsWith(".md")).map((p) => ({ path: p, content: `{{nyml\ntitle: ${p}\nuid: doc_x\n}}\n\nSee [mt1](files/past-exams/mt1.pdf) and [gases](../../study-guide/gases.md).\n` }));
    const text = manifest({ terms: [FALL, { slug: "spring-2027", title: "Spring 2027", items: [] }], currentTerm: "spring-2027", status: { "current/fall-2026/syllabus.md": "completed" } });
    const r = applyCourseOp(text, new Set([...FILES, "private/files/semesters/fall-2026/x.pdf"]), { op: "moveTermToPrivate", term: "fall-2026", was: "Fall 2026" }, uid, { termBlobs: blobs, pages });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const adds = r.writes.filter((w) => w.path !== "alembic.json" && !("content" in w && w.content === null));
    const dels = r.writes.filter((w) => "content" in w && w.content === null).map((w) => w.path);
    // Pages stay pages (text, links written for their new place) in the private pages' place; the PDF stays a file, by blob.
    expect(adds.map((w) => [w.path, "blobSha" in w ? "blob" : "text"]).sort()).toEqual([
      ["private/files/semesters/fall-2026-2/files/past-exams/mt1.pdf", "blob"],
      ["private/instructor/semesters/fall-2026-2/lab-safety.md", "text"],
      ["private/instructor/semesters/fall-2026-2/past-exams.md", "text"],
      ["private/instructor/semesters/fall-2026-2/syllabus.md", "text"],
    ]);
    const syl = adds.find((w) => w.path.endsWith("/syllabus.md")) as { content: string };
    expect(syl.content).toContain("[mt1](../../../files/semesters/fall-2026-2/files/past-exams/mt1.pdf)");
    expect(syl.content).toContain("[gases](../../../../study-guide/gases.md)");
    expect(dels.sort()).toEqual(blobs.map((b) => b.path).sort());
    expect(r.manifest.terms!.map((t) => t.slug)).toEqual(["spring-2027"]);
    expect(r.manifest.status).toBeUndefined();
    // The record Move back out of Private reads: where everything went, the items in order (no titles: they live in the pages), its place.
    expect(r.manifest.privateTerms).toEqual([{ place: "fall-2026-2", slug: "fall-2026", title: "Fall 2026", at: 0,
      pages: "private/instructor/semesters/fall-2026-2/", files: "private/files/semesters/fall-2026-2/",
      items: [{ id: "syllabus", kind: "syllabus", title: "Syllabus", on: true }, { id: "lab-safety", kind: "page", title: "Lab safety", on: false }, { id: "past-exams", kind: "past-exams", title: "Past exams", on: true }] }]);
    // The course changed meanwhile (a file the reading didn't see, or a page's text not read): refused, nothing written.
    expect(applyCourseOp(text, new Set([...FILES, "current/fall-2026/new.md"]), { op: "moveTermToPrivate", term: "fall-2026" }, uid, { termBlobs: blobs, pages }).ok).toBe(false);
    expect(applyCourseOp(text, new Set(FILES), { op: "moveTermToPrivate", term: "fall-2026" }, uid, { termBlobs: blobs, pages: pages.slice(1) }).ok).toBe(false);
    // Named by the title the person saw: a renamed term is not moved.
    expect(applyCourseOp(text, new Set(FILES), { op: "moveTermToPrivate", term: "fall-2026", was: "Other" }, uid, { termBlobs: blobs, pages }).ok).toBe(false);
  });
});

describe("[TS.15] an older course's terms (no items) are written out by the first term operation, with no file lost", () => {
  it("every term's items from its folder; on when completed or public now; every file stays where it is", () => {
    const paths = new Set(["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/notes.md", "current/fall-2026/past-exams/mt.md", "current/fall-2026/fig.png", "current/spring-2026/syllabus.md"]);
    const text = manifest({ terms: [{ slug: "spring-2026", title: "Spring 2026" }, { slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026", status: { "current/fall-2026/syllabus.md": "completed" } });
    const r = applyCourseOp(text, paths, { op: "renameTerm", term: "fall-2026", title: "Fall 2026 (MWF)" }, uid, { termPublished: ["current/spring-2026/syllabus.md", "current/fall-2026/past-exams/mt.md"] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.terms!.map((t) => [t.slug, t.items!.map((i) => `${i.id}:${i.on ? "on" : "off"}`)])).toEqual([
      ["spring-2026", ["syllabus:on"]],
      ["fall-2026", ["notes:off", "past-exams:on", "syllabus:on"]],
    ]);
    expect(r.writes.map((w) => w.path)).toEqual(["alembic.json"]); // nothing moved, nothing deleted
  });
});

/* -------------------------------------------------------------------------- *
 * In the committer and the assistant's hand-in
 * -------------------------------------------------------------------------- */

class Repo implements WorkingRepo {
  commits = new Map<string, Map<string, string>>();
  headSha = "c0";
  chains: number[] = [];
  private k = 0;
  constructor(files: Record<string, string>) { this.commits.set("c0", new Map(Object.entries(files))); }
  async head() { return this.headSha; }
  async readFile(ref: string, path: string) { return this.commits.get(ref)!.get(path) ?? null; }
  async listPaths(ref: string) { return [...this.commits.get(ref)!.keys()]; }
  async treeAt(ref: string) { return new Map([...this.commits.get(ref)!.keys()].map((p) => [p, { sha: `blob-${p.length}`.padEnd(40, "0"), mode: "100644" }])); }
  async recentCommits() { return []; }
  async commitChain(input: { expectedHead: string; steps: Array<{ message: string; files: ChainEntry[] }>; beforeMove?: (shas: string[]) => Promise<void> }) {
    const files = new Map(this.commits.get(input.expectedHead)!);
    let count = 0;
    for (const s of input.steps) for (const f of s.files) { count++; if ("content" in f) { if (f.content === null) files.delete(f.path); else files.set(f.path, f.content); } else files.set(f.path, `blob:${f.blobSha}`); }
    const sha = `c${++this.k}`;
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
  published: string[] = [];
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
  async publishedPaths() { return this.published; }
  add(row: Omit<QueueRow, "attempts">) { this.rows.push({ ...row, attempts: 0, status: "queued" }); }
}
const P = "pkg-term";
const qop = (id: string, actor: string, o: unknown): Omit<QueueRow, "attempts"> => ({ id, packageId: P, kind: "courseop", actorId: actor, invokerId: null, payload: { files: [], op: o } });
const repoFiles = () => ({
  "alembic.json": manifest({ terms: [{ slug: "spring-2026", title: "Spring 2026" }, { slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" }),
  "current/spring-2026/syllabus.md": "old", "current/spring-2026/figs/a.png": "png", "current/fall-2026/syllabus.md": "new",
});

describe("[TS.16] in the committer", () => {
  it("non-leads can't start a term, switch an item, or move a term to Private: refused, nothing written", async () => {
    for (const actor of ["co", "stranger"]) {
      const repo = new Repo(repoFiles());
      const q = new Queue();
      q.add(qop("t1", actor, { op: "addTerm", title: "Spring 2027", makeCurrent: true }));
      q.add(qop("t2", actor, { op: "setTermItem", term: "fall-2026", id: "syllabus", on: true }));
      q.add(qop("t3", actor, { op: "moveTermToPrivate", term: "spring-2026" }));
      q.add(qop("t4", actor, { op: "addTermItem", term: "fall-2026", title: "Mine" }));
      q.add(qop("t5", actor, { op: "setCurrentTerm", slug: "spring-2026" }));
      await drainCourse(P, "w", q, repo);
      expect(q.rows.map((r) => r.status), actor).toEqual(["refused", "refused", "refused", "refused", "refused"]);
      expect(q.rows[0]!.result).toEqual({ reason: "only the owner or deputy changes This semester" });
      expect(repo.chains).toEqual([]);
    }
  });
  it("the owner moves an earlier term to Private in one commit (its files by blob), the public copy's paths read for the migration", async () => {
    const repo = new Repo(repoFiles());
    const q = new Queue();
    q.published = ["current/fall-2026/syllabus.md"];
    q.add(qop("p1", "owner", { op: "moveTermToPrivate", term: "spring-2026", was: "Spring 2026" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    expect(repo.chains).toEqual([5]); // alembic.json + 2 moved in + 2 gone
    expect(repo.file("current/spring-2026/syllabus.md")).toBeNull();
    expect(repo.file("private/instructor/semesters/spring-2026/syllabus.md")).toBe("old"); // a page stays a page (its text)
    expect(repo.file("private/files/semesters/spring-2026/figs/a.png")).toMatch(/^blob:/); // a picture stays a file (its blob)
    const m = JSON.parse(repo.file("alembic.json")!);
    expect(m.terms.map((t: { slug: string }) => t.slug)).toEqual(["fall-2026"]);
    expect(m.terms[0].items).toEqual([{ id: "syllabus", kind: "syllabus", on: true }]); // public now: on (§7); no title (it lives in the page)
    expect(m.privateTerms.map((r: { place: string; items: unknown[] }) => [r.place, r.items])).toEqual([["spring-2026", [{ id: "syllabus", kind: "syllabus", on: false }]]]);
  });
  it("the assistant can't propose a term operation in a hand-in", () => {
    const handIn = (o: unknown) => parseHandIn({ changesetId: "term-test-1", courseOps: [o] }, "owner");
    for (const o of [{ op: "addTerm", title: "X" }, { op: "setTermItem", term: "fall-2026", id: "syllabus", on: true }, { op: "moveTermToPrivate", term: "fall-2026" },
      { op: "setCurrentTerm", slug: "fall-2026" }, { op: "addTermItem", term: "fall-2026", title: "Y" }, { op: "removeTermItem", term: "fall-2026", id: "a" }]) {
      expect(handIn(o)).toEqual({ ok: false, reason: "courseOps[0]: This semester is changed by the owner or deputy on its page" });
    }
  });
});

/* -------------------------------------------------------------------------- *
 * Publish
 * -------------------------------------------------------------------------- */

const id = (k: number) => `0000000${k}-0000-4000-8000-${String(k).repeat(12)}`;
const pubManifest = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(manifestJson([{ slug: "gases" }])), addons: ["course-website"], status: { "study-guide/gases.md": "completed" }, ...extra });
const PDF = "%PDF-1.4\u0000binary";

describe("[TS.17] Publish: items on (current and earlier terms) and their files; never an item off; never a term moved to Private", () => {
  const terms = [
    { slug: "spring-2026", title: "Spring 2026", items: [it_("syllabus", true, "syllabus", "Syllabus"), it_("old-notes", false, "page", "Old notes")] },
    { slug: "fall-2026", title: "Fall 2026", items: [it_("syllabus", true, "syllabus", "Syllabus"), it_("schedule", false, "schedule", "Schedule"), it_("past-exams", true, "past-exams", "Past exams")] },
  ];
  // Items on have their pages completed (switching on marks them; closed-loop round 1, O-H1).
  const ON = { "study-guide/gases.md": "completed", "current/fall-2026/syllabus.md": "completed", "current/fall-2026/past-exams.md": "completed", "current/spring-2026/syllabus.md": "completed" };
  const files = (t = terms, extra: Record<string, string> = {}) => ({
    "alembic.json": pubManifest({ terms: t, currentTerm: "fall-2026", status: ON }), "study-guide/gases.md": "# Gases",
    "current/fall-2026/syllabus.md": "fall syllabus", "current/fall-2026/schedule.md": "DRAFT SCHEDULE", "current/fall-2026/past-exams.md": "past exams",
    "current/fall-2026/files/past-exams/mt1.pdf": PDF, "current/fall-2026/files/schedule/plan.pdf": PDF,
    "current/spring-2026/syllabus.md": "spring syllabus", "current/spring-2026/old-notes.md": "OLD NOTES",
    ...extra,
  });
  const input = (k = 1) => ({ runId: id(k), packageId: "pkg-1", by: "owner", role: "owner" as const });
  it("items on go out with their files, the earlier term too; items off never, nor their files", async () => {
    const pub = new FakePublic();
    const out = await runPublish(input(), working(files()), pub, new FakeStore());
    expect(out.status).toBe("committed");
    expect(pub.file("current/fall-2026/syllabus.md")).toBe("fall syllabus");
    expect(pub.file("current/fall-2026/past-exams.md")).toBe("past exams");
    expect(pub.file("current/fall-2026/files/past-exams/mt1.pdf")).toBeDefined();
    expect(pub.file("current/spring-2026/syllabus.md")).toBe("spring syllabus");
    expect(pub.file("current/fall-2026/schedule.md")).toBeUndefined();
    expect(pub.file("current/fall-2026/files/schedule/plan.pdf")).toBeUndefined();
    expect(pub.file("current/spring-2026/old-notes.md")).toBeUndefined();
    const m = JSON.parse(pub.file("alembic.json")!) as { terms: Array<{ slug: string; items: Array<{ id: string }> }> };
    expect(m.terms.map((t) => [t.slug, t.items.map((i) => i.id)])).toEqual([["spring-2026", ["syllabus"]], ["fall-2026", ["syllabus", "past-exams"]]]);
    expect(JSON.stringify(m)).not.toMatch(/Old notes|Schedule|DRAFT/);
  });
  it("an item switched off, and a term moved to Private (its files under private/), leave at the next Publish and never come back", async () => {
    const pub = new FakePublic();
    const st = new FakeStore();
    await runPublish(input(1), working(files()), pub, st);
    // Then: Past exams switched off; Spring 2026 moved to Private (its folder now under private/, not a term).
    const off = [{ ...terms[1]!, items: terms[1]!.items.map((i) => (i.id === "past-exams" ? { ...i, on: false } : i)) }];
    const moved: Record<string, string> = { ...files(off), "private/files/semesters/spring-2026/syllabus.md": "spring syllabus", "private/files/semesters/spring-2026/old-notes.md": "OLD NOTES" };
    delete moved["current/spring-2026/syllabus.md"];
    delete moved["current/spring-2026/old-notes.md"];
    const out = await runPublish(input(2), working(moved), pub, st);
    expect(out.status).toBe("committed");
    expect(pub.file("current/fall-2026/past-exams.md")).toBeUndefined();
    expect(pub.file("current/fall-2026/files/past-exams/mt1.pdf")).toBeUndefined();
    expect(pub.file("current/spring-2026/syllabus.md")).toBeUndefined();
    expect([...(pub.commits.at(-1)!.files.keys())].some((p) => p.startsWith("private/"))).toBe(false);
    expect(pub.file("alembic.json")).not.toContain("Spring 2026");
  });
  it("the Publish page's plan agrees: off items aren't candidates; an item switched off leaves", () => {
    const m = JSON.parse(files()["alembic.json"]);
    const blobs = new Map(Object.keys(files()).map((p) => [p, `wb-${p}`]));
    const plan = publishPlan({ manifest: m, working: blobs, published: new Map([["current/fall-2026/schedule.md", { unit: "course", sourceBlob: "x" }]]) });
    expect(plan.find((x) => x.path === "current/fall-2026/syllabus.md")).toMatchObject({ fate: "up", status: "completed" });
    expect(plan.find((x) => x.path === "current/fall-2026/schedule.md")).toMatchObject({ fate: "leaves", reason: "not-placed" });
    expect(plan.some((x) => x.path === "current/spring-2026/old-notes.md")).toBe(false);
    expect(plan.find((x) => x.path === "current/fall-2026/files/past-exams/mt1.pdf")).toMatchObject({ fate: "up" });
  });
  it("[TS.18] an older course's layout (no items) publishes as before: the current term's completed pages go out, an earlier term's never-published page stays out (no change on the website); no file is lost", async () => {
    const legacy = {
      "alembic.json": pubManifest({ terms: [{ slug: "spring-2026", title: "Spring 2026" }, { slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026",
        status: { "study-guide/gases.md": "completed", "current/fall-2026/syllabus.md": "completed", "current/spring-2026/syllabus.md": "completed" } }),
      "study-guide/gases.md": "# Gases", "current/fall-2026/syllabus.md": "fall ![f](fig.png)", "current/fall-2026/draft.md": "DRAFT", "current/fall-2026/fig.png": "png", "current/fall-2026/unshown.png": "png2",
      "current/spring-2026/syllabus.md": "spring",
    };
    const pub = new FakePublic();
    await runPublish(input(), working(legacy), pub, new FakeStore());
    expect(pub.file("current/fall-2026/syllabus.md")).toBe("fall ![f](fig.png)");
    expect(pub.file("current/fall-2026/fig.png")).toBe("png"); // a figure the published page shows keeps working
    expect(pub.file("current/fall-2026/unshown.png")).toBeUndefined(); // no page shows it (closed-loop round 2, M2)
    expect(pub.file("current/spring-2026/syllabus.md")).toBeUndefined();
    expect(pub.file("current/fall-2026/draft.md")).toBeUndefined();
    // Every term file is accounted for: an item's or loose (kept in the course either way).
    const items = termItemsOf({ slug: "fall-2026", title: "Fall 2026" }, Object.keys(legacy), JSON.parse(legacy["alembic.json"]).status);
    expect(items.map((i) => `${i.id}:${i.on}`)).toEqual(["draft:false", "syllabus:true"]);
  });
});

/* -------------------------------------------------------------------------- *
 * One title, one home: an item's title lives in its page's header (owner 2026-12-07)
 * -------------------------------------------------------------------------- */

const page = (title: string, body = "Text.\n") => `{{nyml\nkind: document\nformat: 1\ntitle: ${title}\nuid: doc_t\n}}\n\n# ${title}\n\n${body}`;

describe("[TS.19] item titles come from the page header; a stored title is only a fallback", () => {
  const STALE = { slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", title: "Stale syllabus", on: true }, { id: "lab-safety", kind: "page", title: "Stale lab", on: true }, { id: "office-hours", kind: "office-hours", on: false }, { id: "trip", kind: "page", title: "Field trip", on: false }] };
  const paths = ["current/fall-2026/syllabus.md", "current/fall-2026/lab-safety.md"];
  it("the header wins over a stale stored title; no header and no heading: the stored title; no page: the stored title, else the kind's name", () => {
    const texts = new Map([["current/fall-2026/syllabus.md", page("Syllabus — Chem 101")], ["current/fall-2026/lab-safety.md", "No header, no heading.\n"]]);
    const items = termItemsOf(STALE as never, paths, undefined, undefined, true, (p) => coursePageTitleOf(texts.get(p)));
    expect(items.map((i) => i.title)).toEqual(["Syllabus — Chem 101", "Stale lab", "Office hours", "Field trip"]);
    // A title edited in the editor (the header) is the title everywhere that reads it.
    texts.set("current/fall-2026/syllabus.md", page("Course syllabus"));
    expect(termItemsOf(STALE as never, paths, undefined, undefined, true, (p) => coursePageTitleOf(texts.get(p)))[0]!.title).toBe("Course syllabus");
  });
  it("new items are written without a title (it goes in the page's header); stored fallbacks are kept, never invented", () => {
    const r = applyCourseOp(manifest({ terms: [STALE], currentTerm: "fall-2026" }), new Set(paths), { op: "addTermItem", term: "fall-2026", title: "Project guidelines" }, uid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const items = r.manifest.terms![0]!.items!;
    expect(items.find((i) => i.id === "project-guidelines")).toEqual({ id: "project-guidelines", kind: "page", on: true });
    expect(items.find((i) => i.id === "trip")).toEqual({ id: "trip", kind: "page", title: "Field trip", on: false });
    expect((r.writes.find((w) => w.path === "current/fall-2026/project-guidelines.md") as { content: string }).content).toContain("title: Project guidelines\n");
    // A common item switched on: its page starts with its name in the header.
    const on = applyCourseOp(manifest({ terms: [STALE], currentTerm: "fall-2026" }), new Set(paths), { op: "setTermItem", term: "fall-2026", id: "office-hours", on: true }, uid);
    expect(on.ok && (on.writes.find((w) => w.path === "current/fall-2026/office-hours.md") as { content: string }).content).toContain("title: Office hours\n");
    expect(on.ok && on.manifest.terms![0]!.items!.find((i) => i.id === "office-hours")).toEqual({ id: "office-hours", kind: "office-hours", on: true });
  });
  it("rename edits the header (adds one to a page without), drops the stale stored title; a page that can't be read is refused; a page-less item keeps it as its fallback", () => {
    const text = manifest({ terms: [STALE], currentTerm: "fall-2026" });
    const lab = "current/fall-2026/lab-safety.md";
    const r = applyCourseOp(text, new Set(paths), { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "Safety first" }, uid, { pages: [{ path: lab, content: "Just text.\n" }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const after = (r.writes.find((w) => w.path === lab) as { content: string }).content;
    expect(coursePageTitleOf(after)).toBe("Safety first");
    expect(after).toContain("Just text.");
    expect(r.manifest.terms![0]!.items!.find((i) => i.id === "lab-safety")).toEqual({ id: "lab-safety", kind: "page", on: true });
    expect(r.summary).toBe("Renamed “Stale lab” to “Safety first” in “Fall 2026”");
    // The same rename again, at the new head: already called that (read from the header), nothing written.
    expect(applyCourseOp(r.writes[0]!.path === "alembic.json" ? (r.writes[0] as { content: string }).content : "", new Set(paths), { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "Safety first" }, uid, { pages: [{ path: lab, content: after }] }))
      .toEqual({ ok: false, reason: "that item is already called “Safety first”" });
    expect(applyCourseOp(text, new Set(paths), { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "X" }, uid).ok).toBe(false); // not read
    const trip = applyCourseOp(text, new Set(paths), { op: "renameTermItem", term: "fall-2026", id: "trip", title: "Museum trip" }, uid);
    expect(trip.ok && trip.manifest.terms![0]!.items!.find((i) => i.id === "trip")).toEqual({ id: "trip", kind: "page", title: "Museum trip", on: false });
  });
  it("remove and switch name the item by its header title; a stale stored title never matches", () => {
    const text = manifest({ terms: [STALE], currentTerm: "fall-2026" });
    const ctx = { pages: [{ path: "current/fall-2026/syllabus.md", content: page("Course syllabus") }] };
    expect(applyCourseOp(text, new Set(paths), { op: "removeTermItem", term: "fall-2026", id: "syllabus", was: "Stale syllabus" }, uid, ctx).ok).toBe(false);
    expect(applyCourseOp(text, new Set(paths), { op: "removeTermItem", term: "fall-2026", id: "syllabus", was: "Course syllabus" }, uid, ctx).ok).toBe(true);
    const off = applyCourseOp(text, new Set(paths), { op: "setTermItem", term: "fall-2026", id: "syllabus", on: false }, uid, ctx);
    expect(off.ok && off.summary).toMatch(/^Switched off “Course syllabus”/);
  });
  it("in the committer: a switch names the item by the page's header at the head", async () => {
    const repo = new Repo({ "alembic.json": manifest({ terms: [STALE], currentTerm: "fall-2026" }), "current/fall-2026/syllabus.md": page("Edited in the editor"), "current/fall-2026/lab-safety.md": "x" });
    const q = new Queue();
    q.add(qop("s1", "owner", { op: "setTermItem", term: "fall-2026", id: "syllabus", on: false }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    expect((q.rows[0]!.result as { summary: string }).summary).toMatch(/^Switched off “Edited in the editor”/);
  });
  it("Publish: the public manifest (the website's menu, archive and front page) carries the header title as published, never a stale stored one; an edit shows at the next Publish", async () => {
    const terms = [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", title: "Stale syllabus", on: true }, { id: "notes", kind: "page", title: "Stale notes", on: true }] }];
    const status = { "study-guide/gases.md": "completed", "current/fall-2026/syllabus.md": "completed", "current/fall-2026/notes.md": "completed" };
    const files = (syl: string) => ({ "alembic.json": pubManifest({ terms, currentTerm: "fall-2026", status }), "study-guide/gases.md": "# Gases", "current/fall-2026/syllabus.md": syl, "current/fall-2026/notes.md": "plain, no title" });
    const pub = new FakePublic();
    const st = new FakeStore();
    const input = (k: number) => ({ runId: id(k), packageId: "pkg-1", by: "owner", role: "owner" as const });
    expect((await runPublish(input(1), working(files(page("Syllabus, Fall"))), pub, st)).status).toBe("committed");
    const m1 = JSON.parse(pub.file("alembic.json")!) as { terms: Array<{ items: Array<{ id: string; title: string }> }> };
    expect(m1.terms[0]!.items).toEqual([{ id: "syllabus", kind: "syllabus", title: "Syllabus, Fall", on: true }, { id: "notes", kind: "page", title: "Stale notes", on: true }]);
    expect(pub.file("alembic.json")).not.toContain("Stale syllabus");
    await runPublish(input(2), working(files(page("Syllabus (revised)"))), pub, st);
    expect(JSON.parse(pub.file("alembic.json")!).terms[0].items[0].title).toBe("Syllabus (revised)");
  });
});

/* -------------------------------------------------------------------------- *
 * A term in Private stays editable pages; Move back out of Private (owner 2026-12-07)
 * -------------------------------------------------------------------------- */

describe("[TS.20] a term moved to Private, and back out", () => {
  const SPRING = { slug: "spring-2026", title: "Spring 2026", items: [{ id: "past-exams", kind: "past-exams", on: true }, { id: "syllabus", kind: "syllabus", on: true }, { id: "notes", kind: "page", on: false }] };
  const FALL2 = { slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }] };
  const SYL = `${page("Spring syllabus")}See [exam](files/past-exams/mt1.pdf), [notes](notes.md#top) and [gases](../../study-guide/gases.md).\n`;
  const start = () => ({
    "alembic.json": manifest({ terms: [SPRING, FALL2], currentTerm: "fall-2026" }),
    "current/spring-2026/syllabus.md": SYL, "current/spring-2026/notes.md": page("Notes"), "current/spring-2026/past-exams.md": page("Past exams"),
    "current/spring-2026/past-exams/q1.md": page("Quiz 1"), "current/spring-2026/files/past-exams/mt1.pdf": "PDF", "current/spring-2026/fig.png": "PNG",
    "current/fall-2026/syllabus.md": page("Fall syllabus"),
  });
  it("move out and back: every file returns as it was (pages' links too), items in their order, switched off, at the term's place; the record goes", async () => {
    const repo = new Repo(start());
    const q = new Queue();
    q.add(qop("m1", "owner", { op: "moveTermToPrivate", term: "spring-2026", was: "Spring 2026" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    const now = () => [...repo.commits.get(repo.headSha)!.keys()].sort();
    expect(now().filter((p) => p.includes("spring-2026"))).toEqual([
      "private/files/semesters/spring-2026/fig.png",
      "private/files/semesters/spring-2026/files/past-exams/mt1.pdf",
      "private/instructor/semesters/spring-2026/notes.md",
      "private/instructor/semesters/spring-2026/past-exams.md",
      "private/instructor/semesters/spring-2026/past-exams/q1.md",
      "private/instructor/semesters/spring-2026/syllabus.md",
    ]);
    // Still a page people open and edit: an edit in Private, then back out.
    repo.commits.get(repo.headSha)!.set("private/instructor/semesters/spring-2026/notes.md", page("Notes (edited in Private)"));
    q.add(qop("b1", "owner", { op: "moveTermOutOfPrivate", place: "spring-2026" }));
    q.add(qop("b2", "owner", { op: "moveTermOutOfPrivate", place: "spring-2026" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows.slice(1).map((r) => r.status)).toEqual(["done", "refused"]);
    expect(q.rows[2]!.result).toEqual({ reason: "that term is no longer in Private" }); // the same request twice: nothing the second time
    expect(now().filter((p) => p.startsWith("private/"))).toEqual([]);
    expect(repo.file("current/spring-2026/syllabus.md")).toBe(SYL); // links back exactly as they were
    expect(repo.file("current/spring-2026/notes.md")).toBe(page("Notes (edited in Private)"));
    expect(repo.file("current/spring-2026/files/past-exams/mt1.pdf")).toMatch(/^blob:/);
    const m = JSON.parse(repo.file("alembic.json")!);
    expect(m.privateTerms).toBeUndefined();
    expect(m.terms.map((t: { slug: string }) => t.slug)).toEqual(["spring-2026", "fall-2026"]);
    expect(m.currentTerm).toBe("fall-2026");
    expect(m.terms[0]).toEqual({ slug: "spring-2026", title: "Spring 2026", items: [{ id: "past-exams", kind: "past-exams", on: false }, { id: "syllabus", kind: "syllabus", on: false }, { id: "notes", kind: "page", on: false }] });
  });
  it("refused when its place is taken (a term with its slug, or files there), when nothing is left in Private, and for non-leads; the hand-in can't propose it", async () => {
    const base = start();
    const repo = new Repo(base);
    const q = new Queue();
    q.add(qop("m1", "owner", { op: "moveTermToPrivate", term: "spring-2026" }));
    q.add(qop("a1", "owner", { op: "addTerm", title: "Spring 2026" })); // a new term with its name: its folder is made free (round 1, O-L1)
    await drainCourse(P, "w", q, repo);
    expect(q.rows.map((r) => r.status)).toEqual(["done", "done"]);
    expect(JSON.parse(repo.file("alembic.json")!).terms.map((t: { slug: string }) => t.slug)).toEqual(["fall-2026", "spring-2026-2"]);
    for (const actor of ["co", "stranger"]) q.add(qop(`x-${actor}`, actor, { op: "moveTermOutOfPrivate", place: "spring-2026" }));
    const chains = repo.chains.length;
    await drainCourse(P, "w", q, repo);
    expect(q.rows.slice(2).map((r) => r.status)).toEqual(["refused", "refused"]);
    expect(q.rows[2]!.result).toEqual({ reason: "only the owner or deputy changes This semester" });
    expect(repo.chains.length).toBe(chains);
    // A term using its slug (made on GitHub): refused.
    const m = JSON.parse(repo.file("alembic.json")!);
    const clash = { ...m, terms: [...m.terms, { slug: "spring-2026", title: "Spring 2026 (GitHub)", items: [] }] };
    expect((applyCourseOp(JSON.stringify(clash), new Set([...repo.commits.get(repo.headSha)!.keys()]), { op: "moveTermOutOfPrivate", place: "spring-2026" }, uid) as { reason: string }).reason).toMatch(/^the term “Spring 2026 \(GitHub\)” uses its place in This semester now/);
    // Files in its place (put there on GitHub), with no term: refused too.
    const noTerm = { ...m, terms: m.terms.filter((t: { slug: string }) => t.slug !== "spring-2026") };
    const at = new Set([...repo.commits.get(repo.headSha)!.keys()]);
    expect((applyCourseOp(JSON.stringify(noTerm), new Set([...at, "current/spring-2026/stray.md"]), { op: "moveTermOutOfPrivate", place: "spring-2026" }, uid) as { reason: string }).reason).toMatch(/^files are in its place in This semester now/);
    // Its folders emptied in Private: nothing to bring back.
    const empty = new Set([...at].filter((p) => !p.startsWith("private/") && !p.startsWith("current/spring-2026/")));
    expect(applyCourseOp(JSON.stringify(noTerm), empty, { op: "moveTermOutOfPrivate", place: "spring-2026" }, uid)).toEqual({ ok: false, reason: "its pages and files are no longer in Private (private/instructor/semesters/spring-2026), so there is nothing to bring back" });
    expect(parseHandIn({ changesetId: "term-test-2", courseOps: [{ op: "moveTermOutOfPrivate", place: "spring-2026" }] }, "owner")).toEqual({ ok: false, reason: "courseOps[0]: This semester is changed by the owner or deputy on its page" });
    for (const bad of [{ op: "moveTermOutOfPrivate", place: "../x" }, { op: "moveTermOutOfPrivate" }, { op: "moveTermOutOfPrivate", place: "A" }]) expect(parseCourseOp(bad)).toBeNull();
  });
  it("Publish never publishes a term in Private: not its pages, files, name or record, before or after a Publish", async () => {
    const terms = [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }] }];
    const privateTerms = [{ place: "spring-2026", slug: "spring-2026", title: "Secret Spring", at: 0, pages: "private/instructor/semesters/spring-2026/", files: "private/files/semesters/spring-2026/", items: [{ id: "syllabus", kind: "syllabus", on: true }] }];
    const files = {
      "alembic.json": pubManifest({ terms, privateTerms, currentTerm: "fall-2026", status: { "study-guide/gases.md": "completed", "current/fall-2026/syllabus.md": "completed" } }), "study-guide/gases.md": "# Gases",
      "current/fall-2026/syllabus.md": page("Fall syllabus"),
      "private/instructor/semesters/spring-2026/syllabus.md": page("SECRET SYLLABUS"), "private/files/semesters/spring-2026/files/past-exams/mt1.pdf": PDF,
    };
    const pub = new FakePublic();
    const out = await runPublish({ runId: id(7), packageId: "pkg-1", by: "owner", role: "owner" }, working(files), pub, new FakeStore());
    expect(out.status).toBe("committed");
    const all = [...pub.commits.flatMap((c) => [...c.files.keys()])];
    expect(all.some((p) => p.startsWith("private/") || p.includes("spring-2026"))).toBe(false);
    expect(pub.file("alembic.json")).not.toMatch(/Secret Spring|privateTerms|spring-2026|SECRET/);
    expect(pub.file("current/fall-2026/syllabus.md")).toBeDefined();
  });
});

/* -------------------------------------------------------------------------- *
 * Closed-loop round 1 on course map v3 (2026-12-07)
 * -------------------------------------------------------------------------- */

const syncMove = (id: string, actor: string, from: string, to: string, sha: string): Omit<QueueRow, "attempts"> =>
  ({ id, packageId: P, kind: "sync", actorId: actor, invokerId: null, payload: { files: [{ path: to, baseVersion: null, text: null, movedFrom: from, baseBlob: sha }] } });
const shaOf = (p: string) => `blob-${p.length}`.padEnd(40, "0");

describe("[R1.P-M2] a term item's page moved into Private switches its item off in the same commit; back out it stays off", () => {
  const files = () => ({
    "alembic.json": manifest({ terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }, { id: "notes", kind: "page", on: true }] }], currentTerm: "fall-2026",
      status: { "current/fall-2026/syllabus.md": "completed", "current/fall-2026/notes.md": "completed" } }),
    "current/fall-2026/syllabus.md": page("Syllabus"), "current/fall-2026/notes.md": page("Notes"), "current/fall-2026/files/notes/key.pdf": "PDF",
  });
  it("into Private: the item is off (its files leave at the next Publish), its status gone; moved back where it was: still off, a draft", async () => {
    const repo = new Repo(files());
    const q = new Queue();
    q.add(syncMove("mv1", "owner", "current/fall-2026/notes.md", "private/instructor/notes.md", shaOf("current/fall-2026/notes.md")));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    let m = JSON.parse(repo.file("alembic.json")!);
    expect(m.terms[0].items).toEqual([{ id: "syllabus", kind: "syllabus", on: true }, { id: "notes", kind: "page", on: false }]);
    expect(m.status).toEqual({ "current/fall-2026/syllabus.md": "completed" });
    // Its uploaded file is no longer a candidate (the item is off): it leaves the public copy at the next Publish.
    const plan = publishPlan({ manifest: m, working: new Map([...repo.commits.get(repo.headSha)!.keys()].map((p) => [p, `b-${p}`])), published: new Map([["current/fall-2026/files/notes/key.pdf", { unit: "course", sourceBlob: "b-current/fall-2026/files/notes/key.pdf" }]]) });
    expect(plan.find((x) => x.path === "current/fall-2026/files/notes/key.pdf")).toMatchObject({ fate: "leaves" });
    // Back "where it was": the item stays off and the page is a draft (nothing becomes public without the owner switching it on).
    q.add(syncMove("mv2", "owner", "private/instructor/notes.md", "current/fall-2026/notes.md", shaOf("private/instructor/notes.md")));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[1]!.status).toBe("done");
    m = JSON.parse(repo.file("alembic.json")!);
    expect(m.terms[0].items.find((i: { id: string }) => i.id === "notes").on).toBe(false);
    expect(m.status["current/fall-2026/notes.md"]).toBeUndefined();
  });
});

describe("[R1.O-H1] switching an item on marks its pages completed; a draft inside an on item never goes out as it is now", () => {
  it("setTermItem on / addTermItem write completed statuses for the item's own page (round 2, M1: never the drafts in its folder)", () => {
    const text = manifest({ terms: [FALL], currentTerm: "fall-2026" });
    const r = applyCourseOp(text, new Set([...FILES, "current/fall-2026/lab-safety/extra.md"]), { op: "setTermItem", term: "fall-2026", id: "lab-safety", on: true }, uid);
    expect(r.ok && r.manifest.status).toEqual({ "current/fall-2026/lab-safety.md": "completed" });
    const a = applyCourseOp(text, new Set(FILES), { op: "addTermItem", term: "fall-2026", title: "Field trip" }, uid);
    expect(a.ok && a.manifest.status).toEqual({ "current/fall-2026/field-trip.md": "completed" });
  });
  it("Publish of an older term: exam2-key.md (a draft never published, in Past exams which is on) stays out; a published page set back to draft keeps its last published version", async () => {
    const terms = [{ slug: "fall-2026", title: "Fall 2026" }];
    const status = (st: Record<string, string>) => pubManifest({ terms, currentTerm: "fall-2026", status: { "study-guide/gases.md": "completed", ...st } });
    const files = (st: Record<string, string>, syl: string) => ({
      "alembic.json": status(st), "study-guide/gases.md": "# Gases",
      "current/fall-2026/past-exams/midterm.md": "MIDTERM", "current/fall-2026/past-exams/exam2-key.md": "ANSWER KEY DRAFT", "current/fall-2026/syllabus.md": syl,
    });
    const pub = new FakePublic();
    const st = new FakeStore();
    const input = (k: number) => ({ runId: id(k), packageId: "pkg-1", by: "owner", role: "owner" as const });
    const both = { "current/fall-2026/past-exams/midterm.md": "completed", "current/fall-2026/syllabus.md": "completed" };
    expect((await runPublish(input(1), working(files(both, "SYLLABUS v1")), pub, st)).status).toBe("committed");
    expect(pub.file("current/fall-2026/past-exams/midterm.md")).toBe("MIDTERM");
    expect(pub.file("current/fall-2026/past-exams/exam2-key.md")).toBeUndefined();
    expect(pub.file("current/fall-2026/syllabus.md")).toBe("SYLLABUS v1");
    // The syllabus set back to draft and edited: the website keeps v1 until it is marked completed.
    const out = await runPublish(input(2), working(files({ "current/fall-2026/past-exams/midterm.md": "completed" }, "SYLLABUS v2 DRAFT")), pub, st);
    expect(out.status).toBe("committed");
    expect(pub.file("current/fall-2026/syllabus.md")).toBe("SYLLABUS v1");
    expect(pub.file("current/fall-2026/past-exams/exam2-key.md")).toBeUndefined();
    expect([...pub.commits.flatMap((c) => [...c.files.values()])].some((t) => t.includes("ANSWER KEY") || t.includes("v2 DRAFT"))).toBe(false);
  });
});

describe("[R1.P-M1] Publish never publishes an upcoming term (after the current one), even with items on and completed", () => {
  it("its pages and its name stay out of the public copy", async () => {
    const terms = [
      { slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }] },
      { slug: "spring-2027", title: "Spring 2027 PLANNING", items: [{ id: "syllabus", kind: "syllabus", on: true }] },
    ];
    const files = {
      "alembic.json": pubManifest({ terms, currentTerm: "fall-2026", status: { "study-guide/gases.md": "completed", "current/fall-2026/syllabus.md": "completed", "current/spring-2027/syllabus.md": "completed" } }),
      "study-guide/gases.md": "# Gases", "current/fall-2026/syllabus.md": page("Fall"), "current/spring-2027/syllabus.md": page("NEXT TERM PLAN"), "current/spring-2027/files/syllabus/x.pdf": PDF,
    };
    const pub = new FakePublic();
    expect((await runPublish({ runId: id(5), packageId: "pkg-1", by: "owner", role: "owner" }, working(files), pub, new FakeStore())).status).toBe("committed");
    const all = pub.commits.flatMap((c) => [...c.files.keys()]);
    expect(all.some((p) => p.includes("spring-2027"))).toBe(false);
    expect(pub.file("alembic.json")).not.toMatch(/spring-2027|PLANNING/);
  });
});

describe("[R1.P-L3] the assistant's hand-in can't mark a term page", () => {
  it("setStatus on a path in This semester is refused (completed or draft); elsewhere it is still proposed", () => {
    for (const status of ["completed", "draft"]) {
      expect(parseHandIn({ changesetId: "round1-p-l3", courseOps: [{ op: "setStatus", paths: ["study-guide/gases.md", "current/fall-2026/past-exams/exam2-key.md"], status }] }, "owner"))
        .toEqual({ ok: false, reason: "courseOps[0]: This semester's pages are marked by the owner or deputy on its page" });
    }
    expect(parseHandIn({ changesetId: "round1-p-l3b", courseOps: [{ op: "setStatus", paths: ["study-guide/gases.md"], status: "completed" }] }, "owner").ok).toBe(true);
  });
});

describe("[R1.P-L2] a term record edited to name other private folders never comes back", () => {
  it("refused, nothing written: a record whose pages folder is every private page", () => {
    const rec = { place: "spring-2026", slug: "spring-2026", title: "Spring", at: 0, pages: "private/instructor/", files: "private/files/semesters/spring-2026/", items: [] };
    const paths = new Set(["alembic.json", "private/instructor/answer-key.md", "private/instructor/exam.md"]);
    const r = applyCourseOp(manifest({ terms: [FALL], currentTerm: "fall-2026", privateTerms: [rec] }), paths, { op: "moveTermOutOfPrivate", place: "spring-2026" }, uid,
      { termBlobs: [...paths].filter((p) => p !== "alembic.json").map((p) => ({ path: p, blobSha: "b" })), pages: [{ path: "private/instructor/answer-key.md", content: "KEY" }, { path: "private/instructor/exam.md", content: "EXAM" }] });
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toMatch(/^its record names other places in Private/);
  });
});

describe("[R1] forget a term in Private whose folders are gone (owner or deputy)", () => {
  const rec = { place: "spring-2026", slug: "spring-2026", title: "Spring 2026", at: 0, pages: "private/instructor/semesters/spring-2026/", files: "private/files/semesters/spring-2026/", items: [] };
  it("forgotten only when nothing is left; never by the hand-in", () => {
    const text = manifest({ terms: [FALL], currentTerm: "fall-2026", privateTerms: [rec] });
    expect((applyCourseOp(text, new Set([...FILES, "private/instructor/semesters/spring-2026/a.md"]), { op: "forgetPrivateTerm", place: "spring-2026" }, uid) as { reason: string }).reason).toMatch(/still in Private/);
    const r = applyCourseOp(text, new Set(FILES), { op: "forgetPrivateTerm", place: "spring-2026" }, uid);
    expect(r.ok && r.manifest.privateTerms).toBeUndefined();
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
    expect(parseHandIn({ changesetId: "round1-forget", courseOps: [{ op: "forgetPrivateTerm", place: "spring-2026" }] }, "owner").ok).toBe(false);
  });
});

describe("[R1.O-M2] a term started from another: copies' links work from the new folder", () => {
  it("links to copied pages point at the copies; links to files not copied point back at the earlier term's files", () => {
    const text = manifest({ terms: [FALL], currentTerm: "fall-2026" });
    const syl = `${page("Syllabus")}See [schedule](lab-safety.md#week1), [exam](files/past-exams/mt1.pdf), ![fig](figs/a.png) and [gases](../../study-guide/gases.md).\n`;
    const r = applyCourseOp(text, new Set(FILES), { op: "addTerm", title: "Spring 2027", copyFrom: "fall-2026" }, uid,
      { termFiles: [{ path: "current/fall-2026/syllabus.md", content: syl }, { path: "current/fall-2026/lab-safety.md", content: page("Lab") }] });
    expect(r.ok).toBe(true);
    const copy = (r.ok ? r.writes.find((w) => w.path === "current/spring-2027/syllabus.md") : undefined) as { content: string };
    expect(copy.content).toContain("[schedule](lab-safety.md#week1)");
    expect(copy.content).toContain("[exam](../fall-2026/files/past-exams/mt1.pdf)");
    expect(copy.content).toContain("![fig](../fall-2026/figs/a.png)");
    expect(copy.content).toContain("[gases](../../study-guide/gases.md)");
  });
  it("the committer reads only the copied item pages (no cut before the filter): a big term's later items are copied too", async () => {
    const many: Record<string, string> = {};
    for (let k = 0; k < 400; k++) many[`current/fall-2026/aa-file-${String(k).padStart(3, "0")}.png`] = "png";
    const repo = new Repo({ "alembic.json": manifest({ terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "zz-last", kind: "page", on: true }] }], currentTerm: "fall-2026" }), ...many, "current/fall-2026/zz-last.md": page("Last") });
    const q = new Queue();
    q.add(qop("c1", "owner", { op: "addTerm", title: "Spring 2027", copyFrom: "fall-2026" }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    expect(repo.file("current/spring-2027/zz-last.md")).toContain("title: Last");
  });
});

describe("[R1.O-M3] a whole term's move rewrites other pages' links in the same commit", () => {
  const SP = { slug: "spring-2026", title: "Spring 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }] };
  const files = () => ({
    "alembic.json": manifest({ terms: [SP, FALL], currentTerm: "fall-2026" }),
    "current/spring-2026/syllabus.md": page("Old syllabus"), "current/fall-2026/syllabus.md": `${page("Fall")}[last year](../spring-2026/syllabus.md)\n`,
    "private/instructor/plan.md": `${page("Plan")}[old](../../current/spring-2026/syllabus.md)\n`,
  });
  it("into Private: a private page's link follows; a public page's link is never rewritten (named instead); back out: every page's links follow", async () => {
    const repo = new Repo(files());
    const q = new Queue();
    q.add(qop("m1", "owner", { op: "moveTermToPrivate", term: "spring-2026", followers: ["private/instructor/plan.md", "current/fall-2026/syllabus.md"] }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[0]!.status).toBe("done");
    expect(repo.file("private/instructor/plan.md")).toContain("[old](semesters/spring-2026/syllabus.md)");
    expect(repo.file("current/fall-2026/syllabus.md")).toContain("[last year](../spring-2026/syllabus.md)"); // public: never pointed into Private
    expect((q.rows[0]!.result as { summary: string }).summary).toMatch(/links in 1 other page follow it/);
    q.add(qop("m2", "owner", { op: "moveTermOutOfPrivate", place: "spring-2026", followers: ["private/instructor/plan.md"] }));
    await drainCourse(P, "w", q, repo);
    expect(q.rows[1]!.status).toBe("done");
    expect(repo.file("private/instructor/plan.md")).toContain("[old](../../current/spring-2026/syllabus.md)");
    expect(repo.file("current/fall-2026/syllabus.md")).toContain("[last year](../spring-2026/syllabus.md)");
  });
  it("followers are pages only, bounded", () => {
    expect(parseCourseOp({ op: "moveTermToPrivate", term: "spring-2026", followers: ["a.png"] })).toBeNull();
    expect(parseCourseOp({ op: "moveTermToPrivate", term: "spring-2026", followers: ["../x.md"] })).toBeNull();
    expect(parseCourseOp({ op: "moveTermToPrivate", term: "spring-2026", followers: Array.from({ length: 501 }, (_, k) => `p${k}.md`) })).toBeNull();
  });
});

describe("[R1.O-L2] size bounds: never silently dropped, never 'not a valid course'", () => {
  it("an older term with more than 60 pages: the first 60 are its items, the line says the rest stay unlisted; they never publish", () => {
    const paths = new Set(["alembic.json", ...Array.from({ length: 65 }, (_, k) => `current/fall-2026/p${String(k).padStart(2, "0")}.md`)]);
    const text = manifest({ terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" });
    const r = applyCourseOp(text, paths, { op: "renameTerm", term: "fall-2026", title: "Fall 2026 (MWF)" }, uid);
    expect(r.ok).toBe(true);
    expect(r.ok && r.manifest.terms![0]!.items!.length).toBe(60);
    expect(r.ok && r.summary).toMatch(/has 5 more pages or folders than a term lists \(60\); they stay in the course, not listed and not published: p60, p61, p62, p63, p64/);
  });
  it("201 pages in pages/: moving one is not refused as an invalid course; the list keeps 200 and says so", () => {
    const pages = Array.from({ length: 201 }, (_, k) => `pages/p${String(k).padStart(3, "0")}.md`);
    const text = manifest({ pages: pages.slice(0, 200) });
    const r = applyCourseOp(text, new Set(["alembic.json", ...pages]), { op: "moveCoursePage", path: "pages/p001.md", before: "pages/p000.md" }, uid, { pages: [] });
    expect(r.ok).toBe(true);
    expect(r.ok && r.manifest.pages!.length).toBe(200);
    expect(r.ok && r.summary).toMatch(/201 pages of its own, more than the 200 its list keeps in order/);
  });
});

describe("[R1.O-L3] a rename also renames the page's first heading when it says the old title", () => {
  it("term item and course page; a heading that says something else is left alone", () => {
    const lab = "current/fall-2026/lab-safety.md";
    const text = `{{nyml\nkind: document\nformat: 1\ntitle: Lab safety\nuid: doc_a\n}}\n\n# Lab safety {{attrs[#blk-abc]}}\n\nBody.\n`;
    const r = applyCourseOp(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "Safety first" }, uid, { pages: [{ path: lab, content: text }] });
    const after = (r.ok ? r.writes.find((w) => w.path === lab) : undefined) as { content: string };
    expect(after.content).toContain("title: Safety first\n");
    expect(after.content).toContain("\n# Safety first {{attrs[#blk-abc]}}\n\nBody.\n");
    const other = text.replace("# Lab safety", "# Welcome");
    const r2 = applyCourseOp(manifest({ terms: [FALL], currentTerm: "fall-2026" }), new Set(FILES), { op: "renameTermItem", term: "fall-2026", id: "lab-safety", title: "Safety first" }, uid, { pages: [{ path: lab, content: other }] });
    expect(((r2.ok ? r2.writes.find((w) => w.path === lab) : undefined) as { content: string }).content).toContain("\n# Welcome {{attrs[#blk-abc]}}\n");
  });
});

describe("[R1.O-L1] a new term's folder is made free, never refused for its slug", () => {
  it("a title whose slug a term or a term in Private uses gets -2; accents fold; a CJK title gets a slug", () => {
    const rec = { place: "spring-2027", slug: "spring-2027", title: "Spring 2027", at: 0, pages: "private/instructor/semesters/spring-2027/", files: "private/files/semesters/spring-2027/", items: [] };
    const text = manifest({ terms: [FALL], currentTerm: "fall-2026", privateTerms: [rec] });
    const slug = (t: string, m = text) => { const r = applyCourseOp(m, new Set(FILES), { op: "addTerm", title: t }, uid); return r.ok ? r.manifest.terms!.at(-1)!.slug : (r as { reason: string }).reason; };
    expect(slug("Spring  2027!")).toBe("spring-2027-2");
    expect(slug("Été 2027")).toBe("ete-2027");
    expect(slug("秋学期")).toBe("term");
    expect(slug(`${"x".repeat(59)} y`)).toBe("x".repeat(59));
    expect(slug("Fall 2026")).toMatch(/already a term called/);
  });
});
