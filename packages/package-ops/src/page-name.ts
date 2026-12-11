/**
 * A course page's name for people, from its path alone (blind round 3 P5: messages, History and Needs you name pages
 * by title, never by file): a site document by its label ("About this course"); a unit part's file → "<Unit> · <Part
 * label>" (e.g. "Gases · Study guide"); anything else from its file name. Pure.
 */
import { profileFor, SITE_TYPES, siteTypeKeyOf, siteTypeOf } from "@alembic/package-contract";

const words = (s: string) => s.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** A course's chapters (its settings' list), so a chapter's part is named by the chapter's own title. */
export type ChapterTitles = ReadonlyArray<{ slug: string; title: string }>;

/**
 * `chapters`: the course's chapter list (and, for pages offered from an original, the original's): a chapter's part
 * is then named "<the chapter's title as written> · <part>" (blind round 4 S5), never re-cased from its file name.
 * `course`: the course's settings (its `type` names the labels; none given or none recorded: the default type's). A
 * type this Alembic doesn't carry names every page by its file name.
 */
export function pageName(path: string, chapters?: ChapterTitles | null, course?: { type?: unknown } | null): string {
  const file = path.split("/").pop() ?? path;
  const base = file.replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "");
  if (!SITE_TYPES.has(siteTypeKeyOf(course))) return words(base);
  const doc = siteTypeOf(course).definition.documents.find((d) => d.scope === "site" && d.path === path);
  if (doc) return doc.label;
  const part = profileFor(course).unitParts.find((p) => p.path(base) === path);
  if (!part) return words(base);
  const title = chapters?.find((c) => c.slug === base)?.title.replace(/\s+/g, " ").trim();
  return `${title || words(base)} · ${part.label}`;
}

/**
 * A stored text (an older Needs-you item or History line) with each course file name in it said as the page's name
 * (blind round 4 T3): "Two changes to introduction.md met" → "Two changes to Introduction met". Pure.
 */
export function namePaths(text: string, chapters?: ChapterTitles | null, course?: { type?: unknown } | null): string {
  // A name in “…” is one a person typed or a file's own name (a drive's "Moved “week-1.pdf” to Exams/2025"): kept
  // exactly as it is (file-drive-v3, 2026-12-10). Only bare file names outside quotes are said as pages.
  return text.split(/(“[^”]*”)/).map((part) => (part.startsWith("“") && part.endsWith("”") ? part : nameBare(part, chapters, course))).join("");
}

function nameBare(text: string, chapters?: ChapterTitles | null, course?: { type?: unknown } | null): string {
  // Pages only: a picture's or any other file's name is its own, never re-cased ("fig.png", not "Fig.png").
  return text.replace(/(?<![\w@/.-])(?:[\w-]+\/)*[\w-]+\.(?:slides\.md|paged\.md|md)(?![\w/.-])/gi, (m) => pageName(m, chapters, course));
}


/**
 * The chapter a course page belongs to (a unit part's file named by the chapter's slug), or null: a course-wide page,
 * a file of no chapter in the list, or a type this Alembic doesn't carry. For "start on this chapter" from its page.
 */
export function chapterOfPage(path: string | null | undefined, chapters: ChapterTitles, course?: { type?: unknown } | null): string | null {
  if (!path || !SITE_TYPES.has(siteTypeKeyOf(course))) return null;
  const base = (path.split("/").pop() ?? path).replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "");
  if (!chapters.some((c) => c.slug === base)) return null;
  return profileFor(course).unitParts.some((p) => p.path(base) === path) ? base : null;
}
