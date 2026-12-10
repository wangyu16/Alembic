/**
 * Send a page's text to the course through the sync route (RC.13): the one way a change kept on this device reaches
 * the course, from the open editor, the offline page (Door F stage 2) and the sending of kept changes on reconnect.
 * keepalive lets the browser finish it while the person leaves (it allows bodies up to 64 KB); a larger text is sent
 * normally, which still completes on navigation inside the workspace.
 */
import type { SendResult } from "./scheduler";

/** Ask every open editor to send what it holds now (sign-out); each passes its sending to `detail.wait`. */
export const SEND_NOW_EVENT = "alembic:send-now";

/**
 * The person chose to reload into a new version (Door F, components/app-updates.tsx): editors have been asked to send,
 * and every change is kept on this device at each keystroke, so an open editor doesn't stop the reload with the
 * browser's "Leave site?" question. Set only for that reload.
 */
let reloading = false;
let lift: ReturnType<typeof setTimeout> | null = null;
/** Set just before the reload; lifted again if the page is still here a few seconds later (audit 1 F4: a cancelled
 * or blocked reload must not leave every editor skipping "Leave site?" for good). */
export function markReloadingSafely(forMs = 3_000): void {
  reloading = true;
  if (lift) clearTimeout(lift);
  lift = setTimeout(() => { reloading = false; lift = null; }, forMs);
}
export function reloadingSafely(): boolean { return reloading; }

export interface SyncSend { packageId: string; path: string; text: string; baseVersion: string | null; syncId: string; ownerId: string; fromOpenEditor?: boolean }

/**
 * `ownerId`: whose text this is. The course refuses it when someone else is signed in (Door F stage 2 audit round 2
 * H1: a tab left open after its person signed out never sends their text as the next person's); the text then stays
 * on this device, still its owner's. `fromOpenEditor: false`: text kept on the device, not typed now.
 */
export async function sendSync(a: SyncSend): Promise<SendResult> {
  const body = JSON.stringify({ path: a.path, text: a.text, baseVersion: a.baseVersion, syncId: a.syncId, ownerId: a.ownerId, ...(a.fromOpenEditor === false ? { fromOpenEditor: false } : {}) });
  const url = `/workspace/${encodeURIComponent(a.packageId)}/sync`;
  const send = (keepalive: boolean) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive });
  try {
    // keepalive allows 64 KB of BYTES (not characters: Greek, arrows and subscripts take more); past it, or if
    // the browser refuses it, a normal request (RC.17).
    const small = new TextEncoder().encode(body).length < 60_000;
    const res = await (small ? send(true).catch(() => send(false)) : send(false));
    const r = (await res.json().catch(() => null)) as SendResult | null;
    return r ?? { ok: false, retryable: true, reason: "Couldn't reach Alembic." };
  } catch {
    return { ok: false, retryable: true, reason: "Couldn't reach Alembic." };
  }
}

/** Where a save is and, once written, the page's version because of it (`GET …/sync`; own-landing's `waitLanded`). */
export interface SyncWait {
  status: "pending" | "done" | "none";
  /** Undefined: the server couldn't learn it (the editor asks the older way). */
  own?: { version: string; commit: string | null; behind?: boolean; both?: boolean } | null;
  /** The text was kept beside another version, the other on top (BV12 D2). */
  kept?: boolean;
}

/**
 * Wait for a save on the server (save speed, 2026-12-08): one request that answers once the save is written into the
 * course (or after about 10 s, still on its way). Throws when the request fails (the editor then polls as before).
 * `have`: the editor's newest commit, only when it came from a co-author.
 */
export async function waitSync(packageId: string, syncId: string, path: string, have?: string): Promise<SyncWait> {
  const q = new URLSearchParams({ id: syncId, path, ...(have ? { have } : {}) });
  const res = await fetch(`/workspace/${encodeURIComponent(packageId)}/sync?${q}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`wait ${res.status}`);
  const r = (await res.json()) as Partial<SyncWait>;
  if (r.status !== "pending" && r.status !== "done" && r.status !== "none") throw new Error("wait: no status");
  return { status: r.status, ...(r.own !== undefined ? { own: r.own } : {}), ...(r.kept === true ? { kept: true } : {}) };
}
