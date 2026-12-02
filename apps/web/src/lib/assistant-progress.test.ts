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

describe("[JM-2] a job's credits as shown: the meter's figure for every end (owner 2026-12-01)", async () => {
  const { jobCreditsText, progressLines } = await import("./assistant-progress");
  const job = (o: Partial<{ status: string; ended_at: string | null; settled_at: string | null; spent_credits: number }>) =>
    ({ status: "failed", ended_at: "2026-12-01T10:00:00Z", settled_at: "2026-12-01T10:12:00Z", spent_credits: 0, ...o });
  it("[OM.4] [JM-2a] settled: the meter's figure, even where the settled column says 0 (the 66-call job)", () => {
    expect(jobCreditsText(job({}), 30.02)).toBe("30.0 credits");
    expect(jobCreditsText(job({ spent_credits: 12.34 }), undefined)).toBe("12.3 credits"); // no meter here: the settled figure
    expect(jobCreditsText(job({ status: "cancelled", spent_credits: 0 }), 0)).toBe("0.0 credits");
  });
  it("[OM.4] [JM-2b] ended, not settled yet: what it used so far; running: used so far", () => {
    expect(jobCreditsText(job({ settled_at: null }), 4.56)).toBe("4.6 credits so far (settling)");
    expect(jobCreditsText(job({ settled_at: null }), null)).toBe("credit being settled (a few minutes)");
    expect(jobCreditsText(job({ status: "running", ended_at: null, settled_at: null }), 2)).toBe("2.0 credits used so far");
    expect(jobCreditsText(job({ status: "running", ended_at: null, settled_at: null }), undefined)).toBe("");
  });
  it("[OM.7] [PL-3] the job's own progress lines, oldest first; other events and lines from elsewhere are not in the list", () => {
    expect(progressLines([
      { seq: 9, kind: "progress", payload: { text: "Chapter 6 Thermochemistry: checked", line: true } },
      { seq: 3, kind: "progress", payload: { text: "Chapter 5 Gases: checked", line: true } },
      { seq: 4, kind: "progress", payload: { text: "The assistant started." } },
      { seq: 5, kind: "tool", payload: { text: "x", line: true } },
      { seq: 6, kind: "progress", payload: { line: true } },
    ])).toEqual([{ seq: 3, text: "Chapter 5 Gases: checked" }, { seq: 9, text: "Chapter 6 Thermochemistry: checked" }]);
  });
});
