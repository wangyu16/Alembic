import { describe, expect, it } from "vitest";
import {
  ADDONS, addonDef, addonIds, addonOn, addonRetired, addonsAfter, addonsAllowPublish, addonsOn, COURSE_WEBSITE, EXAMS_FOLDER, HOME_PAGE,
  TERM_STARTERS, termOfPath,
} from ".";
import { activeProfile } from "../profile";
import { MAX_ADDON_DATA_BYTES, PublicManifestV3Schema, toPublicManifest, WorkingManifestV3Schema } from "../manifest-v3";

const base = { schemaVersion: 3, packageId: "pkg-a", title: "Chem", license: "CC-BY-4.0", createdAt: "2026-10-30T00:00:00Z", units: [] };

/**
 * The publish rule as it was written before the registry (addon-course-website.ts, 2026-11-15), for comparison; since
 * course-map-v3 step 2 the home page is retired (never published); since step 4 (This semester as a catalogue) a page
 * of a declared term, current or earlier, publishes while its item is on (an older term's item: on when completed).
 */
function before(path: string, m: { addons?: readonly string[]; terms?: ReadonlyArray<{ slug: string }>; currentTerm?: string; status?: Record<string, string> }): boolean {
  const on = m.addons?.includes(COURSE_WEBSITE) === true;
  if (path === HOME_PAGE) return false;
  const term = termOfPath(path);
  if (!term) return true;
  if (!on && !(m.terms ?? []).length) return true;
  // An older term (no items): only the current term's completed pages (no change on the website, course-map-v3 §7).
  return on && term === m.currentTerm && m.status?.[path] === "completed";
}

describe("the add-on registry (extension-seams-v3 §7)", () => {
  it("[ES-13a] the course website is the first row; its places, starters and front page are its row's", () => {
    expect(ADDONS.map((a) => a.id)).toEqual([COURSE_WEBSITE]);
    const w = addonDef(COURSE_WEBSITE)!;
    expect(w.major).toBe(1);
    expect(w.starters).toBe(TERM_STARTERS);
    expect(addonDef("no-such-addon")).toBeNull();
    // The profile places them in every course, as before (course-website-addon §5, interim).
    expect(activeProfile.rootFiles).toContain(HOME_PAGE);
    expect(activeProfile.folders["current"]).toBe("current");
    expect(activeProfile.privateSubfolders).toContain("exams");
    expect(activeProfile.pathClass(HOME_PAGE, "root")).toBe("material");
    expect(activeProfile.pathClass("current/fall-2026/syllabus.md", "current")).toBe("material");
    expect(activeProfile.pathClass(`${EXAMS_FOLDER}/midterm.md`, "private")).toBe("private-editable");
  });

  it("[ES-13b] the publish filter is exactly today's, for both manifest shapes", () => {
    const paths = [HOME_PAGE, "current/fall-2026/syllabus.md", "current/spring-2026/old.md", "current/spring-2027/a.md", "current/loose.md", "study-guide/gases.md", `${EXAMS_FOLDER}/x.md`];
    const terms = [{ slug: "fall-2026", title: "Fall 2026" }, { slug: "spring-2026", title: "Spring 2026" }];
    const status = { "current/fall-2026/syllabus.md": "completed" as const, "current/spring-2026/old.md": "completed" as const };
    const cases = [
      {}, { terms }, { addons: [COURSE_WEBSITE], terms, currentTerm: "fall-2026" }, { addons: [COURSE_WEBSITE], terms, currentTerm: "fall-2026", status },
      { addons: [COURSE_WEBSITE], terms, currentTerm: "spring-2026", status }, { addons: [COURSE_WEBSITE] }, { addons: ["other"], terms, currentTerm: "fall-2026", status },
    ];
    for (const m of cases) for (const p of paths) {
      expect([p, m, addonsAllowPublish(p, m)]).toEqual([p, m, before(p, m)]);
      const newShape = { ...m, ...(m.addons ? { addons: m.addons.map((id) => ({ id, major: 1 })) } : {}) };
      expect([p, newShape, addonsAllowPublish(p, newShape)]).toEqual([p, newShape, before(p, m)]);
    }
  });

  it("[ES-13c] `addons` reads the old ids and the contract's {id, major}; only an add-on change writes the new shape; unknown ids are kept", () => {
    expect(addonIds({ addons: ["course-website"] })).toEqual(["course-website"]);
    expect(addonIds({ addons: [{ id: "course-website", major: 1 }] })).toEqual(["course-website"]);
    expect(addonOn({ addons: [{ id: "course-website", major: 1 }] }, COURSE_WEBSITE)).toBe(true);
    expect(addonsOn({ addons: ["future-addon", "course-website"] }).map((a) => a.id)).toEqual([COURSE_WEBSITE]);
    expect(addonsAfter({ addons: ["future-addon"] }, COURSE_WEBSITE, true)).toEqual(["future-addon", { id: COURSE_WEBSITE, major: 1 }]);
    expect(addonsAfter({ addons: [{ id: COURSE_WEBSITE, major: 1 }, "future-addon"] }, COURSE_WEBSITE, false)).toEqual(["future-addon"]);
    // A course nobody switches an add-on on reads and writes back the old shape unchanged.
    const old = WorkingManifestV3Schema.parse({ ...base, addons: ["course-website"] });
    expect(old.addons).toEqual(["course-website"]);
    expect(WorkingManifestV3Schema.parse({ ...base, addons: [{ id: "course-website", major: 1 }] }).addons).toEqual([{ id: "course-website", major: 1 }]);
    expect(WorkingManifestV3Schema.safeParse({ ...base, addons: [{ id: "Bad Id", major: 1 }] }).success).toBe(false);
  });

  it("[ES-13f] an add-on is on only at the major Alembic carries: an unknown major is off, never read as another version (audit L2)", () => {
    const at = (major: number) => ({ addons: [{ id: COURSE_WEBSITE, major }], terms: [{ slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus" as const, title: "Syllabus", on: true }] }], currentTerm: "fall-2026" });
    expect(addonOn(at(1), COURSE_WEBSITE)).toBe(true);
    expect(addonOn({ addons: [COURSE_WEBSITE] }, COURSE_WEBSITE)).toBe(true); // the old shape is major 1
    expect(addonOn(at(2), COURSE_WEBSITE)).toBe(false);
    expect(addonsOn(at(2))).toEqual([]);
    expect(addonIds(at(2))).toEqual([COURSE_WEBSITE]); // still listed (and kept), just not on
    // Publish treats it as off: the home page and the term's pages stay off the website.
    expect(addonsAllowPublish(HOME_PAGE, at(2))).toBe(false);
    expect(addonsAllowPublish("current/fall-2026/syllabus.md", at(2))).toBe(false);
    expect(addonsAllowPublish("current/fall-2026/syllabus.md", at(1))).toBe(true);
  });

  it("[CM-2] the home page is retired (course-map-v3 §5, step 2): valid in a course, never listed, never published, never started", () => {
    const on = { addons: [{ id: COURSE_WEBSITE, major: 1 }], terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" };
    expect(addonsAllowPublish(HOME_PAGE, on)).toBe(false);
    expect(addonsAllowPublish(HOME_PAGE, {})).toBe(false);
    expect(addonRetired(HOME_PAGE)).toBe(true);
    expect(addonRetired("current/fall-2026/syllabus.md")).toBe(false);
    expect(activeProfile.pathClass(HOME_PAGE, "root")).toBe("material"); // the file stays a valid course file
    const w = addonDef(COURSE_WEBSITE)!;
    expect(w.outline(on, [HOME_PAGE, "current/fall-2026/syllabus.md"]).course).toEqual([]);
    expect(w.switchOn({ title: "Chem" }, new Set(), () => "doc-x").writes).toEqual([]);
    const front = w.front({ m: on, paths: [HOME_PAGE, "current/fall-2026/syllabus.md"], clean: (t) => t, target: (p) => p }).join("\n");
    expect(front).not.toContain(HOME_PAGE);
    expect(front).toContain("current/fall-2026/syllabus.md");
  });
});

describe("an add-on's own data (extension-seams-v3 §8)", () => {
  it("[ES-15a] an unknown add-on's data survives a read and a write, unchanged", () => {
    const data = { "future-addon": { rubric: [1, 2, { deep: "x" }], on: true }, "course-website": { note: "kept" } };
    const m = WorkingManifestV3Schema.parse({ ...base, addonData: data });
    expect(m.addonData).toEqual(data);
    const written = WorkingManifestV3Schema.parse(JSON.parse(JSON.stringify({ ...m, title: "Chem 2" })));
    expect(written.addonData).toEqual(data);
  });
  it("[ES-15b] each entry is at most 16 KB of JSON, by add-on id; never public", () => {
    const big = "x".repeat(MAX_ADDON_DATA_BYTES);
    expect(WorkingManifestV3Schema.safeParse({ ...base, addonData: { a: big } }).success).toBe(false);
    expect(WorkingManifestV3Schema.safeParse({ ...base, addonData: { a: "x".repeat(MAX_ADDON_DATA_BYTES - 2) } }).success).toBe(true);
    expect(WorkingManifestV3Schema.safeParse({ ...base, addonData: { "Not An Id": 1 } }).success).toBe(false);
    const m = WorkingManifestV3Schema.parse({ ...base, addonData: { a: 1 }, addons: [{ id: "a", major: 1 }] });
    const pub = toPublicManifest(m, new Set());
    expect("addonData" in pub || "addons" in pub).toBe(false);
    expect(PublicManifestV3Schema.safeParse({ ...pub, addonData: { a: 1 } }).success).toBe(false);
  });
  it("[ES-15c] other unknown top-level keys are still dropped (the schema is otherwise as it was)", () => {
    expect("stray" in WorkingManifestV3Schema.parse({ ...base, stray: 1 })).toBe(false);
  });
});
