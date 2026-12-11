/**
 * What Settings, the Publish page and the front page preview say about a detail taken from a page (course-map-v3
 * §4.1): by the Publish job's own rule (publicDetailsOf), so they can't disagree with it. Fixture definition: the
 * vendored oer-course@1 plus dev.11's `from`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { derivedDetailViews, expectedDetails, publicDetailsFrom } from "./derived-details-view";

const def = siteType(DEFAULT_SITE_TYPE).definition;
const desc = () => (def.details as Array<Record<string, unknown>>).find((d) => d.id === "description")!;
beforeAll(() => { desc().from = { doc: "course-map", heading: "Summary" }; });
afterAll(() => { delete desc().from; });

const MAP = "concepts/course.md";
const text = (s: string) => `# Course map\n\n## Summary\n\n${s}\n\n## Chapter sequence\n`;
const m = (extra: Record<string, unknown>) => ({ details: { description: "Typed." }, ...extra });

describe("[OF.8] derived detail views", () => {
  it("typed: the page's Summary is offered, the next Publish shows the typed text", () => {
    const [v] = derivedDetailViews(def, m({ status: { [MAP]: "completed" } }) as never, () => text("From the map."), { description: "Typed." });
    expect(v).toMatchObject({ id: "description", source: "typed", fromPage: "From the map.", docLabel: "Course map", heading: "Summary", changes: false });
    expect(expectedDetails({ description: "Typed." }, [v!])).toEqual({ description: "Typed." });
  });
  it("from + completed: the next Publish shows the Summary, marked as a change", () => {
    const [v] = derivedDetailViews(def, m({ status: { [MAP]: "completed" }, detailSources: { description: "from" } }) as never, () => text("From the map."), { description: "Typed." });
    expect(v).toMatchObject({ source: "from", next: "From the map.", changes: true, pageCompleted: true });
    expect(expectedDetails({ description: "Typed." }, [v!])).toEqual({ description: "From the map." });
  });
  it("from + draft: the published value stays (no change); a held or blocked page too", () => {
    const [draft] = derivedDetailViews(def, m({ detailSources: { description: "from" } }) as never, () => text("Draft text."), { description: "Published." });
    expect(draft).toMatchObject({ next: "Published.", changes: false, pageCompleted: false });
    const [held] = derivedDetailViews(def, m({ status: { [MAP]: "completed" }, detailSources: { description: "from" } }) as never, () => text("New."), { description: "Published." }, () => false);
    expect(held).toMatchObject({ next: "Published.", changes: false });
  });
  it("the public copy's details, read defensively", () => {
    expect(publicDetailsFrom(null)).toBeUndefined();
    expect(publicDetailsFrom({ details: { description: "x", bad: 3 } })).toEqual({ description: "x" });
    expect(publicDetailsFrom({ title: "t" })).toEqual({});
  });
});
