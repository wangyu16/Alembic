/**
 * What the offline page opens (Door F stage 2): the kept courses of the person who kept them, and in one of them a
 * page, from what is kept on this device. Pure.
 */
import type { OutlineItem, StudioOutline } from "@/lib/studio-outline";
import { expired, type CourseSnapshot, type KeptPage, type OfflineSettings } from "./policy";

/**
 * The courses this device keeps for the person (newest first); none when nobody's courses are kept, or while signing
 * out has begun on this device (`signedOut`, audit round 1 ML2: shown nothing even if clearing didn't finish).
 */
export function keptCourses(all: readonly CourseSnapshot[], settings: OfflineSettings, now: number, signedOut = false): CourseSnapshot[] {
  if (!settings.userId || signedOut) return [];
  return all.filter((s) => s.userId === settings.userId && !expired(s, now)).sort((a, b) => b.openedAt - a.openedAt);
}

export type Opened =
  | { kind: "list"; courses: CourseSnapshot[] }
  | { kind: "not-kept"; packageId: string; courses: CourseSnapshot[] }
  | { kind: "course"; course: CourseSnapshot; page: null }
  | { kind: "course"; course: CourseSnapshot; page: { path: string; kept: KeptPage } | { path: string; kept: null } };

/**
 * From the offline page's address (?c=<course>&p=<page>; ?all=1 the list itself), what to show. Arriving with no course
 * named and one course kept opens it; "Courses" (`all`) always shows the list (hands-on check 2026-11-12: with one
 * course kept, "Courses" did nothing visible).
 */
export function openKept(all: readonly CourseSnapshot[], settings: OfflineSettings, now: number, at: { c: string | null; p: string | null; all?: boolean }, signedOut = false): Opened {
  const courses = keptCourses(all, settings, now, signedOut);
  if (!at.c) return courses.length === 1 && !at.all ? { kind: "course", course: courses[0]!, page: null } : { kind: "list", courses };
  const course = courses.find((s) => s.packageId === at.c);
  if (!course) return { kind: "not-kept", packageId: at.c, courses };
  if (!at.p) return { kind: "course", course, page: null };
  const kept = course.pages[at.p] ?? null;
  return { kind: "course", course, page: { path: at.p, kept } };
}

/** The outline as kept, with only the pages that are on this device. */
export function keptOutline(s: CourseSnapshot): StudioOutline | null {
  const o = s.outline as StudioOutline | null;
  if (!o || !Array.isArray(o.units)) return null;
  const has = (i: OutlineItem) => i.path in s.pages;
  return {
    ...o,
    units: o.units.map((u) => ({ ...u, items: u.items.filter(has) })).filter((u) => u.items.length),
    course: o.course.filter(has),
    semester: o.semester ? { ...o.semester, items: o.semester.items.filter(has), ...(o.semester.earlier ? { earlier: o.semester.earlier.map((t) => ({ ...t, items: t.items.filter(has) })) } : {}) } : null,
    private: o.private.filter(has),
  };
}

/** A page's name as the outline shows it. */
export function pageLabel(s: CourseSnapshot, path: string): string {
  const o = s.outline as StudioOutline | null;
  const all = o && Array.isArray(o.units) ? [...o.course, ...o.units.flatMap((u) => u.items), ...(o.semester?.items ?? []), ...o.private] : [];
  return all.find((i) => i.path === path)?.label ?? (path.split("/").pop() ?? path).replace(/\.(slides|paged)?\.?md$/i, "");
}

/** The offline page's own address for a course and page, or the list itself (reloads open the same place). */
export function offlineHref(c: string | null, p: string | null, list = false): string {
  const q = new URLSearchParams();
  if (!c && list) q.set("all", "1");
  if (c) q.set("c", c);
  if (c && p) q.set("p", p);
  const s = q.toString();
  return s ? `/offline?${s}` : "/offline";
}

/** "Needs you needs a connection; here is the course as kept on this device." */
export function arrivalNotice(section: string | null | undefined, onPage: boolean): string | null {
  const name = section ? ({ "needs-you": "Needs you", publish: "Publish", assistant: "The assistant", people: "People", sources: "Sources", history: "History" } as Record<string, string>)[section] : undefined;
  return name ? `${name} needs a connection; here is the ${onPage ? "page" : "course"} as kept on this device.` : null;
}

/**
 * Leaving this device as someone (Door F, hands-on check 2026-11-12): the browser's own notes about the person's
 * courses (the recent pages in each course, `alembic.recent.<course>`) are removed. `alembic.device.user` stays: it
 * says whose the changes kept from before owners were recorded are, so they stay that person's (device-save/
 * store.ts `devicePerson`); it names an id only, no course or page.
 */
export function clearPersonNotes(store: Pick<Storage, "key" | "length" | "removeItem"> | null = (() => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } })()): void {
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let k = 0; k < store.length; k++) { const name = store.key(k); if (name?.startsWith("alembic.recent.")) keys.push(name); }
    for (const name of keys) store.removeItem(name);
  } catch { /* storage off */ }
}

/** The sign-out question when changes haven't reached their course (hands-on check: ask once, plainly). */
export function unsentQuestion(n: number): string {
  return n === 1
    ? "1 change hasn't reached the course yet. It stays on this device for you. Sign out?"
    : `${n} changes haven't reached their course yet. They stay on this device for you. Sign out?`;
}

/** Sign out now, or ask first: asked once when changes haven't reached their course; after the answer, go. */
export function signOutStep(remaining: number, confirmed: boolean): "ask" | "go" {
  return remaining > 0 && !confirmed ? "ask" : "go";
}
