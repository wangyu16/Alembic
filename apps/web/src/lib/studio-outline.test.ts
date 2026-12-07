/**
 * The studio outline as the panel reads it (course-map-v3 §2, step 2a): built from the course's files and settings
 * alone (the section pages build it from what they already read), with the type's must-haves, planning pages, extra
 * chapter pages and Private's counts. Claims CM2.13–CM2.15.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/github", () => ({ clientForCourse: async () => null }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => null }));
vi.mock("@/lib/assets-index", () => ({
  assetRoots: (def: { assets?: { public: string; private: string } }) => (def.assets ? [def.assets.public, def.assets.private].map((p) => p.split("{doc}")[0]!) : []),
}));

const { outlineFrom } = await import("./studio-outline");

const paths = [
  "alembic.json", "README.md", "concepts/gases.md", "study-guide/gases.md", "study-guide/chapters/gases/extra-reading.md",
  "private/instructor/answer-key.md", "private/exams/midterm.md", "private/files/Textbook/ch1.pdf", "private/files/notes.docx",
  "assets/study-guide/gases/plot.png",
];
const manifest = { units: [{ slug: "gases", title: "Gases" }], status: { "README.md": "completed", "study-guide/gases.md": "completed" } };

describe("[CM2] the outline the panel shows", () => {
  it("[CM2.13] a chapter: its parts that exist, its extra pages marked extra, and every part the type expects (planning ones marked)", () => {
    const o = outlineFrom(paths, manifest);
    const u = o.units[0]!;
    expect(u.items.map((i) => [i.label, i.state, i.extra ?? false])).toEqual([["Concept map", "draft", false], ["Study guide", "completed", false], ["Extra reading", "draft", true]]);
    expect(u.items.find((i) => i.label === "Concept map")!.planning).toBe(true);
    expect(u.expected!.map((e) => [e.label, e.planning ?? false])).toEqual([["Concept map", true], ["Study guide", false], ["Slides", false], ["Assessment guide", true], ["Practice questions", false]]);
  });
  it("[CM2.14] the course's must-haves (the type's course-wide documents) and Private's counts (pages, exams, files that aren't pages)", () => {
    const o = outlineFrom(paths, manifest);
    expect(o.courseExpected!.map((e) => [e.label, e.doc, e.planning ?? false])).toEqual([["About this course", "readme", false], ["Course map", "course-map", true]]);
    expect(o.privateCounts).toEqual({ pages: 1, exams: 1, files: 2 });
    expect(o.private.every((i) => i.private)).toBe(true);
    expect(o.semester).toBeNull(); // the course website is off
  });
  it("[CM2b.2] the course website's old home page is retired: never listed, the add-on on or off (course-map-v3 §5)", () => {
    for (const site of [{}, { addons: [{ id: "course-website", major: 1 }], terms: [{ slug: "fall-2026", title: "Fall 2026" }], currentTerm: "fall-2026" }]) {
      const o = outlineFrom([...paths, "home.md", "current/fall-2026/syllabus.md"], { ...manifest, ...site });
      const listed = [...o.course, ...(o.semester?.items ?? []), ...o.units.flatMap((u) => u.items), ...o.private].map((i) => i.path);
      expect(listed).not.toContain("home.md");
    }
  });
  it("[CM2.15] the statuses shown can be given (changes still on their way); an unreadable settings file shows everything as course-wide", () => {
    const o = outlineFrom(paths, manifest, { "concepts/gases.md": "completed" });
    expect(o.units[0]!.items.find((i) => i.label === "Concept map")!.state).toBe("completed");
    expect(o.units[0]!.items.find((i) => i.label === "Study guide")!.state).toBe("draft");
    const none = outlineFrom(paths, null);
    expect(none.units).toEqual([]);
    expect(none.course.map((i) => i.path)).toContain("study-guide/gases.md");
  });
});

describe("[CP.15] the course's own pages in the outline", () => {
  it("after the type's must-haves, in their order, by their titles; marked own; an unlisted one after them by name; never twice", async () => {
    const { panelModel } = await import("./course-panel");
    const p = [...paths, "pages/lab-safety.md", "pages/field-trips.md", "pages/zz.md", "pages/sub/x.md"];
    const m = { ...manifest, pages: [{ path: "pages/field-trips.md", title: "Field trips" }, { path: "pages/gone.md", title: "Gone" }, { path: "pages/lab-safety.md", title: "Lab SAFETY" }], status: { ...manifest.status, "pages/lab-safety.md": "completed" } };
    // Titles come from the pages' headers (one title, one home); the stored "Lab SAFETY" is ignored.
    const o = outlineFrom(p, m, undefined, new Map([["pages/field-trips.md", "Field trips"], ["pages/lab-safety.md", "Lab safety rules"]]));
    const own = o.course.filter((i) => i.own);
    expect(own.map((i) => [i.label, i.path, i.state])).toEqual([["Field trips", "pages/field-trips.md", "draft"], ["Lab safety rules", "pages/lab-safety.md", "completed"], ["Zz", "pages/zz.md", "draft"]]);
    // Without the headers read: file names, never the stored titles.
    expect(outlineFrom(p, m).course.filter((i) => i.own).map((i) => i.label)).toEqual(["Field trips", "Lab safety", "Zz"]);
    expect(o.course.filter((i) => i.path === "pages/lab-safety.md")).toHaveLength(1);
    const rows = panelModel(o).course;
    expect(rows.map((r) => r.label).slice(0, 2)).toEqual(["About this course", "Course map"]);
    expect(rows.filter((r) => r.own).map((r) => r.path)).toEqual(["pages/field-trips.md", "pages/lab-safety.md", "pages/zz.md"]);
    // Own pages aren't must-haves: completion counts only the type's.
    expect(rows.filter((r) => r.own).every((r) => !r.must)).toBe(true);
  });
});

describe("[TS.22] This semester's items in the outline: titles from their pages' headers (one title, one home, owner 2026-12-07)", () => {
  it("the panel and Go to show the header title, never a stale stored one; the fallbacks without a header title", () => {
    const site = {
      addons: [{ id: "course-website", major: 1 }], currentTerm: "fall-2026",
      terms: [
        { slug: "spring-2026", title: "Spring 2026", items: [{ id: "syllabus", kind: "syllabus", title: "Old stored", on: true }] },
        { slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", title: "Stale syllabus", on: true }, { id: "notes", kind: "page", title: "Stored notes", on: false }, { id: "schedule", kind: "schedule", on: true }] },
      ],
    };
    const files = ["alembic.json", "current/fall-2026/syllabus.md", "current/fall-2026/notes.md", "current/fall-2026/schedule.md", "current/spring-2026/syllabus.md"];
    const titles = new Map([["current/fall-2026/syllabus.md", "Syllabus (edited in the editor)"], ["current/spring-2026/syllabus.md", "Spring syllabus"]]);
    const o = outlineFrom(files, site, undefined, titles);
    expect(o.semester!.items.map((i) => [i.label, i.termOn])).toEqual([["Syllabus (edited in the editor)", true], ["Stored notes", false], ["Schedule", true]]);
    expect(o.semester!.earlier!.map((t) => t.items.map((i) => i.label))).toEqual([["Spring syllabus"]]);
    expect(JSON.stringify(o)).not.toContain("Stale syllabus");
  });
});

describe("[R1.P-M1] terms after the current one are upcoming in the outline (closed-loop round 1)", () => {
  it("earlier terms before it (newest first), upcoming after it; upcoming items marked later", () => {
    const m = { units: [], addons: [{ id: "course-website", major: 1 }], currentTerm: "fall-2026", terms: [
      { slug: "spring-2026", title: "Spring 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }] },
      { slug: "fall-2026", title: "Fall 2026", items: [{ id: "syllabus", kind: "syllabus", on: true }] },
      { slug: "spring-2027", title: "Spring 2027", items: [{ id: "syllabus", kind: "syllabus", on: true }] },
    ] };
    const o = outlineFrom(["alembic.json", "current/spring-2026/syllabus.md", "current/fall-2026/syllabus.md", "current/spring-2027/syllabus.md"], m);
    expect(o.semester!.earlier!.map((t) => t.slug)).toEqual(["spring-2026"]);
    expect(o.semester!.upcoming!.map((t) => t.slug)).toEqual(["spring-2027"]);
    expect(o.semester!.upcoming![0]!.items[0]).toMatchObject({ termOn: true, termLater: true });
  });
});

describe("Publish names the course's pages as the panel does (browser check 2026-12-07)", () => {
  it("an own page by its header title, the type's pages by their names; never a file name where a title is known", async () => {
    const { courseNamesOf } = await import("./studio-outline");
    const p = [...paths, "pages/lab-safety.md"];
    const m = { ...manifest, pages: [{ path: "pages/lab-safety.md", title: "stored, ignored" }] };
    const names = courseNamesOf(p, m, new Map([["pages/lab-safety.md", "Lab safety rules"]]));
    expect(names.get("pages/lab-safety.md")).toBe("Lab safety rules");
    expect(names.get("README.md")).toBe(outlineFrom(p, m).course.find((i) => i.path === "README.md")!.label);
    // The same names the panel's outline has.
    const panel = outlineFrom(p, m, undefined, new Map([["pages/lab-safety.md", "Lab safety rules"]])).course;
    expect([...names]).toEqual(panel.map((i) => [i.path, i.label]));
  });
});

describe("a private page by its header title (browser re-check 2026-12-07)", () => {
  it("the breadcrumb and the panel name a page moved into Private by its title, not its file name", () => {
    const path = "private/instructor/grading-policy-late-work.md";
    const p = [...paths, path];
    const before = outlineFrom(p, manifest).private.find((i) => i.path === path);
    expect(before, "the page is listed under Private").toBeTruthy();
    const o = outlineFrom(p, manifest, undefined, new Map([[path, "Grading policy, late work, and accommodations"]]));
    expect(o.private.find((i) => i.path === path)!.label).toBe("Grading policy, late work, and accommodations");
  });
});
