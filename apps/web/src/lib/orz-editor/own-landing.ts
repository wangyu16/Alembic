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
  /**
   * Wait on the server until the sync is written (each call at most ~10 s) and learn, with it, the version the course
   * holds because of it (save speed, 2026-12-08: `GET …/sync`). `own` undefined: not learnt there (`ownLanded` is asked).
   * A call that fails falls back to `syncStatus` polling.
   */
  waitLanded?(syncId: string): Promise<{ status: "pending" | "done" | "none"; own?: OwnLanded | null; kept?: boolean }>;
  /** Where the sync is: written (done), still on its way (pending), or not there. */
  syncStatus?(syncId: string): Promise<"pending" | "done" | "none">;
  /** The version the course holds of this page because of this sync, when it holds the text sent; else null. */
  ownLanded?(syncId: string): Promise<OwnLanded | null>;
  sleep(ms: number): Promise<void>;
  /** The course holds exactly `text` as `landed`: edit on from it. Called before the scheduler hears the result. */
  onOwnVersion?(landed: OwnLanded, text: string): void;
  /**
   * The sync was written into the course (whatever became of it: landed, combined with a co-author's change, or kept
   * beside another version), after `onOwnVersion` when that was learnt. Awaited before the scheduler hears the result,
   * so the editor can bring in the course's newest version before it sends anything more (2026-12-10 re-check F2).
   * `kept`: the course kept this text beside another version, the other on top (BV12 D2; only learnt by the server's
   * wait): the screen then shows the course's text, this one being in Needs you.
   */
  onWritten?(info: { kept: boolean }): Promise<void> | void;
  /** How long to wait for the worker before counting an accepted sync as sent (default 60 s). */
  maxWaitMs?: number;
}

/**
 * Said beside the page when this person's save went on top of a version made meanwhile (a co-author's, or an earlier
 * version brought back in History, e.g. an Undo): the course kept both, so it is never just "Saved" (§22.6 #1).
 */
export const BOTH_KEPT_ON_TOP = "This page changed elsewhere meanwhile (someone's edit, or an earlier version brought back in History). Your text is saved on top and the other version is kept too: Needs you asks which to keep.";

/**
 * Said beside the page when this person's save met a version made meanwhile and the course kept that one on top (the
 * page already had a Needs you item with someone): the page now shows the course's text; this person's is kept (BV12 D2).
 */
export const OTHER_KEPT_ON_TOP = "This page changed elsewhere meanwhile, and the other version stays in the course for now: the page shows it. Your text is kept too: Needs you asks which to keep.";

/** Send `d`, wait until the course has written it (a slow worker never holds the person), and learn its version. */
export async function sendAndConfirm(d: Draft, syncId: string, x: ConfirmDeps): Promise<SendResult> {
  const r = await x.send();
  if (!r.ok) return r;
  const max = x.maxWaitMs ?? 60_000;
  if (x.waitLanded) {
    // The server waits for the worker and answers with the version together (one request per ~10 s of waiting).
    const w = await waitOnServer(syncId, x, max);
    if (w) {
      if (w.status === "done") {
        const landed = w.own !== undefined ? w.own : x.ownLanded ? await x.ownLanded(syncId).catch(() => null) : null;
        if (landed) x.onOwnVersion?.(landed, d.text);
        await x.onWritten?.({ kept: !landed && w.kept === true });
      }
      return r;
    }
    // The wait itself failed (an older server, the network): ask as before.
  }
  if (!x.syncStatus) return r;
  let at: "pending" | "done" | "none" = "pending";
  for (let waited = 0; waited < max; waited += 1000) {
    await x.sleep(waited === 0 ? 600 : 1000);
    at = await x.syncStatus(syncId).catch(() => "pending" as const);
    if (at !== "pending") break;
  }
  if (at === "done" && x.ownLanded) {
    const landed = await x.ownLanded(syncId).catch(() => null);
    if (landed) x.onOwnVersion?.(landed, d.text);
  }
  if (at === "done") await x.onWritten?.({ kept: false });
  return r;
}

/** The server's wait, repeated until the sync is no longer on its way or `max` has passed; null once a request fails. */
async function waitOnServer(syncId: string, x: ConfirmDeps, max: number): Promise<{ status: "pending" | "done" | "none"; own?: OwnLanded | null; kept?: boolean } | null> {
  // Each request waits ~10 s on the server; one still on its way after that is asked again, a second apart, so a
  // server that answers at once (never expected) can't make this spin.
  for (let asked = 0; asked * 10_000 < max; asked++) {
    let w: { status: "pending" | "done" | "none"; own?: OwnLanded | null; kept?: boolean };
    try {
      w = await x.waitLanded!(syncId);
    } catch {
      return null; // polled as before from here
    }
    if (w.status !== "pending") return w;
    await x.sleep(1000);
  }
  return { status: "pending" };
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
