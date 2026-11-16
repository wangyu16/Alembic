import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, definitionOf, SITE_TYPES, siteType, siteTypeKeyOf, siteTypeOf, UnknownCourseType } from ".";
import { activeProfile, profileFor, unitPartForPath } from "../profile";
import { WorkingManifestV3Schema } from "../manifest-v3";

const base = { schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", units: [] };

describe("every course follows its own type (extension-seams-v3 §6)", () => {
  it("[ES-12d] a course with no type, or the default type, gets exactly today's profile and definition", () => {
    for (const m of [null, undefined, {}, { type: undefined }, { type: DEFAULT_SITE_TYPE }]) {
      expect(siteTypeKeyOf(m)).toBe(DEFAULT_SITE_TYPE);
      expect(profileFor(m)).toBe(activeProfile);
      expect(definitionOf(m)).toBe(siteType(DEFAULT_SITE_TYPE).definition);
    }
    expect(siteTypeOf({ type: "oer-course@1" })).toBe(SITE_TYPES.get("oer-course@1"));
  });

  it("[ES-12e] a course naming a type Alembic doesn't carry is refused with a plain sentence, never read as the default", () => {
    for (const type of ["other-type@1", "oer-course@2"]) {
      expect(() => profileFor({ type })).toThrow(UnknownCourseType);
      expect(() => siteTypeOf({ type })).toThrow(UnknownCourseType);
      try { siteTypeOf({ type }); } catch (e) {
        expect((e as UnknownCourseType).plain).toMatch(new RegExp(`course type “${type}”`));
        expect((e as UnknownCourseType).plain).not.toMatch(/alembic\.json|manifest|site type/i);
      }
    }
  });

  it("[ES-12f] the manifest reads a course's details and reserved slugs by its own type; an unknown type lifts none of the default's", () => {
    const desc = siteType(DEFAULT_SITE_TYPE).definition.details?.[0]?.id;
    expect(desc).toBeTruthy();
    {
      expect(WorkingManifestV3Schema.parse({ ...base, [desc!]: "About" }).details).toEqual({ [desc!]: "About" });
      expect(WorkingManifestV3Schema.parse({ ...base, type: "other-type@1", [desc!]: "About" }).details).toBeUndefined();
    }
    const reserved = activeProfile.reservedUnitSlugs[0];
    expect(reserved).toBe("course");
    {
      const r = WorkingManifestV3Schema.safeParse({ ...base, units: [{ slug: reserved!, title: "X" }] });
      expect(r.success).toBe(false);
      expect(!r.success && r.error.issues[0]?.path).toEqual(["units", 0, "slug"]);
      // An unknown type has no reserved slugs here (the course is refused where it is used).
      expect(WorkingManifestV3Schema.safeParse({ ...base, type: "other-type@1", units: [{ slug: reserved!, title: "X" }] }).success).toBe(true);
    }
  });

  it("[ES-12g] a unit part is found by the course's own profile", () => {
    const p = activeProfile.unitParts[0]!;
    expect(unitPartForPath(p.path("gases"), profileFor({}))).toEqual({ part: p.id, slug: "gases" });
  });
});
