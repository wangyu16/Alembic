import { describe, expect, it } from "vitest";
import { headingsOf } from "./headings";

describe("a page's title and sections for Go to…", () => {
  it("reads the header's title, then headings outside code, as plain words", () => {
    const t = "{{nyml\nkind: document\ntitle: Chapter 5: Gases\n}}\n\n# Chapter 5: Gases\n\n## 5.1 Pressure {#pressure}\n```\n## not a heading\n```\n### Relating $\\Delta H$ to **heat**\n## 5.1 Pressure {#again}\n";
    expect(headingsOf(t)).toEqual({ title: "Chapter 5: Gases", sections: ["5.1 Pressure", "Relating ΔH to heat"] });
  });
  it("drops the markers a course type or carrier writes into a heading", () => {
    const t = "# T\n## 1. Forward — partial pressure [anchor: partial-forward]\n## Apply Hess's Law [objective: hess-law]\n## 5.3 Partial Pressures{{attrs[#blk-ch05sec03]}}\n";
    expect(headingsOf(t).sections).toEqual(["1. Forward — partial pressure", "Apply Hess's Law", "5.3 Partial Pressures"]);
  });
  it("takes the first top heading as the title when there is no header, and caps the list", () => {
    const t = "# Notes\n" + Array.from({ length: 10 }, (_, k) => `## S${k}`).join("\n");
    expect(headingsOf(t, 3)).toEqual({ title: "Notes", sections: ["S0", "S1", "S2"] });
  });
});
