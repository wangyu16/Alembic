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

/** From the offline page's address (?c=<course>&p=<page>), what to show. */
export function openKept(all: readonly CourseSnapshot[], settings: OfflineSettings, now: number, at: { c: string | null; p: string | null }, signedOut = false): Opened {
  const courses = keptCourses(all, settings, now, signedOut);
  if (!at.c) return courses.length === 1 ? { kind: "course", course: courses[0]!, page: null } : { kind: "list", courses };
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
    semester: o.semester ? { ...o.semester, items: o.semester.items.filter(has) } : null,
    private: o.private.filter(has),
  };
}

/** A page's name as the outline shows it. */
export function pageLabel(s: CourseSnapshot, path: string): string {
  const o = s.outline as StudioOutline | null;
  const all = o && Array.isArray(o.units) ? [...o.course, ...o.units.flatMap((u) => u.items), ...(o.semester?.items ?? []), ...o.private] : [];
  return all.find((i) => i.path === path)?.label ?? (path.split("/").pop() ?? path).replace(/\.(slides|paged)?\.?md$/i, "");
}

/** The offline page's own address for a course and page (reloads open the same place). */
export function offlineHref(c: string | null, p: string | null): string {
  const q = new URLSearchParams();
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
