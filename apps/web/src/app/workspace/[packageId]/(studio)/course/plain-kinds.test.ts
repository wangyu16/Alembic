import { describe, expect, it } from "vitest";
import { plainKindsLine, websiteThemeLine } from "./plain-kinds";

describe("[PL-1] the plain kinds' line (contract draft 16)", () => {
  it("names one, two or more kinds in plain English", () => {
    expect(plainKindsLine(["Concept map"])).toBe("Concept map pages are working documents, shown plain, without a theme.");
    expect(plainKindsLine(["Concept map", "Course map"])).toBe("Concept map and Course map pages are working documents, shown plain, without a theme.");
    expect(plainKindsLine(["Concept map", "Assessment guide", "Course map", "About this course"])).toBe("Concept map, Assessment guide, Course map and About this course pages are working documents, shown plain, without a theme.");
  });
});

describe("[PL-2] the website's theme line (contract draft 17)", () => {
  it("names the theme kind and the pages that follow it", () => {
    expect(websiteThemeLine("Study guide", ["About this course"])).toBe("The website’s front page and About this course use the Study guide theme.");
    expect(websiteThemeLine("Study guide", [])).toBe("The website’s front page uses the Study guide theme.");
  });
});
