/** Claim K1.6 (manifest part) of docs/specs/v3/package-contract-v3.md. */
import { describe, expect, it } from "vitest";
import { courseDetail, PublicManifestV3Schema, toPublicManifest, WorkingManifestV3Schema } from "./manifest-v3";

const working = {
  schemaVersion: 3,
  packageId: "pkg-abc",
  title: "General Chemistry",
  license: "CC-BY-4.0",
  createdAt: "2026-10-27T00:00:00Z",
  publicRepo: { owner: "yu", name: "genchem-oer" },
  privateRepo: { owner: "yu", name: "genchem-private" },
  chapters: [
    { slug: "atoms", title: "Atoms" },
    { slug: "gases", title: "Gases", mode: "draft" },
    { slug: "bonds", title: "Bonds" },
  ],
};

describe("manifest v3", () => {
  it("parses a working manifest; an older chapter mode is still read, and never published", () => {
    const m = WorkingManifestV3Schema.parse(working);
    expect(m.units[0]!.mode).toBeUndefined();
    expect(m.units[1]!.mode).toBe("draft");
    expect(toPublicManifest(m, new Set(m.units.map((c) => c.slug))).units.every((c) => !("mode" in c))).toBe(true);
  });

  it("[K1.53] settings name the units `units` and the type package's tools `harness`; older names are read and never written; the public copy is built field by field", () => {
    const m = WorkingManifestV3Schema.parse({ ...working, coursewerk: { version: "1.0.0" }, addons: ["course-website"], status: { "a.md": "completed" }, options: { editReturnsToDraft: true } });
    expect(m.units.map((c) => c.slug)).toEqual(working.chapters.map((c: { slug: string }) => c.slug));
    expect("chapters" in m).toBe(false);
    expect(m.harness).toEqual({ name: "coursewerk", version: "1.0.0" });
    expect("coursewerk" in m).toBe(false);
    const pub = toPublicManifest(m, new Set([m.units[0]!.slug]));
    expect(Object.keys(pub).sort()).toEqual(["createdAt", "harness", "license", "packageId", "schemaVersion", "title", "units"].sort());
    expect(pub.units).toHaveLength(1);
  });

  it("[FD-10] details are the site type's: older top-level ones move into details, the old model's fields are dropped", () => {
    const m = WorkingManifestV3Schema.parse({ ...working, description: "About.", audience: "First years", discipline: "chemistry", keywords: ["x"], courseContext: {} });
    expect(m.details).toEqual({ description: "About.", audience: "First years" });
    for (const k of ["description", "audience", "discipline", "keywords", "courseContext"]) expect(k in m, k).toBe(false);
    expect(courseDetail(m, "audience")).toBe("First years");
    // A licence is an id; which ones a course may use is checked against its type by the operations.
    expect(WorkingManifestV3Schema.parse({ ...working, license: "Some-Licence-1.0" }).license).toBe("Some-Licence-1.0");
  });

  it("rejects schemaVersion 2, the reserved slug and duplicate slugs", () => {
    expect(() => WorkingManifestV3Schema.parse({ ...working, schemaVersion: 2 })).toThrow();
    expect(() => WorkingManifestV3Schema.parse({ ...working, chapters: [{ slug: "course", title: "x" }] })).toThrow(/reserved/);
    expect(() =>
      WorkingManifestV3Schema.parse({ ...working, chapters: [{ slug: "a", title: "x" }, { slug: "a", title: "y" }] }),
    ).toThrow(/Duplicate/);
  });

  it("public manifest never names a repository and rejects unknown keys", () => {
    const { publicRepo: _a, privateRepo: _b, chapters, ...rest } = working;
    const noRepos = { ...rest, units: chapters }; // what Alembic writes (the public copy never carries older names)
    expect(() => PublicManifestV3Schema.parse(working)).toThrow();
    expect(() => PublicManifestV3Schema.parse({ ...noRepos, privateRepo: working.privateRepo })).toThrow();
    expect(() => PublicManifestV3Schema.parse({ ...noRepos, repos: { private: "genchem-private" } })).toThrow();
    expect(PublicManifestV3Schema.parse(noRepos).title).toBe("General Chemistry");
  });

  it("toPublicManifest keeps working order and only published chapters, without repos", () => {
    const pub = toPublicManifest(WorkingManifestV3Schema.parse(working), new Set(["bonds", "atoms"]));
    expect(pub.units.map((c) => c.slug)).toEqual(["atoms", "bonds"]);
    expect(JSON.stringify(pub)).not.toContain("genchem-private");
    expect("privateRepo" in pub).toBe(false);
  });
});
