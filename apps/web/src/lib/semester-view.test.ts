/**
 * This semester's page and panel (course-map-v3 §5, step 4): the catalogue (items in order, then the common items not
 * listed, off), the files of each item, an upload's place (never outside the item's folder), and the panel's rows (on
 * marked Public, off muted, earlier terms folded). Claims TS.20–TS.22.
 */
import { describe, expect, it } from "vitest";
import { COMMON_TERM_ITEMS } from "@alembic/package-contract";
import { catalogueRows, linkersInto, looseTermFiles, outcomePart, privateTermLine, publishTermSection, semesterHref, tidyApostrophes } from "./semester-view";
import { checkTermUpload, termFileTarget } from "./term-file-store";
import { panelModel, rowWords } from "./course-panel";
import type { StudioOutline } from "./studio-outline";

const items = [
  { id: "past-exams", kind: "past-exams" as const, title: "Past exams", on: true },
  { id: "lab-safety", kind: "page" as const, title: "Lab safety", on: false },
];
const paths = ["current/fall-2026/past-exams.md", "current/fall-2026/files/past-exams/mt1.pdf", "current/fall-2026/lab-safety.md", "current/fall-2026/figs/a.png", "current/spring-2026/syllabus.md"];

describe("[TS.20] the catalogue", () => {
  it("the term's items in order, then every common item it doesn't list, off and not started", () => {
    const rows = catalogueRows("fall-2026", items, paths);
    expect(rows.slice(0, 2).map((r) => [r.id, r.listed, r.on, r.page])).toEqual([["past-exams", true, true, "current/fall-2026/past-exams.md"], ["lab-safety", true, false, "current/fall-2026/lab-safety.md"]]);
    expect(rows[0]!.files).toEqual(["current/fall-2026/files/past-exams/mt1.pdf"]);
    expect(rows.slice(2).map((r) => r.id)).toEqual(COMMON_TERM_ITEMS.map((c) => c.kind).filter((k) => k !== "past-exams"));
    expect(rows.slice(2).every((r) => !r.listed && !r.on && r.page === null)).toBe(true);
    expect(looseTermFiles("fall-2026", items, paths)).toEqual(["current/fall-2026/figs/a.png"]);
  });
  it("its address keeps the term and the outcome", () => {
    expect(semesterHref("p1", "spring-2026", "Done.", "terms")).toBe("/workspace/p1/s/semester?term=spring-2026&m=Done.&at=terms#terms");
    expect(semesterHref("p1", null)).toBe("/workspace/p1/s/semester");
  });
});

describe("[TS.21] an upload's place: only the item's own folder, only kinds for students", () => {
  const counts = { byPersonLastHour: 0, byCourseLastHour: 0, courseBytes: 0 };
  const ok = (over: Partial<Parameters<typeof checkTermUpload>[0]> = {}) => checkTermUpload({ term: "fall-2026", item: "past-exams", name: "Midterm 1.pdf", itemKnown: true, taken: new Set(), size: 10, role: "owner", counts, ...over });
  it("a name that tries to leave lands in the item's folder; taken names get (2)", () => {
    expect(termFileTarget("fall-2026", "past-exams", "../../../private/key.pdf", new Set())).toBe("current/fall-2026/files/past-exams/key.pdf");
    expect(termFileTarget("fall-2026", "past-exams", "key.pdf", new Set(["current/fall-2026/files/past-exams/key.pdf"]))).toBe("current/fall-2026/files/past-exams/key (2).pdf");
    expect(ok()).toEqual({ ok: true, path: "current/fall-2026/files/past-exams/Midterm 1.pdf" });
  });
  it("refused: a term or item that tries to leave, an unknown item, a page a browser would run, too big, someone who can't write", () => {
    for (const bad of [{ term: "../private" }, { item: "../x" }, { item: "files" }, { itemKnown: false }, { name: "x.html" }, { name: "x.svg" }, { size: 11 * 1024 * 1024 }, { size: 0 }, { role: "none" as const }]) {
      expect(ok(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("[TS.22] the panel: on marked Public, off muted, earlier semesters folded", () => {
  const o: StudioOutline = {
    unitsLabel: "Chapters", course: [], units: [], assets: 0, private: [],
    semester: {
      title: "Fall 2026",
      items: [{ label: "Syllabus", path: "current/fall-2026/syllabus.md", state: null, termOn: true }, { label: "Lab safety", path: "current/fall-2026/lab-safety.md", state: null, termOn: false }],
      earlier: [{ slug: "spring-2026", title: "Spring 2026", items: [{ label: "Syllabus", path: "current/spring-2026/syllabus.md", state: null, termOn: true }] }],
    },
  };
  it("rows carry on/off, never draft/completed words; earlier terms are kept apart", () => {
    const m = panelModel(o);
    expect(m.semester!.rows.map((r) => [r.label, r.termOn])).toEqual([["Syllabus", true], ["Lab safety", false]]);
    expect(rowWords(m.semester!.rows[0]!)).toBe("Syllabus, on: public");
    expect(rowWords(m.semester!.rows[1]!)).toBe("Lab safety, off: not published");
    expect(m.semester!.earlier.map((t) => [t.slug, t.rows.length])).toEqual([["spring-2026", 1]]);
    // Term items never count in the course's completion.
    expect(m.completion).toEqual({ done: 0, total: 0 });
  });
});

describe("[R1] closed-loop round 1: This semester's views", () => {
  it("[O-H1] the catalogue marks a draft inside an item that is on: kept (published before) or not published", () => {
    const paths = ["current/fall-2026/past-exams.md", "current/fall-2026/past-exams/midterm.md", "current/fall-2026/past-exams/exam2-key.md", "current/fall-2026/notes.md"];
    const items = [{ id: "past-exams", kind: "past-exams" as const, title: "Past exams", on: true }, { id: "notes", kind: "page" as const, title: "Notes", on: false }];
    const status = { "current/fall-2026/past-exams/midterm.md": "completed" as const };
    const rows = catalogueRows("fall-2026", items, paths, status, new Set(["current/fall-2026/past-exams.md"]));
    expect(rows[0]!.drafts).toEqual([{ path: "current/fall-2026/past-exams.md", state: "kept" }, { path: "current/fall-2026/past-exams/exam2-key.md", state: "unpublished" }]);
    expect(rows[1]!.drafts).toEqual([]); // off: nothing goes out anyway
  });
  it("[O-M3] the pages that link into a term's folder: all of them follow, the public ones named; unreadable pages said", () => {
    const links = new Map<string, Set<string> | null>([
      ["current/fall-2026/syllabus.md", new Set(["current/spring-2026/syllabus.md"])],
      ["private/instructor/plan.md", new Set(["current/spring-2026/files/past-exams/a.pdf"])],
      ["current/spring-2026/notes.md", new Set(["current/spring-2026/syllabus.md"])],
      ["pages/other.md", new Set(["pages/x.md"])],
      ["pages/broken.md", null],
    ]);
    expect(linkersInto(links, ["current/spring-2026/"])).toEqual({ all: ["current/fall-2026/syllabus.md", "private/instructor/plan.md"], publicLinkers: ["current/fall-2026/syllabus.md"], unknown: true });
  });
  it("[Publish dialog] items that are on with their pages; a draft inside marked; an upcoming term named as not public", () => {
    const terms = [
      { slug: "fall-2026", title: "Fall 2026", standing: "current" as const, items: [{ id: "past-exams", kind: "past-exams" as const, title: "Past exams", on: true }, { id: "notes", kind: "page" as const, title: "Notes", on: false }] },
      { slug: "spring-2027", title: "Spring 2027", standing: "upcoming" as const, items: [{ id: "syllabus", kind: "syllabus" as const, title: "Syllabus", on: true }] },
    ];
    const paths = ["current/fall-2026/past-exams.md", "current/fall-2026/past-exams/key.md", "current/fall-2026/files/past-exams/a.pdf", "current/spring-2027/syllabus.md"];
    const plan = new Map([["current/fall-2026/past-exams.md", { fate: "up" }], ["current/fall-2026/past-exams/key.md", { fate: "kept", reason: "draft" }]]);
    const out = publishTermSection(terms, paths, plan);
    expect(out.map((t) => [t.slug, t.standing, t.items.map((i) => i.id)])).toEqual([["fall-2026", "current", ["past-exams"]], ["spring-2027", "upcoming", ["syllabus"]]]);
    expect(out[0]!.items[0]).toEqual({ id: "past-exams", title: "Past exams", files: 1, pages: [{ path: "current/fall-2026/past-exams.md", how: "out" }, { path: "current/fall-2026/past-exams/key.md", how: "kept" }] });
    expect(out[1]!.items[0]!.pages).toEqual([{ path: "current/spring-2027/syllabus.md", how: "unpublished" }]);
  });
  it("[P-M1] the panel keeps upcoming terms apart; their items that are on say 'later', never 'public'", () => {
    const o: StudioOutline = {
      unitsLabel: "Chapters", course: [], units: [], assets: 0, private: [],
      semester: { title: "Fall 2026", items: [], earlier: [], upcoming: [{ slug: "spring-2027", title: "Spring 2027", items: [{ label: "Syllabus", path: "current/spring-2027/syllabus.md", state: null, termOn: true, termLater: true }] }] },
    };
    const m = panelModel(o);
    expect(m.semester!.upcoming.map((t) => t.slug)).toEqual(["spring-2027"]);
    expect(rowWords(m.semester!.upcoming[0]!.rows[0]!)).toBe("Syllabus, on: public once its term is current");
  });
});

describe("[R2.M1] the catalogue marks the drafts in an item that is off too: switching it on leaves them off (closed-loop round 2)", () => {
  it("an off item's folder drafts are listed (its own page is not: switching on marks it completed)", () => {
    const paths = ["current/fall-2026/past-exams.md", "current/fall-2026/past-exams/midterm.md", "current/fall-2026/past-exams/exam2-key.md", "current/fall-2026/past-exams/old.md"];
    const items = [{ id: "past-exams", kind: "past-exams" as const, title: "Past exams", on: false }];
    const status = { "current/fall-2026/past-exams/midterm.md": "completed" as const, "current/fall-2026/past-exams/old.md": "withdrawn" as const };
    expect(catalogueRows("fall-2026", items, paths, status, new Set())[0]!.drafts).toEqual([{ path: "current/fall-2026/past-exams/exam2-key.md", state: "unpublished" }]);
  });
});

describe("This semester's outcome line and words (browser check 2026-12-07)", () => {
  it("[UI-3] an action's outcome is said in the part it was made in: the redirect names the part in the query too", () => {
    const href = semesterHref("p1", null, "Renamed to “Fall”.", "terms");
    expect(new URL(href, "https://x").searchParams.get("at")).toBe("terms");
    expect(href.endsWith("#terms")).toBe(true);
    // A plain link to a part (no outcome line) carries no `at`.
    expect(semesterHref("p1", "fall-2026", undefined, "catalogue")).toBe("/workspace/p1/s/semester?term=fall-2026#catalogue");
    expect(["terms", "own", "files", "catalogue"].map((a) => outcomePart(a))).toEqual(["terms", "own", "files", "catalogue"]);
    expect([undefined, "", "evil", "TERMS"].map((a) => outcomePart(a))).toEqual(["catalogue", "catalogue", "catalogue", "catalogue"]);
  });

  it("one kind of apostrophe after a curly-quoted name; other text unchanged", () => {
    expect(tidyApostrophes("Started the term “Fall 2026” from “Summer 2026”'s items (all switched off)")).toBe("Started the term “Fall 2026” from “Summer 2026”’s items (all switched off)");
    expect(tidyApostrophes("The syllabus's “Grading” stays")).toBe("The syllabus's “Grading” stays");
    expect(tidyApostrophes("“A”’s items")).toBe("“A”’s items");
  });

  it("a term in Private with nothing of it there is worded for that case, never as pages that went", () => {
    expect(privateTermLine(0, "private/instructor/semesters/fall-2025/")).toBe("no pages or files of it in Private");
    expect(privateTermLine(0, "x/")).not.toMatch(/no longer/);
    expect(privateTermLine(1, "private/instructor/semesters/fall-2025/")).toBe("1 file · pages in private/instructor/semesters/fall-2025");
    expect(privateTermLine(3, "p/")).toBe("3 files · pages in p");
  });
});
