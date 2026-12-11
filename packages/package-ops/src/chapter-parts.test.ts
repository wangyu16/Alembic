import { describe, expect, it } from "vitest";
import { WorkingManifestV3Schema } from "@alembic/package-contract";
import { addChapters, MAX_NEW_CHAPTERS } from "./chapter-parts";

const m = WorkingManifestV3Schema.parse({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "C", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", chapters: [{ slug: "gases", title: "Gases", mode: "package" }] });

describe("adding chapters (RC.26)", () => {
  it("[RC.26] several chapters are added at once, in order, as drafts, with slugs that never collide (existing, repeated, reserved, non-Latin titles)", () => {
    const { manifest, added } = addChapters(m, ["Gases", "", "  Thermo   chemistry ", "Gases", "化学", "化学", "Course"]);
    expect(added.map((a) => a.slug)).toEqual(["gases-2", "thermo-chemistry", "gases-3", "chapter-1", "chapter-1-2", "course-chapter"]);
    expect(added[1]!.title).toBe("Thermo chemistry");
    expect(manifest.units.slice(1).every((c) => !("mode" in c))).toBe(true); // chapter modes are retired (page status instead)
    expect(manifest.units[0]).toEqual(m.units[0]);
    expect(new Set(manifest.units.map((c) => c.slug)).size).toBe(manifest.units.length);
  });
  it("[RC.26] a pasted list longer than the limit is refused, not cut silently", () => {
    expect(() => addChapters(m, Array.from({ length: MAX_NEW_CHAPTERS + 1 }, (_, i) => `Chapter ${i}`))).toThrow(RangeError);
  });
});

describe("adding a chapter at a given place (audit round 6 C, D)", () => {
  it("the place is used as given (an original's chapter keeps its own); a place already used adds nothing; a reserved or bad one is refused", () => {
    expect(addChapters(m, ["Chemical Kinetics"], { slugs: ["kinetics"] }).added).toEqual([{ slug: "kinetics", title: "Chemical Kinetics" }]);
    expect(addChapters(m, ["Gases"], { slugs: ["gases"] }).added).toEqual([]);
    expect(() => addChapters(m, ["Course"], { slugs: ["course"] })).toThrow(RangeError);
    expect(() => addChapters(m, ["X"], { slugs: ["Not A Slug"] })).toThrow(RangeError);
    expect(() => addChapters(m, ["X", "Y"], { slugs: ["x"] })).toThrow(RangeError);
  });
});

