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
export interface OwnLanded {
  version: string;
  commit: string | null;
  /** The editor already knows a newer commit than this one (a co-author's): it keeps that one as its newest. */
  behind?: boolean;
  /** The course changed meanwhile and kept both versions, this text on top: the editor says so (§22.6 #1). */
  both?: boolean;
}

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

/**
 * Said beside the page when this person's save went on top of a version made meanwhile (a co-author's, or an earlier
 * version brought back in History, e.g. an Undo): the course kept both, so it is never just "Saved" (§22.6 #1).
 */
export const BOTH_KEPT_ON_TOP = "This page changed elsewhere meanwhile (someone's edit, or an earlier version brought back in History). Your text is saved on top and the other version is kept too: Needs you asks which to keep.";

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

/**
 * Whether this page's record kept on the device moves to the version the course now holds (`landed.version`) after this
 * tab's own save landed: only a record THIS tab wrote after that save (its text is the one this tab kept last), by this
 * person, not yet sent, and still based on the version the save went from. One record per page per device: another
 * tab's text there was not typed on top of this save, so its base stays and the version rule combines it later
 * (audit 1 MEDIUM-1: it was re-based, and a later send of it landed over this tab's change).
 */
export function rebasedKept<T extends { text: string; baseVersion: string | null; synced?: boolean; userId?: string }>(
  cur: T | null | undefined,
  a: { sentText: string; sentFrom: string | null; lastKeptHere: string | null; userId: string | undefined; version: string },
): T | undefined {
  if (!cur || cur.synced !== false || cur.text === a.sentText || cur.baseVersion !== a.sentFrom) return undefined;
  if (a.lastKeptHere === null || cur.text !== a.lastKeptHere || cur.userId !== a.userId) return undefined;
  return { ...cur, baseVersion: a.version };
}
