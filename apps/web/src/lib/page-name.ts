/**
 * A course page's name for people, from its path alone: a unit part's file → "<Unit> · <Part label>" (e.g. "Gases · Study
 * guide". The part comes from the course type (its unit parts); the unit from the file's name. Pure.
 */
import { activeProfile } from "@alembic/package-contract";

const words = (s: string) => s.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function pageName(path: string): string {
  const file = path.split("/").pop() ?? path;
  const base = file.replace(/\.(slides|paged)\.md$/i, "").replace(/\.md$/i, "");
  const part = activeProfile.unitParts.find((p) => p.path(base) === path);
  return part ? `${words(base)} · ${part.label}` : words(base);
}
