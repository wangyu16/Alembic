import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, SITE_TYPES } from "./index";
import { pageKindOf, pagesOfKind, themePagesOf, websiteTheme } from "./page-kinds";
import { parseSiteType } from "./schema";
import { WorkingManifestV3Schema } from "../manifest-v3";

const def = SITE_TYPES.get(DEFAULT_SITE_TYPE)!.definition;

describe("the kinds of page and their pages (TH.2)", () => {
  it("[TH.2] a kind's pages are the files its definition places (a unit pattern with a slug, a site path), never a look-alike elsewhere", () => {
    const paths = ["study-guide/gases.md", "study-guide/atoms.md", "study-guide/gases.slides.md", "study-guide/Bad Name.md", "study-guide/sub/x.md",
      "slides/gases.slides.md", "private/study-guide/gases.md", "current/fall-2026/study-guide.md", "README.md", "concepts/course.md", "concepts/gases.md"];
    expect(pagesOfKind(def, "study-guide", paths)).toEqual(["study-guide/atoms.md", "study-guide/gases.md"]);
    expect(pagesOfKind(def, "slides", paths)).toEqual(["slides/gases.slides.md"]);
    expect(pagesOfKind(def, "readme", paths)).toEqual(["README.md"]);
    // concepts/course.md is the course map (a site document), not a chapter's concept map ("course" is a reserved slug).
    expect(pageKindOf(def, "concepts/course.md")?.id).toBe("course-map");
    expect(pagesOfKind(def, "no-such-kind", paths)).toEqual([]);
  });
  it("[TH.2] the course's themes per kind are kept under options.themes, ids only", () => {
    const m = { schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-11-26T00:00:00Z", units: [] };
    expect(WorkingManifestV3Schema.safeParse({ ...m, options: { themes: { "study-guide": "light-neat-3", slides: "sky" } } }).success).toBe(true);
    expect(WorkingManifestV3Schema.safeParse({ ...m, options: { themes: { "study-guide": "Light Neat" } } }).success).toBe(false);
    expect(WorkingManifestV3Schema.safeParse({ ...m, options: { themes: { "../x": "sky" } } }).success).toBe(false);
  });
});

describe("[WT-1] the website's theme (contract draft 17, owner 2026-12-05)", () => {
  // Independent of the vendored version: a type with no website theme (readme plain), and the same with one (readme front).
  const vendored = SITE_TYPES.get(DEFAULT_SITE_TYPE)!.definition;
  const { theme: _vt, ...siteNoTheme } = vendored.website ?? {};
  const base = { ...vendored, documents: vendored.documents.map((d) => (d.id === "readme" ? { ...d, look: "plain" as const } : d)), website: siteNoTheme };
  const def = {
    ...base,
    documents: base.documents.map((d) => (d.id === "readme" ? { ...d, look: "front" as const } : d)),
    website: { ...siteNoTheme, theme: "study-guide" },
  };
  const paths = ["README.md", "study-guide/gases.md", "study-guide/atoms.md", "slides/gases.slides.md", "concepts/gases.md"];

  it("[WT-1a] a theme for the website's theme kind reaches its pages and every look-front page; any other kind only its own", () => {
    expect(themePagesOf(def, "study-guide", paths)).toEqual(["README.md", "study-guide/atoms.md", "study-guide/gases.md"]);
    expect(themePagesOf(def, "slides", paths)).toEqual(["slides/gases.slides.md"]);
    expect(themePagesOf(base, "study-guide", paths)).toEqual(["study-guide/atoms.md", "study-guide/gases.md"]);
  });
  it("[WT-1b] the website's theme is the course's theme of website.theme, else none", () => {
    expect(websiteTheme(def, { "study-guide": "light-academic-1", slides: "sky" })).toBe("light-academic-1");
    expect(websiteTheme(def, { slides: "sky" })).toBeUndefined();
    expect(websiteTheme(def, undefined)).toBeUndefined();
    expect(websiteTheme(base, { "study-guide": "light-academic-1" })).toBeUndefined();
  });
  it("[WT-1c] the definition's rules: website.theme names a themed md kind; a look-front kind needs website.theme", () => {
    expect(parseSiteType(def).ok).toBe(true);
    const bad = (website: Record<string, unknown>, docs = def.documents) => parseSiteType({ ...def, documents: docs, website: { ...(def.website ?? {}), ...website } });
    expect(bad({ theme: "slides" }).ok).toBe(false); // slides: not md
    expect(bad({ theme: "concept-map" }, def.documents.map((d) => (d.id === "concept-map" ? { ...d, look: "plain" as const } : d))).ok).toBe(false); // plain
    expect(bad({ theme: "nope" }).ok).toBe(false);
    expect(parseSiteType({ ...def, website: siteNoTheme }).ok).toBe(false); // a front kind without website.theme
  });
});
