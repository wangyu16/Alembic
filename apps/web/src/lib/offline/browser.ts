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
import { SIGNED_OUT_FLAG, isSignedOutMark, signInFingerprint, signedOutMark } from "./stored-session";

export const OFFLINE_CHANGED = "alembic:offline-changed";
const HELPER_URL = "/push-sw.js";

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

/** Courses being made ready to open offline in this tab right now (blind re-check F1). */
const preparing = new Set<string>();
export function setPreparing(packageId: string, on: boolean): void {
  if (on) preparing.add(packageId); else preparing.delete(packageId);
  announceOffline();
}

/**
 * Can this course open offline on this device? "preparing" while it is being kept; "ready" once the course is kept
 * and the helper holds the offline page with everything it needs; "not-yet" otherwise.
 */
export async function offlineReadiness(packageId: string, kept: boolean): Promise<"preparing" | "ready" | "not-yet"> {
  if (preparing.has(packageId)) return "preparing";
  if (!kept || typeof caches === "undefined") return "not-yet";
  try {
    const meta = await (await caches.open("alembic-offline-v1")).match("/__alembic-offline-meta");
    const m = meta ? ((await meta.json()) as { complete?: boolean }) : null;
    return m?.complete === true ? "ready" : "not-yet";
  } catch { return "not-yet"; }
}

/** This browser said it may clear what Alembic keeps (lib/persist-storage.ts remembers the answer). */
export function STORAGE_REFUSED(): boolean { try { return localStorage.getItem("alembic.storage.persist") === "refused"; } catch { return false; } }

/**
 * Signing out has begun on this device (audit round 1 ML2): set at once, before anything that could fail, so the
 * offline page shows no course even if clearing doesn't finish. Lifted when the course next confirms who is signed in.
 */
export { SIGNED_OUT_FLAG };
/** Records which sign-in is being ended (stored-session.ts): windows still on it stop keeping text at once. */
export function markSigningOut(): void { try { localStorage.setItem(SIGNED_OUT_FLAG, signedOutMark(signInFingerprint())); } catch { /* storage off */ } }
export function signingOut(): boolean { try { return isSignedOutMark(localStorage.getItem(SIGNED_OUT_FLAG)); } catch { return false; } }

/**
 * Ask the course who is signed in, clear what they may no longer keep; lifts the signed-out mark when it answers for a
 * sign-in other than the one being ended (audit 2 M3: a window reloading before the sign-out reached the server got an
 * answer for that very sign-in and lifted the mark).
 */
export async function confirmPerson(): Promise<{ userId: string } | null> {
  const who = await offlineKeeper()?.checkAccess().catch(() => null) ?? null;
  if (who) {
    try {
      if (localStorage.getItem(SIGNED_OUT_FLAG) !== signedOutMark(signInFingerprint())) localStorage.removeItem(SIGNED_OUT_FLAG);
    } catch { /* storage off */ }
  }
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

/**
 * How many of the person's changes haven't reached a course (the course hasn't confirmed them). A change whose send was
 * tried carries a `sentId` and still counts (audit 2 M2: sign-out's own send-now writes one, then fails offline, and the
 * question never came); the same rule as the offline home's count (home.ts `waitingByCourse`).
 */
export async function unsentCount(userId: string, store: DraftStore = new IndexedDbDraftStore()): Promise<number> {
  const all = await store.list("");
  return all.filter((d) => d.synced === false && (d.userId === userId || d.key.startsWith(`parked:${userId}:`))).length;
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
  drafts: Pick<DraftStore, "list" | "update"> | null = typeof indexedDB === "undefined" ? null : new IndexedDbDraftStore(),
): Promise<void> {
  const work = (async () => {
    try { await k?.clearAll(); } catch {
      // The database can't be opened: remove it whole.
      try { idb?.deleteDatabase(OFFLINE_DB); } catch { /* nothing kept */ }
    }
    try { await cs?.delete(PICTURE_CACHE); } catch { /* nothing kept */ }
    // Copies of pages already in their course (Door F audit 1 F2): whole page texts left on the device otherwise. Only
    // changes not yet in a course stay, for their owner (and one sent whose arrival isn't confirmed yet: `sentId`).
    try { await clearSentCopies(drafts); } catch { /* the store can't be opened: nothing to clear */ }
  })();
  await Promise.race([work, new Promise((r) => setTimeout(r, 1500))]);
}

/**
 * Remove every kept text the course already has (`synced: true`); unsent ones stay. A landed copy always carries the
 * `sentId` of the send that carried it (audit 2 M1: skipping those skipped every real copy).
 */
export async function clearSentCopies(drafts: Pick<DraftStore, "list" | "update"> | null): Promise<number> {
  if (!drafts) return 0;
  let n = 0;
  for (const d of await drafts.list("")) {
    if (d.synced !== true) continue;
    // Atomically: a keystroke kept meanwhile (synced: false again) is left alone.
    await drafts.update(d.key, (cur) => (cur && cur.synced === true ? null : undefined));
    n++;
  }
  return n;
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
 * Keep the offline page and everything it needs (the editors included) with the helper. Asked at every studio visit,
 * from the first one on (blind check F1): the helper follows the build's own chunk graph and, when the build hasn't
 * changed and all is kept, only renews the page itself.
 */
export async function keepOfflinePage(): Promise<boolean> {
  const reg = await registerHelper();
  const active = reg?.active;
  if (!active) return false;
  const reply = await new Promise<{ ok: boolean; build?: string }>((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve({ ok: false }), 120_000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data as { ok: boolean; build?: string }); };
    active.postMessage({ type: "offline-keep" }, [ch.port2]);
  });
  return reply.ok;
}
