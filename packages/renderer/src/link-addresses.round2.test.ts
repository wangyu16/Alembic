/**
 * Closed-loop round 2 on course map v3 (2026-12-07, M3): the parser's reading of addresses includes file includes (by
 * orz-markdown's own list of include directives, never in code) and CSS url(…) in a style the page sets.
 */
import { describe, expect, it } from "vitest";
import { includeTargets } from "orz-markdown/carrier";
import { includeAddresses, linkAddresses } from "./markdown";

describe("[R2.M3] includes and CSS url(…) are addresses", () => {
  it("every include directive orz-markdown knows, in a quote or a list, never in code", () => {
    const text = "{{md a.md}}\n\n{{markdown ../b c.md}}\n\n> {{md-include q.md}}\n\n- {{md li.md}}\n\n```\n{{md code.md}}\n```\n";
    expect(includeAddresses(text)).toEqual(["a.md", "../b c.md", "q.md", "li.md"]);
    expect(includeAddresses(text)).toEqual(includeTargets(text));
  });
  it("url(…) in {{attrs[style=…]}} and in raw HTML style attributes (references decoded)", () => {
    expect(linkAddresses("Para {{attrs[style=\"background:url(../img/a.png)\"]}}\n\n<div style=\"background: url(&quot;b.png&quot;)\">x</div>\n\n<p style='x:url(c.png)'>y</p>\n")).toEqual(["../img/a.png", "b.png", "c.png"]);
  });
});
