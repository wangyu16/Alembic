/** The course overview's files box (owner 2026-12-03): one box, three tabs, Course-wide files first. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FilesTabs, type FilesTab } from "./files-tabs";

const tab = (id: FilesTab["id"], label: string, count: number, testId: string): FilesTab => ({ id, label, count, testId, panel: <p>{label} panel</p> });
const three = [tab("course-wide", "Course-wide files", 5, "course-wide-files"), tab("private", "Private", 1, "instructor-only"), tab("this-semester", "This semester", 4, "this-semester")];

describe("[FT] the course files tabs", () => {
  it("[FT-1] WAI-ARIA tabs: a tablist, each tab names its panel, Course-wide files selected and the only tab in the Tab order", () => {
    const h = renderToStaticMarkup(<FilesTabs tabs={three} />);
    expect(h).toContain('role="tablist"');
    expect(h.match(/role="tab"/g)).toHaveLength(3);
    expect(h.match(/role="tabpanel"/g)).toHaveLength(3);
    expect(h).toMatch(/aria-selected="true"[^>]*tabindex="0"[^>]*data-testid="tab-course-wide"/);
    expect(h).toMatch(/aria-selected="false"[^>]*tabindex="-1"[^>]*data-testid="tab-private"/);
    expect(h).toMatch(/aria-selected="false"[^>]*tabindex="-1"[^>]*data-testid="tab-this-semester"/);
    // The other panels stay in the page (a half-typed form keeps its text), hidden.
    expect(h).toMatch(/<div role="tabpanel"[^>]*tabindex="0"[^>]*data-testid="tabpanel-course-wide"/);
    expect(h).toMatch(/<div role="tabpanel"[^>]*hidden=""[^>]*data-testid="tabpanel-private"/);
    expect(h).toContain("This semester panel");
  });
  it("[FT-2] counts in the names, and the old sections' test ids inside their panels", () => {
    const h = renderToStaticMarkup(<FilesTabs tabs={three} />);
    const names = [...h.matchAll(/role="tab"[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
    expect(names).toEqual(["Course-wide files (5)", "Private (1)", "This semester (4)"]);
    for (const id of ["course-wide-files", "instructor-only", "this-semester"]) expect(h).toContain(`data-testid="${id}"`);
    expect(h).not.toMatch(/Instructor only/);
  });
  it("[FT-3] semester pages off: two tabs, an empty one still there", () => {
    const h = renderToStaticMarkup(<FilesTabs tabs={[tab("course-wide", "Course-wide files", 0, "course-wide-files"), tab("private", "Private", 0, "instructor-only")]} />);
    expect(h.match(/role="tab"/g)).toHaveLength(2);
    expect(h.replace(/<[^>]+>/g, "")).toContain("Private (0)");
    expect(h).not.toContain("tab-this-semester");
  });
});
