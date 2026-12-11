/**
 * Go to…'s places (course-map-v3 §2, step 2b): the course home (with the course's Settings: owner 2026-12-06) and the
 * section pages, found by typed words like the pages are. This semester only while the course website is on (the panel lists it then only). Pure: used by the
 * palette in the browser.
 */
import { mediaHref, sectionHref } from "./course-sections";

export interface GotoPlace {
  label: string;
  href: string;
  /** Other words it is found by (never shown). */
  words: string;
}

/** Every typed word appears (in any order); a name that starts with the query ranks first. 0: no match. */
export function score(hay: string, q: string): number {
  const h = hay.toLowerCase();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || !words.every((w) => h.includes(w))) return 0;
  return h.startsWith(q.toLowerCase()) ? 3 : words.every((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(h)) ? 2 : 1;
}

/** The places, in the panel's order. `semester`: the course website is on. `unitsLabel`: the type's word for chapters. */
export function gotoPlaces(packageId: string, opts: { semester: boolean; unitsLabel?: string }): GotoPlace[] {
  const units = opts.unitsLabel?.trim() || "Chapters";
  return [
    { label: "Course home and settings", href: `/workspace/${packageId}/course`, words: "overview start publish website completion needs you options details licence look themes front page editing computer" },
    { label: "Course", href: sectionHref(packageId, "course"), words: "course-wide pages about this course add a course page your own pages" },
    { label: units, href: sectionHref(packageId, "chapters"), words: "chapters units add rename move remove" },
    ...(opts.semester ? [{ label: "This semester", href: sectionHref(packageId, "semester"), words: "term semester catalogue syllabus schedule announcements assignments office hours links past exams switch on off start a new term" }, { label: "Earlier semesters", href: `${sectionHref(packageId, "semester")}#terms`, words: "earlier semesters terms archive past term move to private" }] : []),
    { label: "Pictures & media", href: mediaHref(packageId), words: "pictures and media images figures files descriptions" },
    { label: "Private", href: sectionHref(packageId, "private"), words: "private pages exams files answer keys" },
    { label: "History & snapshots", href: sectionHref(packageId, "history"), words: "history and snapshots versions changes" },
  ];
}

/**
 * The places matching what was typed, best first, with a rank comparable to the palette's pages (a page's rank is
 * 4…6): a place whose name matches ranks with the best pages (a name starting with the query above them); one found
 * only by its other words ranks below every page.
 */
export function matchPlaces(places: readonly GotoPlace[], query: string): Array<GotoPlace & { s: number }> {
  const q = query.trim();
  if (!q) return [];
  const out: Array<GotoPlace & { s: number }> = [];
  for (const p of places) {
    const own = score(p.label, q);
    const s = own ? own + 4.5 : score(`${p.label} ${p.words}`, q) ? 2.5 : 0;
    if (s) out.push({ ...p, s });
  }
  return out.sort((a, b) => b.s - a.s);
}
