/**
 * Unsynced text kept on the device (A7). IndexedDB in the browser; a memory
 * store for tests. Private (Instructor) text is removed once synced unless
 * the person keeps that course offline (design §7.1, §7.7).
 */

export interface DeviceDraft {
  /** `${packageId}:${path}` */
  key: string;
  text: string;
  baseVersion: string | null;
  savedAt: number;
  private: boolean;
  /** The course has this text (set after a sync; absent on records from before RC.17: treated as not sent). */
  synced?: boolean;
  /** The sync that carried exactly this text, recorded before it was sent: on reopening, the course is asked whether that sync arrived (audit r5 MEDIUM-1). */
  sentId?: string;
  /**
   * Whose text this is (Door F stage 2, audit round 1 H1): only its owner ever sees it, resumes it or sends it. Absent
   * on records from before; those are adopted by the first person to open the page on this device after the change.
   */
  userId?: string;
}

/**
 * What an opened document starts from (RC.17): text kept on this device that
 * hasn't reached the course always wins, and is sent again with the version
 * it was edited from, so the course merges it with what changed meanwhile.
 * Never silently dropped because the course moved on.
 */
export function resumeFrom(
  kept: DeviceDraft | null | undefined,
  course: { text: string; version: string | null },
  /** The sync that carried the kept text arrived (its reply was lost while the tab was closing, audit r4 H-1 / r5 MEDIUM-1). */
  courseHasKept = false,
  /** Who is opening the page: another person's text is never shown or sent (audit round 1 H1). */
  me?: string,
  /**
   * Opened from the copy kept on this device (the offline page), not from the course itself. Only then may a saved
   * text newer than that copy be shown (audit round 1 M4); online the course is read fresh, and a version equal to the
   * one edited from means someone restored it (audit round 2: showing ours would undo their restore).
   */
  fromDevice = false,
): { text: string; pending: { text: string; baseVersion: string | null } | null } {
  if (kept && me !== undefined && kept.userId !== undefined && kept.userId !== me) return { text: course.text, pending: null };
  // The person's own text, saved to the course, edited from exactly the version kept here: the course has moved on to
  // it since this copy was kept. Show it; nothing to send.
  if (fromDevice && kept && kept.synced === true && kept.text !== course.text && kept.baseVersion !== null && kept.baseVersion === course.version) return { text: kept.text, pending: null };
  if (!kept || kept.text === course.text || courseHasKept) return { text: course.text, pending: null };
  // Known unsent (RC.17); or a record from before the flag, only when the course hasn't moved since it
  // was edited (the old rule: such a record may hold text the course already has, audit r3 HIGH-1).
  const unsent = kept.synced === false || (kept.synced === undefined && kept.baseVersion === course.version);
  return unsent ? { text: kept.text, pending: { text: kept.text, baseVersion: kept.baseVersion } } : { text: course.text, pending: null };
}

/**
 * Which sync to ask the course about before resuming (audit r5 MEDIUM-1): only the one recorded as carrying
 * exactly the kept text. Never "does the course hold this text": a revert to older text would match and be
 * dropped. Unsent text with no recorded sync was never sent, so it is resent without asking.
 */
export function arrivalToCheck(kept: DeviceDraft | null | undefined, courseText: string): string | null {
  return kept && kept.text !== courseText && kept.synced === false && kept.sentId ? kept.sentId : null;
}

/**
 * A text the course accepted but hasn't written yet (re-verifier r4 A3/j: a reopen within seconds of "Saved"
 * showed the older text): the sync to ask about, so the editor can show this text while it lands.
 */
export function landingToCheck(kept: DeviceDraft | null | undefined, courseText: string): string | null {
  return kept && kept.text !== courseText && kept.synced === true && kept.sentId ? kept.sentId : null;
}

export interface DraftStore {
  put(d: DeviceDraft): Promise<void>;
  get(key: string): Promise<DeviceDraft | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<DeviceDraft[]>;
  /** Read, change and write one record atomically (audit r5 LOW-2): `fn` returns the new record, null to delete, undefined to leave it. */
  update(key: string, fn: (cur: DeviceDraft | null) => DeviceDraft | null | undefined): Promise<void>;
}

export const draftKey = (packageId: string, path: string) => `${packageId}:${path}`;

/**
 * Where another person's unsent text waits while someone else works on the page on this device (audit round 1 H1):
 * outside the course's key range, so it is never listed, shown or sent for anyone else; it comes back for its owner.
 */
/** The device's person: the first to edit here after owners were recorded (records from before belong to them). */
export const DEVICE_USER_KEY = "alembic.device.user";

/**
 * The device's person, set once and never overwritten (audit round 2 MEDIUM 1): records from before owners were
 * kept are adopted only by them; anyone else's open puts such a record aside FOR them, so it is never lost to them.
 */
export function devicePerson(me: string, storage: Pick<Storage, "getItem" | "setItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage, now = Date.now()): string | null {
  try {
    const d = storage?.getItem(DEVICE_USER_KEY) ?? null;
    if (d !== null) return d;
    storage?.setItem(DEVICE_USER_KEY, me);
    storage?.setItem(DEVICE_USER_SINCE_KEY, String(now));
    return storage ? me : null;
  } catch { return null; }
}

/** When the device's person was set (audit round 3): an unowned record saved after it comes from a tab still running
 * the code from before owners (any person's), and belongs to whoever opens the page now. */
export const DEVICE_USER_SINCE_KEY = "alembic.device.user.since";
export function devicePersonSince(storage: Pick<Storage, "getItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage): number | null {
  try { const v = Number(storage?.getItem(DEVICE_USER_SINCE_KEY) ?? NaN); return Number.isFinite(v) ? v : null; } catch { return null; }
}

/**
 * May an open editor keep (and send) text as `owner` now? Only while the browser's own sign-in is that person
 * (audit round 3: B typing in A's tab left open must never be stored as A's). `session`: who the browser says is signed
 * in; null = nobody. "Can't tell" (undefined) is never a yes (Door F audit 1 HIGH F1: after a sign-out with no connection
 * the offline page couldn't tell, and the next person's typing was kept as the old owner's). An editor whose question
 * merely went unanswered in time doesn't ask this (embedded-editor.tsx: no answer changes nothing). `fromDevice` is
 * kept for the callers; it no longer widens the rule.
 */
export function mayKeepAs(session: string | null | undefined, owner: string | undefined, fromDevice: boolean): boolean {
  void fromDevice;
  if (!owner || session === undefined) return false;
  return session === owner;
}

export const parkedKey = (userId: string, packageId: string, path: string) => `parked:${userId}:${packageId}:${path}`;
export const parkedPrefix = (userId: string, packageId?: string) => `parked:${userId}:${packageId === undefined ? "" : `${packageId}:`}`;

/**
 * Ready a page's record on this device for `me` before the editor reads it: another person's unsent (or private) text
 * is put aside for them; mine, put aside earlier, comes back. A record from before owners were kept is adopted when
 * `adoptLegacy` (I am the device's person); otherwise it is put aside for `legacyOwner` (the device's person) when
 * known, so its owner still reaches it, else left unowned where it is (never shown, never sent). Returns my record.
 */
export async function claimDraft(store: DraftStore, packageId: string, path: string, me: string, adoptLegacy: boolean, legacyOwner?: string | null, legacySince?: number | null): Promise<DeviceDraft | null> {
  const key = draftKey(packageId, path);
  let cur = await store.get(key);
  if (cur && cur.userId === undefined) {
    // Saved after the device's person was set: from a tab still running the old code; whoever reloads it opens it now.
    const fromOldTab = typeof legacySince === "number" && cur.savedAt > legacySince;
    if (adoptLegacy || fromOldTab) { cur = { ...cur, userId: me }; await store.put(cur); }
    else if (legacyOwner) { cur = { ...cur, userId: legacyOwner }; await store.put(cur); } // theirs: put aside for them below
    else {
      // Owner unknown (no device storage at all): moved out of the way, never shown or sent, never overwritten.
      await store.put({ ...cur, key: parkedKey("orphan", packageId, path) });
      await store.delete(key);
      return null;
    }
  }
  if (cur && cur.userId !== me) {
    // Someone else's: theirs to keep if it hasn't reached the course (or is private); otherwise it is spent.
    if (cur.synced !== true || cur.private) await store.put({ ...cur, key: parkedKey(cur.userId!, packageId, path) });
    await store.delete(key);
    cur = null;
  }
  if (!cur) {
    const mine = await store.get(parkedKey(me, packageId, path));
    if (mine) {
      cur = { ...mine, key };
      await store.put(cur);
      await store.delete(mine.key);
    }
  }
  return cur;
}

export class MemoryDraftStore implements DraftStore {
  private readonly m = new Map<string, DeviceDraft>();
  async put(d: DeviceDraft) { this.m.set(d.key, { ...d }); }
  async get(key: string) { const d = this.m.get(key); return d ? { ...d } : null; }
  async delete(key: string) { this.m.delete(key); }
  async list(prefix: string) { return [...this.m.values()].filter((d) => d.key.startsWith(prefix)).map((d) => ({ ...d })); }
  async update(key: string, fn: (cur: DeviceDraft | null) => DeviceDraft | null | undefined) {
    const cur = this.m.get(key);
    const next = fn(cur ? { ...cur } : null);
    if (next === null) this.m.delete(key); else if (next) this.m.set(key, { ...next });
  }
}

const DB = "alembic-device";
const STORE = "drafts";

export class IndexedDbDraftStore implements DraftStore {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: "key" }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  async put(d: DeviceDraft) { await this.tx("readwrite", (s) => s.put(d)); }
  async get(key: string) { return ((await this.tx("readonly", (s) => s.get(key))) as DeviceDraft | undefined) ?? null; }
  async delete(key: string) { await this.tx("readwrite", (s) => s.delete(key)); }
  async list(prefix: string) {
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    return (await this.tx("readonly", (s) => s.getAll(range))) as DeviceDraft[];
  }
  async update(key: string, fn: (cur: DeviceDraft | null) => DeviceDraft | null | undefined) {
    // One readwrite transaction: a keystroke stored meanwhile can't be overwritten by an older record.
    await this.tx("readwrite", (s) => {
      const req = s.get(key);
      req.onsuccess = () => {
        const next = fn((req.result as DeviceDraft | undefined) ?? null);
        if (next === null) s.delete(key); else if (next) s.put(next);
      };
      return req;
    });
  }
}

// Asking the browser to keep this storage (Safari evicts after 7 days unused): lib/persist-storage.ts (Door F stage 1).
