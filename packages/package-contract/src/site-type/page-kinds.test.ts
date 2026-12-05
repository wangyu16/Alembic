import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, SITE_TYPES } from "./index";
import { pageKindOf, pagesOfKind } from "./page-kinds";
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
