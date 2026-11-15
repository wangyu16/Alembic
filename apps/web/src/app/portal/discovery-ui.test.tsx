/** Discover's filter row: a filter with no choices is left out, not an empty menu; labels say "Licence". */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
vi.mock("./portal-client", () => ({ ClampedDescription: () => null, ReportControl: () => null }));
vi.mock("./element-adapt", () => ({ ElementAdapt: () => null }));
const { SearchForm } = await import("./discovery-ui");
import type { Facets } from "@/lib/discovery-search";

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
