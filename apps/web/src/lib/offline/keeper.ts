/**
 * Keeping courses on this device (Door F stage 2, offline-v3.md): when a course opens online its page texts and
 * outline are stored (pictures too, within the limits), the five most recent automatically and any other marked
 * Keep on this device. Everything it touches is passed in, so the rules are tested without a browser.
 */
import type { StudioOutline, OutlineItem } from "@/lib/studio-outline";
import { courseBytes, defaultSettings, expired, keepsPicture, keepsText, picturePlan, prune, roomOffer, usedBytes, type CourseSnapshot, type KeptPage } from "./policy";
import type { SnapshotStore } from "./snapshot-store";
import type { PictureCache } from "./pictures";

export interface KeeperDeps {
  store: SnapshotStore;
  pictures: PictureCache;
  /** POST JSON to this site; status 0 when the network failed. */
  post(url: string, body: unknown): Promise<{ status: number; json: unknown }>;
  /** A picture by its signed address, or null. */
  fetchBlob(url: string): Promise<Blob | null>;
  now(): number;
  /** The browser's storage estimate (navigator.storage.estimate), if it gives one. */
  estimate?(): Promise<{ quota?: number; usage?: number } | null>;
}

interface SnapshotReply {
  ok: true;
  userId: string;
  head: string;
  mayPrivate: boolean;
  pages: Array<{ path: string; blob: string; version?: string; text?: string }>;
  pictures: Array<{ path: string; blob: string; size: number; url: string }>;
}

export type RefreshResult = { kind: "kept" } | { kind: "gone" } | { kind: "signed-out" } | { kind: "failed" };

export interface OfflineSummary {
  courses: number;
  used: number;
  allowance: number;
  /** This course on this device, or null when it isn't kept. */
  here: { keep: boolean; instructor: boolean; mayPrivate: boolean; bytes: number; picturesSkipped: "too-large" | "no-room" | null } | null;
  /** Larger allowances to offer ("Keep more courses on this device?"), or null. */
  offer: number[] | null;
}

/** The outline without private pages unless they are kept (nothing private is stored unless chosen). */
export function outlineForDevice(o: StudioOutline | null, keepPrivate: boolean): StudioOutline | null {
  if (!o) return null;
  const ok = (i: OutlineItem) => keepPrivate || !(i.private || i.path.startsWith("private/"));
  return {
    ...o,
    units: o.units.map((u) => ({ ...u, items: u.items.filter(ok) })),
    course: o.course.filter(ok),
    semester: o.semester ? { ...o.semester, items: o.semester.items.filter(ok), ...(o.semester.earlier ? { earlier: o.semester.earlier.map((t) => ({ ...t, items: t.items.filter(ok) })) } : {}) } : null,
    private: keepPrivate ? o.private : [],
    // Not even how many private things there are, unless they are kept (course-map-v3 panel counts).
    ...(o.privateCounts ? { privateCounts: keepPrivate ? o.privateCounts : { pages: 0, exams: 0, files: 0 } } : {}),
  };
}

const isReply = (j: unknown): j is SnapshotReply => !!j && typeof j === "object" && (j as { ok?: unknown }).ok === true && Array.isArray((j as { pages?: unknown }).pages);

export class OfflineKeeper {
  constructor(private readonly d: KeeperDeps) {}

  /** Bring this course's snapshot up to date (the course was just opened online). */
  async refresh(course: { packageId: string; title: string; outline: StudioOutline | null }): Promise<RefreshResult> {
    const { store } = this.d;
    const old = await store.get(course.packageId);
    const instructor = old?.instructor ?? false;
    const have = old ? Object.fromEntries(Object.entries(old.pages).map(([p, x]) => [p, x.blob])) : {};
    const r = await this.d.post(`/workspace/${encodeURIComponent(course.packageId)}/offline-snapshot`, { have, instructor });
    if (r.status === 401) return { kind: "signed-out" };
    if (r.status === 404 && (r.json as { gone?: boolean } | null)?.gone) { await this.forget(course.packageId); return { kind: "gone" }; }
    if (!isReply(r.json)) return { kind: "failed" };
    const reply = r.json;
    let settings = await store.settings();
    // Courses kept for another person who signed in on this device are never shown to this one.
    if (settings.userId && settings.userId !== reply.userId) { await this.clearAll(); settings = defaultSettings(); }
    if (settings.userId !== reply.userId) { settings = { ...settings, userId: reply.userId }; await store.putSettings(settings); }
    const scope = { instructor, mayPrivate: reply.mayPrivate };
    const pages: Record<string, KeptPage> = {};
    for (const p of reply.pages) {
      if (!keepsText(p.path, scope)) continue; // the device checks too: nothing private unless chosen
      if (typeof p.text === "string" && typeof p.version === "string") pages[p.path] = { blob: p.blob, version: p.version, text: p.text, private: p.path.startsWith("private/") };
      else if (old?.pages[p.path]?.blob === p.blob) pages[p.path] = old.pages[p.path]!;
    }
    const now = this.d.now();
    const pics = reply.pictures.filter((x) => keepsPicture(x.path, scope));
    const picBytes = pics.reduce((n, x) => n + Math.max(0, x.size), 0);
    const draft: CourseSnapshot = {
      packageId: course.packageId, userId: reply.userId, title: course.title, openedAt: now, savedAt: now, head: reply.head,
      keep: old?.keep ?? false, instructor, mayPrivate: reply.mayPrivate,
      outline: outlineForDevice(course.outline, instructor && reply.mayPrivate), pages,
      pictures: { kept: false, paths: {}, bytes: 0 },
    };
    const plan = picturePlan(picBytes, { textBytes: courseBytes(draft), allowance: settings.allowance });
    if (plan.kept) {
      const paths: Record<string, string> = {};
      let bytes = 0;
      const todo = pics.filter((x) => old?.pictures.kept && old.pictures.paths[x.path] === x.blob ? ((paths[x.path] = x.blob), (bytes += x.size), false) : true);
      let next = 0;
      const worker = async () => {
        for (let k = next++; k < todo.length; k = next++) {
          const x = todo[k]!;
          const blob = await this.d.fetchBlob(x.url).catch(() => null);
          if (!blob) continue; // shows its description instead
          await this.d.pictures.put(course.packageId, x.path, blob);
          paths[x.path] = x.blob;
          bytes += blob.size || x.size;
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
      draft.pictures = { kept: true, paths, bytes };
    } else {
      if (old?.pictures.kept) await this.d.pictures.deleteCourse(course.packageId);
      draft.pictures = { kept: false, paths: {}, bytes: 0, ...(plan.skipped ? { skipped: plan.skipped } : {}) };
    }
    // The person may have changed this course's switches while the course was being read (audit round 1 ML1): what
    // is stored follows the switches as they are now, never as they were when the refresh began.
    const now2 = await store.get(course.packageId);
    // Cleared meanwhile (signing out, access lost, another person): it stays cleared.
    if ((old && !now2) || (await store.settings()).userId !== reply.userId) {
      if (draft.pictures.kept) await this.d.pictures.deleteCourse(course.packageId);
      return { kind: "failed" };
    }
    if (now2) {
      draft.keep = now2.keep;
      if (now2.instructor !== instructor) {
        draft.instructor = now2.instructor;
        const scope2 = { instructor: now2.instructor, mayPrivate: reply.mayPrivate };
        draft.pages = Object.fromEntries(Object.entries(draft.pages).filter(([p]) => keepsText(p, scope2)));
        draft.outline = outlineForDevice(course.outline, now2.instructor && reply.mayPrivate);
        if (!now2.instructor && Object.keys(draft.pictures.paths).some((p) => p.startsWith("private/"))) {
          await this.d.pictures.deleteCourse(course.packageId);
          draft.pictures = { kept: false, paths: {}, bytes: 0 };
        }
      }
    }
    await store.put(draft);
    await this.tidy(course.packageId);
    return { kind: "kept" };
  }

  /** A page's newer text seen while online (its own save coming back, or a co-author's): the kept copy follows. */
  async noteVersion(packageId: string, path: string, text: string, version: string): Promise<void> {
    const s = await this.d.store.get(packageId);
    if (!s || !keepsText(path, s)) return;
    const cur = s.pages[path];
    if (cur && cur.version === version) return;
    // Its file id is unknown here: the next refresh reads this file again.
    s.pages[path] = { blob: "", version, text, private: path.startsWith("private/") };
    await this.d.store.put(s);
  }

  /** The person's own save of a page reached the course (audit round 1 M4): the kept copy shows it from now on. */
  async noteLanded(packageId: string, path: string, text: string): Promise<void> {
    const s = await this.d.store.get(packageId);
    const cur = s?.pages[path];
    if (!s || !cur || !keepsText(path, s) || cur.text === text) return;
    // Its version stays the one it was edited from: a later offline edit merges from there, and the course has this text.
    s.pages[path] = { ...cur, blob: "", text };
    await this.d.store.put(s);
  }

  async setKeep(packageId: string, keep: boolean): Promise<void> {
    const s = await this.d.store.get(packageId);
    if (!s) return;
    await this.d.store.put({ ...s, keep });
    if (!keep) await this.tidy(packageId);
  }

  /** "Also keep private pages" for a course. Off removes them from the device at once. */
  async setInstructor(packageId: string, on: boolean): Promise<void> {
    const s = await this.d.store.get(packageId);
    if (!s) return;
    if (on) { await this.d.store.put({ ...s, instructor: true }); return; }
    const pages = Object.fromEntries(Object.entries(s.pages).filter(([p]) => !p.startsWith("private/")));
    const privatePics = Object.keys(s.pictures.paths).filter((p) => p.startsWith("private/"));
    if (privatePics.length) {
      // Simplest sure way: drop the course's pictures; the next refresh brings back the public ones.
      await this.d.pictures.deleteCourse(packageId);
    }
    const outline = outlineForDevice(s.outline as StudioOutline | null, false);
    await this.d.store.put({ ...s, instructor: false, pages, outline, pictures: privatePics.length ? { kept: false, paths: {}, bytes: 0 } : s.pictures });
  }

  async forget(packageId: string): Promise<void> {
    await this.d.store.delete(packageId);
    await this.d.pictures.deleteCourse(packageId);
  }

  /** Signing out (or another person signing in): nothing kept for offline use stays. */
  async clearAll(): Promise<void> {
    await this.d.store.clear();
    await this.d.pictures.clear();
  }

  /**
   * On the next connection: courses the person can no longer open are cleared; another person's are all cleared.
   * Returns who the course says is signed in (whose kept changes may be sent), or null when it couldn't be asked.
   */
  async checkAccess(): Promise<{ userId: string } | null> {
    const all = await this.d.store.list();
    const settings = await this.d.store.settings();
    const r = await this.d.post("/workspace/offline-access", { ids: all.map((s) => s.packageId) });
    const j = r.json as { ok?: boolean; userId?: string; allowed?: string[] } | null;
    if (r.status !== 200 || !j?.ok || typeof j.userId !== "string" || !Array.isArray(j.allowed)) return null;
    if (settings.userId && settings.userId !== j.userId) { await this.clearAll(); return { userId: j.userId }; }
    const allowed = new Set(j.allowed);
    for (const s of all) if (!allowed.has(s.packageId) || s.userId !== j.userId) await this.forget(s.packageId);
    return { userId: j.userId };
  }

  async summary(packageId: string | null): Promise<OfflineSummary> {
    const settings = await this.d.store.settings();
    const all = (await this.d.store.list()).filter((s) => !expired(s, this.d.now()));
    const used = usedBytes(all);
    const s = packageId ? all.find((x) => x.packageId === packageId) : undefined;
    const estimate = this.d.estimate ? await this.d.estimate().catch(() => null) : null;
    return {
      courses: all.length, used, allowance: settings.allowance,
      here: s ? { keep: s.keep, instructor: s.instructor, mayPrivate: s.mayPrivate, bytes: courseBytes(s), picturesSkipped: s.pictures.skipped ?? null } : null,
      offer: roomOffer({ used, allowance: settings.allowance, declinedAt: settings.declinedAt, estimate }),
    };
  }

  /** The answer to "Keep more courses on this device?": a larger allowance, or no (keep it, drop the oldest as before). */
  async answerRoom(allowance: number | null, current?: string): Promise<void> {
    const s = await this.d.store.settings();
    if (allowance !== null && allowance > s.allowance) await this.d.store.putSettings({ ...s, allowance, declinedAt: null });
    else await this.d.store.putSettings({ ...s, declinedAt: s.allowance });
    await this.tidy(current);
  }

  /** Apply the limits: five automatic, the allowance, 30 days. */
  private async tidy(current?: string): Promise<void> {
    const settings = await this.d.store.settings();
    const all = await this.d.store.list();
    const { drop, dropPictures } = prune(all, { now: this.d.now(), allowance: settings.allowance, ...(current ? { current } : {}) });
    for (const id of drop) await this.forget(id);
    for (const id of dropPictures) {
      const s = all.find((x) => x.packageId === id)!;
      await this.d.pictures.deleteCourse(id);
      await this.d.store.put({ ...s, pictures: { kept: false, paths: {}, bytes: 0, skipped: "no-room" } });
    }
  }
}
