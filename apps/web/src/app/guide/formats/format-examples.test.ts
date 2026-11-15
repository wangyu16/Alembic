/**
 * The Writing formats page shows a result beside every example: each example
 * on the page is one of the known examples, each known example is on the page,
 * every live one renders through @alembic/renderer without a math error, and
 * every picture the page shows is there.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@alembic/renderer";
import { FORMAT_EXAMPLES, LIVE_EXAMPLES } from "./format-examples";
import { generateStaticParams } from "./result/[theme]/[id]/route";

const PAGE = readFileSync(join(__dirname, "page.tsx"), "utf8");
const PUBLIC = join(__dirname, "..", "..", "..", "..", "public");

describe("writing formats page", () => {
  it("shows no example without its result (no bare source blocks)", () => {
    expect(PAGE).not.toMatch(/<GuideExample\b/);
    expect(PAGE).not.toMatch(/<pre\b/);
  });

  it("shows every known example exactly once, and only known ones", () => {
    const used = [...PAGE.matchAll(/<FormatExample\s+id="([^"]+)"/g)].map((m) => m[1]);
    expect(used.sort()).toEqual(FORMAT_EXAMPLES.map((e) => e.id).sort());
  });

  it("every live example renders to HTML, with no math errors, in both looks", () => {
    for (const e of LIVE_EXAMPLES) {
      const html = renderMarkdown(e.source);
      expect(html.trim(), e.id).not.toBe("");
      expect(html, e.id).not.toContain("katex-error");
    }
    const params = generateStaticParams();
    expect(params).toHaveLength(LIVE_EXAMPLES.length * 2);
  });

  it("every example drawn after the page opens has its pictures", () => {
    const pictured = FORMAT_EXAMPLES.filter((e) => !LIVE_EXAMPLES.includes(e));
    expect(pictured.length).toBeGreaterThan(0);
    for (const e of pictured) {
      const files = [...(e.picture ? [e.picture.dark.src, e.picture.light.src] : []), ...(e.slides ?? []).map((s) => s.src)];
      expect(files.length, e.id).toBeGreaterThan(0);
      for (const f of files) expect(existsSync(join(PUBLIC, f)), f).toBe(true);
    }
  });

  it("does not ask the teacher to type the settings lines", () => {
    expect(PAGE).not.toMatch(/nyml|uid:/);
  });
});
