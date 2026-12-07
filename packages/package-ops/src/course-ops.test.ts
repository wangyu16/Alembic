import { describe, expect, it } from "vitest";
import { applyCourseOp, parseCourseOp, type CourseOp } from "./course-ops";

const manifest = (chapters: Array<{ slug: string; title: string }>) =>
  `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", chapters }, null, 2)}\n`;
const parts = (slug: string) => [`concepts/${slug}.md`, `study-guide/${slug}.md`, `slides/${slug}.slides.md`, `assessment-support/${slug}.md`, `practice/${slug}.md`];
let n = 0;
const uid = () => `doc-test${String(++n).padStart(8, "0")}`;

/** Apply ops one after another at the head, as the committer does. */
function run(text: string, paths: Set<string>, ops: CourseOp[]) {
  const results = [];
  for (const op of ops) {
    const r = applyCourseOp(text, paths, op, uid);
    results.push(r);
    if (!r.ok) continue;
    for (const w of r.writes) (("content" in w && w.content === null) ? paths.delete(w.path) : paths.add(w.path));
    text = (r.writes.find((w) => w.path === "alembic.json")! as { content: string }).content;
  }
  return { text, paths, results, chapters: JSON.parse(text).units as Array<{ slug: string; title: string; mode: string }> };
}

describe("course operations applied at the head (K1.15)", () => {
  it("[K1.15] two operations made from the same version both land, in order (no lost change, no browser re-apply)", () => {
    const start = manifest([{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }]);
    const paths = new Set([...parts("gases"), ...parts("atoms")]);
    const out = run(start, paths, [
      { op: "renameChapter", slug: "gases", title: "The Gas Laws" },
      { op: "renameChapter", slug: "atoms", title: "Atomic Structure" },
      { op: "moveChapter", slug: "atoms", toIndex: 0 },
    ]);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(out.chapters).toEqual([{ slug: "atoms", title: "Atomic Structure" }, { slug: "gases", title: "The Gas Laws" }]);
  });
  it("[K1.15] an operation that no longer applies is refused with a reason, and nothing is written", () => {
    const out = run(manifest([{ slug: "gases", title: "Gases" }]), new Set(parts("gases")), [
      { op: "removeChapter", slug: "gases" },
      { op: "renameChapter", slug: "gases", title: "Too late" },
    ]);
    expect(out.results[1]).toEqual({ ok: false, reason: "that chapter is no longer in the course" });
    expect(out.chapters).toEqual([]);
  });
  it("[K1.16] removing a chapter removes it and its part files in one change", () => {
    const r = applyCourseOp(manifest([{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }]), new Set([...parts("gases"), ...parts("atoms"), "assets/gases/x.png"]), { op: "removeChapter", slug: "gases" }, uid);
    expect(r.ok && r.writes.filter((w) => ("content" in w && w.content === null)).map((w) => w.path).sort()).toEqual(parts("gases").sort());
    expect(r.ok && r.summary).toBe("Removed chapter 1, “Gases”, and its 5 pages");
  });
  it("[K1.15] adding chapters starts the parts the profile requires (concept map, study guide, assessment guide), or all five; never a chapter without them", () => {
    const r = applyCourseOp(manifest([]), new Set(), { op: "addChapters", titles: ["Gases", "Atoms"], startParts: false }, uid);
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json", "concepts/gases.md", "study-guide/gases.md", "assessment-support/gases.md", "concepts/atoms.md", "study-guide/atoms.md", "assessment-support/atoms.md"]);
    const all = applyCourseOp(manifest([]), new Set(), { op: "addChapters", titles: ["Gases"], startParts: true }, uid);
    expect(all.ok && all.writes.length).toBe(6);
  });
  it("[audit round 6 C] an original's chapter is added at its own place; run again (a second click, a late op), it adds nothing", () => {
    const op = parseCourseOp({ op: "addChapters", titles: ["Chemical Kinetics"], startParts: false, slugs: ["kinetics"] })!;
    expect(op).toEqual({ op: "addChapters", titles: ["Chemical Kinetics"], startParts: false, slugs: ["kinetics"] });
    const r = applyCourseOp(manifest([]), new Set(["study-guide/kinetics.md"]), op, uid);
    expect(r.ok && r.manifest.units).toEqual([{ slug: "kinetics", title: "Chemical Kinetics" }]);
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json", "concepts/kinetics.md", "assessment-support/kinetics.md"]); // the page written first isn't started again
    expect(applyCourseOp(manifest([{ slug: "kinetics", title: "Chemical Kinetics" }]), new Set(), op, uid)).toEqual({ ok: false, reason: "that chapter is already in the course" });
    expect(parseCourseOp({ op: "addChapters", titles: ["A"], startParts: false, slugs: ["a", "b"] })).toBeNull();
    expect(parseCourseOp({ op: "addChapters", titles: ["A"], startParts: false, slugs: ["../x"] })).toBeNull();
  });
  it("[K1.15] a course that already breaks a rule can still be changed; an operation can't introduce a new break", () => {
    // "empty" lists no study guide already (made before the rule); renaming another chapter still works.
    const start = manifest([{ slug: "gases", title: "Gases" }, { slug: "empty", title: "Empty" }]);
    const r = applyCourseOp(start, new Set(parts("gases")), { op: "renameChapter", slug: "gases", title: "Gas Laws" }, uid);
    expect(r.ok).toBe(true);
  });
  it("[K1.15] operations from a client are shape-checked; unknown operations and bad slugs are refused", () => {
    expect(parseCourseOp({ op: "renameChapter", slug: "gases", title: " A \n B " })).toEqual({ op: "renameChapter", slug: "gases", title: "A B" });
    expect(parseCourseOp({ op: "deleteCourse" })).toBeNull();
    expect(parseCourseOp({ op: "setLicense", license: "CC0-1.0" })).toEqual({ op: "setLicense", license: "CC0-1.0" });
    expect(parseCourseOp({ op: "setLicense", license: "MIT" })).toBeNull(); // not in the profile's list
    expect(parseCourseOp({ op: "restoreChapter", slug: "gases", fromCommit: "HEAD~1" })).toBeNull();
    expect(parseCourseOp({ op: "removeChapter", slug: "../x" })).toBeNull();
    expect(parseCourseOp({ op: "setCourseDetails" })).toBeNull();
    const d = applyCourseOp(manifest([]), new Set(), parseCourseOp({ op: "setCourseDetails", description: "An open course." })!, uid);
    expect(d.ok && JSON.parse((d.writes[0] as { content: string }).content).details).toEqual({ description: "An open course." });
    // [FD-10] only the site type's details, each within its own limit
    expect(parseCourseOp({ op: "setCourseDetails", details: { discipline: "chemistry" } })).toBeNull();
    expect(parseCourseOp({ op: "setCourseDetails", details: { audience: "x".repeat(500) } })).toEqual({ op: "setCourseDetails", details: { audience: "x".repeat(200) } });
  });
  it("[K1.15] renaming a chapter that already lacks a required part isn't a new problem (problems compare under the new title)", () => {
    const r = applyCourseOp(manifest([{ slug: "gases", title: "Gases" }]), new Set(["study-guide/gases.md"]), { op: "renameChapter", slug: "gases", title: "The Gas Laws" }, uid);
    expect(r.ok).toBe(true);
    const add = applyCourseOp(manifest([{ slug: "gases", title: "Gases" }]), new Set(["study-guide/gases.md"]), { op: "removeChapter", slug: "gases" }, uid);
    expect(add.ok).toBe(true);
  });
});

describe("the overview's chapter controls (owner 2026-11-27): rename, move up/down, remove", () => {
  const three = () => manifest([{ slug: "atoms", title: "Atoms" }, { slug: "bonds", title: "Bonds" }, { slug: "gases", title: "Gases" }]);
  const all = () => new Set([...parts("atoms"), ...parts("bonds"), ...parts("gases")]);
  const order = (r: ReturnType<typeof applyCourseOp>) => (r.ok ? r.manifest.units.map((c) => c.slug) : r.reason);
  it("[CH.7] History's lines name the place and the titles", () => {
    const r = applyCourseOp(three(), all(), { op: "renameChapter", slug: "gases", title: "The Gas Laws" }, uid);
    expect(r.ok && r.summary).toBe("Renamed chapter 3 to “The Gas Laws” (was “Gases”)");
    const up = applyCourseOp(three(), all(), { op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" }, uid);
    expect(up.ok && up.summary).toBe("Moved “Gases” up to chapter 2");
    const down = applyCourseOp(three(), all(), { op: "moveChapter", slug: "atoms", toIndex: 1, after: "bonds" }, uid);
    expect(down.ok && down.summary).toBe("Moved “Atoms” down to chapter 2");
    const far = applyCourseOp(three(), all(), { op: "moveChapter", slug: "gases", toIndex: 0 }, uid);
    expect(far.ok && far.summary).toBe("Moved “Gases” to chapter 1");
  });
  it("[CH.7] a move names the neighbour, not a position: a chapter added or moved meanwhile doesn't misplace it", () => {
    // Seen: atoms, bonds, gases; "move gases up" = before bonds. Meanwhile someone moved atoms to the end.
    const meanwhile = manifest([{ slug: "bonds", title: "Bonds" }, { slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }]);
    expect(order(applyCourseOp(meanwhile, all(), { op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" }, uid))).toEqual(["gases", "bonds", "atoms"]);
    // The neighbour removed meanwhile: refused, nothing written.
    const gone = manifest([{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "Gases" }]);
    expect(order(applyCourseOp(gone, all(), { op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" }, uid))).toMatch(/changed meanwhile, so nothing was moved/);
  });
  it("[CH.7] a second click (or a late copy) changes nothing and writes nothing", () => {
    const once = applyCourseOp(three(), all(), { op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" }, uid);
    const text = once.ok ? (once.writes[0] as { content: string }).content : "";
    expect(applyCourseOp(text, all(), { op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" }, uid)).toEqual({ ok: false, reason: "“Gases” is already there" });
    expect(applyCourseOp(three(), all(), { op: "renameChapter", slug: "gases", title: "Gases" }, uid)).toEqual({ ok: false, reason: "chapter 3 is already called “Gases”" });
  });
  it("[CH.7] a move's neighbour is shape-checked: one at most, a place name, never itself", () => {
    expect(parseCourseOp({ op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" })).toEqual({ op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds" });
    expect(parseCourseOp({ op: "moveChapter", slug: "gases", toIndex: 1, before: "bonds", after: "atoms" })).toBeNull();
    expect(parseCourseOp({ op: "moveChapter", slug: "gases", toIndex: 1, after: "gases" })).toBeNull();
    expect(parseCourseOp({ op: "moveChapter", slug: "gases", toIndex: 1, after: "../x" })).toBeNull();
    expect(parseCourseOp({ op: "renameChapter", slug: "gases", title: "   " })).toBeNull();
    expect((parseCourseOp({ op: "renameChapter", slug: "gases", title: "x".repeat(300) }) as { title: string }).title).toHaveLength(200);
  });
  it("[CH.7] removing a chapter drops its pages' statuses, so a new chapter at the same place starts as drafts; restoring brings them back", () => {
    const start = `${JSON.stringify({ ...JSON.parse(manifest([{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }])), status: { "study-guide/gases.md": "completed", "slides/gases.slides.md": "withdrawn", "study-guide/atoms.md": "completed" } })}\n`;
    const paths = new Set([...parts("gases"), ...parts("atoms")]);
    const r = applyCourseOp(start, paths, { op: "removeChapter", slug: "gases" }, uid);
    expect(r.ok && r.manifest.status).toEqual({ "study-guide/atoms.md": "completed" });
    const after = run(start, new Set(paths), [{ op: "removeChapter", slug: "gases" }, { op: "addChapters", titles: ["Gases"], startParts: true }]);
    expect(JSON.parse(after.text).status).toEqual({ "study-guide/atoms.md": "completed" });
    // Brought back from the version before the removal: its pages with their statuses, at the end.
    const removed = r.ok ? (r.writes[0] as { content: string }).content : "";
    const left = new Set(parts("atoms"));
    const back = applyCourseOp(removed, left, { op: "restoreChapter", slug: "gases", fromCommit: "a".repeat(40) }, uid, {
      snapshot: { chapter: { slug: "gases", title: "Gases" }, files: parts("gases").map((p) => ({ path: p, content: "x" })), status: { "study-guide/gases.md": "completed", "slides/gases.slides.md": "withdrawn" } },
    });
    expect(back.ok && back.manifest.units.map((c) => c.slug)).toEqual(["atoms", "gases"]);
    expect(back.ok && back.manifest.status).toEqual({ "study-guide/atoms.md": "completed", "study-guide/gases.md": "completed", "slides/gases.slides.md": "withdrawn" });
    expect(back.ok && back.summary).toBe("Brought back chapter “Gases” at the end: its old place is gone (with its 5 pages)");
  });
  describe("bringing a chapter back puts it at its old place, by name first (CH.8)", () => {
    const now = (slugs: string[]) => manifest(slugs.map((x) => ({ slug: x, title: x.toUpperCase() })));
    const snap = (place?: { after: string | null; index: number }) => ({ snapshot: { chapter: { slug: "gases", title: "Gases" }, files: [], ...(place ? { place } : {}) } });
    const back = (slugs: string[], place?: { after: string | null; index: number }) => {
      const r = applyCourseOp(now(slugs), new Set(slugs.flatMap(parts)), { op: "restoreChapter", slug: "gases", fromCommit: "a".repeat(40) }, uid, snap(place));
      return r.ok ? { order: r.manifest.units.map((c) => c.slug), summary: r.summary } : r.reason;
    };
    it("[CH.8] right after the chapter that was before it, wherever that one is now", () => {
      // Was: atoms, bonds, gases, kinetics. Meanwhile kinetics moved first.
      expect(back(["kinetics", "atoms", "bonds"], { after: "bonds", index: 2 })).toEqual({ order: ["kinetics", "atoms", "bonds", "gases"], summary: "Brought back chapter “Gases” as chapter 4" });
      expect(back(["atoms", "bonds", "kinetics"], { after: "bonds", index: 2 })).toEqual({ order: ["atoms", "bonds", "gases", "kinetics"], summary: "Brought back chapter “Gases” as chapter 3" });
    });
    it("[CH.8] it was first: first again", () => {
      expect(back(["atoms", "bonds"], { after: null, index: 0 })).toEqual({ order: ["gases", "atoms", "bonds"], summary: "Brought back chapter “Gases” as chapter 1" });
    });
    it("[CH.8] the chapter before it removed meanwhile: its old index, clamped to the list", () => {
      expect(back(["atoms", "kinetics", "waves"], { after: "bonds", index: 2 })).toEqual({ order: ["atoms", "kinetics", "gases", "waves"], summary: "Brought back chapter “Gases” as chapter 3" });
      expect(back(["atoms"], { after: "bonds", index: 4 })).toEqual({ order: ["atoms", "gases"], summary: "Brought back chapter “Gases” as chapter 2" });
    });
    it("[CH.8] no record of its place (an older snapshot): at the end, and the line says why", () => {
      expect(back(["atoms", "bonds"])).toEqual({ order: ["atoms", "bonds", "gases"], summary: "Brought back chapter “Gases” at the end: its old place is gone" });
    });
  });
  it("[CH.7] a removal names the title the person saw: a chapter renamed or replaced at that place meanwhile isn't removed", () => {
    expect(parseCourseOp({ op: "removeChapter", slug: "gases", was: " Gases " })).toEqual({ op: "removeChapter", slug: "gases", was: "Gases" });
    expect(parseCourseOp({ op: "removeChapter", slug: "gases", was: "" })).toBeNull();
    const r = applyCourseOp(three(), all(), { op: "removeChapter", slug: "gases", was: "The Gas Laws" }, uid);
    expect(r).toEqual({ ok: false, reason: "that chapter changed meanwhile (it is now called “Gases”), so nothing was removed; look again" });
    expect(applyCourseOp(three(), all(), { op: "removeChapter", slug: "gases", was: "Gases" }, uid).ok).toBe(true);
  });
  it("[CH.7] the last chapter may be removed (the type asks for none at least): the course is then empty", () => {
    const r = applyCourseOp(manifest([{ slug: "gases", title: "Gases" }]), new Set(parts("gases")), { op: "removeChapter", slug: "gases" }, uid);
    expect(r.ok && r.manifest.units).toEqual([]);
  });
});

describe("setStatus (SITE-TYPE-CONTRACT §7)", () => {
  const files = new Set(["alembic.json", "study-guide/gases.md", "slides/gases.slides.md", "assets/gases/f.png", "private/instructor/key.md"]);
  const m = `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", chapters: [] })}\n`;
  const uid = () => "doc-x";
  it("[K1.22] marks many pages completed at once, and takes any public file off the website", () => {
    const r = applyCourseOp(m, files, { op: "setStatus", paths: ["study-guide/gases.md", "slides/gases.slides.md"], status: "completed" }, uid);
    expect(r.ok && r.manifest.status).toEqual({ "study-guide/gases.md": "completed", "slides/gases.slides.md": "completed" });
    expect(r.ok && r.summary).toBe("Marked 2 files completed");
    const w = applyCourseOp(m, files, { op: "setStatus", paths: ["assets/gases/f.png"], status: "withdrawn" }, uid);
    expect(w.ok && w.manifest.status).toEqual({ "assets/gases/f.png": "withdrawn" });
  });
  it("[K1.22] refuses with a plain reason: a file that's gone, an instructor-only file, completing a non-page; in a bulk change a gone page is skipped", () => {
    const why = (paths: string[], status: "completed" | "withdrawn") => { const r = applyCourseOp(m, files, { op: "setStatus", paths, status }, uid); return r.ok ? "" : r.reason; };
    expect(why(["study-guide/atoms.md"], "completed")).toMatch(/no longer in the course/);
    // Many at once: a page deleted meanwhile is skipped, the rest change.
    const some = applyCourseOp(m, files, { op: "setStatus", paths: ["study-guide/atoms.md", "study-guide/gases.md"], status: "completed" }, uid);
    expect(some.ok && some.manifest.status).toEqual({ "study-guide/gases.md": "completed" });
    expect(why(["private/instructor/key.md"], "withdrawn")).toMatch(/instructor-only/);
    expect(why(["assets/gases/f.png"], "completed")).toMatch(/isn't a page/);
  });
  it("[K1.22] a client's status change is shape-checked: at most a thousand paths, clean paths, a known status", () => {
    expect(parseCourseOp({ op: "setStatus", paths: ["../x.md"], status: "completed" })).toBeNull();
    expect(parseCourseOp({ op: "setStatus", paths: ["a.md"], status: "published" })).toBeNull();
    expect(parseCourseOp({ op: "setStatus", paths: Array.from({ length: 1001 }, (_, i) => `p${i}.md`), status: "draft" })).toBeNull();
    expect(parseCourseOp({ op: "setStatus", paths: ["a.md", "a.md"], status: "draft" })).toEqual({ op: "setStatus", paths: ["a.md"], status: "draft" });
  });
});

describe("course options", () => {
  it("[K1.26] the owner or deputy turns 'an edit returns a completed page to draft' on or off; it never goes public", () => {
    const m = `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", chapters: [] })}\n`;
    const r = applyCourseOp(m, new Set(["alembic.json"]), { op: "setOption", option: "editReturnsToDraft", value: true }, () => "doc-x");
    expect(r.ok && r.manifest.options).toEqual({ editReturnsToDraft: true });
    expect(parseCourseOp({ op: "setOption", option: "other", value: true })).toBeNull();
  });
});


describe("the course-website add-on (course-website-addon)", () => {
  const m = `${JSON.stringify({ schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", chapters: [] })}\n`;
  const uid = () => "doc-x";
  it("[K1.31] switching it on starts a first term (no home page: retired in course-map-v3 step 2); nothing is overwritten", () => {
    const r = applyCourseOp(m, new Set(["alembic.json"]), { op: "setAddon", addon: "course-website", on: true }, uid);
    // Written in the contract's shape by an add-on change (extension-seams-v3 §7, ES-13c).
    expect(r.ok && r.manifest.addons).toEqual([{ id: "course-website", major: 1 }]);
    expect(r.ok && r.manifest.terms?.length).toBe(1);
    expect(r.ok && r.manifest.currentTerm).toBe(r.ok ? r.manifest.terms![0]!.slug : "");
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json"]);
    const again = applyCourseOp(m, new Set(["alembic.json", "home.md"]), { op: "setAddon", addon: "course-website", on: true }, uid);
    expect(again.ok && again.writes.map((w) => w.path)).toEqual(["alembic.json"]);
  });
  it("[K1.31] a term's slug comes from its title; a new term can start from the last term's items (switched off), never over a file; the current term must exist", () => {
    const on = JSON.stringify({ ...JSON.parse(m), addons: ["course-website"], terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" });
    const r = applyCourseOp(on, new Set(["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/schedule.md", "current/spring-2027/syllabus.md"]),
      { op: "addTerm", title: "Spring 2027", copyFrom: "fall-2026", makeCurrent: true }, uid,
      { termFiles: [{ path: "current/fall-2026/syllabus.md", content: "S" }, { path: "current/fall-2026/schedule.md", content: "T" }] });
    expect(r.ok && r.manifest.terms?.map((t) => t.slug)).toEqual(["fall-2026", "spring-2027"]);
    expect(r.ok && r.manifest.currentTerm).toBe("spring-2027");
    expect(r.ok && r.writes.map((w) => w.path)).toEqual(["alembic.json", "current/spring-2027/schedule.md"]); // the syllabus was already there
    expect(r.ok && r.manifest.terms?.[1]?.items?.map((i) => [i.id, i.on])).toEqual([["schedule", false], ["syllabus", false]]);
    const bad = applyCourseOp(on, new Set(["alembic.json"]), { op: "setCurrentTerm", slug: "winter-2030" }, uid);
    expect(bad.ok).toBe(false);
  });
});

describe("copying a term (round 1 audit M3; course-map-v3 §5)", () => {
  it("[K1.31] a copied term gets its items' pages with new document ids, all switched off, never the uploaded files or other files", () => {
    const m0 = JSON.stringify({ schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", chapters: [],
      addons: ["course-website"], terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", title: "Syllabus", on: true }, { id: "past-exams", kind: "past-exams", title: "Past exams", on: true }] }], currentTerm: "fall-2026" });
    const r = applyCourseOp(m0, new Set(["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/past-exams.md", "current/fall-2026/files/past-exams/mt1.pdf"]), { op: "addTerm", title: "Spring 2027", copyFrom: "fall-2026" }, () => "doc-new",
      { termFiles: [{ path: "current/fall-2026/syllabus.md", content: "{{nyml\nkind: document\nuid: doc-old\n}}\n# S\n" },
        { path: "current/fall-2026/past-exams.md", content: "# P\n" }, { path: "current/fall-2026/files/past-exams/mt1.pdf", blobSha: "b".repeat(40) }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const w = new Map(r.writes.map((x) => [x.path, x]));
    expect((w.get("current/spring-2027/syllabus.md") as { content: string }).content).toContain("uid: doc-new");
    expect(w.has("current/spring-2027/past-exams.md")).toBe(true);
    expect([...w.keys()].some((p) => p.includes("/files/"))).toBe(false); // a copied Past exams starts empty
    expect(r.manifest.terms?.[1]?.items?.every((i) => !i.on)).toBe(true);
    expect(r.manifest.terms?.[0]?.items?.every((i) => i.on)).toBe(true); // the earlier term stays as it was (public archive)
  });
});
