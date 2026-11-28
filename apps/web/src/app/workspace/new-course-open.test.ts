/** New course closed by default (owner 2026-11-28), open whenever a flow needs it: no flow may land on a closed box. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newCourseOpen } from "./new-course-open";

const read = (f: string) => readFileSync(join(__dirname, f), "utf8");
const page = read("page.tsx");
// The page's NOTICE keys, as written in its source.
const noticeBlock = page.slice(page.indexOf("const NOTICE"), page.indexOf("};", page.indexOf("const NOTICE")));
const noticeKeys = new Set([...noticeBlock.matchAll(/^\s*"?([a-z-]+)"?:/gm)].map((m) => m[1]!));

describe("New course box: open or closed", () => {
  it("is closed for someone with courses and nothing under way", () => {
    expect(newCourseOpen({ courses: 3, noticeKnown: false })).toBe(false);
    expect(newCourseOpen({ courses: 3, notice: "nonsense", noticeKnown: false })).toBe(false);
  });
  it("is open with no course yet", () => {
    expect(newCourseOpen({ courses: 0, noticeKnown: false })).toBe(true);
  });
  it("is open for every notice and for adapting", () => {
    for (const n of noticeKeys) expect(newCourseOpen({ courses: 2, notice: n, noticeKnown: true })).toBe(true);
    expect(newCourseOpen({ courses: 2, noticeKnown: false, adapt: "pkg-a" })).toBe(true);
    expect(newCourseOpen({ courses: 2, noticeKnown: false, adaptm: "No published course was found." })).toBe(true);
    expect(newCourseOpen({ courses: 2, noticeKnown: false, find: "1" })).toBe(true);
  });
  it("every notice the workspace's actions send back is one the page knows (so it opens the box)", () => {
    expect(noticeKeys.size).toBeGreaterThan(10);
    const sent = new Set<string>();
    for (const f of ["v3-actions.ts", "adapt-v3-actions.ts"]) for (const m of read(f).matchAll(/\/workspace\?notice=([a-z-]+)/g)) sent.add(m[1]!);
    // Template-built ones: the kinds of a connection and of a failed make, mapped to these words.
    for (const k of ["connect", "connected", "not-yours", "unconfigured", "failed-connect", "gone", "paused", "setup", "busy", "unreachable", "access", "scope", "name-taken", "github-ok", "check-failed"]) sent.add(k);
    for (const n of sent) expect(noticeKeys, n).toContain(n);
  });
  it("the page keeps the box's test hooks and passes the computed state", () => {
    for (const id of ["new-course", "github-connection", "bring-in", "adapt"]) expect(page).toContain(`data-testid="${id}"`);
    expect(page).toMatch(/data-testid="new-course" open=\{newOpen\}/);
    // A draft kept across the trip to GitHub opens the box from the browser.
    expect(read("new-course-draft.tsx")).toMatch(/closest\("details"\)[\s\S]{0,80}open = true/);
  });
});
