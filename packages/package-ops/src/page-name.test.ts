/** Pages are named by title in messages, History and Needs you (blind round 3 P5). */
import { describe, expect, it } from "vitest";
import { pageName } from "./page-name";

describe("pageName", () => {
  it("names a site document by its label, never its file", () => {
    expect(pageName("README.md")).toBe("About this course");
  });
  it("names a chapter part by chapter and part, and anything else from its file name", () => {
    expect(pageName("study-guide/gases.md")).toMatch(/^Gases · /);
    expect(pageName("study-guide/ideal-gas_law.md")).toMatch(/^Ideal gas law/);
    expect(pageName("notes/extra-notes.md")).toBe("Extra notes");
  });
});
