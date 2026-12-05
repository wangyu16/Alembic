/** A ready-made task on one chapter or the whole course (owner 2026-12-01): what the starter offers before any click. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("./actions", () => ({ startTaskAction: async () => {} }));
const { TaskStarter } = await import("./task-starter");
const { WHOLE_COURSE_REMINDER } = await import("./reminder");

const chapters = [{ slug: "05-gases", title: "Gases" }, { slug: "06-thermo", title: "Thermochemistry" }];
const both = { id: "check", title: "Check", summary: "Checks.", scopes: ["chapter", "course"] as Array<"chapter" | "course"> };
const html = (o: Partial<Parameters<typeof TaskStarter>[0]> = {}) =>
  renderToStaticMarkup(<TaskStarter packageId="p" from={null} task={both} chapters={chapters} here={null} unit="chapter" short={false} {...o} />);

describe("[TS-4] the task starter", () => {
  it("[OM.6] [TS-4a] a task that allows both: the whole course by default, with a chapter picker; its Start asks first (the reminder)", () => {
    const h = html();
    expect(h).toContain('name="scope" value="course"');
    expect(h).toContain("The whole course");
    expect(h).toContain(">Gases</option>");
    expect(h).toMatch(/<button type="button"[^>]*>Start<\/button>/); // not a submit: the reminder comes first
    expect(h).not.toContain(WHOLE_COURSE_REMINDER); // shown only after Start
    expect(WHOLE_COURSE_REMINDER).toBe("This checks the chapters one by one and can take a while (up to about an hour for a large course). Chapters already checked and unchanged are skipped. You can stop at any time; what's done is kept.");
  });
  it("[OM.5] [TS-4b] from a chapter's page: that chapter, picked, and Start starts it (no reminder)", () => {
    const h = html({ here: "06-thermo" });
    expect(h).toContain('name="scope" value="chapter"');
    expect(h).toContain('name="chapter" value="06-thermo"');
    expect(h).toMatch(/<option value="06-thermo" selected="">Thermochemistry<\/option>/);
    expect(h).toMatch(/<button type="submit"[^>]*>Start<\/button>/);
  });
  it("[OM.5] [TS-4c] a task without scopes: the whole course, a plain Start, nothing to pick; a chapter-only task with no chapters can't start", () => {
    const h = html({ task: { ...both, scopes: ["course"] } });
    expect(h).toContain('name="scope" value="course"');
    expect(h).not.toContain("<select");
    expect(h).toMatch(/<button type="submit"[^>]*>Start<\/button>/);
    const none = html({ task: { ...both, scopes: ["chapter"] }, chapters: [] });
    expect(none).toContain("the course has none yet");
    expect(none).toMatch(/<button type="submit" disabled=""[^>]*>Start<\/button>/);
  });
});
