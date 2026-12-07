/**
 * Derived details and the two new definition fields (family SITE-TYPE-CONTRACT draft 21, course-map-v3 §4.1, §4.2).
 * Adversarial: a heading inside a code fence, the heading twice or missing, an empty section, a starter's hint in a
 * comment, markup and block ids, truncation at a word boundary within `max`; definitions that would take a detail from
 * a private or unit document, or declare a generated block where it can't be.
 */
import { describe, expect, it } from "vitest";
import { cutAtWord, derivedDetails, derivedValue, detailSourceOf, sectionPlainText } from "./derived-detail";
import { parseSiteType } from "./schema";
import { DEFAULT_SITE_TYPE, siteType } from "./index";
import { PublicManifestV3Schema, toPublicManifest, WorkingManifestV3Schema } from "../manifest-v3";

const map = (summary: string, extra = "") => `{{nyml\nkind: document\nformat: 1\ntitle: Chem\nuid: d1\n}}\n\n# Course map\n\n## Organizing question\n\nWhy?\n\n## Summary\n\n${summary}\n\n## Chapter sequence\n\n1. **a** — A\n${extra}`;

describe("[DD.1] the section as plain text", () => {
  it("markup, links, block ids and comments removed; paragraphs kept", () => {
    const t = map("This **course** follows [matter](https://x) from _atoms_ to `gases`. {{attrs[#blk-abcd1234]}}\n\n<!-- The course's story in a short paragraph. -->\nA second paragraph\nover two lines.");
    expect(sectionPlainText(t, "Summary")).toBe("This course follows matter from atoms to gases.\n\nA second paragraph over two lines.");
  });
  it("a starter whose hint is a comment gives nothing", () => {
    expect(sectionPlainText(map("<!--\nThe course's story in a short paragraph:\nit becomes the description.\n-->"), "Summary")).toBeNull();
  });
  it("missing, twice, or empty: nothing", () => {
    expect(sectionPlainText(map("Text"), "Overview")).toBeNull();
    expect(sectionPlainText(`${map("One")}\n## Summary\n\nTwo\n`, "Summary")).toBeNull();
    expect(sectionPlainText(map(""), "Summary")).toBeNull();
    expect(sectionPlainText(map("Text"), "summary")).toBeNull();
  });
  it("a heading inside a code fence neither starts nor ends the section; code is left out", () => {
    const t = `# M\n\n\`\`\`md\n## Summary\nfake\n\`\`\`\n\n## Summary\n\nReal one.\n\n\`\`\`\n## Next\ncode\n\`\`\`\n\nStill the summary.\n\n## Next\n\nother\n`;
    expect(sectionPlainText(t, "Summary")).toBe("Real one.\n\nStill the summary.");
  });
  it("a level-3 heading stays inside the section (its words kept); level 2 ends it", () => {
    expect(sectionPlainText("## Summary\n\nA.\n\n### More\n\nB.\n\n## Other\n\nC.\n", "Summary")).toBe("A.\n\nMore\n\nB.");
  });
  it("math blocks and tables are left out; list items keep their words", () => {
    expect(sectionPlainText("## Summary\n\n$$\nx^2\n$$\n\n| a | b |\n|---|---|\n\n- one\n- two\n", "Summary")).toBe("one two");
  });
  it("HTML can't come through", () => {
    expect(sectionPlainText("## Summary\n\nHi <script>alert(1)</script> <b>there</b>\n", "Summary")).toBe("Hi alert(1) there");
  });
});

describe("[DD.2] cut at the detail's max at a word boundary", () => {
  it("within max, with an ellipsis", () => {
    const s = "one two three four five six";
    for (let max = 2; max <= s.length + 2; max++) {
      const out = cutAtWord(s, max);
      expect(out.length).toBeLessThanOrEqual(max);
      if (s.length > max) expect(out.endsWith("…")).toBe(true);
    }
    expect(cutAtWord(s, 12)).toBe("one two…");
    expect(cutAtWord(s, 100)).toBe(s);
  });
  it("one long word is cut inside; a surrogate pair is never split", () => {
    expect(cutAtWord("a".repeat(50), 10)).toBe(`${"a".repeat(9)}…`);
    expect(cutAtWord(`${"x".repeat(8)}😀😀`, 10).includes("\uD83D…")).toBe(false);
  });
  it("derivedValue: a line detail on one line, cut", () => {
    expect(derivedValue(map("First para.\n\nSecond para."), "Summary", 2000, "line")).toBe("First para. Second para.");
    expect(derivedValue(map("word ".repeat(100)), "Summary", 30)!.length).toBeLessThanOrEqual(30);
    expect(derivedValue(null, "Summary", 30)).toBeNull();
  });
});

describe("[DD.3] the definition's fields (draft 21)", () => {
  const vendored = siteType(DEFAULT_SITE_TYPE).definition;
  const withFields = (patch: (d: Record<string, unknown>) => void) => {
    const d = structuredClone(vendored) as unknown as Record<string, unknown>;
    patch(d);
    return parseSiteType(d);
  };
  const docs = (d: Record<string, unknown>) => d.documents as Array<Record<string, unknown>>;
  const details = (d: Record<string, unknown>) => d.details as Array<Record<string, unknown>>;
  it("the vendored definition (dev.11) declares the description from the course map's Summary; without the fields nothing is derived", () => {
    expect(parseSiteType(vendored).ok).toBe(true);
    expect(derivedDetails(vendored)).toEqual([expect.objectContaining({ heading: "Summary", docLabel: "Course map" })]);
    const bare = withFields((d) => { for (const x of details(d)) delete x.from; for (const x of docs(d)) delete x.generated; });
    expect(bare.ok).toBe(true);
    expect(bare.ok && derivedDetails(bare.def)).toEqual([]);
  });
  it("accepted: the description from the course map's Summary; the chapter list generated in it", () => {
    const r = withFields((d) => {
      details(d).find((x) => x.id === "description")!.from = { doc: "course-map", heading: "Summary" };
      docs(d).find((x) => x.id === "course-map")!.generated = { heading: "Chapter sequence", line: "{n}. **{slug}** — {title}" };
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(derivedDetails(r.def)).toEqual([expect.objectContaining({ path: "concepts/course.md", heading: "Summary", docLabel: "Course map" })]);
  });
  it.each([
    ["from a unit document", (d: Record<string, unknown>) => { details(d)[0]!.from = { doc: "concept-map", heading: "Summary" }; }, /not a site document/],
    ["from an unknown document", (d: Record<string, unknown>) => { details(d)[0]!.from = { doc: "nope", heading: "Summary" }; }, /not a site document/],
    ["from a private document", (d: Record<string, unknown>) => {
      docs(d).push({ id: "secret", scope: "site", label: "Secret", path: "private/instructor/secret.md", format: "md", group: "course" });
      details(d)[0]!.from = { doc: "secret", heading: "Summary" };
    }, /private/],
    ["a heading with #", (d: Record<string, unknown>) => { details(d)[0]!.from = { doc: "course-map", heading: "## Summary" }; }, /heading/],
    ["a web address from a page", (d: Record<string, unknown>) => { details(d).push({ id: "home", label: "Home", type: "url", max: 200, from: { doc: "course-map", heading: "Summary" } }); }, /web address/],
    ["generated on a unit document", (d: Record<string, unknown>) => { docs(d)[0]!.generated = { heading: "X", line: "{slug}" }; }, /only a site md document/],
    ["a line without {slug}", (d: Record<string, unknown>) => { docs(d).find((x) => x.id === "course-map")!.generated = { heading: "X", line: "{n}. {title}" }; }, /\{slug\} exactly once/],
    ["an unknown placeholder", (d: Record<string, unknown>) => { docs(d).find((x) => x.id === "course-map")!.generated = { heading: "X", line: "{slug} {unit}" }; }, /only use/],
    ["a line that is a comment", (d: Record<string, unknown>) => { docs(d).find((x) => x.id === "course-map")!.generated = { heading: "X", line: "<!-- {slug} -->" }; }, /one plain line/],
    ["two generated documents", (d: Record<string, unknown>) => {
      docs(d).find((x) => x.id === "course-map")!.generated = { heading: "X", line: "{slug}" };
      docs(d).find((x) => x.id === "readme")!.generated = { heading: "Y", line: "{slug}" };
    }, /only one document/],
  ])("refused: %s", (_n, patch, msg) => {
    const r = withFields(patch);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join("\n")).toMatch(msg);
  });
});

describe("[DD.4] the choice is stored in the working settings, never public", () => {
  const base = { schemaVersion: 3, packageId: "p1", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-12-06T00:00:00Z", units: [], details: { description: "Typed." } };
  it("detailSources: read; only typed | from", () => {
    const m = WorkingManifestV3Schema.parse({ ...base, detailSources: { description: "from" } });
    expect(detailSourceOf(m, "description")).toBe("from");
    expect(detailSourceOf(m, "subject")).toBe("typed");
    expect(WorkingManifestV3Schema.safeParse({ ...base, detailSources: { description: "page" } }).success).toBe(false);
  });
  it("the public manifest never carries it; Publish's details replace the typed ones", () => {
    const m = WorkingManifestV3Schema.parse({ ...base, detailSources: { description: "from" } });
    const pub = toPublicManifest(m, new Set(), new Map(), { description: "From the summary." });
    expect(pub.details).toEqual({ description: "From the summary." });
    expect(JSON.stringify(pub)).not.toContain("detailSources");
    expect(PublicManifestV3Schema.safeParse({ ...pub, detailSources: { description: "from" } }).success).toBe(false);
    expect(toPublicManifest(m, new Set()).details).toEqual({ description: "Typed." });
  });
});
