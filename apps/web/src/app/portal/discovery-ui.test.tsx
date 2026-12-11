/** Discover's filter row: a filter with no choices is left out, not an empty menu; labels say "Licence". */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
vi.mock("./portal-client", () => ({ ClampedDescription: () => null, ReportControl: () => null }));
vi.mock("./element-adapt", () => ({ ElementAdapt: () => null }));
const { CourseResult, SearchForm, courseAuthor } = await import("./discovery-ui");
import type { CardOwner } from "@/lib/course-owners";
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

const owner = (over: Partial<CardOwner>): CardOwner => ({ display_name: null, github_username: null, title: null, affiliation: null, ...over });

describe("Discover's course card: its owner and its description (owner request 2026-11-26)", () => {
  it("[PD.9] names the owner, then their title and affiliation when filled in, instead of the course's own credit", () => {
    const c = hit({ course_context: { instructor: "Ada Lovelace" } });
    const full = owner({ display_name: "Yu Wang", github_username: "wangyu16", title: "Associate Professor", affiliation: "University of Louisiana at Lafayette" });
    const html = renderToStaticMarkup(<CourseResult c={c} owner={full} back="/portal" />);
    expect(html).toContain("By Yu Wang · Associate Professor · University of Louisiana at Lafayette");
    expect(html).not.toContain("Ada Lovelace");
    // One line, cut with an ellipsis; the whole line on hover.
    expect(html).toMatch(/data-testid="card-author" title="Yu Wang · Associate Professor · University of Louisiana at Lafayette" class="[^"]*\btruncate\b/);
    expect(courseAuthor(c, owner({ display_name: "Yu Wang", affiliation: "UL Lafayette" }))).toBe("Yu Wang · UL Lafayette");
    expect(courseAuthor(c, owner({ display_name: "Yu Wang", title: "Lecturer" }))).toBe("Yu Wang · Lecturer");
    expect(courseAuthor(c, owner({ display_name: "Yu Wang" }))).toBe("Yu Wang");
  });

  it("[PD.9] falls back to the GitHub name, never an email address, then to the course's own credit", () => {
    const c = hit({ course_context: { instructor: "Ada Lovelace" } });
    expect(courseAuthor(c, owner({ display_name: "  ", github_username: "wangyu16", title: "Lecturer" }))).toBe("wangyu16 · Lecturer");
    expect(courseAuthor(c, owner({ display_name: "yu@example.edu", github_username: "wangyu16" }))).toBe("wangyu16");
    expect(courseAuthor(c, owner({ display_name: "yu@example.edu" }))).toBe("Ada Lovelace");
    expect(courseAuthor(c, null)).toBe("Ada Lovelace");
    expect(courseAuthor(hit({}), null)).toBe("someone");
    expect(courseAuthor(hit({ public_repo_url: "" }), null)).toBeNull();
  });

  it("[PD.9] shows the description clamped to three lines, and nothing at all without one", () => {
    const long = "Gases, their laws and the kinetic model. ".repeat(20);
    const html = renderToStaticMarkup(<CourseResult c={hit({ description: long })} back="/portal" />);
    expect(html).toMatch(/data-testid="card-description" class="[^"]*\bline-clamp-3\b/);
    expect(html).toContain(long.trim());
    for (const description of ["", "   "]) {
      const none = renderToStaticMarkup(<CourseResult c={hit({ description })} back="/portal" />);
      expect(none).not.toContain("card-description");
      expect(none).not.toMatch(/No description/i);
    }
  });
});
