import { describe, expect, it } from "vitest";
import { AUTO_COURSES, DEFAULT_ALLOWANCE, EXPIRY_MS, PICTURE_CUTOFF, formatBytes, keepsPicture, keepsText, picturePlan, prune, roomOffer, type CourseSnapshot } from "./policy";

const MB = 1024 * 1024;
const DAY = 86_400_000;
const NOW = 1_000 * DAY;

function snap(id: string, o: Partial<CourseSnapshot> & { textMB?: number; picMB?: number } = {}): CourseSnapshot {
  const { textMB = 0, picMB = 0, ...rest } = o;
  return {
    packageId: id, userId: "u1", title: id, openedAt: NOW, savedAt: NOW, head: "h", keep: false, instructor: false, mayPrivate: true, outline: null,
    pages: textMB ? { "a.md": { blob: "b", version: "v", text: "x".repeat((textMB * MB) / 2), private: false } } : {},
    pictures: { kept: picMB > 0, paths: {}, bytes: picMB * MB },
    ...rest,
  };
}

describe("what of a course is kept on the device", () => {
  const off = { instructor: false, mayPrivate: true };
  const on = { instructor: true, mayPrivate: true };
  it("keeps text pages; never records, sources, the server's own files or other files", () => {
    for (const p of ["units/gases/study-guide.md", "units/gases/lecture.slides.md", "course/syllabus.paged.md", "README.md"]) expect(keepsText(p, off), p).toBe(true);
    for (const p of [
      "private/sources/src_aaaaaaaaaaaaaaaaaaaaaaaaaa.json", "private/sources/notes.md", ".alembic/assets/a.md", ".github/x.md",
      "alembic.json", "units/gases/figure.png", "../escape.md", "/abs/../../x.md",
    ]) expect(keepsText(p, on), p).toBe(false);
  });
  it("[claim] keeps nothing private unless it is turned on for the course, and only for someone who may see it", () => {
    for (const p of ["private/answer-key.md", "private/instructor/notes.md", "private/x.slides.md", "./private/k.md", "units/../private/k.md"]) {
      expect(keepsText(p, off), p).toBe(false);
      expect(keepsText(p, { instructor: true, mayPrivate: false }), p).toBe(false);
    }
    expect(keepsText("private/answer-key.md", on)).toBe(true);
    expect(keepsText("private/sources/s.md", on)).toBe(false);
    expect(keepsPicture("private/key-figure.png", off)).toBe(false);
    expect(keepsPicture("private/key-figure.png", on)).toBe(true);
    expect(keepsPicture("units/gases/figures/a.svg", off)).toBe(true);
    expect(keepsPicture("units/gases/handout.pdf", off)).toBe(false);
  });
});

describe("which courses stay (five automatic, Keep on this device, 100 MB, 30 days)", () => {
  it("keeps the five most recently opened; the oldest goes first; a course marked Keep is extra", () => {
    const all = Array.from({ length: 7 }, (_, k) => snap(`c${k}`, { openedAt: NOW - k * DAY }));
    all[6]!.keep = true;
    expect(prune(all, { now: NOW, allowance: DEFAULT_ALLOWANCE }).drop).toEqual(["c5"]);
    expect(AUTO_COURSES).toBe(5);
  });
  it("the course being opened always counts among the five", () => {
    const all = Array.from({ length: 6 }, (_, k) => snap(`c${k}`, { openedAt: NOW - k * DAY }));
    expect(prune(all, { now: NOW, allowance: DEFAULT_ALLOWANCE, current: "c5" }).drop).toEqual(["c4"]);
  });
  it("a snapshot older than 30 days is dropped unless marked Keep on this device", () => {
    const old = NOW - EXPIRY_MS - 1;
    const all = [snap("fresh"), snap("stale", { savedAt: old, openedAt: old }), snap("kept", { savedAt: old, openedAt: old, keep: true })];
    expect(prune(all, { now: NOW, allowance: DEFAULT_ALLOWANCE }).drop).toEqual(["stale"]);
  });
  it("over the allowance, the oldest automatic course goes, never the one being opened nor one marked Keep", () => {
    const all = [snap("new", { textMB: 30, openedAt: NOW }), snap("mid", { textMB: 30, openedAt: NOW - DAY }), snap("old", { textMB: 30, openedAt: NOW - 2 * DAY }), snap("kept", { textMB: 30, keep: true, openedAt: NOW - 9 * DAY })];
    expect(prune(all, { now: NOW, allowance: 100 * MB, current: "old" }).drop).toEqual(["mid"]);
  });
  it("if still over, pictures go before any course marked Keep", () => {
    const all = [snap("kept", { textMB: 10, picMB: 39, keep: true, openedAt: NOW - DAY }), snap("here", { textMB: 10, picMB: 39 })];
    expect(prune(all, { now: NOW, allowance: 60 * MB, current: "here" })).toEqual({ drop: [], dropPictures: ["kept"] });
  });
  it("a course whose pictures take more than 40 MB is kept without them", () => {
    expect(picturePlan(PICTURE_CUTOFF + 1, { textBytes: MB, allowance: DEFAULT_ALLOWANCE })).toEqual({ kept: false, skipped: "too-large" });
    expect(picturePlan(PICTURE_CUTOFF, { textBytes: MB, allowance: DEFAULT_ALLOWANCE })).toEqual({ kept: true });
    expect(picturePlan(30 * MB, { textBytes: 80 * MB, allowance: DEFAULT_ALLOWANCE })).toEqual({ kept: false, skipped: "no-room" });
  });
});

describe("Keep more courses on this device? (owner 2026-11-06)", () => {
  const roomy = { quota: 10_000 * MB, usage: 50 * MB };
  it("asks at about 80% of the allowance, offering larger allowances the browser can spare", () => {
    expect(roomOffer({ used: 79 * MB, allowance: 100 * MB, declinedAt: null, estimate: roomy })).toBeNull();
    expect(roomOffer({ used: 80 * MB, allowance: 100 * MB, declinedAt: null, estimate: roomy })).toEqual([250 * MB, 500 * MB]);
    // Only what the browser says it can spare (its storage estimate).
    expect(roomOffer({ used: 80 * MB, allowance: 100 * MB, declinedAt: null, estimate: { quota: 400 * MB, usage: 100 * MB } })).toEqual([250 * MB]);
    expect(roomOffer({ used: 80 * MB, allowance: 100 * MB, declinedAt: null, estimate: { quota: 150 * MB, usage: 100 * MB } })).toBeNull();
    // No estimate from the browser: the smaller step only.
    expect(roomOffer({ used: 90 * MB, allowance: 100 * MB, declinedAt: null, estimate: null })).toEqual([250 * MB]);
  });
  it("after no, it doesn't ask again until the allowance changes", () => {
    expect(roomOffer({ used: 95 * MB, allowance: 100 * MB, declinedAt: 100 * MB, estimate: roomy })).toBeNull();
    expect(roomOffer({ used: 210 * MB, allowance: 250 * MB, declinedAt: 100 * MB, estimate: roomy })).toEqual([500 * MB, 1000 * MB]);
  });
  it("says sizes plainly", () => {
    expect(formatBytes(0)).toBe("0 MB");
    expect(formatBytes(1000)).toBe("less than 1 MB");
    expect(formatBytes(23 * MB)).toBe("23 MB");
    expect(formatBytes(1000 * MB)).toBe("1 GB");
  });
});
