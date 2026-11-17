/** Discover's filter row: a filter with no choices is left out, not an empty menu; labels say "Licence". */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
vi.mock("./portal-client", () => ({ ClampedDescription: () => null, ReportControl: () => null }));
vi.mock("./element-adapt", () => ({ ElementAdapt: () => null }));
const { CourseResult, SearchForm } = await import("./discovery-ui");
import type { CourseHit, Facets } from "@/lib/discovery-search";

const facets = (values: Facets["values"]): Facets => ({ total: 1, values });

describe("Discover's filters", () => {
  it("hides Subject and Level when nothing can be chosen, keeps the licence filter that has choices", () => {
    const html = renderToStaticMarkup(
      <SearchForm query={{ scope: "courses", q: "", filters: {}, cursor: null }} facets={facets({ discipline: [], level: [], license: [{ value: "CC-BY-4.0", count: 1 }], a11y: [] })} />,
    );
    expect(html).not.toContain('name="discipline"');
    expect(html).not.toContain('name="level"');
    expect(html).not.toContain('name="a11y"');
    expect(html).toContain('name="license"');
    expect(html).toContain("Licence");
    expect(html).not.toContain(">License<");
  });

  it("keeps a filter that is already chosen, so it can be seen and cleared", () => {
    const html = renderToStaticMarkup(
      <SearchForm query={{ scope: "courses", q: "", filters: { level: "intro" }, cursor: null }} facets={facets({ discipline: [], level: [], license: [], a11y: [] })} />,
    );
    expect(html).toContain('name="level"');
    expect(html).not.toContain('name="discipline"');
  });
});

const hit = (over: Partial<CourseHit>): CourseHit => ({
  package_id: "pkg-x", title: "Gases", description: "", keywords: [], chapter_titles: [], topics: [], discipline: null, level: null,
  course_context: {}, license: "CC-BY-4.0", accessibility_status: "unknown", chapter_count: 3, element_count: 0,
  adapted_from_package_id: null, adapted_from_title: null, adapted_from_url: null, adapted_from_attribution: null, adaptation_count: 0,
  public_repo_url: "https://github.com/someone/gases/", site_url: "https://someone.github.io/gases/", listed_at: "2026-11-01", updated_at: "2026-11-01",
  completeness: 0, score: "1", ...over,
});

describe("Discover's course card (G9 blind run)", () => {
  it("credits the author, and names the subject and level when the course has them", () => {
    const html = renderToStaticMarkup(<CourseResult c={hit({ course_context: { instructor: "Ada Lovelace" }, discipline: "chemistry", level: "intro" })} back="/portal" />);
    expect(html).toContain("By Ada Lovelace");
    expect(html).toContain("Subject: Chemistry");
    expect(html).toContain("Level: Intro");
  });

  it("falls back to the publisher's account name, and shows no subject or level the course doesn't have", () => {
    const html = renderToStaticMarkup(<CourseResult c={hit({})} back="/portal" />);
    expect(html).toContain("By someone");
    expect(html).not.toContain("Subject:");
  });
});
