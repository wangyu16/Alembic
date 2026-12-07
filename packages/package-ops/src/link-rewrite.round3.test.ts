/**
 * Closed-loop round 3 on course map v3 (2026-12-07): a move or a copy rewrites only addresses orz-markdown itself reads
 * (never a footnote, code, math or text that only looks like a link definition), keeps the query and anchor exactly as
 * written, and reads character references only when closed by ";". Every test here fails on the code before the round
 * (checked by reverting the sources). The private-link check stays broad: it still reads the look-alikes.
 */
import { describe, expect, it } from "vitest";
import { decodeEntities, linkTargets } from "./link-scan";
import { retargetLinks, rewriteLinksForMove } from "./link-rewrite";
import { privateLinkTargets } from "./publisher";

const FROM = "current/fall-2026/notes.md";
const TO = "private/instructor/semesters/fall-2026/notes.md";

describe("[R3.M1] text that only looks like a link stays byte for byte after a move or a copy", () => {
  const CORPUS: Array<[string, string]> = [
    ["footnote definition", "Text[^1].\n\n[^1]: Smith, J. Chemistry (2020).\n"],
    ["footnote naming a file", "Text[^n].\n\n[^n]: notes.md\n"],
    ["footnote, a link-looking line", "Text[^a].\n\n[^a]: ../files/fig.png\n"],
    ["[x]: prose", "[Note]: remember this\n"],
    ["[x]: then the next line", "[Answer]:\nThe gas expands.\n"],
    ["code span with src=", "Call `fetch(url, src=data)` now.\n"],
    ["code span with a link", "Write `[a](b.md)` for a link.\n"],
    ["code span with raw HTML", "Write `<img src=\"fig.png\">` for a picture.\n"],
    ["fenced code", "```\n[a](b.md)\n<img src=x.png>\n[r]: ref.md\n{{md part.md}}\n```\n"],
    ["tilde fence", "~~~js\nconst s = `src=${x}`; href = \"a.md\";\n~~~\n"],
    ["indented code", "Para.\n\n    [a](b.md)\n    <a href=\"c.md\">x</a>\n"],
    ["inline math", "Math $f[a,b](t)$ here.\n"],
    ["display math", "$$\nf[a,b](t) + g[c](u)\n$$\n"],
    ["an unused definition-looking line in a list", "- [key]: answer here\n"],
  ];
  it.each(CORPUS)("%s: a page's move", (_n, text) => {
    expect(rewriteLinksForMove(text, FROM, TO, new Map())).toBe(text);
  });
  it.each(CORPUS)("%s: a copy into another term", (_n, text) => {
    expect(rewriteLinksForMove(text, FROM, "current/spring-2027/notes.md", new Map())).toBe(text);
  });
  it.each(CORPUS)("%s: another page's links follow a moved file", (_n, text) => {
    const moved = new Map(["b.md", "data", "t", "u", "c.md", "x.png", "fig.png", "ref.md", "part.md", "a.md", "notes.md", "remember", "The", "answer", "Smith,"]
      .map((p) => [`current/fall-2026/${p}`, `private/instructor/${p}`] as [string, string]));
    moved.set("current/files/fig.png", "private/files/fig.png");
    expect(retargetLinks(text, FROM, moved)).toBe(text);
  });
  it("real links next to the look-alikes are still rewritten, each at its own place", () => {
    const text = "See `[a](b.md)` and [a](b.md).\n\nText[^1] and [r].\n\n[^1]: b.md\n\n[r]: b.md\n\n$f[x](b.md)$ <img src=b.md>\n";
    expect(rewriteLinksForMove(text, FROM, TO, new Map())).toBe(
      "See `[a](b.md)` and [a](../../../../current/fall-2026/b.md).\n\nText[^1] and [r].\n\n[^1]: b.md\n\n[r]: ../../../../current/fall-2026/b.md\n\n$f[x](b.md)$ <img src=../../../../current/fall-2026/b.md>\n");
  });
  it("the private-link check still reads the look-alikes (reading more is safe there)", () => {
    expect(privateLinkTargets(FROM, "Write `[a](../../private/instructor/key.md)`.\n").length).toBeGreaterThan(0);
    expect(linkTargets(FROM, "```\n<img src=../../private/files/k.png>\n```\n")).toContain("private/files/k.png");
  });
});

describe("[R3.L1] character references need their ';'; the query and anchor are copied back as written", () => {
  it("decodeEntities reads only closed references", () => {
    expect(decodeEntities("x.md?a=1&num=2")).toBe("x.md?a=1&num=2");
    expect(decodeEntities("cats&dash.png")).toBe("cats&dash.png");
    expect(decodeEntities("a&amp;b&num;c")).toBe("a&b#c");
  });
  it("href=\"x.md?a=1&num=2\": the query stays as written", () => {
    expect(rewriteLinksForMove("<a href=\"x.md?a=1&num=2\">x</a>", FROM, TO, new Map())).toBe("<a href=\"../../../../current/fall-2026/x.md?a=1&num=2\">x</a>");
  });
  it("[x](a.md?q=1&lt=2): the query stays as written", () => {
    expect(rewriteLinksForMove("[x](a.md?q=1&lt=2)", FROM, TO, new Map())).toBe("[x](../../../../current/fall-2026/a.md?q=1&lt=2)");
  });
  it("cats&dash.png is the file's name, as written", () => {
    expect(rewriteLinksForMove("![c](cats&dash.png)", FROM, TO, new Map())).toBe("![c](../../../../current/fall-2026/cats%26dash.png)");
    expect(linkTargets(FROM, "<img src=\"cats&dash.png\">")).toEqual(["current/fall-2026/cats&dash.png"]);
    const moved = new Map([["current/fall-2026/cats&dash.png", "private/files/cats&dash.png"]]);
    expect(retargetLinks("<img src=\"cats&dash.png\">", FROM, moved)).toBe("<img src=\"../../private/files/cats&dash.png\">");
  });
  it("an anchor written as a reference or an escape stays as written", () => {
    expect(rewriteLinksForMove("<a href=\"x.md&num;top&amp;y\">x</a>", FROM, TO, new Map())).toBe("<a href=\"../../../../current/fall-2026/x.md&num;top&amp;y\">x</a>");
    expect(rewriteLinksForMove("[x](x.md\\#top)", FROM, TO, new Map())).toBe("[x](../../../../current/fall-2026/x.md\\#top)");
  });
});
