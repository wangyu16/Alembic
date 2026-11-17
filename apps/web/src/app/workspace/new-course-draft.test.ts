/** The New course form kept across the trip to GitHub (G9 blind run): what is restored, and when it is created on its own. */
import { describe, expect, it } from "vitest";
import { createsNow, keptDraft } from "./new-course-draft";

const now = Date.parse("2026-11-16T12:00:00Z");
const raw = (over: object = {}) => JSON.stringify({ title: "Gases", license: "CC-BY-4.0", chapters: "Intro\nLaws", start: true, at: now - 60_000, sent: true, auto: false, ...over });

describe("keptDraft", () => {
  it("restores what was typed", () => {
    expect(keptDraft(raw(), [], now)).toMatchObject({ title: "Gases", chapters: "Intro\nLaws", license: "CC-BY-4.0", start: true, sent: true });
  });
  it("forgets a draft once a course with its title has been made since", () => {
    expect(keptDraft(raw(), [{ title: "Gases", at: new Date(now).toISOString() }], now)).toBeNull();
  });
  it("keeps a draft whose title matches only an older course", () => {
    expect(keptDraft(raw(), [{ title: "Gases", at: new Date(now - 3_600_000).toISOString() }], now)).not.toBeNull();
  });
  it("forgets a day-old, empty or unreadable draft", () => {
    expect(keptDraft(raw({ at: now - 25 * 3_600_000 }), [], now)).toBeNull();
    expect(keptDraft(raw({ title: " ", chapters: "" }), [], now)).toBeNull();
    expect(keptDraft("{not json", [], now)).toBeNull();
    expect(keptDraft(null, [], now)).toBeNull();
  });
});

describe("createsNow", () => {
  it("creates a sent draft once, only on the way back from connecting GitHub", () => {
    const d = keptDraft(raw(), [], now);
    expect(createsNow(d, "connected")).toBe(true);
    expect(createsNow(d, "failed")).toBe(false);
    expect(createsNow(d, undefined)).toBe(false);
    expect(createsNow(keptDraft(raw({ auto: true }), [], now), "connected")).toBe(false);
    expect(createsNow(keptDraft(raw({ sent: false }), [], now), "connected")).toBe(false);
  });
});
