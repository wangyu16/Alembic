/**
 * This semester's page and panel (course-map-v3 §5, step 4): the catalogue (items in order, then the common items not
 * listed, off), the files of each item, an upload's place (never outside the item's folder), and the panel's rows (on
 * marked Public, off muted, earlier terms folded). Claims TS.20–TS.22.
 */
import { describe, expect, it } from "vitest";
import { COMMON_TERM_ITEMS } from "@alembic/package-contract";
import { catalogueRows, looseTermFiles, semesterHref } from "./semester-view";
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
    expect(semesterHref("p1", "spring-2026", "Done.", "terms")).toBe("/workspace/p1/s/semester?term=spring-2026&m=Done.#terms");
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
