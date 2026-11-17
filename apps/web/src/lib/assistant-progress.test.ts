/** G9 critic 4: the live panel says how long the assistant has worked and its latest reported step, never only "started". */
import { describe, expect, it } from "vitest";
import { liveProgress } from "./assistant-progress";

const start = "2026-11-17T15:56:00Z";
const ev = (at: string, text?: string, kind = "progress") => ({ kind, payload: text ? { text } : null, at });

describe("the assistant's live progress", () => {
  it("five quiet minutes after the start read as working, with the time and the latest step's age", () => {
    const p = liveProgress({ startedAt: start, now: new Date("2026-11-17T16:01:10Z"), events: [ev(start, "The assistant started.")], landed: 0 });
    expect(p.working).toBe("5 min so far");
    expect(p.latest).toBe("Latest step, 5 min ago: The assistant started.");
  });
  it("the newest step is the one said; a fresh one has no age; saved changes are counted", () => {
    const p = liveProgress({ startedAt: start, now: new Date("2026-11-17T15:57:20Z"), events: [ev(start, "The assistant started."), ev("2026-11-17T15:57:00Z", "Reading Atoms · Study guide")], landed: 1 });
    expect(p.working).toBe("1 min so far · 1 change saved");
    expect(p.latest).toBe("Latest step: Reading Atoms · Study guide");
  });
  it("just started, no steps yet; a step without words says its kind", () => {
    expect(liveProgress({ startedAt: start, now: new Date(start), events: [], landed: 0 })).toEqual({ working: "less than a minute so far", latest: null });
    expect(liveProgress({ startedAt: start, now: new Date(start), events: [ev(start, undefined, "note")], landed: 2 }).latest).toBe("Latest step: note");
  });
});
