/** Pages are named by title in messages, History and Needs you (blind round 3 P5). */
import { describe, expect, it } from "vitest";
import { chapterOfPage, namePaths, pageName } from "./page-name";

describe("pageName", () => {
  it("names a site document by its label, never its file", () => {
    expect(pageName("README.md")).toBe("About this course");
  });
  it("names a chapter part by chapter and part, and anything else from its file name", () => {
    expect(pageName("study-guide/gases.md")).toMatch(/^Gases · /);
    expect(pageName("study-guide/ideal-gas_law.md")).toMatch(/^Ideal gas law/);
    expect(pageName("notes/extra-notes.md")).toBe("Extra notes");
  });
  it("[blind round 4 S5] a chapter's part takes the chapter's title as written, from the course's chapter list", () => {
    expect(pageName("study-guide/blind-a3-new-chapter.md", [{ slug: "blind-a3-new-chapter", title: "Blind A3 new chapter" }])).toBe("Blind A3 new chapter · Study guide");
    expect(pageName("study-guide/blind-a3-new-chapter.md", [])).toBe("Blind a3 new chapter · Study guide");
  });
  it("[blind round 4 T3] file names in stored texts are said as page names", () => {
    const ch = [{ slug: "blind-a3-new-chapter", title: "Blind A3 new chapter" }];
    expect(namePaths("Two changes to introduction.md met", ch)).toBe("Two changes to Introduction met");
    expect(namePaths("Changed outside Alembic: study-guide/blind-a3-new-chapter.md was added on GitHub by bo", ch)).toBe("Changed outside Alembic: Blind A3 new chapter · Study guide was added on GitHub by bo");
    expect(namePaths("README.md was changed")).toBe("About this course was changed");
    expect(namePaths("Write to bo@site.md or see https://x.org/a.md; version 1.2 stays")).toBe("Write to bo@site.md or see https://x.org/a.md; version 1.2 stays");
  });
  it("[file-drive-v3] a file's own name and a name in “…” are kept exactly as they are: never re-cased, never a space for a hyphen", () => {
    expect(namePaths("Renamed “alpha (2).txt” to “alpha-two.txt”")).toBe("Renamed “alpha (2).txt” to “alpha-two.txt”");
    expect(namePaths("Moved “week-1_notes.md” to Exams/2025-spring")).toBe("Moved “week-1_notes.md” to Exams/2025-spring");
    expect(namePaths("Renamed the folder “week-1” to “Week 1” (3 files)")).toBe("Renamed the folder “week-1” to “Week 1” (3 files)");
    expect(namePaths("Added the private file reading-list.pdf to Course readings")).toBe("Added the private file reading-list.pdf to Course readings");
    expect(namePaths("Added fig-boyle.png")).toBe("Added fig-boyle.png");
    expect(namePaths("Saved introduction.md and “introduction.md”")).toBe("Saved Introduction and “introduction.md”");
  });
  it("[OM.5] [TS-3] the chapter a page belongs to, for starting a task on it from its page", () => {
    const ch = [{ slug: "gases", title: "Gases" }];
    expect(chapterOfPage("study-guide/gases.md", ch)).toBe("gases");
    expect(chapterOfPage("study-guide/other.md", ch)).toBeNull(); // not in the course's list
    expect(chapterOfPage("README.md", ch)).toBeNull();
    expect(chapterOfPage("notes/gases.md", ch)).toBeNull(); // not one of the unit's documents
    expect(chapterOfPage(null, ch)).toBeNull();
  });
});
