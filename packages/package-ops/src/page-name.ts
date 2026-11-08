/**
 * A course page's name for people, from its path alone (blind round 3 P5: messages, History and Needs you name pages
 * by title, never by file): a site document by its label ("About this course"); a unit part's file → "<Unit> · <Part
 * label>" (e.g. "Gases · Study guide"); anything else from its file name. Pure.
 */
import { activeProfile, DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";

const words = (s: string) => s.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** A course's chapters (its settings' list), so a chapter's part is named by the chapter's own title. */
export type ChapterTitles = ReadonlyArray<{ slug: string; title: string }>;

/**
 * `chapters`: the course's chapter list (and, for pages offered from an original, the original's): a chapter's part
 * is then named "<the chapter's title as written> · <part>" (blind round 4 S5), never re-cased from its file name.
 */
export function pageName(path: string, chapters?: ChapterTitles | null): string {
  const doc = siteType(DEFAULT_SITE_TYPE).definition.documents.find((d) => d.scope === "site" && d.path === path);
  if (doc) return doc.label;
  const file = path.split("/").pop() ?? path;
  const base = file.replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "");
  const part = activeProfile.unitParts.find((p) => p.path(base) === path);
  if (!part) return words(base);
  const title = chapters?.find((c) => c.slug === base)?.title.replace(/\s+/g, " ").trim();
  return `${title || words(base)} · ${part.label}`;
}

/**
 * A stored text (an older Needs-you item or History line) with each course file name in it said as the page's name
 * (blind round 4 T3): "Two changes to introduction.md met" → "Two changes to Introduction met". Pure.
 */
export function namePaths(text: string, chapters?: ChapterTitles | null): string {
  return text.replace(/(?<![\w@/.-])(?:[\w-]+\/)*[\w-]+\.(?:slides\.md|paged\.md|md|png|jpe?g|gif|svg|webp|pdf)(?![\w/-])/gi, (m) => pageName(m, chapters));
}

