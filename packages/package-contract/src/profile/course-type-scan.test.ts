/**
 * Every course follows its own type (docs/specs/v3/extension-seams-v3.md §6, ES-12): code with a course in hand asks
 * for that course's profile and definition (`profileFor(manifest)`, `siteTypeOf(manifest)`), never the default
 * type's. The default type's profile (`activeProfile`) and key (`DEFAULT_SITE_TYPE`) are used only where no course is
 * in hand; those places are pinned here with the reason, so a new use fails until someone has looked at it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../../..");
const SOURCES = ["apps", "packages"].flatMap((top) =>
  readdirSync(join(ROOT, top)).map((d) => join(ROOT, top, d, "src")).filter((d) => { try { return statSync(d).isDirectory(); } catch { return false; } }));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** The code without its comments (a comment may name the identifiers). */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

function users(identifier: string): string[] {
  const re = new RegExp(`\\b${identifier}\\b`);
  return SOURCES.flatMap((d) => walk(d)).filter((f) => re.test(code(readFileSync(f, "utf8")))).map((f) => relative(ROOT, f).split("\\").join("/")).sort();
}

/** The path rules of the contract: path-level, no course in hand (one placement for every course until the core reads definitions directly, SITE-TYPE-CONTRACT §14). */
const PATH_RULES = "path-level rule with no course in hand (the core's placement is one for every course until it reads definitions directly, SITE-TYPE-CONTRACT §14)";

const ACTIVE_PROFILE: Record<string, string> = {
  "packages/package-contract/src/profile/index.ts": "the profile module: defines it (the default type's profile)",
  "packages/package-contract/src/profile/test-exports.ts": "test-only access",
  "packages/package-contract/src/access.ts": PATH_RULES,
  "packages/package-contract/src/contract-v3.ts": PATH_RULES,
  "packages/package-contract/src/files.ts": `${PATH_RULES}; the figure kinds are Alembic's own list`,
  "packages/package-ops/src/chapter-parts.ts": "the default type's parts for callers with no course (tests); every course operation passes profileFor(m)",
  "packages/package-ops/src/upstream-v3.ts": "classifyNewPages' default for callers with no course (tests); the web passes the course's profile",
  "apps/web/src/lib/orz-editor/embedded-editor.tsx": "client editor: a pasted figure's suggested folder, with no course in hand; the write path checks the place",
};

const DEFAULT_TYPE: Record<string, string> = {
  "packages/package-contract/src/profile/index.ts": "the profile module (the default type's profile)",
  "packages/package-contract/src/site-type/index.ts": "defines it; siteTypeKeyOf reads a course with no `type` as the default type",
  "packages/package-contract/src/site-type/status.ts": PATH_RULES,
  "packages/package-contract/src/site-type/tasks.ts": "default definition for callers with no course (a new course's harness); courses pass their own",
  "packages/package-contract/src/site-type/website.ts": "default definition for callers with no course; Publish and the pages pass the course's own",
  "packages/package-ops/src/course-create-v3.ts": "a new course: the one place a course's type is chosen",
  "packages/package-ops/src/publisher.ts": "default definition of chapterSlugOf/unitOf for callers with no course (tests); Publish passes the course's own",
  "packages/package-ops/src/upstream-v3.ts": "ownSiteFile/licenceLabelOf defaults for callers with no course in hand; the adaptation passes the copy's own type",
  "apps/web/src/app/guide/_components/course-type.tsx": "the guide describes the default type (no course)",
  "apps/web/src/lib/try/guides.ts": "try mode describes the default type (no course)",
  "apps/web/src/app/workspace/v3-actions.ts": "a new course's release, before the course exists (it gets the default type)",
  "apps/web/src/lib/related-docs.ts": "default for the studio panel's remembered relation (a client view with no course); the course's own pages pass its type",
};

describe("every course follows its own type (extension-seams-v3 §6)", () => {
  it("[ES-12a] `activeProfile` is used only by the pinned places with no course in hand", () => {
    expect(users("activeProfile")).toEqual(Object.keys(ACTIVE_PROFILE).sort());
  });
  it("[ES-12b] `DEFAULT_SITE_TYPE` is used only by the pinned places with no course in hand", () => {
    expect(users("DEFAULT_SITE_TYPE")).toEqual(Object.keys(DEFAULT_TYPE).sort());
  });
  it("[ES-12c] the scan sees the code (self-check)", () => {
    expect(SOURCES.length).toBeGreaterThan(5);
    expect(users("profileFor")).toContain("packages/package-ops/src/course-ops.ts");
    expect(code("a // activeProfile\n/* DEFAULT_SITE_TYPE */ b")).not.toMatch(/activeProfile|DEFAULT_SITE_TYPE/);
  });
});
