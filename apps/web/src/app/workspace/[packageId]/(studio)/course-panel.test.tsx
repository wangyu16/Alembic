/**
 * The left panel as rendered (course-map-v3 §2, step 2a; the agreed mock-up): the sections in order, each heading a
 * link to its section page, the Private box with the rule, the marks with their words, the ✎ Add places. CM2.16–19.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { StudioOutline } from "@/lib/studio-outline";

vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _p, ...rest }: { href: string; children: React.ReactNode; prefetch?: boolean } & Record<string, unknown>) => <a href={href} {...rest}>{children}</a>,
}));

const { CoursePanel } = await import("./course-panel");

const outline = (semester: StudioOutline["semester"] = null): StudioOutline => ({
  unitsLabel: "Chapters",
  course: [{ label: "About this course", path: "README.md", state: "completed" }],
  courseExpected: [{ label: "About this course", path: "README.md", doc: "readme" }, { label: "Course map", path: "concepts/course.md", doc: "course-map", planning: true }],
  units: [{
    slug: "gases", title: "Gases",
    items: [
      { label: "Study guide", path: "study-guide/gases.md", state: "draft" },
      { label: "Extra reading", path: "study-guide/chapters/gases/extra.md", state: "draft", extra: true },
    ],
    expected: [{ label: "Concept map", path: "concepts/gases.md", part: "concept-map", planning: true }, { label: "Study guide", path: "study-guide/gases.md", part: "study-guide" }],
  }],
  semester, assets: 3, private: [], privateCounts: { pages: 2, exams: 0, files: 5 },
});

const render = (o: StudioOutline | null, pathname = "/workspace/c1/s/chapters/gases") => renderToStaticMarkup(
  <CoursePanel ref={null} outline={o} packageId="c1" title="Chemistry" pathname={pathname} current={null} pinned={false} onPin={() => {}} onClose={() => {}} onGoto={() => {}} />,
);
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("[CM2] the panel", () => {
  it("[CM2.16] sections in order, each heading a link to its section page; This semester only while the website is on", () => {
    const h = render(outline());
    const order = ["panel-home", "panel-course", "panel-chapters", "panel-media", "panel-private"].map((id) => h.indexOf(`data-testid="${id}"`));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(h).not.toContain('data-testid="panel-semester"');
    for (const href of ["/workspace/c1/course", "/workspace/c1/s/course", "/workspace/c1/s/chapters", "/workspace/c1/assets", "/workspace/c1/s/private", "/workspace/c1/s/private/files"]) expect(h).toContain(`href="${href}"`);
    // Settings is on the course home, under the course's name (owner 2026-12-06): no section of its own in the panel.
    expect(h).not.toContain('data-testid="panel-settings"');
    expect(h).not.toContain("/s/settings");
    expect(h).toMatch(/href="\/workspace\/c1\/course"[^>]*title="The course home and its settings"[^>]*data-testid="panel-home"/);
    const on = render(outline({ title: "Fall 2026", items: [{ label: "Syllabus", path: "current/fall-2026/syllabus.md", state: "draft" }] }));
    expect(on.indexOf('data-testid="panel-semester"')).toBeGreaterThan(on.indexOf('data-testid="panel-chapters"'));
    expect(on.indexOf('data-testid="panel-semester"')).toBeLessThan(on.indexOf('data-testid="panel-media"'));
    expect(on).toContain('href="/workspace/c1/s/semester"');
  });
  it("[CM2.17] the Private box says the rule; the public sections say Public", () => {
    const h = render(outline());
    expect(text(h)).toContain("Only Private is private; everything else is public.");
    expect(h.match(/>Public</g)?.length).toBe(3); // Course, Chapters, Pictures & media
  });
  it("[CM2.18] a missing must-have is listed 'not started' and opens its section page; an extra page is marked extra; a planning page carries the words 'public, not listed'", () => {
    const h = render(outline());
    // The chapter whose page is open is unfolded.
    expect(text(h)).toContain("Concept map · not started");
    expect(h).toMatch(/href="\/workspace\/c1\/s\/chapters\/gases"[^>]*title="Concept map, not started, public, not listed"/);
    expect(text(h)).toContain("Extra reading");
    expect(text(h)).toMatch(/Extra reading extra/);
    expect(h).toMatch(/title="public, not listed"/);
    expect(text(h)).toContain("Course map · not started");
    expect(text(h)).toContain("0/2"); // must-haves done of all
  });
  it("[CM2.19] ✎ Add at the end of Course and Chapters (none per chapter); the legend names every mark in words", () => {
    const h = render(outline());
    expect(h).toContain('href="/workspace/c1/s/course#add"');
    expect(h).toContain('href="/workspace/c1/s/chapters#add-chapters"');
    expect(h.match(/✎/g)?.length).toBe(3); // two Add places and the legend's line
    for (const w of ["completed", "draft", "not started (expected by the course type)", "public, not listed: published, kept out of the website’s menus", "private: only in the Private box"]) expect(text(h)).toContain(w);
  });
  it("the course's name is marked current on the course home", () => {
    expect(render(outline(), "/workspace/c1/course")).toMatch(/aria-current="page"[^>]*data-testid="panel-home"/);
    expect(render(outline())).not.toMatch(/aria-current="page"[^>]*data-testid="panel-home"/);
  });
  it("an outline that can't be read says so; the page stays", () => {
    expect(text(render(null))).toContain("The course list can’t be read right now.");
  });
});
