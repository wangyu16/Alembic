import { describe, expect, it } from "vitest";
import { courseOutline } from "./course-outline";

describe("the course page as a course", () => {
  it("[RC.14] chapters come in the course's order with their titles and parts by name; course-wide and instructor-only files come after, never a raw file list", () => {
    const chapters = [{ slug: "introduction", title: "Introduction to Chemistry" }, { slug: "gases", title: "Gases", mode: "draft" }];
    const docs = [
      "study-guide/gases.md", "slides/gases.slides.md", "concepts/gases.md", "practice/gases.md", "assessment-support/gases.md",
      "study-guide/introduction.md", "concepts/introduction.md", "study-guide/chapters/gases/extra-reading.md",
      "README.md", "metadata/ATTRIBUTION.md", "concepts/course.md", "private/instructor/answer-key.md",
    ];
    const o = courseOutline(chapters, docs, null);
    expect(o.chapters.map((c) => c.title)).toEqual(["Introduction to Chemistry", "Gases"]);
    expect(o.chapters[1]!.parts.map((p) => p.label)).toEqual(["Concept map", "Study guide", "Slides", "Assessment guide", "Practice questions"]);
    expect(o.chapters[0]!.missing).toEqual(["Slides", "Assessment guide", "Practice questions"]);
    expect(o.chapters[1]!.more).toEqual([{ label: "Extra reading", path: "study-guide/chapters/gases/extra-reading.md" }]);
    expect(o.course.map((c) => c.label)).toEqual(["About this course", "Course map", "Attribution"]);
    expect(o.private.map((c) => c.label)).toEqual(["Answer key"]);
  });
});

describe("the course type's must-haves (course-map-v3 §2)", () => {
  it("[CM2.1] every chapter lists the type's parts in order, existing or not, each with its part id; the course lists the type's course-wide documents, on the website first, then planning pages", () => {
    const o = courseOutline([{ slug: "gases", title: "Gases" }], ["study-guide/gases.md"], null);
    expect(o.chapters[0]!.expected.map((e) => e.label)).toEqual(["Concept map", "Study guide", "Slides", "Assessment guide", "Practice questions"]);
    expect(o.chapters[0]!.expected[1]).toEqual({ label: "Study guide", path: "study-guide/gases.md", part: "study-guide" });
    expect(o.chapters[0]!.expected.every((e) => typeof e.part === "string" && e.path.includes("gases"))).toBe(true);
    // About this course is on the website, the course map is a planning page: About first (the agreed mock-up's order).
    expect(o.courseExpected.map((e) => e.label)).toEqual(["About this course", "Course map"]);
    expect(o.courseExpected.every((e) => typeof e.doc === "string")).toBe(true);
  });
  it("[CM2.2] a type this Alembic doesn't carry: no must-haves (its files are listed by name)", () => {
    const o = courseOutline([{ slug: "gases", title: "Gases" }], ["study-guide/gases.md"], { type: "unknown-type@9" });
    expect(o.chapters[0]!.expected).toEqual([]);
    expect(o.courseExpected).toEqual([]);
  });
});
