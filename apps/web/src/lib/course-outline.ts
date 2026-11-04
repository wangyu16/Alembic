/**
 * The course page as a course (RC.14): chapters in the course's own order
 * with their titles, each with its parts by name; then course-wide files and
 * instructor-only files. Pure: from the manifest's chapters and the paths of
 * the documents in the working tree.
 */
import { activeProfile, DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
// The chapter's parts are the content profile's (FD-10).
const PARTS: ReadonlyArray<{ label: string; path: (slug: string) => string }> = activeProfile.unitParts.map((p) => ({ label: p.label, path: p.path }));
// Course-wide documents go by the site type's own labels (a course map, an about page), never names Alembic knows.
// A unit's own folders (the site type's `unitFolders`, the part before `{unit}`): their files are the unit's.
const UNIT_FOLDERS = (siteType(DEFAULT_SITE_TYPE).definition.unitFolders ?? []).map((f) => f.path.split("{unit}")[0]!);
const SITE_LABELS = new Map(siteType(DEFAULT_SITE_TYPE).definition.documents.filter((d) => d.scope === "site").map((d) => [d.path, d.label]));

export interface OutlineLink { label: string; path: string }
export interface Outline {
  chapters: Array<{ slug: string; title: string; parts: OutlineLink[]; missing: string[]; more: OutlineLink[] }>;
  course: OutlineLink[];
  instructor: OutlineLink[];
}

const nice = (path: string) => {
  const name = path.split("/").pop() ?? path;
  const words = name.replace(/\.(slides|paged)\.md$/i, " ($1)").replace(/\.md$/i, "").replace(/[-_]+/g, " ");
  // A file named in capitals (ATTRIBUTION.md) reads as a normal name.
  const calm = /^[A-Z0-9 ]{4,}$/.test(words) ? words.charAt(0) + words.slice(1).toLowerCase() : words;
  return calm.replace(/^\w/, (c) => c.toUpperCase());
};

export function courseOutline(chapters: ReadonlyArray<{ slug: string; title: string }>, docs: readonly string[]): Outline {
  const left = new Set(docs);
  const out: Outline = { chapters: [], course: [], instructor: [] };
  for (const ch of chapters) {
    const parts: OutlineLink[] = [];
    const missing: string[] = [];
    for (const p of PARTS) {
      const path = p.path(ch.slug);
      if (left.delete(path)) parts.push({ label: p.label, path }); else missing.push(p.label);
    }
    const more = [...left].filter((d) => UNIT_FOLDERS.some((f) => d.startsWith(`${f}${ch.slug}/`))).sort();
    for (const d of more) left.delete(d);
    out.chapters.push({ slug: ch.slug, title: ch.title, parts, missing, more: more.map((path) => ({ label: nice(path), path })) });
  }
  for (const d of [...left].sort()) {
    if (d.startsWith("private/")) out.instructor.push({ label: nice(d), path: d });
    else out.course.push({ label: SITE_LABELS.get(d) ?? nice(d), path: d });
  }
  return out;
}
