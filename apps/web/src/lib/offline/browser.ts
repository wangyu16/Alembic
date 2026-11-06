"use client";
/**
 * Offline courses in this browser (Door F stage 2): the keeper on the browser's database and cache, the helper
 * (service worker) that stands in with the offline page, and signing out. The rules live in keeper.ts / policy.ts.
 */
import { OfflineKeeper } from "./keeper";
import { IndexedDbSnapshotStore } from "./snapshot-store";
import { CachePictureStore, MemoryPictureStore, PICTURE_CACHE } from "./pictures";
import { OFFLINE_DB } from "./snapshot-store";
import { IndexedDbDraftStore, type DraftStore } from "@/lib/device-save/store";
import { sendSync } from "@/lib/device-save/send-sync";
import { sendKeptChanges, type FlushDeps, type FlushResult } from "./flush";

export const OFFLINE_CHANGED = "alembic:offline-changed";
const HELPER_URL = "/push-sw.js";
const KEPT_BUILD = "alembic.offline.build";
const KEPT_AT = "alembic.offline.keptAt";

let keeper: OfflineKeeper | null = null;

/** The keeper for this browser, or null where there is no database (very old or private browsing without one). */
export function offlineKeeper(): OfflineKeeper | null {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") return null;
  keeper ??= new OfflineKeeper({
    store: new IndexedDbSnapshotStore(),
    pictures: typeof caches !== "undefined" ? new CachePictureStore(caches, location.origin) : new MemoryPictureStore(),
    post: async (url, body) => {
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", redirect: "manual" });
        return { status: r.status, json: await r.json().catch(() => null) };
      } catch {
        return { status: 0, json: null };
      }
    },
    fetchBlob: async (url) => { const r = await fetch(url).catch(() => null); return r?.ok ? r.blob() : null; },
    now: () => Date.now(),
    estimate: async () => (navigator.storage?.estimate ? navigator.storage.estimate() : null),
  });
  return keeper;
}

export const announceOffline = () => window.dispatchEvent(new Event(OFFLINE_CHANGED));

/**
 * Signing out has begun on this device (audit round 1 ML2): set at once, before anything that could fail, so the
 * offline page shows no course even if clearing doesn't finish. Lifted when the course next confirms who is signed in.
 */
export const SIGNED_OUT_FLAG = "alembic.offline.signedOut";
export function markSigningOut(): void { try { localStorage.setItem(SIGNED_OUT_FLAG, "1"); } catch { /* storage off */ } }
export function signingOut(): boolean { try { return localStorage.getItem(SIGNED_OUT_FLAG) === "1"; } catch { return false; } }

/** Ask the course who is signed in, clear what they may no longer keep; lifts the signed-out flag when it answers. */
export async function confirmPerson(): Promise<{ userId: string } | null> {
  const who = await offlineKeeper()?.checkAccess().catch(() => null) ?? null;
  if (who) { try { localStorage.removeItem(SIGNED_OUT_FLAG); } catch { /* storage off */ } }
  return who;
}

/** Run `fn` holding a page's lock only if no editor holds it (Web Locks); without locks, just run it. */
async function withLock(name: string, fn: () => Promise<void>): Promise<boolean> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) { await fn(); return true; }
  return locks.request(name, { ifAvailable: true }, async (lock) => { if (!lock) return false; await fn(); return true; });
}

/** Send the person's changes kept on this device: one course, or all of them. */
export function sendOwnChanges(
  userId: string, packageId: string | undefined, skip: ReadonlySet<string>,
  syncStatus?: FlushDeps["syncStatus"], store: DraftStore = new IndexedDbDraftStore(),
): Promise<FlushResult> {
  return sendKeptChanges(packageId, skip, {
    store, userId, send: (a) => sendSync(a), withLock, newSyncId: () => crypto.randomUUID(), now: () => Date.now(),
    ...(syncStatus ? { syncStatus } : {}),
  });
}

/** How many of the person's changes are only on this device (not counting one already sent whose reply was lost). */
export async function unsentCount(userId: string, store: DraftStore = new IndexedDbDraftStore()): Promise<number> {
  const all = await store.list("");
  return all.filter((d) => d.synced === false && !d.sentId && (d.userId === userId || d.key.startsWith(`parked:${userId}:`))).length;
}

/** A page's newer text seen online: the kept copy follows (no-op for a course not kept). */
export function noteKeptVersion(packageId: string, path: string, text: string, version: string): void {
  void offlineKeeper()?.noteVersion(packageId, path, text, version).catch(() => {});
}

/** The person's own save reached the course: the kept copy shows it (no-op for a course not kept). */
export function noteKeptLanded(packageId: string, path: string, text: string): void {
  void offlineKeeper()?.noteLanded(packageId, path, text).catch(() => {});
}

/**
 * Signing out on this device empties what is kept for offline use: the courses and their pictures. Changes not yet
 * in a course are a separate store and stay (they are the person's work; they go once they sign in again). Never
 * holds the sign-out up for more than a moment.
 */
export async function clearOfflineDevice(
  k: Pick<OfflineKeeper, "clearAll"> | null = offlineKeeper(),
  cs: Pick<CacheStorage, "delete"> | undefined = typeof caches === "undefined" ? undefined : caches,
  idb: Pick<IDBFactory, "deleteDatabase"> | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB,
): Promise<void> {
  const work = (async () => {
    try { await k?.clearAll(); } catch {
      // The database can't be opened: remove it whole.
      try { idb?.deleteDatabase(OFFLINE_DB); } catch { /* nothing kept */ }
    }
    try { await cs?.delete(PICTURE_CACHE); } catch { /* nothing kept */ }
  })();
  await Promise.race([work, new Promise((r) => setTimeout(r, 1500))]);
}

/** Register Alembic's helper (the same one notifications use; one per site). */
export async function registerHelper(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register(HELPER_URL, { scope: "/" });
    await navigator.serviceWorker.ready;
    return reg;
  } catch {
    return null;
  }
}

/**
 * Keep the offline page and the editors' files with the helper, at most once a day (or after a new release): the
 * helper keeps the page and the files it names; a hidden frame of /offline?warm=1 then opens the three editors so
 * the helper keeps their files too.
 */
export async function keepOfflinePage(): Promise<void> {
  const reg = await registerHelper();
  const active = reg?.active;
  if (!active) return;
  const last = Number(localStorage.getItem(KEPT_AT) ?? 0);
  if (Date.now() - last < 86_400_000 && localStorage.getItem(KEPT_BUILD)) return;
  const reply = await new Promise<{ ok: boolean; build?: string }>((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve({ ok: false }), 60_000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data as { ok: boolean; build?: string }); };
    active.postMessage({ type: "offline-keep" }, [ch.port2]);
  });
  if (!reply.ok || !reply.build) return;
  localStorage.setItem(KEPT_AT, String(Date.now()));
  if (localStorage.getItem(KEPT_BUILD) === hash(reply.build)) return;
  const done = await new Promise<boolean>((resolve) => {
    const frame = document.createElement("iframe");
    frame.src = "/offline?warm=1";
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:absolute;width:1px;height:1px;border:0;left:-9999px;top:0;visibility:hidden";
    const finish = (ok: boolean) => { window.removeEventListener("message", onMsg); clearTimeout(t); frame.remove(); resolve(ok); };
    const onMsg = (e: MessageEvent) => { if (e.origin === location.origin && e.source === frame.contentWindow && (e.data as { type?: string })?.type === "alembic-offline-warmed") finish(true); };
    const t = setTimeout(() => finish(false), 120_000);
    window.addEventListener("message", onMsg);
    document.body.append(frame);
  });
  if (done) localStorage.setItem(KEPT_BUILD, hash(reply.build));
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length}:${h >>> 0}`;
}
