import { describe, expect, it } from "vitest";
import { plainKindsLine } from "./plain-kinds";

describe("[PL-1] the plain kinds' line (contract draft 16)", () => {
  it("names one, two or more kinds in plain English", () => {
    expect(plainKindsLine(["Concept map"])).toBe("Concept map pages are working documents, shown plain, without a theme.");
    expect(plainKindsLine(["Concept map", "Course map"])).toBe("Concept map and Course map pages are working documents, shown plain, without a theme.");
    expect(plainKindsLine(["Concept map", "Assessment guide", "Course map", "About this course"])).toBe("Concept map, Assessment guide, Course map and About this course pages are working documents, shown plain, without a theme.");
  });
});
