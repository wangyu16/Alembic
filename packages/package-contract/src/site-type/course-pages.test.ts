/**
 * The course's own pages (owner 2026-12-06; course-map-v3 §2: Course → ✎ Add a course page): an Alembic-owned public
 * place (`pages/<slug>.md`), its order and titles in alembic.json. Claims CP.1–CP.6. Adversarial: names that try to
 * leave the place, collisions, a type placing the folder, non-editors, the public manifest naming a draft.
 */
import { describe, expect, it } from "vitest";
import {
  ALEMBIC_PATHS, courseOrderOf, coursePageSlug, coursePagesInOrder, coursePageText, coursePageTitle, coursePageTitleOf, DEFAULT_SITE_TYPE, followCoursePages,
  freeCoursePagePath, inCoursePagesPlace, isCoursePagePath, moveCoursePageInOrder, publicCoursePages, siteType, siteTypeProblems,
} from "./index";
import { can, canWritePath, editActionForPath } from "../access";
import { assertPathAllowedInPublicRepo, inPrivateSpace, isProjectable, spaceForPathV3 } from "../contract-v3";
import { PublicManifestV3Schema, toPublicManifest, WorkingManifestV3Schema } from "../manifest-v3";
import { profileFor } from "../profile";

describe("[CP.1] the place: pages/<slug>.md, nothing else", () => {
  it("a title becomes a safe slug; titles that try to leave the place stay inside it", () => {
    expect(coursePageSlug("Lab Safety")).toBe("lab-safety");
    expect(freeCoursePagePath("../../private/instructor/answer-key", new Set())).toBe("pages/private-instructor-answer-key.md");
    expect(freeCoursePagePath("..", new Set())).toBe("pages/page.md");
    expect(freeCoursePagePath("/etc/passwd", new Set())).toBe("pages/etc-passwd.md");
    expect(freeCoursePagePath("a\\..\\b", new Set())).toBe("pages/a-b.md");
    expect(freeCoursePagePath("Café Ünïcode 😀", new Set())).toBe("pages/cafe-unicode.md");
    expect(freeCoursePagePath("x".repeat(500), new Set())).toBe(`pages/${"x".repeat(60)}.md`);
    for (const t of ["../../private/a", "..", "/abs", "a/b/c", "%2e%2e%2fprivate", "CON", "\u0000x"]) {
      const p = freeCoursePagePath(t, new Set());
      expect(isCoursePagePath(p), t).toBe(true);
      expect(inPrivateSpace(p)).toBe(false);
    }
  });
  it("collisions: -2, -3 …, by the files there (letters folded by the slug)", () => {
    const taken = new Set(["pages/lab-safety.md", "pages/lab-safety-2.md"]);
    expect(freeCoursePagePath("Lab safety", taken)).toBe("pages/lab-safety-3.md");
    expect(freeCoursePagePath("LAB  SAFETY!", taken)).toBe("pages/lab-safety-3.md");
    expect(freeCoursePagePath("Lab safety", new Set())).toBe("pages/lab-safety.md");
  });
  it("only pages/<slug>.md is a course page: no deeper folder, no other kind, no traversal", () => {
    for (const p of ["pages/a.md", "pages/lab-safety-2.md"]) expect(isCoursePagePath(p), p).toBe(true);
    for (const p of ["pages/../private/a.md", "pages/sub/a.md", "pages/a.slides.md", "pages/a.paged.md", "pages/A.md", "pages/-a.md", "pages/a--b.md", "pages/.md", "private/pages/a.md", "pages/a.md/", "Pages/a.md", "pages/a.MD"]) {
      expect(isCoursePagePath(p), p).toBe(false);
    }
    expect(inCoursePagesPlace("pages/x/y.png")).toBe(true);
    expect(inCoursePagesPlace("pagesx/y.md")).toBe(false);
  });
  it("a title is one line without control characters and at most 200 characters; its header can't be broken", () => {
    expect(coursePageTitle("  Lab\n\tsafety\u0000 ")).toBe("Lab safety");
    expect(coursePageTitle("a }} b")).toBe("a } } b");
    expect(coursePageTitle("x".repeat(300))).toHaveLength(200);
    expect(coursePageTitle("   ")).toBe("");
    expect(coursePageTitle(42)).toBe("");
    const text = coursePageText("Lab }}\nsafety", "doc_1");
    expect(text).toMatch(/^\{\{nyml\nkind: document\nformat: 1\ntitle: Lab \} \} safety\nuid: doc_1\n\}\}\n/);
  });
});

describe("[CP.2] an Alembic-owned public place in every course", () => {
  it("public, its own space, never private; course-wide files: the owner's or deputy's", () => {
    expect(spaceForPathV3("pages/lab-safety.md")).toBe("pages");
    expect(() => assertPathAllowedInPublicRepo("pages/lab-safety.md")).not.toThrow();
    expect(isProjectable("pages/lab-safety.md")).toBe(true);
    expect(inPrivateSpace("pages/lab-safety.md")).toBe(false);
    expect(profileFor({}).pathClass("pages/lab-safety.md", "pages")).toBe("project-file");
    expect(editActionForPath("pages/lab-safety.md")).toBe("edit.course-files");
    expect(canWritePath("owner", "pages/lab-safety.md")).toBe(true);
    expect(canWritePath("deputy", "pages/lab-safety.md")).toBe(true);
    for (const r of ["co-author", "agent", "operator", "none"] as const) {
      expect(canWritePath(r, "pages/lab-safety.md"), r).toBe(false);
      expect(can(r, "edit.course-files"), r).toBe(false);
    }
  });
  it("Alembic's own: no course type may place anything under pages/", () => {
    expect(ALEMBIC_PATHS).toContain("pages/");
    const def = structuredClone(siteType(DEFAULT_SITE_TYPE).definition);
    def.folders = [...(def.folders ?? []), { path: "pages", who: "editor" } as never];
    expect(siteTypeProblems(def).some((p) => /pages falls under Alembic's own paths/.test(p))).toBe(true);
    expect(siteTypeProblems(siteType(DEFAULT_SITE_TYPE).definition)).toEqual([]);
  });
});

describe("[CP.3] order and titles in alembic.json", () => {
  const base = { schemaVersion: 3, packageId: "p", title: "T", license: "CC-BY-4.0", createdAt: "2026-12-06T00:00:00.000Z" };
  it("the manifest takes a list of paths (and still reads old { path, title } entries); anything else is refused", () => {
    expect(WorkingManifestV3Schema.safeParse({ ...base, pages: ["pages/a.md", "pages/b.md"] }).success).toBe(true);
    expect(WorkingManifestV3Schema.safeParse({ ...base, pages: [{ path: "pages/a.md", title: "A" }, "pages/b.md"] }).success).toBe(true);
    for (const pages of [
      [{ path: "pages/../private/a.md", title: "A" }],
      ["pages/../private/a.md"],
      [{ path: "private/instructor/a.md", title: "A" }],
      ["private/instructor/a.md"],
      [{ path: "pages/a.md", title: "" }],
      [{ path: "pages/a.md", title: "A" }, { path: "pages/a.md", title: "B" }],
      ["pages/a.md", { path: "pages/a.md", title: "A" }],
      [{ path: "pages/a.md", title: "A", extra: 1 }],
      Array.from({ length: 201 }, (_, k) => `pages/p${k}.md`),
    ]) expect(WorkingManifestV3Schema.safeParse({ ...base, pages }).success).toBe(false);
  });
  it("listed: the manifest's entries whose file exists, in order; then others in the folder by name; gone ones skipped", () => {
    const listed = [{ path: "pages/b.md", title: "Bee" }, "pages/gone.md", { path: "pages/a.md", title: "Ay" }, { path: "pages/b.md", title: "Twice" }, { path: "../x.md", title: "X" }];
    const paths = ["pages/a.md", "pages/b.md", "pages/zz-top.md", "pages/c.md", "pages/sub/d.md", "pages/e.slides.md", "README.md"];
    expect(coursePagesInOrder(listed, paths).map((e) => e.path)).toEqual(["pages/b.md", "pages/a.md", "pages/c.md", "pages/zz-top.md"]);
    expect(coursePagesInOrder(undefined, [])).toEqual([]);
    expect(courseOrderOf("nonsense")).toEqual([]);
  });
  it("[CP.3a] one title, one home: the title is the page's header; a stale title in alembic.json is never shown", () => {
    const listed = [{ path: "pages/b.md", title: "Stale title" }, "pages/a.md"];
    const headers = new Map([["pages/b.md", "Bees and wasps"], ["pages/a.md", "Ay"]]);
    expect(coursePagesInOrder(listed, ["pages/a.md", "pages/b.md"], (p) => headers.get(p))).toEqual([
      { path: "pages/b.md", title: "Bees and wasps" }, { path: "pages/a.md", title: "Ay" },
    ]);
    // A header that can't be read (or has no title): the file name, never the stale stored title.
    expect(coursePagesInOrder(listed, ["pages/b.md"])).toEqual([{ path: "pages/b.md", title: "B" }]);
    expect(coursePagesInOrder(listed, ["pages/b.md"], () => "   ")).toEqual([{ path: "pages/b.md", title: "B" }]);
    // A title edited in the editor (a new header) is the list's title at the next reading.
    headers.set("pages/b.md", "Wasps only");
    expect(coursePagesInOrder(listed, ["pages/b.md"], (p) => headers.get(p))[0]!.title).toBe("Wasps only");
  });
  it("[CP.3b] a page's title from its text: the header's title, else its first top heading outside code fences", () => {
    expect(coursePageTitleOf("{{nyml\nkind: document\nformat: 1\ntitle: Lab safety\nuid: d\n}}\n\n# Something else\n")).toBe("Lab safety");
    expect(coursePageTitleOf("{{nyml\nkind: document\nformat: 1\nuid: d\n}}\n\n```\n# not this\n```\n# Field **trips** {#ft}\n")).toBe("Field trips");
    expect(coursePageTitleOf("Just text\n## Not a top heading\n")).toBe("");
    expect(coursePageTitleOf("{{nyml\nkind: document\ntitle: a }} b\n}}\n")).not.toContain("}}");
    expect(coursePageTitleOf(null)).toBe("");
    expect(coursePageTitleOf(`# ${"x".repeat(400)}`)).toHaveLength(200);
  });
  it("[CP.3c] the list follows moves: into pages/ joins the end, out of it or deleted leaves, within keeps its place", () => {
    expect(followCoursePages(["pages/a.md"], { moves: [{ from: "private/instructor/b.md", to: "pages/b.md" }] })).toEqual(["pages/a.md", "pages/b.md"]);
    expect(followCoursePages([{ path: "pages/a.md", title: "Old" }, "pages/b.md"], { moves: [{ from: "pages/a.md", to: "private/instructor/a.md" }] })).toEqual(["pages/b.md"]);
    expect(followCoursePages(["pages/a.md", "pages/b.md"], { moves: [{ from: "pages/a.md", to: "pages/z.md" }] })).toEqual(["pages/z.md", "pages/b.md"]);
    expect(followCoursePages(["pages/a.md", "pages/b.md"], { deletes: ["pages/a.md"] })).toEqual(["pages/b.md"]);
    // Nothing about the list: no change (null), even with old entries in it.
    expect(followCoursePages([{ path: "pages/a.md", title: "Old" }], { moves: [{ from: "private/x.md", to: "private/y.md" }], deletes: ["README.md"] })).toBeNull();
    expect(followCoursePages(undefined, { moves: [{ from: "pages/a.md", to: "private/a.md" }] })).toBeNull();
    // Only a course page's place joins: a slides page or a deeper file under pages/ doesn't.
    expect(followCoursePages([], { moves: [{ from: "private/a.slides.md", to: "pages/a.slides.md" }, { from: "private/b.md", to: "pages/x/b.md" }] })).toBeNull();
    expect(followCoursePages(["pages/a.md"], { moves: [{ from: "private/a.md", to: "pages/a.md" }] })).toBeNull(); // already listed
  });
  it("[CP.4] a move is decided on the order as it is now; already there changes nothing (idempotent); a neighbour gone refuses", () => {
    const order = [{ path: "pages/a.md", title: "A" }, { path: "pages/b.md", title: "B" }, { path: "pages/c.md", title: "C" }];
    const up = moveCoursePageInOrder(order, "pages/c.md", { before: "pages/b.md" });
    expect(up.ok && up.order.map((e) => e.path)).toEqual(["pages/a.md", "pages/c.md", "pages/b.md"]);
    // The same move again on the new order: no change.
    const again = moveCoursePageInOrder(up.ok ? up.order : [], "pages/c.md", { before: "pages/b.md" });
    expect(again).toMatchObject({ ok: false, unchanged: true });
    const down = moveCoursePageInOrder(order, "pages/a.md", { after: "pages/b.md" });
    expect(down.ok && down.order.map((e) => e.path)).toEqual(["pages/b.md", "pages/a.md", "pages/c.md"]);
    expect(moveCoursePageInOrder(order, "pages/a.md", { after: "pages/gone.md" })).toMatchObject({ ok: false });
    expect(moveCoursePageInOrder(order, "pages/gone.md", { after: "pages/a.md" })).toMatchObject({ ok: false });
    expect(moveCoursePageInOrder(order, "pages/a.md", { after: "pages/a.md" })).toMatchObject({ ok: false });
  });
});

describe("[CP.5] the public manifest names only the published course pages, each with its own title", () => {
  const working = WorkingManifestV3Schema.parse({
    schemaVersion: 3, packageId: "p", title: "T", license: "CC-BY-4.0", createdAt: "2026-12-06T00:00:00.000Z",
    pages: [{ path: "pages/draft.md", title: "Draft page" }, { path: "pages/done.md", title: "Stale stored title" }, "pages/two.md"],
  });
  it("only those in the public copy, in the list's order, titled from the pages as published; none: no list at all", () => {
    const pub = toPublicManifest(working, new Set(), new Map([["pages/two.md", "Second"], ["pages/done.md", "Done page"]]));
    expect(pub.pages).toEqual([{ path: "pages/done.md", title: "Done page" }, { path: "pages/two.md", title: "Second" }]);
    expect(JSON.stringify(pub)).not.toContain("Stale stored title");
    expect(JSON.stringify(pub)).not.toContain("Draft page");
    expect(toPublicManifest(working, new Set()).pages).toBeUndefined();
    expect(toPublicManifest(working, new Set(), new Map([["pages/other.md", "x"]])).pages).toEqual([{ path: "pages/other.md", title: "x" }]);
    expect(toPublicManifest(working, new Set(), new Map([["pages/done.md", ""]])).pages).toEqual([{ path: "pages/done.md", title: "Done" }]);
    expect(PublicManifestV3Schema.safeParse(pub).success).toBe(true);
  });
  it("the website reads the public list with its titles (a malformed entry left out)", () => {
    expect(publicCoursePages([{ path: "pages/a.md", title: "A" }, { path: "private/x.md", title: "X" }, "pages/b.md", { path: "pages/a.md", title: "Again" }])).toEqual([
      { path: "pages/a.md", title: "A" }, { path: "pages/b.md", title: "B" },
    ]);
  });
});
