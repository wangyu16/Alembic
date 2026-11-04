import { describe, expect, it } from "vitest";
import { relatedDocs } from "./related-docs";

const all = () => true;
describe("a page's related pages, from its course type", () => {
  it("finds a study guide's plan (its concept map) and its pair (its slides)", () => {
    const r = relatedDocs("study-guide/gases.md", all);
    expect(r.map((x) => [x.relation, x.path])).toEqual([["plan", "concepts/gases.md"], ["pair", "slides/gases.slides.md"]]);
  });
  it("finds what a plan plans, and only pages that exist", () => {
    expect(relatedDocs("concepts/gases.md", all).map((x) => [x.relation, x.path])).toEqual([["planned", "study-guide/gases.md"]]);
    expect(relatedDocs("practice/gases.md", (p) => p !== "assessment-support/gases.md")).toEqual([]);
  });
  it("has nothing for a page the type does not relate", () => {
    expect(relatedDocs("README.md", all)).toEqual([]);
    expect(relatedDocs("private/notes.md", all)).toEqual([]);
  });
});
