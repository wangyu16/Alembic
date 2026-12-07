/**
 * The left panel as the only map (course-map-v3 §2, step 2a): sections, marks, must-haves always listed, extra chapter
 * pages marked, planning pages with their words, completion. Claims CM2.3–CM2.9.
 */
import { describe, expect, it } from "vitest";
import { markWords, NOT_LISTED_WORDS, panelModel, panelRows, rowsProgress, rowWords } from "./course-panel";
import type { StudioOutline } from "./studio-outline";

const outline = (over: Partial<StudioOutline> = {}): StudioOutline => ({
  unitsLabel: "Chapters",
  course: [
    { label: "Lab safety", path: "lab-safety.md", state: "draft" },
    { label: "About this course", path: "README.md", state: "completed" },
  ],
  courseExpected: [
    { label: "About this course", path: "README.md", doc: "readme" },
    { label: "Course map", path: "concepts/course.md", doc: "course-map", planning: true },
  ],
  units: [
    {
      slug: "gases", title: "Gases",
      items: [
        { label: "Study guide", path: "study-guide/gases.md", state: "completed" },
        { label: "Concept map", path: "concepts/gases.md", state: "draft", planning: true },
        { label: "Extra reading", path: "study-guide/chapters/gases/extra-reading.md", state: "draft", extra: true },
      ],
      expected: [
        { label: "Concept map", path: "concepts/gases.md", part: "concept-map", planning: true },
        { label: "Study guide", path: "study-guide/gases.md", part: "study-guide" },
        { label: "Slides", path: "slides/gases.slides.md", part: "slides" },
      ],
    },
    {
      slug: "atoms", title: "Atoms",
      items: [{ label: "Study guide", path: "study-guide/atoms.md", state: "completed" }],
      expected: [{ label: "Study guide", path: "study-guide/atoms.md", part: "study-guide" }],
    },
  ],
  semester: null,
  assets: 7,
  private: [{ label: "Answer key", path: "private/instructor/answer-key.md", state: "draft", private: true }, { label: "Midterm", path: "private/exams/midterm.md", state: "draft", private: true }],
  privateCounts: { pages: 1, exams: 1, files: 4 },
  ...over,
});

describe("[CM2] the panel's model", () => {
  it("[CM2.3] a chapter lists its must-haves in the type's order (a missing one 'not started', with what starts it), then its extra pages, marked extra", () => {
    const m = panelModel(outline());
    const rows = m.chapters[0]!.rows;
    expect(rows.map((r) => [r.label, r.mark])).toEqual([["Concept map", "draft"], ["Study guide", "completed"], ["Slides", "missing"], ["Extra reading", "draft"]]);
    expect(rows[2]).toMatchObject({ must: true, part: "slides", path: "slides/gases.slides.md" });
    expect(rows[3]).toMatchObject({ extra: true });
    expect(rows[3]!.must).toBeUndefined();
    expect(rows[0]!.planning).toBe(true);
  });
  it("[CM2.4] a chapter's progress counts its must-haves only (done of all, missing ones included); chapters done = all must-haves completed", () => {
    const m = panelModel(outline());
    expect(m.chapters.map((c) => [c.done, c.total])).toEqual([[1, 3], [1, 1]]);
    expect(m.chaptersDone).toBe(1);
  });
  it("[CM2.5] Course lists the type's course-wide documents first (a missing one 'not started'), then the course's other pages; the course home's completion is completed must-haves ÷ all must-haves", () => {
    const m = panelModel(outline());
    expect(m.course.map((r) => [r.label, r.mark])).toEqual([["About this course", "completed"], ["Course map", "missing"], ["Lab safety", "draft"]]);
    expect(m.course[1]).toMatchObject({ doc: "course-map", planning: true, must: true });
    // Must-haves: About, Course map, 3 in Gases, 1 in Atoms = 6; completed: About, Gases' study guide, Atoms' study guide.
    expect(m.completion).toEqual({ done: 3, total: 6 });
  });
  it("[CM2.6] This semester only while the course website is on; Pictures & media's count; Private's three counts", () => {
    expect(panelModel(outline()).semester).toBeNull();
    const on = panelModel(outline({ semester: { title: "Fall 2026", items: [{ label: "Syllabus", path: "current/fall-2026/syllabus.md", state: "draft" }] } }));
    expect(on.semester).toEqual({ title: "Fall 2026", rows: [{ label: "Syllabus", path: "current/fall-2026/syllabus.md", mark: "draft" }], earlier: [], upcoming: [] });
    expect(on.media).toBe(7);
    expect(on.private).toEqual({ pages: 1, exams: 1, files: 4 });
    // An outline kept from before the counts: pages and exams from the private pages, files unknown (0).
    expect(panelModel(outline({ privateCounts: undefined })).private).toEqual({ pages: 1, exams: 1, files: 0 });
  });
  it("[CM2.7] a type this Alembic doesn't carry (no must-haves): the pages as they are, progress over them", () => {
    const rows = panelRows([{ label: "a", path: "a.md", state: "completed" }, { label: "b", path: "b.md", state: "draft" }], undefined, true);
    expect(rows.map((r) => [r.label, r.mark, r.extra])).toEqual([["a", "completed", undefined], ["b", "draft", undefined]]);
    expect(rowsProgress(rows)).toEqual({ done: 1, total: 2 });
  });
  it("[CM2.8] one set of marks in words; the eye-off mark always comes with 'public, not listed' (V7)", () => {
    expect(["completed", "draft", "missing", "withdrawn"].map((m) => markWords(m as never))).toEqual(["completed", "draft", "not started", "taken off the website"]);
    expect(NOT_LISTED_WORDS).toBe("public, not listed");
    expect(rowWords({ label: "Course map", mark: "missing", planning: true })).toBe("Course map, not started, public, not listed");
    expect(rowWords({ label: "Extra reading", mark: "draft", extra: true })).toBe("Extra reading, draft, extra");
  });
  it("[CM2.9] a withdrawn page keeps its own mark; nothing private is counted in a chapter's progress", () => {
    const rows = panelRows([{ label: "x", path: "x.md", state: "withdrawn" }], [{ label: "X", path: "x.md", part: "p" }]);
    expect(rows[0]!.mark).toBe("withdrawn");
    expect(rowsProgress(rows)).toEqual({ done: 0, total: 1 });
  });
});
