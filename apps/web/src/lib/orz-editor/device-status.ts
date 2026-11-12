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
}

/** What the editor's save status says, and its dot's colour. */
export function saveWords(s: SaveWordsState): SaveStatus {
  if (s.sync.kind === "refused") return { text: REFUSED, tone: "error" };
  const waiting = s.dirty || s.sync.kind !== "synced";
  // A send that failed for the connection waits for it like offline; the bar above says the same (S9).
  if (waiting && (s.offline || s.sync.kind === "retrying")) return { text: OFFLINE_KEPT, tone: "unsaved" };
  if (s.saving || s.sync.kind === "syncing") return { text: SAVING, tone: "pending" };
  if (waiting) return { text: KEPT_HERE, tone: "pending" };
  return { text: IN_COURSE, tone: "saved" };
}
