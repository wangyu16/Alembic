/**
 * Closed-loop round 1 on course map v3 (2026-12-07): the pure rules' fixes. Adversarial where they touch the
 * public/private boundary: an upcoming term's items switched on, files under current/ outside a term folder, a term
 * page moved into Private and back, a record edited on GitHub to name every private page, titles that try to be a
 * directive.
 */
import { describe, expect, it } from "vitest";
import {
  followTermItems, forPublish, privateTermRecordPlaced, privateTermPlaces, publicTerms, termItemTitle, termPageState, termPathPublishes,
  termStanding, termsWithItems, websiteEarlierTerms, type TermEntry,
} from "./semester";
import { freeTermSlug, termSlug } from "./addon-course-website";
import type { StatusMap } from "./status";
import { coursePageTitle } from "./course-pages";
import { breakBraces, titleLine } from "./title-text";
import { privatePageText } from "./private-pages";
import { fillStarter } from "./profile-bridge";
import { firstStudyGuide } from "../profile/coursewerk-oer";

const item = (id: string, on: boolean, kind = "page") => ({ id, kind: kind as never, on });

describe("[R1.P-M1] a term after the current one is upcoming: never public", () => {
  const terms: TermEntry[] = [
    { slug: "spring-2026", title: "Spring 2026", items: [item("syllabus", true, "syllabus")] },
    { slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus")] },
    { slug: "spring-2027", title: "Spring 2027", items: [item("syllabus", true, "syllabus"), item("draft-plan", true)] },
  ];
  const m = { terms, currentTerm: "fall-2026" };
  it("standing by place in the list; no current term: every term upcoming", () => {
    expect(["spring-2026", "fall-2026", "spring-2027", "nope"].map((s) => termStanding(m, s))).toEqual(["earlier", "current", "upcoming", null]);
    expect(termStanding({ terms }, "spring-2026")).toBe("upcoming");
    expect(termsWithItems(m, []).map((t) => t.standing)).toEqual(["earlier", "current", "upcoming"]);
  });
  it("an upcoming term's on items, their files and loose pictures never publish", () => {
    expect(termPathPublishes("current/spring-2027/syllabus.md", m, true)).toBe(false);
    expect(termPathPublishes("current/spring-2027/draft-plan.md", m, true)).toBe(false);
    expect(termPathPublishes("current/spring-2027/files/syllabus/plan.pdf", m, true)).toBe(false);
    expect(termPathPublishes("current/spring-2027/fig.png", m, true)).toBe(false);
    expect(termPathPublishes("current/spring-2026/syllabus.md", m, true)).toBe(true);
    expect(termPathPublishes("current/fall-2026/syllabus.md", m, true)).toBe(true);
  });
  it("the public manifest never names it, even if a path of it were in the public copy", () => {
    const pub = new Set(["current/spring-2026/syllabus.md", "current/fall-2026/syllabus.md", "current/spring-2027/syllabus.md"]);
    expect(publicTerms(m, pub).map((t) => t.slug)).toEqual(["spring-2026", "fall-2026"]);
  });
  it("the website's archive lists only terms before the current one (also from a public copy written before the rule)", () => {
    const pm = { terms: terms.map((t) => ({ ...t, items: t.items!.map((i) => ({ ...i, title: i.id })) })), currentTerm: "fall-2026" };
    const paths = ["current/spring-2026/syllabus.md", "current/fall-2026/syllabus.md", "current/spring-2027/syllabus.md"];
    expect(websiteEarlierTerms(pm, paths).map((t) => t.title)).toEqual(["Spring 2026"]);
  });
});

describe("[R1.P-L5] under current/, only files directly in it or in a term's item publish", () => {
  const m = { terms: [{ slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus")] }], currentTerm: "fall-2026" };
  it("a folder that isn't term-shaped is no place: never published (website on or off)", () => {
    for (const p of ["current/Fall_2026/syllabus.md", "current/Fall 2026/x.pdf", "current/a/b/c.png", "current/-x/y.md", "current/files/z.pdf"]) {
      expect(termPathPublishes(p, m, true), p).toBe(false);
      expect(termPathPublishes(p, m, false), p).toBe(false);
    }
  });
  it("directly under current/ stays ordinary; outside current/ isn't the add-on's; a course that never used it keeps its folders", () => {
    expect(termPathPublishes("current/notes.md", m, true)).toBe(true);
    expect(termPathPublishes("pages/x.md", m, true)).toBe(true);
    expect(termPathPublishes("current/Fall_2026/syllabus.md", {}, false)).toBe(true);
  });
});

describe("[R1.O-H1] an older term's draft is never published by its item being on", () => {
  // The audit's two cases: past-exams/exam2-key.md a draft never published inside a folder item that is on; a page
  // published, then set back to draft.
  const files = ["current/fall-2026/past-exams/midterm.md", "current/fall-2026/past-exams/exam2-key.md", "current/fall-2026/syllabus.md"];
  const status: StatusMap = { "current/fall-2026/past-exams/midterm.md": "completed" };
  const term: TermEntry = { slug: "fall-2026", title: "Fall 2026" };
  const m = { terms: [term], currentTerm: "fall-2026", status, units: [] as never[] };
  it("the folder item is on (one page completed), the draft never published inside it stays out", () => {
    const f = forPublish(m, files, new Set());
    expect(f.terms![0]!.items!.find((i) => i.id === "past-exams")!.on).toBe(true);
    expect(f.status?.["current/fall-2026/past-exams/midterm.md"]).toBe("completed");
    expect(f.status?.["current/fall-2026/past-exams/exam2-key.md"]).toBeUndefined();
    expect(termPageState(f.status, "current/fall-2026/past-exams/exam2-key.md", new Set())).toBe("unpublished");
  });
  it("a page published, now a draft: its item is on and the page keeps its last published version (kept)", () => {
    const pub = new Set(["current/fall-2026/syllabus.md"]);
    const f = forPublish(m, files, pub);
    expect(f.terms![0]!.items!.find((i) => i.id === "syllabus")!.on).toBe(true);
    expect(f.status?.["current/fall-2026/syllabus.md"]).toBeUndefined();
    expect(termPageState(f.status, "current/fall-2026/syllabus.md", pub)).toBe("kept");
  });
  it("a stored on item's completed page goes out; an off item's statuses never apply", () => {
    const st = { "current/fall-2026/syllabus.md": "completed", "current/fall-2026/notes.md": "completed" } as const;
    const w = { terms: [{ ...term, items: [item("syllabus", true, "syllabus"), item("notes", false)] }], currentTerm: "fall-2026", status: st, units: [] as never[] };
    const f = forPublish(w, ["current/fall-2026/syllabus.md", "current/fall-2026/notes.md"]);
    expect(f.status).toEqual({ "current/fall-2026/syllabus.md": "completed" });
  });
});

describe("[R1.P-M2] a term item's page moved into Private switches its item off (and back out lands off)", () => {
  const terms: TermEntry[] = [{ slug: "fall-2026", title: "Fall 2026", items: [item("syllabus", true, "syllabus"), item("notes", true), item("past-exams", true, "past-exams")] }];
  it("into Private: off; the other items untouched", () => {
    const next = followTermItems(terms, [{ from: "current/fall-2026/notes.md", to: "private/instructor/notes.md" }]);
    expect(next![0]!.items!.map((i) => [i.id, i.on])).toEqual([["syllabus", true], ["notes", false], ["past-exams", true]]);
  });
  it("out of Private onto an item's page: that item off", () => {
    const next = followTermItems(terms, [{ from: "private/instructor/notes.md", to: "current/fall-2026/notes.md" }]);
    expect(next![0]!.items!.find((i) => i.id === "notes")!.on).toBe(false);
  });
  it("a folder page or a move that stays public changes nothing", () => {
    expect(followTermItems(terms, [{ from: "current/fall-2026/past-exams/q1.md", to: "private/instructor/q1.md" }])).toBeNull();
    expect(followTermItems(terms, [{ from: "current/fall-2026/notes.md", to: "pages/notes.md" }])).toBeNull();
    expect(followTermItems(undefined, [{ from: "current/fall-2026/notes.md", to: "private/x.md" }])).toBeNull();
  });
});

describe("[R1.P-L2] a term record only comes back from the places Alembic made for it", () => {
  it("records naming another folder (every private page, a parent) are refused", () => {
    const at = privateTermPlaces("private/instructor", "fall-2026", []);
    expect(privateTermRecordPlaced(at, "private/instructor")).toBe(true);
    expect(privateTermRecordPlaced({ place: "fall-2026", pages: "private/instructor/", files: at.files }, "private/instructor")).toBe(false);
    expect(privateTermRecordPlaced({ place: "fall-2026", pages: at.pages, files: "private/files/" }, "private/instructor")).toBe(false);
    expect(privateTermRecordPlaced({ place: "fall-2026", pages: "private/instructor/semesters/fall-2026-2/", files: at.files }, "private/instructor")).toBe(false);
  });
});

describe("[R1.P-L4/O-L5] titles never carry a directive's braces; joiners stay", () => {
  const evil = ["x{{span.red t}}}", "{{{span.red t}}}", "a{{b", "}}}}", "{{md /etc/hosts}}", "t{{attrs[#x onclick=1]}}"];
  it("every title writer breaks every run of braces", () => {
    for (const e of evil) {
      for (const out of [termItemTitle(e), coursePageTitle(e), titleLine(e, 200), breakBraces(e), privatePageText("md", e, "u1"), fillStarter("# {{title}}", e, "u1"), firstStudyGuide(e, "u1")]) {
        expect(out, `${e} → ${out}`).not.toMatch(/\{\{(?!nyml)|\}\}(?!\n\n# |$)/);
        expect(out.replace(/^\{\{nyml[\s\S]*?\n\}\}\n/, ""), out).not.toMatch(/\{\{|\}\}/);
      }
    }
  });
  it("U+200C and U+200D are kept; other format characters still go", () => {
    expect(termItemTitle("\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645")).toBe("\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645");
    expect(coursePageTitle("\u{1F469}\u200D\u{1F52C} Lab")).toBe("\u{1F469}\u200D\u{1F52C} Lab");
    expect(termItemTitle("a\u202Eb\u200Bc")).toBe("a b c");
  });
});

describe("[R1.O-L1] term slugs: accents folded, no trailing hyphen, made free", () => {
  it("folds, trims at the cut, and never refuses", () => {
    expect(termSlug("Été 2026")).toBe("ete-2026");
    const long = `${"a".repeat(59)} b`;
    expect(termSlug(long)).toBe("a".repeat(59));
    expect(termSlug(`${"a".repeat(59)}-${"b".repeat(5)}`)).not.toMatch(/-$/);
    expect(freeTermSlug("Fall 2026", new Set(["fall-2026"]))).toBe("fall-2026-2");
    expect(freeTermSlug("Fall 2026", new Set(["fall-2026", "fall-2026-2"]))).toBe("fall-2026-3");
    expect(freeTermSlug("秋学期", new Set())).toBe("term");
    expect(freeTermSlug("春学期", new Set(["term"]))).toBe("term-2");
    expect(freeTermSlug(`${"a".repeat(60)}`, new Set(["a".repeat(60)]))).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(freeTermSlug(`${"a".repeat(60)}`, new Set(["a".repeat(60)])).length).toBeLessThanOrEqual(60);
  });
});
