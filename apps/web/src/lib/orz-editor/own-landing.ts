/**
 * Sending an open page's text and learning what the course then holds (RC.13, 2026-11-12 hands-on check). Pure: the
 * network and the clock are passed in, so the rules are tested without a browser.
 *
 * Accepted is not yet saved: the worker writes it into the course a few seconds later, and "Saved to the course" waits
 * until it is there. Once it is, the course holds exactly the text sent (usually): the editor edits on from THAT
 * version at once. Before, the editor's version moved only when the saved text came back to it as a live update, a
 * few seconds later still; a Save now in between was sent from the version before the save that had just landed, and
 * the course kept two versions of one person's own text ("Two versions of 'Introduction · Slides'": whole-page kinds
 * like slides and handouts can never combine two changes).
 */
import type { Draft, SendResult } from "@/lib/device-save/scheduler";

/** The version the course holds of a page because of this person's own sync, and the commit holding it. */
export interface OwnLanded { version: string; commit: string | null }

export interface ConfirmDeps {
  /** The request itself (the sync route). */
  send(): Promise<SendResult>;
  /** Where the sync is: written (done), still on its way (pending), or not there. */
  syncStatus?(syncId: string): Promise<"pending" | "done" | "none">;
  /** The version the course holds of this page because of this sync, when it holds the text sent; else null. */
  ownLanded?(syncId: string): Promise<OwnLanded | null>;
  sleep(ms: number): Promise<void>;
  /** The course holds exactly `text` as `landed`: edit on from it. Called before the scheduler hears the result. */
  onOwnVersion?(landed: OwnLanded, text: string): void;
  /** How long to wait for the worker before counting an accepted sync as sent (default 60 s). */
  maxWaitMs?: number;
}

/** Send `d`, wait until the course has written it (a slow worker never holds the person), and learn its version. */
export async function sendAndConfirm(d: Draft, syncId: string, x: ConfirmDeps): Promise<SendResult> {
  const r = await x.send();
  if (!r.ok || !x.syncStatus) return r;
  let at: "pending" | "done" | "none" = "pending";
  const max = x.maxWaitMs ?? 60_000;
  for (let waited = 0; waited < max; waited += 1000) {
    await x.sleep(waited === 0 ? 600 : 1000);
    at = await x.syncStatus(syncId).catch(() => "pending" as const);
    if (at !== "pending") break;
  }
  if (at === "done" && x.ownLanded) {
    const landed = await x.ownLanded(syncId).catch(() => null);
    if (landed) x.onOwnVersion?.(landed, d.text);
  }
  return r;
}
