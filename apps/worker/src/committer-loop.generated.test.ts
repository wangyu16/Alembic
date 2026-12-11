/**
 * Needs you after a chapter operation touched the course type's page that lists the chapters (course-map-v3 §4.2): a
 * list left as it was (broken markers) asks for a repair; edits inside it that were replaced are said; a list written
 * cleanly raises nothing. Plain words from the type's label, no file names; one item per commit.
 */
import { describe, expect, it } from "vitest";
import { generatedItem } from "./committer-loop";

describe("[OF.7] generatedItem", () => {
  it("repair: a problem with the reason, named by the page's label, never its path", () => {
    const it1 = generatedItem({ commits: ["abc"], generated: { doc: "course-map", path: "concepts/course.md", label: "Course map", outcome: "repair", why: "the start marker has no end marker" } });
    expect(it1).toMatchObject({ kind: "problem", dedupe: "generated:course-map:repair:abc", payload: { choices: ["OK"] } });
    expect(it1!.payload.title).toBe("The course map's chapter list needs repairing");
    expect(it1!.payload.detail).toContain("the start marker has no end marker");
    expect(JSON.stringify(it1)).not.toContain("concepts/course.md");
  });
  it("replaced: said once per commit; History named", () => {
    const it2 = generatedItem({ head: "h1", generated: { doc: "course-map", label: "Course map", outcome: "written", replaced: true } });
    expect(it2).toMatchObject({ kind: "review", dedupe: "generated:course-map:replaced:h1" });
    expect(it2!.payload.detail).toMatch(/History/);
  });
  it("nothing for a clean write, no generated block, or a malformed result", () => {
    expect(generatedItem({ generated: { doc: "course-map", label: "Course map", outcome: "written" } })).toBeNull();
    expect(generatedItem({ head: "h" })).toBeNull();
    expect(generatedItem(null)).toBeNull();
    expect(generatedItem({ generated: { doc: "../x", outcome: "repair" } })).toBeNull();
  });
});
