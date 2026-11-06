/**
 * Back online (Door F stage 2): every change kept on this device by the signed-in person goes to its course through
 * the normal sync (the existing scheduler and the version rule), not only the page that happens to be open. Nothing
 * new for conflicts: a page changed on both sides becomes the existing Both-changed item, which the result line points to.
 *
 * Audit round 1: only the person's own changes are ever sent (H1); a page open in an editor anywhere on this device
 * (it holds the page's lock) is left to that editor (M1); these changes are not typed right now, so they never go on
 * top of someone else's (M2); every course with changes is sent, a course that refuses is left alone (M3).
 */
import { SyncScheduler, type SendResult } from "@/lib/device-save/scheduler";
import { draftKey, parkedPrefix, type DeviceDraft, type DraftStore } from "@/lib/device-save/store";

/** The lock an open editor holds on its page while open (Web Locks), so nothing else sends that page meanwhile. */
export const draftLockName = (key: string) => `alembic-draft:${key}`;

export interface FlushDeps {
  store: DraftStore;
  /** Who is signed in (the course records the sync as theirs). Without it nothing is sent. */
  userId?: string;
  /** The sync route: `ownerId` is whose text it is; the course refuses it when someone else is signed in (round 2 H1). */
  send(a: { packageId: string; path: string; text: string; baseVersion: string | null; syncId: string; ownerId: string; fromOpenEditor: false }): Promise<SendResult>;
  /** Where an earlier sync is (so one that arrived is never sent twice). */
  syncStatus?(packageId: string, syncId: string): Promise<"pending" | "done" | "none">;
  /** Run `fn` holding the page's lock if no one else holds it; false when it is held (an editor has the page open). */
  withLock?(key: string, fn: () => Promise<void>): Promise<boolean>;
  newSyncId(): string;
  now(): number;
}

/**
 * `saved`: sent in this pass (what the result line counts; blind check F3: never a change sent earlier).
 * `confirmed`: sent earlier, its arrival confirmed now (only tidied up, not announced).
 */
export interface FlushResult { saved: Array<{ packageId: string; path: string }>; confirmed: Array<{ packageId: string; path: string }>; waiting: Array<{ packageId: string; path: string }>; syncIds: Array<{ packageId: string; syncId: string }>; refused: string[] }

/** The person's unsent changes on this device, by course (their own records and those put aside for them). */
async function ownUnsent(store: DraftStore, me: string, packageId?: string): Promise<Array<{ draft: DeviceDraft; packageId: string; path: string }>> {
  const out: Array<{ draft: DeviceDraft; packageId: string; path: string }> = [];
  const main = packageId === undefined ? await store.list("") : await store.list(`${packageId}:`);
  for (const d of main) {
    if (d.key.startsWith("parked:") || d.userId !== me || d.synced !== false) continue;
    const at = d.key.indexOf(":");
    out.push({ draft: d, packageId: d.key.slice(0, at), path: d.key.slice(at + 1) });
  }
  const prefix = parkedPrefix(me);
  const own = new Set(out.map((x) => `${x.packageId}:${x.path}`));
  for (const d of await store.list(parkedPrefix(me, packageId))) {
    if (d.synced === true) continue; // already in the course
    const rest = d.key.slice(prefix.length);
    const at = rest.indexOf(":");
    const course = rest.slice(0, at), path = rest.slice(at + 1);
    // The page's own newer record supersedes one put aside earlier for the same person (audit round 2 LOW).
    if (own.has(`${course}:${path}`)) { await store.delete(d.key); continue; }
    out.push({ draft: d, packageId: course, path });
  }
  return out;
}

/** Send the signed-in person's unsent changes: of one course, or of every course (`packageId` undefined). `skip`: draft keys left alone. */
export async function sendKeptChanges(packageId: string | undefined, skip: ReadonlySet<string>, d: FlushDeps): Promise<FlushResult> {
  const r: FlushResult = { saved: [], confirmed: [], waiting: [], syncIds: [], refused: [] };
  if (!d.userId) return r;
  const me = d.userId;
  for (const { draft: kept, packageId: course, path } of await ownUnsent(d.store, me, packageId)) {
    if (r.refused.includes(course)) { r.waiting.push({ packageId: course, path }); continue; }
    if (skip.has(draftKey(course, path))) continue;
    const key = kept.key;
    const one = async () => {
      // Sent before and its reply lost: ask the course instead of sending it again (RC.17).
      if (kept.sentId && d.syncStatus) {
        const at = await d.syncStatus(course, kept.sentId).catch(() => "none" as const);
        if (at !== "none") {
          await d.store.update(key, (cur) => (cur && cur.text === kept.text ? (cur.private || key !== draftKey(course, path) ? null : { ...cur, synced: true }) : undefined));
          r.confirmed.push({ packageId: course, path });
          return;
        }
      }
      const used = { id: null as string | null };
      const writes: Promise<void>[] = [];
      const s = new SyncScheduler({
        now: d.now,
        setTimer: () => null, // one attempt now; a page that fails stays kept and goes with the next attempt
        clearTimer: () => {},
        newSyncId: d.newSyncId,
        send: async (draft, syncId) => {
          used.id = syncId;
          await d.store.update(key, (cur) => (cur && cur.text === draft.text && cur.sentId !== syncId ? { ...cur, sentId: syncId } : undefined)).catch(() => {});
          return d.send({ packageId: course, path, text: draft.text, baseVersion: draft.baseVersion, syncId, ownerId: me, fromOpenEditor: false });
        },
        onSynced: (draft) => {
          // As in the open editor: private text leaves the device once it is in the course; a record put aside goes too.
          writes.push(d.store.update(key, (cur) => (cur && cur.text === draft.text ? (cur.private || key !== draftKey(course, path) ? null : { ...cur, savedAt: d.now(), synced: true }) : undefined)));
        },
      });
      s.edit({ text: kept.text, baseVersion: kept.baseVersion });
      await s.syncNow();
      s.dispose();
      await Promise.all(writes);
      if (!s.hasUnsynced) { r.saved.push({ packageId: course, path }); if (used.id) r.syncIds.push({ packageId: course, syncId: used.id }); return; }
      r.waiting.push({ packageId: course, path });
      // The course refused (no longer a member, read-only): its other changes stay on the device too.
      if (s.current.kind === "refused") r.refused.push(course);
    };
    const ran = d.withLock ? await d.withLock(draftLockName(draftKey(course, path)), one) : (await one(), true);
    if (!ran) continue; // open in an editor (this tab or another): that editor sends it
  }
  return r;
}

/** "3 pages saved to the course, 1 has both changes: compare" (the compare part is a link in the page). */
export function resultLine(saved: number, both: number, waiting: number): { text: string; compare: boolean } | null {
  if (!saved && !waiting) return null;
  const parts: string[] = [];
  if (saved) parts.push(`${saved === 1 ? "1 page" : `${saved} pages`} kept on this device saved to the course`);
  if (waiting) parts.push(`${waiting === 1 ? "1 page" : `${waiting} pages`} still waiting to be sent`);
  if (both) parts.push(`${both === 1 ? "1 has" : `${both} have`} both changes:`);
  return { text: parts.join(", "), compare: both > 0 };
}
