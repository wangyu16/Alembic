/**
 * Try mode's parts, from the site type definition: which documents a sample
 * unit has, their labels, paths and formats are the course type's (today
 * Coursewerk's oer-course type), never Alembic's. The drafting instructions
 * for each come from the INTERIM module (interim-guides.ts) until Coursewerk
 * supplies its own; a document without an instruction there is not made.
 */
import { DEFAULT_SITE_TYPE, siteType, type DocumentDefinition } from "@alembic/package-contract";
import { INTERIM_GUIDES, INTERIM_GUIDES_VERSION, interimSystemPrompt, type InterimGuide } from "./interim-guides";

export const GUIDES_VERSION = INTERIM_GUIDES_VERSION;

const def = siteType(DEFAULT_SITE_TYPE).definition;
export const UNIT_WORD = def.names.unit ?? "unit";
export const SITE_WORD = def.names.site;

/** A definition document id (e.g. "concept-map"). */
export type PartId = string;

export interface PartSpec extends InterimGuide {
  id: PartId;
  /** The document's label in the definition. */
  title: string;
  path: (slug: string) => string;
  kind: "md" | "slides";
}

/** Documents that plan others (a "plans" relation in the definition): drafted first, and given to the rest. */
const PLANNING = new Set((def.relations ?? []).filter((r) => r.kind === "plans").map((r) => r.from));

const unitDocs = def.documents.filter(
  (d): d is DocumentDefinition & { format: "md" | "slides" } => d.scope === "unit" && (d.format === "md" || d.format === "slides") && INTERIM_GUIDES[d.id] !== undefined,
);

/** The parts in the order they are made: the planning documents first, then the rest, each in definition order. */
export const PARTS: PartSpec[] = [...unitDocs.filter((d) => PLANNING.has(d.id)), ...unitDocs.filter((d) => !PLANNING.has(d.id))].map((d) => ({
  ...INTERIM_GUIDES[d.id]!,
  id: d.id,
  title: d.label,
  path: (slug: string) => d.path.replace(/\{unit\}/g, slug),
  kind: d.format,
}));

/** Is this part one that plans the others? */
export const isPlanning = (id: PartId): boolean => PLANNING.has(id);

export function systemPrompt(spec: PartSpec, title: string): string {
  return interimSystemPrompt(spec, title, UNIT_WORD, SITE_WORD);
}
