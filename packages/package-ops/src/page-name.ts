/**
 * A course page's name for people, from its path alone (blind round 3 P5: messages, History and Needs you name pages
 * by title, never by file): a site document by its label ("About this course"); a unit part's file → "<Unit> · <Part
 * label>" (e.g. "Gases · Study guide"); anything else from its file name. Pure.
 */
import { activeProfile, DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";

const words = (s: string) => s.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function pageName(path: string): string {
  const doc = siteType(DEFAULT_SITE_TYPE).definition.documents.find((d) => d.scope === "site" && d.path === path);
  if (doc) return doc.label;
  const file = path.split("/").pop() ?? path;
  const base = file.replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "");
  const part = activeProfile.unitParts.find((p) => p.path(base) === path);
  return part ? `${words(base)} · ${part.label}` : words(base);
}
