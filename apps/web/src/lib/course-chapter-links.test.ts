import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chapterLinks, courseShapeOf } from "./course-chapter-links";

const SITE = "https://yuwang-cmu.github.io/demo-plate-tectonics-oer/";
const titles = ["Plate Tectonics", "Tectonic Hazards"];
const chapters = [
  { slug: "plate-tectonics", title: "Plate Tectonics" },
  { slug: "tectonic-hazards", title: "Tectonic Hazards" },
];

describe("course page: chapters link to the student site", () => {
  it("links each chapter to its page", () => {
    expect(chapterLinks(SITE, titles, chapters)).toEqual([
      `${SITE}chapters/plate-tectonics.md.html`,
      `${SITE}chapters/tectonic-hazards.md.html`,
    ]);
    expect(chapterLinks(SITE.slice(0, -1), titles, chapters)[0]).toBe(`${SITE}chapters/plate-tectonics.md.html`);
  });

  it.each([
    ["no site", "", chapters],
    ["not https", "http://x.github.io/c/", chapters],
    ["javascript", "javascript:alert(1)", chapters],
    ["count differs", SITE, chapters.slice(0, 1)],
    ["titles differ", SITE, [chapters[1], chapters[0]]],
    ["bad slug", SITE, [{ slug: "../evil", title: "Plate Tectonics" }, chapters[1]]],
    ["no chapters", SITE, null],
  ])("no links when %s", (_why, site, ch) => {
    expect(chapterLinks(site as string, titles, ch)).toEqual([null, null]);
  });
});

describe("a v3 course's page (discover-v3 DV.9)", () => {
  it("never reads a v3 working manifest's chapters; old-model courses keep their chapter links", () => {
    const chapters = [{ slug: "ch1", title: "One" }, { slug: "draft", title: "Unpublished" }];
    expect(courseShapeOf({ chapters, model: "3" })).toEqual({ chapters: null, v3: true });
    expect(courseShapeOf({ chapters, model: 3 })).toEqual({ chapters: null, v3: true });
    expect(courseShapeOf({ chapters, model: "2" })).toEqual({ chapters, v3: false });
    expect(courseShapeOf(null)).toEqual({ chapters: null, v3: false });
  });

  it("Adapt on a v3 course page opens the workspace's whole-course adapt with this course chosen", () => {
    const src = readFileSync(join(__dirname, "../app/p/[packageId]/page.tsx"), "utf8");
    expect(src).toContain("cachedListedCourseShape(course.package_id)");
    expect(src).toMatch(/shape\.v3 \? \(\s*<V3Adapt/);
    expect(src).toContain("`/workspace?adapt=${encodeURIComponent(packageId)}#adapt`");
    expect(src).toContain("if (user && !shape.v3)"); // the old-model chapter picker isn't offered
    expect(src).toContain('{ctx["audience"] && <span>For {ctx["audience"]}</span>}'); // who it's for (DV.1)
  });
});
