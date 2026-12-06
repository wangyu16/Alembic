import { describe, expect, it } from "vitest";
import { questionChapters, questionsReplaced, type OpenDigest } from "./digest-scope";
import { chapterSlugOf } from "./publisher";

const chapterOf = (p: string) => chapterSlugOf(p);
const GASES = { kind: "chapter" as const, slug: "gases", title: "Gases" };
const q = (id: string, refs?: string[], places?: string[]) => ({ id, ...(refs ? { refs } : {}), ...(places ? { group: { v: 1 as const, more: 0, places: places.map((ref, i) => ({ id: `p${i}`, text: "x", ref })) } } : {}) });

describe("a question's chapters (owner 2026-12-03)", () => {
  it("[SQ-3] from its course paths and its grouped places', by the course type's layout; a path of no chapter adds none", () => {
    expect([...questionChapters(q("a", ["study-guide/gases.md", "slides/liquids.slides.md"]), chapterOf)].sort()).toEqual(["gases", "liquids"]);
    expect([...questionChapters(q("b", ["concepts/gases.md", "assessment-support/gases.md"]), chapterOf)]).toEqual(["gases"]);
    expect([...questionChapters(q("c", undefined, ["study-guide/chapters/solids/fig.png", "practice/gases.md"]), chapterOf)].sort()).toEqual(["gases", "solids"]);
    // The course map, a site document, a figure, a private path, nothing: course-wide.
    for (const refs of [["concepts/course.md"], ["README.md"], ["assets/fig.png"], ["private/instructor/notes.md"], []]) {
      expect(questionChapters(q("d", refs), chapterOf).size, refs.join()).toBe(0);
    }
    expect(questionChapters(q("e"), chapterOf).size).toBe(0);
  });
});

describe("which open questions a hand-in replaces (owner 2026-12-03)", () => {
  const open: OpenDigest[] = [
    { id: "d1", questions: [q("gas", ["study-guide/gases.md"]), q("liq", ["study-guide/liquids.md"]), q("course"), q("both", ["study-guide/gases.md", "study-guide/liquids.md"]), q("asked-again", ["study-guide/liquids.md"]), q("done", ["study-guide/gases.md"])], answered: ["done"] },
    { id: "d2", questions: [q("liq-only", ["practice/liquids.md"])], answered: [] },
  ];
  it("[SQ-4] a chapter's: that chapter's alone, the course-wide and the asked-again; never another chapter's, a mixed one or an answered one", () => {
    expect(questionsReplaced(open, [q("asked-again")], GASES, chapterOf)).toEqual([{ id: "d1", replace: ["gas", "course", "asked-again"] }]);
  });
  it("[SQ-5] the whole course, or no scope: every unanswered question", () => {
    const all = [{ id: "d1", replace: ["gas", "liq", "course", "both", "asked-again"] }, { id: "d2", replace: ["liq-only"] }];
    expect(questionsReplaced(open, [], { kind: "course" }, chapterOf)).toEqual(all);
    expect(questionsReplaced(open, [], null, chapterOf)).toEqual(all);
  });
  it("[SQ-6] the same chapter's hand-in again replaces exactly what the first left open of that chapter: nothing of the others", () => {
    const after = open.map((d) => ({ ...d, questions: d.questions.filter((x) => !["gas", "course", "asked-again"].includes(x.id)) }));
    expect(questionsReplaced(after, [q("asked-again")], GASES, chapterOf)).toEqual([]);
  });
});

describe("[SRC-5] a job on one private file or folder (scope files, contract draft 18)", () => {
  it("replaces only the questions it asks again; chapter and course-wide questions stay", () => {
    const chapterOf = (p: string) => (p.startsWith("units/05/") ? "05" : null);
    const open = [{ id: "d1", answered: [], questions: [{ id: "q1", refs: ["units/05/text.md"] }, { id: "q2" }, { id: "q3" }] }];
    expect(questionsReplaced(open, [{ id: "q3" }], { kind: "files", path: "private/files/Textbooks/" }, chapterOf)).toEqual([{ id: "d1", replace: ["q3"] }]);
    expect(questionsReplaced(open, [{ id: "q9" }], { kind: "files", path: "private/files/a.pdf" }, chapterOf)).toEqual([]);
    expect(questionsReplaced(open, [], { kind: "course" }, chapterOf)).toEqual([{ id: "d1", replace: ["q1", "q2", "q3"] }]);
  });
});
