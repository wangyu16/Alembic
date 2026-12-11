/**
 * The guide (2026-10-29 rewrite for workspace v3): every page in the nav
 * exists, every link into the guide anywhere in the web app points at a page
 * that exists, every screenshot it shows is there, and the words educators
 * read carry no developer vocabulary or retired 0.x concepts.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { GUIDE_GROUPS, GUIDE_ORDER, guideNeighbours } from "./guide-nav";

const APP = join(__dirname, "..");
const GUIDE = __dirname;
const PUBLIC = join(__dirname, "..", "..", "..", "public");
const walk = (d: string, out: string[] = []): string[] => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
  }
  return out;
};

/** The text a reader sees: JSX text and string literals, without imports, class names and code identifiers. */
const readerText = (src: string): string =>
  src
    .replace(/^import .*$/gm, "")
    .replace(/className="[^"]*"/g, "")
    .replace(/\b(?:slug|href|src|key)=(?:"[^"]*"|\{[^}]*\})/g, "")
    .replace(/function \w+|<\/?[A-Z]\w*|\b[A-Z]\w*Vignette\b|\w+\.slug\b/g, "");

describe("guide", () => {
  it("has a page for every entry in the nav, and prev/next walks them all", () => {
    const pages = GUIDE_GROUPS.flatMap((g) => g.pages);
    expect(pages.length).toBeGreaterThan(5);
    for (const p of pages) expect(existsSync(join(APP, p.href, "page.tsx")), p.href).toBe(true);
    expect(guideNeighbours(GUIDE_ORDER[0]!.slug).prev).toBeNull();
    expect(guideNeighbours(GUIDE_ORDER[GUIDE_ORDER.length - 1]!.slug).next).toBeNull();
  });

  it("every link into the guide anywhere in the web app points at an existing page or picture", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const f of walk(APP)) {
      for (const m of readFileSync(f, "utf8").matchAll(/["'`](\/guide(?:\/[a-z0-9-]+)*(?:\.[a-z]+)?)["'`#?]/g)) {
        const target = m[1]!;
        seen++;
        const ok = /\.[a-z]+$/.test(target) ? existsSync(join(PUBLIC, target)) : existsSync(join(APP, target, "page.tsx"));
        if (!ok) missing.push(`${f.slice(APP.length + 1)} → ${target}`);
      }
    }
    expect(seen).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it("speaks to educators: no developer words or retired concepts in what a reader sees", () => {
    const banned = /\b(?:repo|repos|commit\w*|branch\w*|merge\w*|SHA|deploy\w*|server\w*|slug\w*|blueprint\w*|permalink\w*|trial|package\w*)\b/i;
    const offenders: string[] = [];
    for (const f of walk(GUIDE)) {
      if (f.endsWith("guide-nav.ts") || f.includes("_components")) continue; // code, not reading
      readerText(readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
        if (banned.test(line)) offenders.push(`${f.slice(GUIDE.length + 1)}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("no Git words anywhere a teacher reads in the guide, the front page or try mode (GitHub may be named)", () => {
    // "All repositories" is GitHub's own label on its install page, which the Quick start names so it can be found.
    const git = /\b(?:git|repo|repos|repositor(?:y|ies)|commit\w*|branch\w*|merge[sd]?|merging|push(?:ed|es|ing)?|pull(?:ed|s|ing)?|pull requests?|fork\w*|clone\w*|rebase\w*|checkout|SHA|force-push\w*)\b/i;
    const strip = (src: string) =>
      readerText(src)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "")
        .replace(/All repositories/g, "");
    const files = [
      ...walk(GUIDE).filter((f) => !f.includes("_components") && !f.endsWith("guide-nav.ts")),
      join(APP, "page.tsx"),
      ...walk(join(APP, "try")),
    ];
    const offenders: string[] = [];
    for (const f of files) {
      strip(readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
        if (git.test(line)) offenders.push(`${f.slice(APP.length + 1)}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    for (const g of GUIDE_GROUPS) {
      for (const t of [g.label, g.caption, ...g.pages.flatMap((p) => [p.title, p.blurb])]) if (git.test(t)) offenders.push(`guide-nav: ${t}`);
    }
    expect(files.length).toBeGreaterThan(15);
    expect(offenders).toEqual([]);
  });

  it("describes today's flow: no retired course-plan approval or chapter draft/ready mode", () => {
    const retired = /\b(?:five parts|course plans?|mark(?:ed|s)? (?:the )?(?:chapter )?ready|approv\w* (?:the|its|course) plan|Approve it as it is now|Publish anyway|answer keys?)\b/i;
    const offenders: string[] = [];
    for (const f of walk(GUIDE)) {
      if (f.includes("_components")) continue;
      readerText(readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
        if (retired.test(line)) offenders.push(`${f.slice(GUIDE.length + 1)}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("names no retired place or control: the course list, the course home with Settings, This semester and conversations replaced them (course-map-v3, assistant-sessions-v3, file-drive-v3)", () => {
    // The old overview and its tabs, its "Course options" and buttons, the outline, Assets, the semester home page,
    // the Sources page, the Private tab's flat list, and the one-shot assistant's entry points.
    const retired =
      /\b(?:course options?|course overview|the overview|overview(?:’s|'s)? (?:tabs?|files)|course outline|the outline|course-wide files|Assets\b|home\.md|a home page you arrange|semester home page|Sources page|old Sources|Private tab|tab of the course|Edit chapters|Ask about the whole course|Start every document<|Choose files|the clock with an arrow|the sliders|the laptop button)/i;
    const offenders: string[] = [];
    for (const f of walk(GUIDE)) {
      if (f.includes("_components")) continue;
      readerText(readFileSync(f, "utf8")).split("\n").forEach((line, i) => {
        if (retired.test(line)) offenders.push(`${f.slice(GUIDE.length + 1)}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    for (const g of GUIDE_GROUPS) {
      for (const t of [g.label, g.caption, ...g.pages.flatMap((p) => [p.title, p.blurb])]) if (retired.test(t)) offenders.push(`guide-nav: ${t}`);
    }
    expect(offenders).toEqual([]);
    // The test itself catches them: each retired phrase, as the old guide had it.
    for (const old of ["Course options", "the course overview", "Course outline", "Course-wide files", "listed under Assets", "home.md", "The old Sources page", "The Private tab", "Edit chapters", "Ask about the whole course"]) {
      expect(retired.test(old), old).toBe(true);
    }
  });

  it("hard-codes no course structure:a unit's document names and folders come from the site type definition", () => {
    const def = siteType(DEFAULT_SITE_TYPE).definition;
    // Multi-word labels only: single words such as "Slides" are also ordinary words for a format.
    const labels = def.documents.map((d) => d.label).filter((l) => /\s/.test(l));
    const folders = [...new Set(def.documents.map((d) => d.path.split("/")[0]!).filter((x) => !x.includes(".")))];
    expect(labels.length).toBeGreaterThan(0);
    const pattern = new RegExp(`(?:${labels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})|["'\`](?:${folders.join("|")})/`, "i");
    const offenders: string[] = [];
    for (const f of [...walk(GUIDE), ...walk(join(APP, "try")), ...walk(join(APP, "..", "lib", "try"))]) {
      if (f.includes("_components") || f.endsWith("interim-guides.ts") || f.endsWith("examples.ts")) continue;
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        if (!line.trim().startsWith("*") && !line.trim().startsWith("//") && pattern.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
