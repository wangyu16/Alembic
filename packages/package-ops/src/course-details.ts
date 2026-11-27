/**
 * The course's details (owner 2026-11-26: a v3 course had no place to fill in its description, so Discover showed
 * none): which fields Course options shows, and the check of what a person typed, both from the course's SITE TYPE
 * DEFINITION (`details`: id, label, type line | text | url, max). Alembic names no detail itself (FD-10): a type
 * with no details gets no fields. Saving is the `setCourseDetails` course operation (one commit of alembic.json).
 * Pure.
 */
import type { SiteType } from "@alembic/package-contract";

export type DetailKind = "line" | "text" | "url";

export interface DetailField {
  id: string;
  label: string;
  type: DetailKind;
  max: number;
  /** The value in the course's settings now ("" when none). */
  value: string;
}

/** The fields the course's type declares, in its order, each pre-filled from the manifest's `details`. */
export function detailFields(def: SiteType | undefined, details: Record<string, unknown> | undefined): DetailField[] {
  return (def?.details ?? []).map((d) => ({
    id: d.id, label: d.label, type: d.type, max: d.max,
    value: typeof details?.[d.id] === "string" ? (details[d.id] as string) : "",
  }));
}

/** A detail's text as it is kept: a text keeps its line breaks (as \n) and is trimmed; a line or a web address is one line. */
export function cleanDetail(type: DetailKind, raw: string): string {
  return type === "text"
    ? raw.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim()
    : raw.replace(/\s+/g, " ").trim();
}

// Control and invisible format characters (a text keeps its line breaks and tabs).
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

export interface DetailProblem { id: string; label: string; message: string }

export type DetailsCheck =
  | { ok: true; /** Only the details that changed ("" removes one). */ changed: Record<string, string> }
  | { ok: false; problems: DetailProblem[] };

/**
 * Check what was typed against the type's definition: each field's bound (characters), its kind (a web address is
 * https), no control characters. `was`: the values the form was filled with; only details that differ from them are
 * returned, so a change someone else saved meanwhile to another detail is never overwritten with the old value.
 * Ids the definition doesn't declare are ignored (they are never written from here).
 */
export function checkCourseDetails(def: SiteType | undefined, given: Record<string, string>, was: Record<string, string>): DetailsCheck {
  const problems: DetailProblem[] = [];
  const changed: Record<string, string> = {};
  for (const d of def?.details ?? []) {
    if (given[d.id] === undefined) continue;
    const text = cleanDetail(d.type, given[d.id]!);
    if (text === cleanDetail(d.type, was[d.id] ?? "")) continue;
    const at = { id: d.id, label: d.label };
    if (text.length > d.max) problems.push({ ...at, message: `${d.label} is ${text.length.toLocaleString("en-US")} characters; it can be at most ${d.max.toLocaleString("en-US")}.` });
    else if (CONTROL.test(text)) problems.push({ ...at, message: `${d.label} has a character that can't be shown; please retype it.` });
    else if (d.type === "url" && text && !isHttpsAddress(text)) problems.push({ ...at, message: `${d.label} must be a web address starting with https://` });
    else changed[d.id] = text;
  }
  return problems.length ? { ok: false, problems } : { ok: true, changed };
}

function isHttpsAddress(t: string): boolean {
  if (!/^https:\/\/[^\s]+$/.test(t)) return false;
  try {
    return new URL(t).protocol === "https:";
  } catch {
    return false;
  }
}

/** History's words for a details change: "Course details updated (description, who it's for)". */
export function detailsChangedLine(def: SiteType | undefined, ids: readonly string[]): string {
  const names = ids.map((id) => (def?.details ?? []).find((d) => d.id === id)?.label.toLowerCase() ?? id);
  return `Course details updated (${names.join(", ")})`;
}
