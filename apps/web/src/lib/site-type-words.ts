/**
 * Workspace wording taken from the course's site type definition (family SITE-TYPE-CONTRACT §5), so Alembic names
 * no course document, licence or example unit itself (FD-10). Pure.
 */
import { activeProfile, DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";

const def = () => siteType(DEFAULT_SITE_TYPE).definition;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** The licences a new course may take, with their labels, and the type's default. */
export function courseLicences(): { choices: Array<{ id: string; label: string }>; default: string } {
  const l = def().licences;
  const choices = (l?.choices ?? []).map((c) => ({ id: c.id, label: c.label }));
  return { choices, default: l?.default ?? choices[0]?.id ?? "" };
}

/** A neutral placeholder for "units, one per line": the type's first unit, then numbered ones. */
export function unitPlaceholder(): string {
  const unit = cap(def().names.unit ?? "unit");
  return [def().units?.first ?? `${unit} 1`, `${unit} 2`, `${unit} 3`].join("\n");
}

/** The "start every document" tick box, from the type's unit documents and its required ones. */
export function startDocumentsText(): string {
  const unit = def().names.unit ?? "unit";
  const all = activeProfile.unitParts.map((p) => p.label.toLowerCase());
  const required = activeProfile.unitParts.filter((p) => activeProfile.requiredParts.includes(p.id)).map((p) => p.label.toLowerCase());
  return `Start every document of each ${unit} now (${list(all)}); without this, each starts with its ${list(required)}`;
}

/** The names of the documents the type keeps off the website (`website: false`): planning pages, private to the course. */
export function offWebsiteLabels(): string[] {
  return def().documents.filter((d) => d.website === false).map((d) => d.label);
}
