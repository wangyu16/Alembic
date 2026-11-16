/**
 * Every course follows its own type, and add-ons plug in through the registry (docs/specs/v3/extension-seams-v3.md
 * §6–§8): the operations take the course's own type, refuse one Alembic doesn't carry, write `addons` in the
 * contract's shape only on an add-on change, and keep every add-on's data.
 */
import { describe, expect, it } from "vitest";
import { activeProfile, siteType, DEFAULT_SITE_TYPE } from "@alembic/package-contract";
import { applyCourseOp, parseCourseOp } from "./course-ops";
import { planCourseImport } from "./course-import";
import { classifyPushedContent } from "./door-c";
import { chapterSlugOf, unitOf } from "./publisher";
import { pageName } from "./page-name";

const base = { schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", units: [{ slug: "gases", title: "Gases" }] };
const text = (m: object) => `${JSON.stringify(m)}\n`;
const uid = () => "doc-x";
const paths = new Set(["alembic.json", ...activeProfile.unitParts.filter((p) => activeProfile.requiredParts.includes(p.id)).map((p) => p.path("gases"))]);
const enc = (s: string) => new TextEncoder().encode(s);

describe("course operations follow the course's own type (ES-12)", () => {
  it("[ES-12h] a course naming a type Alembic doesn't carry is refused in plain words; nothing is written", () => {
    for (const op of [{ op: "renameChapter", slug: "gases", title: "Gas" }, { op: "setOption", option: "editReturnsToDraft", value: true }, { op: "addChapters", titles: ["Liquids"], startParts: true }] as const) {
      const r = applyCourseOp(text({ ...base, type: "other-type@1" }), paths, op as never, uid);
      expect(r).toEqual({ ok: false, reason: expect.stringMatching(/course type “other-type@1”.*Nothing was changed/) });
    }
    // The same operations on a course with no type, or the default type, work as before.
    for (const type of [undefined, DEFAULT_SITE_TYPE]) {
      expect(applyCourseOp(text({ ...base, ...(type ? { type } : {}) }), paths, { op: "renameChapter", slug: "gases", title: "Gas" }, uid).ok).toBe(true);
    }
  });

  it("[ES-12i] a licence or detail is checked against the course's own type when the course is in hand", () => {
    const def = siteType(DEFAULT_SITE_TYPE).definition;
    const lic = def.licences!.choices[0]!.id;
    expect(parseCourseOp({ op: "setLicense", license: lic }, def)).toEqual({ op: "setLicense", license: lic });
    expect(parseCourseOp({ op: "setLicense", license: "Not-A-Licence" }, def)).toBeNull();
    expect(parseCourseOp({ op: "setLicense", license: "Not-A-Licence" })).toBeNull();
    expect(parseCourseOp({ op: "setCourseDetails", details: { "no-such-detail": "x" } }, def)).toBeNull();
  });

  it("[ES-12j] importing a package that names a type Alembic doesn't carry is refused; none: the default type", () => {
    const files = new Map([["alembic.json", enc(JSON.stringify({ title: "X", type: "other-type@1", units: [] }))]]);
    expect(planCourseImport({ files, packageId: "pkg-b" })).toEqual({ ok: false, problems: [expect.stringMatching(/course type “other-type@1”/)] });
    const plain = planCourseImport({ files: new Map([["alembic.json", enc(JSON.stringify({ title: "X", units: [] }))]]), packageId: "pkg-b" });
    expect(plain.ok && plain.plan.manifest.type).toBe(DEFAULT_SITE_TYPE);
  });

  it("[ES-12k] a push to a course of a type Alembic doesn't carry is undone whole (nothing can be checked by another type's rules)", () => {
    const m = text({ ...base, type: "other-type@1" });
    const v = classifyPushedContent({ files: [{ path: "study-guide/gases.md", status: "modified", bytes: enc("# Gases\n") }], manifestBefore: m, manifestAfter: m, pathsAfter: paths, pusherIsOwner: true });
    expect(v.undo.map((u) => u.path)).toEqual(["study-guide/gases.md"]);
    const ok = classifyPushedContent({ files: [{ path: "study-guide/gases.md", status: "modified", bytes: enc("# Gases\n") }], manifestBefore: text(base), manifestAfter: text(base), pathsAfter: paths, pusherIsOwner: true });
    expect(ok.undo).toEqual([]);
  });

  it("[ES-12l] Publish's unit rules take the course's definition; a page name says only the file for an unknown type", () => {
    const def = siteType(DEFAULT_SITE_TYPE).definition;
    expect(chapterSlugOf("study-guide/gases.md", def)).toBe(chapterSlugOf("study-guide/gases.md"));
    expect(unitOf("study-guide/gases.md", new Set(["gases"]), new Set(), def)).toEqual({ kind: "chapter", slug: "gases" });
    expect(pageName("README.md", null, {})).toBe(pageName("README.md"));
    expect(pageName("study-guide/gases.md", [{ slug: "gases", title: "Gases" }], { type: "other-type@1" })).toBe("Gases");
  });
});

describe("add-ons through the registry (ES-13, ES-15)", () => {
  it("[ES-13d] setAddon accepts any registered add-on and no other", () => {
    expect(parseCourseOp({ op: "setAddon", addon: "course-website", on: true })).toEqual({ op: "setAddon", addon: "course-website", on: true });
    expect(parseCourseOp({ op: "setAddon", addon: "future-addon", on: true })).toBeNull();
  });

  it("[ES-13e] a course nobody switches an add-on on keeps `addons` in its old shape; switching off writes the new shape and keeps unknown ids", () => {
    const old = { ...base, addons: ["course-website", "future-addon"], terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" };
    const renamed = applyCourseOp(text(old), paths, { op: "renameChapter", slug: "gases", title: "Gas" }, uid);
    expect(renamed.ok && renamed.manifest.addons).toEqual(["course-website", "future-addon"]);
    const off = applyCourseOp(text(old), paths, { op: "setAddon", addon: "course-website", on: false }, uid);
    expect(off.ok && off.manifest.addons).toEqual(["future-addon"]);
    expect(off.ok && off.manifest.terms).toEqual(old.terms); // its terms stay (contract §10)
    const on = applyCourseOp(text({ ...base, addons: ["future-addon"] }), paths, { op: "setAddon", addon: "course-website", on: true }, uid);
    expect(on.ok && on.manifest.addons).toEqual(["future-addon", { id: "course-website", major: 1 }]);
  });

  it("[ES-15d] an add-on's data (known or not) survives every course operation unchanged", () => {
    const addonData = { "future-addon": { rules: ["a", "b"], n: 3 }, "course-website": { kept: true } };
    for (const op of [{ op: "renameChapter", slug: "gases", title: "Gas" }, { op: "setAddon", addon: "course-website", on: true }, { op: "setOption", option: "editReturnsToDraft", value: true }] as const) {
      const r = applyCourseOp(text({ ...base, addonData }), paths, op as never, uid);
      expect(r.ok && r.manifest.addonData).toEqual(addonData);
      const written = r.ok ? JSON.parse((r.writes[0] as { content: string }).content) : null;
      expect(written?.addonData).toEqual(addonData);
    }
  });
});
