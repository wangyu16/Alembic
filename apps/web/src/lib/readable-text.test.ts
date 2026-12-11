/** Blind round 4 S4: no raw source in comparisons or previews. */
import { describe, expect, it } from "vitest";
import { readable } from "./readable-text";

describe("readable page text", () => {
  it("hides the settings header and markup-only lines; keeps the writing", () => {
    const page = "{{nyml\nkind: document\ntitle: Slides\nuid: doc-s-1\n}}\n\n# Slides\n\n<!-- slide template=\"title\" -->\nFirst point.\n<!-- note -->\n";
    expect(readable(page)).toBe("# Slides\n\nFirst point.\n");
    expect(readable(page)).not.toMatch(/nyml|<!--|template=/);
  });
  it("leaves a page without a header as it is, and a comment inside a line of writing", () => {
    expect(readable("# A\n\nText <!-- inline --> more.\n")).toBe("# A\n\nText <!-- inline --> more.\n");
  });
});
