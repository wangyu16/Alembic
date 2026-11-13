import { describe, expect, it } from "vitest";
import { arrivalNotice, keptCourses, keptOutline, offlineHref, openKept, pageLabel } from "./open";
import { EXPIRY_MS, defaultSettings, type CourseSnapshot } from "./policy";
import type { StudioOutline } from "@/lib/studio-outline";

const NOW = 400 * 86_400_000;
const outline: StudioOutline = {
  units: [{ slug: "gases", title: "Gases", items: [{ label: "Study guide", path: "units/gases/study-guide.md", state: null }, { label: "Slides", path: "units/gases/lecture.slides.md", state: null }] }, { slug: "empty", title: "Empty", items: [{ label: "Gone", path: "units/empty/x.md", state: null }] }],
  unitsLabel: "Units", course: [{ label: "Syllabus", path: "course/syllabus.md", state: null }], semester: null, assets: 0, private: [],
};
const snap = (id: string, o: Partial<CourseSnapshot> = {}): CourseSnapshot => ({
  packageId: id, userId: "u1", title: id.toUpperCase(), openedAt: NOW, savedAt: NOW, head: "h", keep: false, instructor: false, mayPrivate: true, outline,
  pages: { "units/gases/study-guide.md": { blob: "b", version: "v1", text: "# Gases", private: false }, "units/gases/lecture.slides.md": { blob: "b", version: "v2", text: "# S", private: false }, "course/syllabus.md": { blob: "b", version: "v3", text: "# Syl", private: false } },
  pictures: { kept: false, paths: {}, bytes: 0 }, ...o,
});
const me = { ...defaultSettings(), userId: "u1" };

describe("the offline page opens what is kept", () => {
  it("[claim] a studio page offline opens the kept course at that page, from its kept text and version", () => {
    const all = [snap("gc"), snap("bio", { openedAt: NOW - 1 })];
    const o = openKept(all, me, NOW, { c: "gc", p: "units/gases/study-guide.md" });
    expect(o).toMatchObject({ kind: "course", course: { packageId: "gc" }, page: { path: "units/gases/study-guide.md", kept: { text: "# Gases", version: "v1" } } });
    expect(openKept(all, me, NOW, { c: "gc", p: null })).toMatchObject({ kind: "course", page: null });
    expect(openKept(all, me, NOW, { c: "gc", p: "private/key.md" })).toMatchObject({ kind: "course", page: { path: "private/key.md", kept: null } });
  });
  it("lists the kept courses (newest first); one alone opens directly; a course not kept says so", () => {
    expect(openKept([snap("gc", { openedAt: 1 }), snap("bio", { openedAt: 2 })], me, NOW, { c: null, p: null })).toMatchObject({ kind: "list", courses: [{ packageId: "bio" }, { packageId: "gc" }] });
    expect(openKept([snap("gc")], me, NOW, { c: null, p: null })).toMatchObject({ kind: "course", course: { packageId: "gc" } });
    expect(openKept([snap("gc")], me, NOW, { c: "chem", p: null })).toMatchObject({ kind: "not-kept", packageId: "chem" });
  });
  it("never shows another person's courses, nor any after signing out, nor expired ones", () => {
    expect(keptCourses([snap("gc", { userId: "u2" })], me, NOW)).toEqual([]);
    expect(keptCourses([snap("gc")], defaultSettings(), NOW)).toEqual([]);
    expect(keptCourses([snap("gc", { savedAt: NOW - EXPIRY_MS - 1 })], me, NOW)).toEqual([]);
    expect(keptCourses([snap("gc", { savedAt: NOW - EXPIRY_MS - 1, keep: true })], me, NOW)).toHaveLength(1);
  });
  it("the outline shows only pages that are kept; names come from it", () => {
    const o = keptOutline(snap("gc"))!;
    expect(o.units.map((u) => u.slug)).toEqual(["gases"]);
    expect(pageLabel(snap("gc"), "units/gases/lecture.slides.md")).toBe("Slides");
    expect(pageLabel(snap("gc", { outline: null }), "units/x/notes.slides.md")).toBe("notes");
    expect(offlineHref("gc", "units/a b.md")).toBe("/offline?c=gc&p=units%2Fa+b.md");
    expect(offlineHref(null, "x")).toBe("/offline");
  });
  it("[ML2] once signing out has begun on this device, nothing is shown, even if clearing didn't finish", () => {
    expect(openKept([snap("gc")], me, NOW, { c: "gc", p: "units/gases/study-guide.md" }, true)).toEqual({ kind: "not-kept", packageId: "gc", courses: [] });
    expect(openKept([snap("gc")], me, NOW, { c: null, p: null }, true)).toEqual({ kind: "list", courses: [] });
  });
  it("[blind re-check F2] arriving from a section that needs a connection names it, once", () => {
    expect(arrivalNotice("needs-you", false)).toBe("Needs you needs a connection; here is the course as kept on this device.");
    expect(arrivalNotice("history", true)).toBe("History needs a connection; here is the page as kept on this device.");
    expect(arrivalNotice("assistant", false)).toMatch(/^The assistant needs a connection/);
    expect(arrivalNotice(null, false)).toBeNull();
    expect(arrivalNotice("<script>", false)).toBeNull();
  });
});

describe("[hands-on check 2026-11-12] the offline home, sign-out words and notes", () => {
  it("'Courses' always shows the list, also with one course kept; arriving with one opens it", async () => {
    const { openKept: o, offlineHref: h } = await import("./open");
    const one = [{ packageId: "gc", userId: "u1", title: "GC", openedAt: 1, savedAt: Date.now(), head: "h", keep: false, instructor: false, mayPrivate: false, outline: null, pages: {}, pictures: { kept: false, paths: {}, bytes: 0 } }];
    const me = { id: "settings" as const, allowance: 1, declinedAt: null, userId: "u1" };
    expect(o(one, me, Date.now(), { c: null, p: null })).toMatchObject({ kind: "course" });
    expect(o(one, me, Date.now(), { c: null, p: null, all: true })).toMatchObject({ kind: "list", courses: [{ packageId: "gc" }] });
    expect(h(null, null, true)).toBe("/offline?all=1");
    expect(h("gc", null, true)).toBe("/offline?c=gc");
  });
  it("asks once, plainly, before signing out with changes not yet in a course", async () => {
    const { unsentQuestion } = await import("./open");
    expect(unsentQuestion(1)).toBe("1 change hasn't reached the course yet. It stays on this device for you. Sign out?");
    expect(unsentQuestion(3)).toMatch(/^3 changes haven't reached their course yet\. They stay on this device for you\. Sign out\?$/);
  });
  it("sign-out removes the recent pages kept for each course, and nothing else", async () => {
    const { clearPersonNotes } = await import("./open");
    const m = new Map([["alembic.recent.gc", "[\"a.md\"]"], ["alembic.recent.bio", "[]"], ["alembic.device.user", "u1"], ["alembic-theme", "dark"]]);
    clearPersonNotes({ get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, removeItem: (k: string) => { m.delete(k); } });
    expect([...m.keys()]).toEqual(["alembic.device.user", "alembic-theme"]);
  });
});

describe("[hands-on re-check 2026-11-12] one sign-out question for every entry point", () => {
  it("asks once when changes haven't reached their course, and goes after the answer or with none", async () => {
    const { signOutStep } = await import("./open");
    expect(signOutStep(1, false)).toBe("ask");
    expect(signOutStep(1, true)).toBe("go");
    expect(signOutStep(0, false)).toBe("go");
  });
});
