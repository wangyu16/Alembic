/**
 * The editor's own save words (FC-19 2.7.0 `hooks.saveStatus`, family D-131), from Alembic's saving: every change is
 * kept on this device at once and goes to the course after a routine wait (the sync scheduler, A7). Without these
 * words the editor read "Unsaved changes" in amber through that wait, and "Saved" offline (blind re-check F3).
 *
 * The routine wait is calm (a neutral dot); offline is amber, as in the bar above the page; a refused save is red.
 * Replaces the stopgap that rewrote the editor's status text inside its shadow root.
 */
import type { SyncStatus } from "@/lib/device-save/scheduler";
import type { SaveStatus } from "./kit";

export const KEPT_HERE = "Saved on this device";
export const SAVING = "Saving…";
export const IN_COURSE = "Saved to the course";
export const OFFLINE_KEPT = "Offline: kept on this device";
/** Online, but the course couldn't be reached this time (hands-on check 2026-11-12: it used to say "Offline"). */
export const RETRYING = "Not saved yet: kept on this device, trying again";
export const REFUSED = "Not saved to the course";

export interface SaveWordsState {
  /** Where the scheduler is (A7). */
  sync: SyncStatus;
  /** The browser has no connection. */
  offline: boolean;
  /** The editor's text differs from what it last marked saved. */
  dirty: boolean;
  /** A save the editor started (Save now, Cmd/Ctrl+S) is running. */
  saving: boolean;
  /**
   * A send has failed and no later one has reached the course (hands-on re-check 2026-11-12: each new edit then said
   * "Saved on this device" for the routine wait, as if all were well).
   */
  failing?: boolean;
}

/** What the editor's save status says, and its dot's colour. */
export function saveWords(s: SaveWordsState): SaveStatus {
  if (s.sync.kind === "refused") return { text: REFUSED, tone: "error" };
  const waiting = s.dirty || s.sync.kind !== "synced";
  // Offline: kept here until the connection is back, also when Save now is pressed (nothing can reach the course).
  if (s.offline && (waiting || s.saving)) return { text: OFFLINE_KEPT, tone: "unsaved" };
  // Online but sending fails: kept here, tried again (not "Offline"), for every new edit until a send gets through.
  if (waiting && (s.sync.kind === "retrying" || (s.failing === true && s.sync.kind !== "syncing"))) return { text: RETRYING, tone: "unsaved" };
  if (s.saving || s.sync.kind === "syncing") return { text: SAVING, tone: "pending" };
  if (waiting) return { text: KEPT_HERE, tone: "pending" };
  return { text: IN_COURSE, tone: "saved" };
}

/**
 * The editor's own words (FC-19 2.9.0 `setWords`, family D-144): the toast after Save now says the course has the text,
 * in Alembic's words, never the editor's plain "Saved." (offline it read as saved for a change only on this device).
 * The save hook resolves only once the course has the text, so the toast comes only when that is true.
 */
export const EDITOR_WORDS = { saved: IN_COURSE } as const;


/**
 * The saving status while a change is being kept on this device (the sign-in check before keeping can take a moment):
 * kept, not yet in the course, never "Saved to the course" in between (BV12: a 50–80 ms flash of it after Save mine and
 * a link's own Save in This semester's forms).
 */
export function keptNow(s: SyncStatus, keeping: boolean): SyncStatus {
  return keeping && s.kind === "synced" ? { kind: "saved" } : s;
}
