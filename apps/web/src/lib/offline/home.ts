/**
 * The offline home (Door F, offline-v3.md "The installed app"): what a cold launch of the installed app shows with no
 * connection: the courses kept on this device for the person, each with how many of their changes are waiting to go
 * to the course, and one plain line. Pure.
 */
import { parkedPrefix, type DeviceDraft } from "@/lib/device-save/store";
import type { CourseSnapshot } from "./policy";

export interface HomeCourse {
  packageId: string;
  title: string;
  savedAt: number;
  /** The person's changes to this course kept on this device and not in the course yet. */
  waiting: number;
}

/**
 * The person's changes waiting on this device, by course: their own records not yet in the course, and those put aside
 * for them (another person opened the page meanwhile); one per page. Another person's are never counted (audit round
 * 1 H1: never shown for anyone else). A change already sent whose reply was lost (`sentId`) still counts: the course
 * hasn't confirmed it.
 */
export function waitingByCourse(drafts: readonly DeviceDraft[], me: string | null): Map<string, number> {
  const out = new Map<string, number>();
  if (!me) return out;
  const pages = new Set<string>();
  const parked = parkedPrefix(me);
  for (const d of drafts) {
    if (d.synced !== false) continue;
    let rest: string;
    if (d.key.startsWith("parked:")) {
      if (!d.key.startsWith(parked)) continue;
      rest = d.key.slice(parked.length);
    } else {
      if (d.userId !== me) continue;
      rest = d.key;
    }
    const at = rest.indexOf(":");
    if (at <= 0 || pages.has(rest)) continue;
    pages.add(rest);
    const pkg = rest.slice(0, at);
    out.set(pkg, (out.get(pkg) ?? 0) + 1);
  }
  return out;
}

/** The kept courses (already the person's, newest first) with their waiting counts. */
export function homeCourses(courses: readonly CourseSnapshot[], drafts: readonly DeviceDraft[], me: string | null): HomeCourse[] {
  const waiting = waitingByCourse(drafts, me);
  return courses.map((c) => ({ packageId: c.packageId, title: c.title, savedAt: c.savedAt, waiting: waiting.get(c.packageId) ?? 0 }));
}

/** "2 changes are waiting to go to the course." Nothing when none. */
export function waitingWords(n: number, many = false): string | null {
  if (n <= 0) return null;
  const what = n === 1 ? "1 change is" : `${n} changes are`;
  return `${what} waiting on this device to go to ${many ? "your courses" : "the course"}`;
}

/** The home's opening line, offline or back online. */
export function homeLine(o: { online: boolean; courses: number; waiting: number }): string {
  if (o.courses === 0) {
    return o.online
      ? "No course is kept on this device yet. The courses you open while online are kept here, so you can work on them without a connection."
      : "No course is kept on this device yet, so there is nothing to open without a connection. While online, open the courses you want with you; they are kept here.";
  }
  const sent = o.waiting > 0 ? (o.online ? " They are being sent now." : " They go to the course on their own when you're back online.") : "";
  const w = waitingWords(o.waiting, true);
  return o.online
    ? `These courses are kept on this device.${w ? ` ${w}.${sent}` : ""}`
    : `You can read and change these courses here; changes are kept on this device.${w ? ` ${w}.${sent}` : " They go to the course on their own when you're back online."}`;
}
