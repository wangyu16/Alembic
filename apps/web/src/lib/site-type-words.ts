/**
 * Workspace wording taken from the course's site type definition (family SITE-TYPE-CONTRACT §5), so Alembic names
 * no course document, licence or example unit itself (FD-10). Pure.
 */
import { profileFor, SITE_TYPES, siteTypeKeyOf, siteTypeOf } from "@alembic/package-contract";

/**
 * `course`: the course's settings (its `type`). Without a course (the new-course form) or a course that records no
 * type: the default type, the one a new course gets. A type this Alembic doesn't carry: the wording stays empty.
 */
type Course = { type?: unknown } | null | undefined;
const known = (course: Course) => SITE_TYPES.has(siteTypeKeyOf(course));
const def = (course?: Course) => siteTypeOf(course).definition;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** The licences a new course may take, with their labels, and the type's default. */
export function courseLicences(course?: Course): { choices: Array<{ id: string; label: string }>; default: string } {
  if (!known(course)) return { choices: [], default: "" };
  const l = def(course).licences;
  const choices = (l?.choices ?? []).map((c) => ({ id: c.id, label: c.label }));
  return { choices, default: l?.default ?? choices[0]?.id ?? "" };
}

/** A neutral placeholder for "units, one per line": the type's first unit, then numbered ones. */
export function unitPlaceholder(course?: Course): string {
  const unit = cap((known(course) ? def(course).names.unit : undefined) ?? "unit");
  return [(known(course) ? def(course).units?.first : undefined) ?? `${unit} 1`, `${unit} 2`, `${unit} 3`].join("\n");
}

/** The "start every document" tick box, from the type's unit documents and its required ones. */
export function startDocumentsText(course?: Course): string {
  if (!known(course)) return "Start every document of each unit now";
  return `Start every document of each ${def(course).names.unit ?? "unit"} now`;
}

/** The tick box's detail, shown under it in small type (G9 blind run: the label was a whole paragraph). */
export function startDocumentsHint(course?: Course): string {
  if (!known(course)) return "";
  const unit = def(course).names.unit ?? "unit";
  const profile = profileFor(course);
  const all = profile.unitParts.map((p) => p.label.toLowerCase());
  const required = profile.unitParts.filter((p) => profile.requiredParts.includes(p.id)).map((p) => p.label.toLowerCase());
  return `That is the ${list(all)}. Without it, each ${unit} starts with its ${list(required)}; you can start the others later.`;
}

/** The names of the documents the website doesn't list (`website: false`): planning pages, public, not listed (draft 19). */
export function offWebsiteLabels(course?: Course): string[] {
  if (!known(course)) return [];
  return def(course).documents.filter((d) => d.website === false).map((d) => d.label);
}
