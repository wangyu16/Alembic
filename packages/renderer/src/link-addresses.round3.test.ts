/**
 * Closed-loop round 3 on course map v3 (2026-12-07, M1): the reference definitions orz-markdown reads, used or not;
 * never a footnote, a line that only looks like a definition, or a definition in code.
 */
import { describe, expect, it } from "vitest";
import { definitionAddresses } from "./markdown";

describe("[R3.M1] definitionAddresses", () => {
  it("definitions used or not; never footnotes, look-alikes or code", () => {
    const text = "[a][used]\n\n[used]: a.md\n\n[unused]: <b c.md> \"T\"\n\n[^1]: foot.md\n\n[Note]: remember this\n\n```\n[code]: code.md\n```\n";
    expect(definitionAddresses(text).sort()).toEqual(["a.md", "b%20c.md"]);
  });
});
