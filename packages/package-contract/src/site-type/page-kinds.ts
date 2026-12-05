/**
 * The kinds of page a site type defines (its `documents`) and the pages of each kind in a course: a site document by
 * its path, a unit document by its pattern (`{unit}` a slug). Read from the definition, never from Alembic's own idea
 * of folders (FD-10). Used by the course's default theme per kind of page (owner 2026-11-26). Pure.
 */
import type { DocumentDefinition, SiteType } from "./schema";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Does `path` fit the document kind `d`'s place? (Which kind a page is: `pageKindOf`.) */
export function isPageOfKind(d: DocumentDefinition, path: string): boolean {
  if (d.scope === "site") return d.path === path;
  const [pre, post] = d.path.split("{unit}") as [string, string | undefined];
  if (post === undefined || !path.startsWith(pre) || !path.endsWith(post) || path.length < pre.length + post.length) return false;
  return SLUG.test(path.slice(pre.length, path.length - post.length));
}

/**
 * The document kind a page belongs to, if any. A site document's own path wins over a unit pattern it also fits
 * (`concepts/course.md` is the course map, not a chapter "course"'s concept map: the slug is reserved for it).
 */
export function pageKindOf(def: SiteType, path: string): DocumentDefinition | undefined {
  return def.documents.find((d) => d.scope === "site" && d.path === path) ?? def.documents.find((d) => d.scope === "unit" && isPageOfKind(d, path));
}

/** The pages of the kind `docId` among `paths`, sorted (unknown kind: none). */
export function pagesOfKind(def: SiteType, docId: string, paths: Iterable<string>): string[] {
  if (!def.documents.some((x) => x.id === docId)) return [];
  return [...new Set([...paths].filter((p) => pageKindOf(def, p)?.id === docId))].sort();
}
