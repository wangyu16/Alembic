/**
 * The Needs-you kind registry (docs/specs/v3/extension-seams-v3.md §1). One table says, per kind, what people see
 * (label, push words), where it ranks, who decides it and what answers the platform records. The database holds the
 * same rows in `public.needs_you_kinds` (migration 0099, seeded from this table and checked against it by a test);
 * `needs_you_answer`, the checkpoint, the email and the push read the decider and rank from there.
 *
 * Rules: a new kind is a new row (data), never a change to an existing row's meaning; a kind this code doesn't know
 * fails closed (decided by the owner or deputy, shown with a generic label, answered through the generic card). Pure.
 */
import type { Role } from "./access";

/** Who may answer an item of a kind: any member, the owner or deputy (`lead`), or the owner alone. */
export const NEEDS_YOU_DECIDERS = ["member", "lead", "owner"] as const;
export type NeedsYouDecider = (typeof NEEDS_YOU_DECIDERS)[number];

export interface NeedsYouKindDef {
  id: string;
  /** What the item is called on the page and in the email. */
  label: string;
  /** Checkpoint, page and email order: 0 approvals, 1 blockers, 2 questions, 3 information. */
  rank: 0 | 1 | 2 | 3;
  /** What a lock screen says when the item is the only one: the kind, never its text. */
  pushWords: string;
  decider: NeedsYouDecider;
  /** The answers the platform records for it (`decision` values; `text`/`answers` for questions; [] = decided elsewhere). */
  answers: readonly string[];
  /** Reserved: kept so old rows read, never raised now. */
  legacy?: true;
}

/**
 * The kinds. Ranks follow design §6.3 ("approvals, then blockers, then questions, then information"); before 0099
 * the SQL checkpoint and the email ranked a few kinds differently (to-confirm, credit, review, ready): this is the one
 * order both use now.
 */
export const NEEDS_YOU_KINDS = [
  { id: "approve", label: "Approve", rank: 0, pushWords: "something to approve", decider: "lead", answers: ["approved", "declined"] },
  { id: "to-confirm", label: "Please confirm", rank: 1, pushWords: "something to confirm", decider: "lead", answers: ["confirmed"] },
  { id: "problem", label: "Problem to fix", rank: 1, pushWords: "a problem to fix", decider: "member", answers: [] },
  { id: "both-changed", label: "Two versions to choose between", rank: 1, pushWords: "two versions to choose between", decider: "member", answers: ["seen", "restored", "used-version"] },
  { id: "reconnect", label: "Reconnect your GitHub account", rank: 1, pushWords: "please reconnect your GitHub account", decider: "lead", answers: [] },
  { id: "credit", label: "AI credit running low", rank: 1, pushWords: "AI credit running low", decider: "member", answers: [] },
  { id: "question", label: "Question from the assistant", rank: 2, pushWords: "a question from the assistant", decider: "member", answers: ["text", "answers"] },
  // A conversation with the assistant ended with changes nobody kept (assistant-sessions-v3 §6, owner Q7): for its
  // starter only (addressed_to); decided by Keep or Discard (the conversation's own actions), else discarded after 7
  // days. The item names no file: every member reads Needs you, the draft is the starter's alone.
  { id: "unsaved-changes", label: "Unsaved changes from the assistant", rank: 2, pushWords: "unsaved changes from the assistant", decider: "member", answers: [] },
  { id: "review", label: "Ready for your review", rank: 2, pushWords: "something ready for your review", decider: "member", answers: ["checked"] },
  // A co-author decides it only for a materials page (payload.materials, permissions-v3 amendment 2026-10-27).
  { id: "edited-elsewhere", label: "Changed outside Alembic", rank: 3, pushWords: "a page changed outside Alembic", decider: "member", answers: ["kept"] },
  { id: "suggestion", label: "Suggestion", rank: 3, pushWords: "a suggestion", decider: "lead", answers: ["dismissed", "completed"] },
  // Also the course type's update offer (payload.from = "course-type"): owner and deputy (course-type-upgrades.md,
  // owner decision 2026-11-05, which supersedes design §2.2/§5.8 "owner-only").
  { id: "update", label: "Update available", rank: 3, pushWords: "an update available", decider: "lead", answers: ["dismissed"] },
  { id: "ready", label: "Ready to publish", rank: 3, pushWords: "ready to publish", decider: "lead", answers: [] },
  // Design §6.3 "New method version": superseded by the course type's `update` offer; never raised. Kept owner-only
  // (design §5.8) so an old row, should one exist, keeps its meaning.
  { id: "method-version", label: "Course checks can be updated", rank: 3, pushWords: "course checks that can be updated", decider: "owner", answers: [], legacy: true },
] as const satisfies readonly NeedsYouKindDef[];

export type NeedsYouKind = (typeof NEEDS_YOU_KINDS)[number]["id"];

/** What a kind this code doesn't know gets: owner or deputy decide it; a generic label; information rank. */
export const NEEDS_YOU_UNKNOWN: Omit<NeedsYouKindDef, "id"> = {
  label: "Needs your decision",
  rank: 3,
  pushWords: "something that needs you",
  decider: "lead",
  answers: ["choice"],
};

/** The payload version this code writes and reads (`payload.v`; a missing v is 1). */
export const NEEDS_YOU_PAYLOAD_VERSION = 1;

/** The choice a generic item without its own `payload.choices` offers. */
export const GENERIC_DEFAULT_CHOICES: readonly string[] = ["OK"];

const BY_ID: ReadonlyMap<string, NeedsYouKindDef> = new Map(NEEDS_YOU_KINDS.map((k) => [k.id, k]));

export function isKnownNeedsYouKind(id: string): id is NeedsYouKind {
  return BY_ID.has(id);
}

/** The kind's row, or the fail-closed fallback for a kind this code doesn't know. */
export function needsYouKind(id: string): NeedsYouKindDef {
  return BY_ID.get(id) ?? { id, ...NEEDS_YOU_UNKNOWN };
}

/** May this role answer an item of this kind? (The coarse floor; addressed-to and per-kind context are checked too.) */
export function mayDecideKind(kind: string, role: Role | string | null | undefined): boolean {
  if (!role || role === "none" || role === "agent" || role === "operator") return false;
  const d = needsYouKind(kind).decider;
  return d === "member" ? true : d === "lead" ? role === "owner" || role === "deputy" : role === "owner";
}

/**
 * Does this item show (and answer) through the generic card? A kind this code doesn't know, a payload of a newer
 * version than it reads, or a payload that sets `choices` (needs_you_answer then takes only `{ choice }`).
 */
export function rendersGeneric(kind: string, payload: { v?: unknown; choices?: unknown } | null | undefined): boolean {
  const v = typeof payload?.v === "number" ? payload.v : 1;
  return !isKnownNeedsYouKind(kind) || v > NEEDS_YOU_PAYLOAD_VERSION || (payload != null && payload.choices !== undefined);
}

/** The choices a generic item offers: its own `payload.choices` (strings, at most 6), else just OK. */
export function genericChoices(payload: { choices?: unknown } | null | undefined): readonly string[] {
  const c = payload?.choices;
  if (!Array.isArray(c)) return GENERIC_DEFAULT_CHOICES;
  const ok = c.filter((x): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= 120).slice(0, 6);
  return ok.length ? ok : GENERIC_DEFAULT_CHOICES;
}

/** The generic answer `{ choice }`, or null when the choice isn't one the item offers. */
export function genericAnswer(payload: { choices?: unknown } | null | undefined, choice: unknown): { choice: string } | null {
  return typeof choice === "string" && genericChoices(payload).includes(choice) ? { choice } : null;
}
