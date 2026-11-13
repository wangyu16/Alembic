import { describe, expect, it } from "vitest";
import { headingsOf, sectionRange } from "./headings";

describe("a page's title and sections for Go to…", () => {
  it("reads the header's title, then headings outside code, as plain words", () => {
    const t = "{{nyml\nkind: document\ntitle: Chapter 5: Gases\n}}\n\n# Chapter 5: Gases\n\n## 5.1 Pressure {#pressure}\n```\n## not a heading\n```\n### Relating $\\Delta H$ to **heat**\n## 5.1 Pressure {#again}\n";
    expect(headingsOf(t)).toEqual({ title: "Chapter 5: Gases", sections: ["5.1 Pressure", "Relating ΔH to heat"] });
  });
  it("drops the markers a course type or carrier writes into a heading", () => {
    const t = "# T\n## 1. Forward — partial pressure [anchor: partial-forward]\n## Apply Hess's Law [objective: hess-law]\n## 5.3 Partial Pressures{{attrs[#blk-ch05sec03]}}\n";
    expect(headingsOf(t).sections).toEqual(["1. Forward — partial pressure", "Apply Hess's Law", "5.3 Partial Pressures"]);
  });
  it("reads a heading with up to three spaces before it, and its maths with powers (2026-11-12)", () => {
    const t = "# T\n\n ## FIX CHECK energy $E = mc^2$\n    ## code, not a heading\n";
    expect(headingsOf(t).sections).toEqual(["FIX CHECK energy E = mc²"]);
    const r = sectionRange(t, "FIX CHECK energy E = mc²")!;
    expect(t.slice(r.from, r.to)).toBe(" ## FIX CHECK energy $E = mc^2$");
  });
  it("takes the first top heading as the title when there is no header, and caps the list", () => {
    const t = "# Notes\n" + Array.from({ length: 10 }, (_, k) => `## S${k}`).join("\n");
    expect(headingsOf(t, 3)).toEqual({ title: "Notes", sections: ["S0", "S1", "S2"] });
  });
});

describe("sectionRange: where Go to…'s section is in the text (D-134)", () => {
  const text = "{{nyml\nkind: document\ntitle: Gases\n}}\n\n# Gases\n\n```\n## Pressure\n```\n\n## Relating $\\Delta H$ to $\\Delta U$ {#rel}\r\n\n## Pressure\n\n### Units of pressure\n";
  it("finds the heading Go to… listed, by the same words, outside code and the settings header", () => {
    for (const s of headingsOf(text).sections) {
      const r = sectionRange(text, s)!;
      expect(r).not.toBeNull();
      expect(text.slice(r.from, r.to)).toMatch(/^#{2,3} /);
    }
    const r = sectionRange(text, "Pressure")!;
    expect(text.slice(r.from, r.to)).toBe("## Pressure");
    expect(text.slice(0, r.from)).toContain("```\n## Pressure\n```"); // not the one in code
    const m = sectionRange(text, "relating ΔH to ΔU")!;
    expect(text.slice(m.from, m.to)).toBe("## Relating $\\Delta H$ to $\\Delta U$ {#rel}"); // CR not included
  });
  it("any case, then a heading starting with the words; null when none", () => {
    expect(text.slice(...Object.values(sectionRange(text, "units of")!) as [number, number])).toBe("### Units of pressure");
    expect(sectionRange(text, "Nowhere")).toBeNull();
    expect(sectionRange(text, "  ")).toBeNull();
    expect(sectionRange("title: x\n", "title")).toBeNull();
  });
});
