/**
 * This semester as a catalogue (course-map-v3 §5, step 4): the term operations (one saved change each, decided at the
 * head), the committer's role check, the assistant's hand-in, and Publish. Claims TS.10–TS.19. Adversarial: non-leads
 * can't start or move a term or switch an item; an item off is never published, nor a term moved to Private or its
 * files; earlier terms publish; an older term's layout migrates with no file lost; the same request twice changes
 * nothing; order operations decided by neighbour, never by position.
 */
import { describe, expect, it } from "vitest";
import { applyCourseOp, parseCourseOp, type CourseOp } from "./course-ops";
import { termItemsOf, type Role } from "@alembic/package-contract";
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
  it("[TS.14] move to Private: every file moves under private/ as it is, statuses drop, the term leaves the list; a taken place gets -2", () => {
    const blobs = FILES.filter((p) => p.startsWith("current/")).map((p, k) => ({ path: p, blobSha: String(k).repeat(40) }));
    const text = manifest({ terms: [FALL, { slug: "spring-2027", title: "Spring 2027", items: [] }], currentTerm: "spring-2027", status: { "current/fall-2026/syllabus.md": "completed" } });
    const r = applyCourseOp(text, new Set([...FILES, "private/files/semesters/fall-2026/x.pdf"]), { op: "moveTermToPrivate", term: "fall-2026", was: "Fall 2026" }, uid, { termBlobs: blobs });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const adds = r.writes.filter((w) => "blobSha" in w).map((w) => w.path);
    const dels = r.writes.filter((w) => "content" in w && w.content === null).map((w) => w.path);
    expect(adds.every((p) => p.startsWith("private/files/semesters/fall-2026-2/"))).toBe(true);
    expect(adds.length).toBe(blobs.length);
    expect(dels.sort()).toEqual(blobs.map((b) => b.path).sort());
    expect(r.manifest.terms!.map((t) => t.slug)).toEqual(["spring-2027"]);
    expect(r.manifest.status).toBeUndefined();
    // The course changed meanwhile (a file the reading didn't see): refused, nothing written.
    expect(applyCourseOp(text, new Set([...FILES, "current/fall-2026/new.md"]), { op: "moveTermToPrivate", term: "fall-2026" }, uid, { termBlobs: blobs }).ok).toBe(false);
    // Named by the title the person saw: a renamed term is not moved.
    expect(applyCourseOp(text, new Set(FILES), { op: "moveTermToPrivate", term: "fall-2026", was: "Other" }, uid, { termBlobs: blobs }).ok).toBe(false);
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
    expect(repo.file("private/files/semesters/spring-2026/syllabus.md")).toMatch(/^blob:/);
    expect(repo.file("private/files/semesters/spring-2026/figs/a.png")).toMatch(/^blob:/);
    const m = JSON.parse(repo.file("alembic.json")!);
    expect(m.terms.map((t: { slug: string }) => t.slug)).toEqual(["fall-2026"]);
    expect(m.terms[0].items).toEqual([{ id: "syllabus", kind: "syllabus", title: "Syllabus", on: true }]); // public now: on (§7)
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
  const files = (t = terms, extra: Record<string, string> = {}) => ({
    "alembic.json": pubManifest({ terms: t, currentTerm: "fall-2026" }), "study-guide/gases.md": "# Gases",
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
      "study-guide/gases.md": "# Gases", "current/fall-2026/syllabus.md": "fall", "current/fall-2026/draft.md": "DRAFT", "current/fall-2026/fig.png": "png",
      "current/spring-2026/syllabus.md": "spring",
    };
    const pub = new FakePublic();
    await runPublish(input(), working(legacy), pub, new FakeStore());
    expect(pub.file("current/fall-2026/syllabus.md")).toBe("fall");
    expect(pub.file("current/fall-2026/fig.png")).toBe("png");
    expect(pub.file("current/spring-2026/syllabus.md")).toBeUndefined();
    expect(pub.file("current/fall-2026/draft.md")).toBeUndefined();
    // Every term file is accounted for: an item's or loose (kept in the course either way).
    const items = termItemsOf({ slug: "fall-2026", title: "Fall 2026" }, Object.keys(legacy), JSON.parse(legacy["alembic.json"]).status);
    expect(items.map((i) => `${i.id}:${i.on}`)).toEqual(["draft:false", "syllabus:true"]);
  });
});
