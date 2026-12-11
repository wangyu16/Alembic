/**
 * The course page as a course (RC.14): chapters in the course's own order
 * with their titles, each with its parts by name; then course-wide files and
 * private files (shown as Private). Pure: from the manifest's chapters and the paths of
 * the documents in the working tree.
 */
import { profileFor, SITE_TYPES, siteTypeKeyOf, siteTypeOf } from "@alembic/package-contract";

/**
 * The course's own type's layout (extension-seams-v3 §6): its parts (the content profile's, FD-10), its unit folders
 * (`unitFolders`, the part before `{unit}`: their files are the unit's), and its course-wide documents' labels (a
 * course map, an about page: never names Alembic knows). A type this Alembic doesn't carry: none of them (its files are
 * listed by name), never the default type's.
 */
function layoutOf(course: { type?: unknown } | null | undefined) {
  if (!SITE_TYPES.has(siteTypeKeyOf(course))) return { parts: [], unitFolders: [], siteLabels: new Map<string, string>(), siteDocs: [] as ExpectedLink[] };
  const def = siteTypeOf(course).definition;
  const site = def.documents.filter((d) => d.scope === "site");
  // The type's course-wide documents, each always listed (course-map-v3 §2: must-haves): those on the website first,
  // then the planning ones (public, not listed), each group in the type's order. A fixed kind is the type's own.
  const docs = site.filter((d) => d.who !== "fixed");
  return {
    parts: profileFor(course).unitParts.map((p) => ({ id: p.id, label: p.label, path: p.path })),
    unitFolders: (def.unitFolders ?? []).map((f) => f.path.split("{unit}")[0]!),
    siteLabels: new Map(site.map((d) => [d.path, d.label])),
    siteDocs: [...docs.filter((d) => d.website !== false), ...docs.filter((d) => d.website === false)].map((d) => ({ label: d.label, path: d.path, doc: d.id })),
  };
}

export interface OutlineLink { label: string; path: string }
/** A document the course type expects (a must-have, course-map-v3 §2): listed whether it exists or not. */
export interface ExpectedLink extends OutlineLink {
  /** A unit part's id (to start it in a chapter). */
  part?: string;
  /** A course-wide document's id (to start it). */
  doc?: string;
}
export interface Outline {
  /** `expected`: every part the type expects in the chapter, in the type's order (`parts` are those that exist). */
  chapters: Array<{ slug: string; title: string; parts: OutlineLink[]; missing: string[]; more: OutlineLink[]; expected: ExpectedLink[] }>;
  course: OutlineLink[];
  /** The type's course-wide documents, in the order they are listed (on the website first, then planning pages). */
  courseExpected: ExpectedLink[];
  /** The course's private files (under `private/`): shown as Private, never published. */
  private: OutlineLink[];
}

const nice = (path: string) => {
  const name = path.split("/").pop() ?? path;
  const words = name.replace(/\.(slides|paged)\.md$/i, " ($1)").replace(/\.md$/i, "").replace(/[-_]+/g, " ");
  // A file named in capitals (ATTRIBUTION.md) reads as a normal name.
  const calm = /^[A-Z0-9 ]{4,}$/.test(words) ? words.charAt(0) + words.slice(1).toLowerCase() : words;
  return calm.replace(/^\w/, (c) => c.toUpperCase());
};

/** `course`: the course's settings (its `type`; none recorded: the default type). */
export function courseOutline(chapters: ReadonlyArray<{ slug: string; title: string }>, docs: readonly string[], course: { type?: unknown } | null): Outline {
  const { parts: PARTS, unitFolders: UNIT_FOLDERS, siteLabels: SITE_LABELS, siteDocs } = layoutOf(course);
  const left = new Set(docs);
  const out: Outline = { chapters: [], course: [], courseExpected: siteDocs, private: [] };
  for (const ch of chapters) {
    const parts: OutlineLink[] = [];
    const missing: string[] = [];
    for (const p of PARTS) {
      const path = p.path(ch.slug);
      if (left.delete(path)) parts.push({ label: p.label, path }); else missing.push(p.label);
    }
    const more = [...left].filter((d) => UNIT_FOLDERS.some((f) => d.startsWith(`${f}${ch.slug}/`))).sort();
    for (const d of more) left.delete(d);
    out.chapters.push({ slug: ch.slug, title: ch.title, parts, missing, more: more.map((path) => ({ label: nice(path), path })), expected: PARTS.map((p) => ({ label: p.label, path: p.path(ch.slug), part: p.id })) });
  }
  for (const d of [...left].sort()) {
    if (d.startsWith("private/")) out.private.push({ label: nice(d), path: d });
    else out.course.push({ label: SITE_LABELS.get(d) ?? nice(d), path: d });
  }
  return out;
}
