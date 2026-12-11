/**
 * The generated block (family SITE-TYPE-CONTRACT draft 21, course-map-v3 §4.2). Adversarial: markers malformed,
 * duplicated, nested, reversed or outside the section; markers and headings inside code fences; the heading twice;
 * text outside the markers untouched byte for byte (CRLF too); titles that try to be Markdown, HTML or a marker;
 * block ids kept with their chapter; regeneration idempotent; edits inside the region noticed.
 */
import { describe, expect, it } from "vitest";
import {
  adoptGeneratedBlock, escapeGeneratedTitle, findGeneratedRegion, generatedLines, generatedUpToDate, regenerate,
  GENERATED_CLOSE, GENERATED_OPEN,
} from "./generated-block";

const spec = { heading: "Chapter sequence", line: "{n}. **{slug}** — {title}" };
const units = [{ slug: "atoms", title: "Atoms" }, { slug: "gases", title: "Gases" }];
const doc = (inner: string, opts: { before?: string; after?: string } = {}) =>
  `{{nyml\nkind: document\nformat: 1\ntitle: Chem\nuid: d1\n}}\n\n# Course map\n\n## Summary\n\nA course.\n\n## Chapter sequence\n\n${opts.before ?? ""}${GENERATED_OPEN}\n${inner}${GENERATED_CLOSE}\n${opts.after ?? "\n## Key terms\n\n- **atom**\n"}`;

/** Everything outside the region (the lines before the start marker and from the end marker on). */
function outside(text: string): string {
  const lines = text.split("\n");
  const o = lines.findIndex((l) => l.replace(/\r$/, "") === GENERATED_OPEN);
  const c = lines.findIndex((l) => l.replace(/\r$/, "") === GENERATED_CLOSE);
  return [...lines.slice(0, o + 1), ...lines.slice(c)].join("\n");
}

describe("[GB.1] the region: exactly one well-formed pair under the heading", () => {
  it("found", () => {
    expect(findGeneratedRegion(doc("1. **atoms** — Atoms\n"), spec.heading)).toMatchObject({ state: "ok" });
  });
  it("no heading and no marker: no-heading; heading without markers: no-markers", () => {
    expect(findGeneratedRegion("# Map\n\n## Summary\n\nx\n", spec.heading)).toEqual({ state: "no-heading" });
    expect(findGeneratedRegion("# Map\n\n## Chapter sequence\n\n1. **a** — A\n", spec.heading)).toMatchObject({ state: "no-markers" });
  });
  it.each([
    ["start without end", `## Chapter sequence\n\n${GENERATED_OPEN}\n1. x\n`],
    ["end without start", `## Chapter sequence\n\n1. x\n${GENERATED_CLOSE}\n`],
    ["duplicated pairs", `## Chapter sequence\n\n${GENERATED_OPEN}\n${GENERATED_CLOSE}\n${GENERATED_OPEN}\n${GENERATED_CLOSE}\n`],
    ["nested", `## Chapter sequence\n\n${GENERATED_OPEN}\n${GENERATED_OPEN}\n1. x\n${GENERATED_CLOSE}\n`],
    ["reversed", `## Chapter sequence\n\n${GENERATED_CLOSE}\n1. x\n${GENERATED_OPEN}\n`],
    ["another source", `## Chapter sequence\n\n<!-- generated: terms -->\n1. x\n${GENERATED_CLOSE}\n`],
    ["a broken marker", `## Chapter sequence\n\n<!-- generated chapters -->\n1. x\n${GENERATED_CLOSE}\n`],
    ["a marker in another section", `## Summary\n\n${GENERATED_OPEN}\n\n## Chapter sequence\n\n${GENERATED_OPEN}\n1. x\n${GENERATED_CLOSE}\n`],
    ["markers without the heading", `## Chapters\n\n${GENERATED_OPEN}\n1. x\n${GENERATED_CLOSE}\n`],
  ])("malformed: %s → left untouched, said why", (_n, text) => {
    const r = findGeneratedRegion(text, spec.heading);
    expect(r.state).toBe("malformed");
    expect((r as { why: string }).why).toMatch(/\w/);
    // and regenerating changes nothing
    expect(regenerate(text, spec, units).state).toBe("malformed");
  });
  it("the heading twice is refused", () => {
    const t = `## Chapter sequence\n\n${GENERATED_OPEN}\n${GENERATED_CLOSE}\n\n## Chapter sequence\n\nx\n`;
    expect(findGeneratedRegion(t, spec.heading)).toEqual({ state: "two-headings" });
    expect(adoptGeneratedBlock(t, spec, units)).toMatchObject({ ok: false, why: expect.stringMatching(/twice/) });
  });
  it("markers and headings inside a code fence don't count", () => {
    const fenced = "```md\n## Chapter sequence\n" + GENERATED_OPEN + "\n" + GENERATED_CLOSE + "\n```\n";
    expect(findGeneratedRegion(`# Map\n\n${fenced}`, spec.heading)).toEqual({ state: "no-heading" });
    // a real block beside a fenced example of one: the real one is used, the example untouched
    const t = doc("1. **atoms** — Atoms\n", { after: `\n## Notes\n\n${fenced}` });
    const r = regenerate(t, spec, units);
    expect(r).toMatchObject({ state: "written" });
    expect((r as { text: string }).text.endsWith(fenced)).toBe(true);
  });
  it("matching is exact and case-sensitive; a block id on the heading is not its text", () => {
    expect(findGeneratedRegion(`## chapter sequence\n\n${GENERATED_OPEN}\n${GENERATED_CLOSE}\n`, spec.heading).state).toBe("malformed");
    expect(findGeneratedRegion(`## Chapter sequence {{attrs[#blk-abc12345]}}\n\n${GENERATED_OPEN}\n${GENERATED_CLOSE}\n`, spec.heading).state).toBe("ok");
  });
});

describe("[GB.2] regeneration writes only the region", () => {
  it("lines in order, {n} 1-based; outside the markers byte for byte", () => {
    const t = doc("1. **old** — Old\nsome edit\n");
    const r = regenerate(t, spec, units);
    expect(r.state).toBe("written");
    const next = (r as { text: string }).text;
    expect(next).toContain(`${GENERATED_OPEN}\n1. **atoms** — Atoms\n2. **gases** — Gases\n${GENERATED_CLOSE}`);
    expect(outside(next)).toBe(outside(t));
  });
  it("CRLF files stay CRLF, outside untouched", () => {
    const t = doc("1. **atoms** — Atoms\n").replace(/\n/g, "\r\n");
    const r = regenerate(t, spec, [{ slug: "atoms", title: "Atoms and ions" }]);
    const next = (r as { text: string }).text;
    expect(next).toContain(`1. **atoms** — Atoms and ions\r\n${GENERATED_CLOSE}\r\n`);
    expect(outside(next)).toBe(outside(t));
    expect(next.replace(/\r\n/g, "").includes("\n")).toBe(false);
  });
  it("idempotent: a second run changes nothing", () => {
    const once = (regenerate(doc(""), spec, units) as { text: string }).text;
    const twice = regenerate(once, spec, units);
    expect(twice).toMatchObject({ state: "written", changed: false, replaced: false });
    expect((twice as { text: string }).text).toBe(once);
    expect(generatedUpToDate(once, spec, units)).toBe(true);
  });
  it("block ids stay with their chapter through a rename and a move; a removed chapter's id goes, never reused", () => {
    const t = doc("1. **atoms** — Atoms {{attrs[#blk-aaaa1111]}}\n2. **gases** — Gases {{attrs[#blk-bbbb2222]}}\n");
    const moved = (regenerate(t, spec, [{ slug: "gases", title: "Gases!" }, { slug: "atoms", title: "Atoms" }]) as { text: string }).text;
    expect(moved).toContain("1. **gases** — Gases\\! {{attrs[#blk-bbbb2222]}}\n2. **atoms** — Atoms {{attrs[#blk-aaaa1111]}}");
    const removed = (regenerate(moved, spec, [{ slug: "atoms", title: "Atoms" }, { slug: "liquids", title: "Liquids" }]) as { text: string }).text;
    expect(removed).toContain("1. **atoms** — Atoms {{attrs[#blk-aaaa1111]}}\n2. **liquids** — Liquids\n");
    expect(removed).not.toContain("blk-bbbb2222");
  });
  it("edits inside the region are noticed (compared with what the chapters before gave), an added block id is not an edit", () => {
    const before = [{ slug: "atoms", title: "Atoms" }];
    const clean = (regenerate(doc(""), spec, before) as { text: string }).text;
    expect(regenerate(clean, spec, units, before)).toMatchObject({ replaced: false, changed: true });
    const withId = clean.replace("— Atoms", "— Atoms {{attrs[#blk-cccc3333]}}");
    expect(regenerate(withId, spec, units, before)).toMatchObject({ replaced: false });
    const edited = clean.replace("1. **atoms** — Atoms", "1. **atoms** — Atoms (my note: start with Dalton)");
    expect(regenerate(edited, spec, units, before)).toMatchObject({ replaced: true });
  });
});

describe("[GB.3] titles are plain text", () => {
  it.each([
    ["<script>alert(1)</script>", "\\<script\\>alert(1)\\</script\\>"],
    ["**bold** and _it_", "\\*\\*bold\\*\\* and \\_it\\_"],
    ["[link](http://x)", "\\[link\\](http://x)"],
    ["{{attrs[#blk-zzzz9999]}}", "\\{\\{attrs\\[\\#blk-zzzz9999\\]\\}\\}"],
    ["a\nb c", "a b c"],
    ["$x$ & `code` | ~sub~ ^sup^ ==mark== #tag !img", "\\$x\\$ \\& \\`code\\` \\| \\~sub\\~ \\^sup\\^ \\=\\=mark\\=\\= \\#tag \\!img"],
  ])("%j", (title, escaped) => {
    expect(escapeGeneratedTitle(title)).toBe(escaped);
  });
  it("a title can't make a marker or end the region", () => {
    const evil = [{ slug: "x", title: `${GENERATED_CLOSE}` }, { slug: "y", title: `x\n${GENERATED_OPEN}\n## Injected` }];
    const t = (regenerate(doc(""), spec, evil) as { text: string }).text;
    expect(findGeneratedRegion(t, spec.heading).state).toBe("ok");
    expect(t.match(/^<!-- \/generated -->$/gm)).toHaveLength(1);
    expect(t).not.toMatch(/^## Injected/m);
    // and it reads back as the same chapters (regenerating again changes nothing)
    expect(regenerate(t, spec, evil)).toMatchObject({ changed: false });
  });
  it("the definition's line decides the shape", () => {
    expect(generatedLines(units, "- {title} ({slug})")).toEqual(["- Atoms (atoms)", "- Gases (gases)"]);
  });
});

describe("[GB.4] the first time: only on the teacher's confirmation, with before and after", () => {
  it("wraps the section's list: the list is replaced, the rest of the section and the page stay", () => {
    const t = "# Map\n\n## Chapter sequence\n\n*Numbered, in order.*\n\n1. **atoms** — Atoms: start with Dalton\n   more about it\n2. **gases** — Gases\n\nAfter the list.\n\n## Key terms\n\n- **atom**\n";
    const r = adoptGeneratedBlock(t, spec, units);
    expect(r).toMatchObject({ ok: true, how: "wrap", changed: true });
    const next = (r as { text: string }).text;
    expect(next).toBe(`# Map\n\n## Chapter sequence\n\n*Numbered, in order.*\n\n${GENERATED_OPEN}\n1. **atoms** — Atoms\n2. **gases** — Gases\n${GENERATED_CLOSE}\n\nAfter the list.\n\n## Key terms\n\n- **atom**\n`);
    expect((r as { before: string }).before).toContain("start with Dalton");
    expect((r as { after: string }).after).not.toContain("start with Dalton");
  });
  it("a section without a list gets the block under its heading; nothing else moves", () => {
    const t = "# Map\n\n## Chapter sequence\n\n*Numbered.*\n\n## Key terms\n";
    const next = (adoptGeneratedBlock(t, spec, units) as { text: string }).text;
    expect(next).toBe(`# Map\n\n## Chapter sequence\n\n${GENERATED_OPEN}\n1. **atoms** — Atoms\n2. **gases** — Gases\n${GENERATED_CLOSE}\n\n*Numbered.*\n\n## Key terms\n`);
  });
  it("without the heading: the heading and the list are added at the end", () => {
    const r = adoptGeneratedBlock("# Map\n\nText.\n", spec, units);
    expect(r).toMatchObject({ ok: true, how: "add" });
    expect((r as { text: string }).text).toBe(`# Map\n\nText.\n\n## Chapter sequence\n\n${GENERATED_OPEN}\n1. **atoms** — Atoms\n2. **gases** — Gases\n${GENERATED_CLOSE}\n`);
  });
  it("markers already there: brought up to date; up to date already: nothing to change", () => {
    const t = (regenerate(doc(""), spec, units) as { text: string }).text;
    expect(adoptGeneratedBlock(t, spec, units)).toMatchObject({ ok: true, changed: false, how: "update" });
    expect(adoptGeneratedBlock(doc("1. stale\n"), spec, units)).toMatchObject({ ok: true, changed: true, how: "update" });
  });
  it("broken markers: refused in plain words", () => {
    expect(adoptGeneratedBlock(`## Chapter sequence\n\n${GENERATED_OPEN}\n`, spec, units)).toMatchObject({ ok: false, why: expect.stringMatching(/no end marker/) });
  });
});

describe("[GB.5] rendered by orz-markdown, a title is text", () => {
  it("no tag, emphasis, link markup, directive or marker comes out of a title", async () => {
    const { md } = await import("orz-markdown");
    const evil = ["<script>alert(1)</script>", "**bold** _it_", "[x](javascript:alert(1))", "{{attrs[#blk-zzzz9999]}}", `${GENERATED_CLOSE}`, "<img src=x onerror=alert(1)>"];
    const t = (regenerate(doc(""), spec, evil.map((title, k) => ({ slug: `s${k}`, title }))) as { text: string }).text;
    const html = md.render(t.slice(t.indexOf(GENERATED_OPEN), t.indexOf(GENERATED_CLOSE) + GENERATED_CLOSE.length));
    expect(html).not.toMatch(/<script|<img|<em>|href="javascript|id="blk-zzzz9999"/);
    expect(html.match(/<strong>/g)).toHaveLength(evil.length); // only each line's slug
    expect(html.match(/<!-- \/generated -->/g)).toHaveLength(1);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
