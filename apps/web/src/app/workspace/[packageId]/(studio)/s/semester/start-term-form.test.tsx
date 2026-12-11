/**
 * This semester's controls as rendered (browser check 2026-12-07): Start term's "start from" follows the current term
 * after Make current (keyed by it, UI-3); Rename replaces the row's actions, never sits inside them; the outcome line
 * is said where the action was made; the wording of an item's removal.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/app-install/update", () => ({ THIS_BUILD: "test", newVersionReady: async () => false }));
vi.mock("@/lib/course-section-data", () => ({ docLink: (packageId: string, p: string) => `/workspace/${packageId}/doc/${p}` }));

const { StartTermForm } = await import("./start-term-form");
const { RenameButton, RowActions } = await import("./term-controls");
const { Outcome } = await import("../section-ui");

const action = async () => {};
const terms = [{ slug: "spring-2026", title: "Spring 2026" }, { slug: "summer-2026", title: "Summer 2026" }];

function find(node: ReactNode, type: string): ReactElement | null {
  if (Array.isArray(node)) { for (const n of node) { const f = find(n, type); if (f) return f; } return null; }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  return find((node.props as { children?: ReactNode }).children, type);
}

describe("Start term's “start from” (item 4)", () => {
  it("chooses the current term, and is keyed by it, so a refresh after Make current shows the new one", () => {
    const a = StartTermForm({ action, terms, current: "spring-2026", busy: false });
    const b = StartTermForm({ action, terms, current: "summer-2026", busy: false });
    const sa = find(a, "select")!, sb = find(b, "select")!;
    expect(sa.key).toBe("spring-2026");
    expect(sb.key).toBe("summer-2026");
    expect((sb.props as { defaultValue: string }).defaultValue).toBe("summer-2026");
    expect(renderToStaticMarkup(b)).toMatch(/<option value="summer-2026" selected="">Summer 2026’s items<\/option>/);
    expect(find(StartTermForm({ action, terms, current: null, busy: false }), "select")!.key).toBe("");
  });
});

describe("Rename in a row (items 1, 2)", () => {
  it("Rename sits among the row's actions; the actions can wrap (never shrink-0 past the row)", () => {
    const html = renderToStaticMarkup(
      <RowActions className="flex max-w-full flex-wrap items-center gap-1" rename={{ action, title: "Syllabus", label: "“Syllabus”", max: 120, busy: false }}>
        <a href="#">Open</a><RenameButton />
      </RowActions>,
    );
    expect(html).toContain('aria-label="Rename “Syllabus”"');
    expect(html).not.toContain("shrink-0");
    expect(html).not.toContain("<form");
    // Without a rename (a row that can't be renamed), no Rename button.
    expect(renderToStaticMarkup(<RowActions><RenameButton /></RowActions>)).toBe("<span></span>");
  });

  it("This semester's rows: no action group is shrink-0, and Rename is never a form inside the actions", () => {
    const src = readFileSync(join(__dirname, "page.tsx"), "utf8");
    expect(src).not.toMatch(/flex shrink-0 flex-wrap items-center gap-1/);
    expect(src).not.toMatch(/RenameInPlace/);
    expect(src.match(/<RowActions /g)?.length).toBe(2);
  });
});

describe("the outcome line where the action was made (item 3) and the words (item 11)", () => {
  it("Outcome takes the margins of its place; none without a message", () => {
    expect(renderToStaticMarkup(<Outcome message="Renamed." className="mt-2 mb-0" />)).toBe('<p class="notice text-sm mt-2 mb-0" role="status" data-testid="section-message">Renamed.</p>');
    expect(renderToStaticMarkup(<Outcome message="Done." />)).toContain('class="notice text-sm mb-4"');
    expect(renderToStaticMarkup(<Outcome />)).toBe("");
  });

  it("the page says each part's outcome inside that part, and only once at the top when there is no term", () => {
    const src = readFileSync(join(__dirname, "page.tsx"), "utf8");
    for (const part of ["catalogue", "own", "files", "terms"]) expect(src).toContain(`said("${part}"`);
    expect(src).toContain("{!term ? <Outcome message={message} /> : null}");
  });

  it("an item's removal: “Its page goes”, “Its page, its other pages and its files go”", () => {
    const src = readFileSync(join(__dirname, "page.tsx"), "utf8");
    expect(src).toContain("\"Its page goes\"");
    expect(src).toContain("\"Its page, its other pages and its files go\"");
    expect(src).not.toMatch(/Its page\$\{[^}]*\}\s*go from/);
    expect(src).not.toContain("its pages and files are no longer in Private");
  });
});
