/**
 * The open editor's saving against a course that applies the real version rule (decideFile), as `EmbeddedEditor` does
 * it: shared by the editor's own tests (own-landing.test.ts) and This semester's forms (term-form write path), so a
 * form's change is tested through exactly the path typing takes. Test support only (no app code imports it).
 */
import { decideFile, kindForPath, ownLandedVersion } from "@alembic/package-ops";
import { sha256Hex } from "@alembic/package-contract";
import { SyncScheduler, type Draft, type SendResult } from "@/lib/device-save/scheduler";
import { sendAndConfirm, type OwnLanded } from "./own-landing";
import { adoptOwn, honestBase, noteSending, noteSent, noteUnadopted, takeRemote, versionState, type RemoteOutcome } from "./remote-version";

type Row = { syncId: string; path: string; text: string; baseVersion: string | null; status: "queued" | "done"; result: { head: string; files: Array<{ path: string; outcome: string }> } | null };

/** A course with one page: the worker writes queued syncs by the version rule when it gets a turn. */
export class Course {
  head: string;
  commits = 0;
  versions = new Map<string, string>(); // version → text (doc_versions)
  rows: Row[] = [];
  constructor(readonly path: string, public text: string) { this.head = this.commit(); }
  private commit() { return String(++this.commits).padStart(40, "0"); }
  async record(text: string) { const v = await sha256Hex(text); this.versions.set(v, text); return v; }
  enqueue(d: Draft, syncId: string): SendResult {
    if (!this.rows.some((r) => r.syncId === syncId)) this.rows.push({ syncId, path: this.path, text: d.text, baseVersion: d.baseVersion, status: "queued", result: null });
    return { ok: true };
  }
  private gate: Promise<void> | null = null;
  private turns: Promise<void> = Promise.resolve();
  /**
   * The worker is busy elsewhere: queued syncs wait (a save "in flight") until the returned release is called. Lets a
   * test send a second save while the first is still on its way (2026-12-10 re-check, r5).
   */
  hold(): () => Promise<void> {
    let open: () => void = () => {};
    this.gate = new Promise<void>((done) => { open = done; });
    return async () => { open(); this.gate = null; await this.work(); };
  }
  /** One turn of the worker (one at a time, in the queue's order). */
  work(): Promise<void> {
    this.turns = this.turns.then(() => this.workOnce());
    return this.turns;
  }
  private async workOnce() {
    if (this.gate) await this.gate;
    for (const r of this.rows.filter((x) => x.status === "queued")) {
      const d = await decideFile({
        path: r.path, kind: kindForPath(r.path), baseVersion: r.baseVersion,
        baseText: r.baseVersion === null ? null : this.versions.get(r.baseVersion), currentText: this.text, incomingText: r.text, fromOpenEditor: true,
      });
      if (d.outcome === "landed" || d.outcome === "combined") this.text = d.write ?? this.text;
      if (d.outcome === "both-changed") this.text = d.top ?? this.text;
      this.head = this.commit();
      await this.record(this.text);
      r.status = "done";
      r.result = { head: this.head, files: [{ path: r.path, outcome: d.outcome }] };
    }
  }
  status(id: string): "pending" | "done" | "none" { const r = this.rows.find((x) => x.syncId === id); return !r ? "none" : r.status === "done" ? "done" : "pending"; }
  async own(id: string) { const r = this.rows.find((x) => x.syncId === id); return r ? ownLandedVersion({ status: r.status, payload: { files: [{ path: r.path, text: r.text }] }, result: r.result }, r.path) : null; }
  get bothChanged() { return this.rows.filter((r) => r.result?.files.some((f) => f.outcome === "both-changed")).length; }
}

/** The open editor's saving, as `EmbeddedEditor` does it (no live updates arrive in these tests). */
export async function openEditor(course: Course, opts: { learnsOwnVersion: boolean; waits?: boolean }) {
  const ed = { base: await course.record(course.text) as string | null, baseText: course.text, lastSent: null as string | null };
  let timer: (() => void) | null = null;
  let n = 0;
  const s: SyncScheduler = new SyncScheduler({
    now: () => 0,
    setTimer: (fn) => { timer = fn; return 1; },
    clearTimer: () => { timer = null; },
    newSyncId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    send: (d, syncId) => {
      const sentFrom = d.baseVersion;
      return sendAndConfirm(d, syncId, {
        send: async () => course.enqueue(d, syncId),
        syncStatus: async (id) => course.status(id),
        ...(opts.learnsOwnVersion ? { ownLanded: (id: string) => course.own(id) } : {}),
        // The server's wait (save speed, 2026-12-08): the worker gets its turn while the server waits.
        ...(opts.waits ? { waitLanded: async (id: string) => { await course.work(); return { status: course.status(id), own: await course.own(id) }; } } : {}),
        sleep: () => course.work(), // the worker gets a turn while the editor waits
        onOwnVersion: (landed: OwnLanded, text: string) => {
          if (ed.base !== sentFrom && ed.base !== landed.version) return;
          ed.base = landed.version; ed.baseText = text; ed.lastSent = text;
          s.rebase(landed.version);
        },
      });
    },
    onSynced: (d) => { ed.lastSent = d.text; },
  });
  return {
    type: (text: string) => s.edit({ text, baseVersion: ed.base }),
    /** The idle wait runs out: the autosave. */
    autosave: async () => { const fn = timer; timer = null; fn?.(); await s.syncNow(); },
    saveNow: () => s.syncNow(),
    get status() { return s.current.kind; },
  };
}

/**
 * An open editor with its text and its live updates, as `EmbeddedEditor` keeps them: the screen's text, `typeText` (a
 * form's change or typing: kept and synced), `applyRemote` (a version that came in live, by the version rules of
 * remote-version.ts: merged into the screen, our own echo only moving the base), and saving as above (the server's wait).
 * Two of these on one `Course` are two tabs or two devices.
 */
export async function openLiveEditor(course: Course, o: { catchUp?: boolean } = {}) {
  const vs = versionState(await course.record(course.text), course.text);
  let text = course.text;
  let offline = false;
  // After a save the course combined, the editor reads the newest version before anything more is sent (as the page's
  // `catchUp`); false: that read failed (the live update brings it later).
  let catchUp = o.catchUp !== false;
  let n = 0;
  const takenAtSend = new WeakMap<object, number>();
  const tag = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  const s: SyncScheduler = new SyncScheduler({
    now: () => 0,
    setTimer: () => 1,
    clearTimer: () => {},
    newSyncId: () => `${tag}-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    send: async (d, syncId) => {
      if (offline) return { ok: false, retryable: true, reason: "offline" };
      // As the editor: never a base whose text the screen wasn't in step with (F2b).
      const baseVersion = honestBase(vs, d.baseVersion);
      const sentFrom = baseVersion;
      const sentFromText = baseVersion === vs.base ? vs.baseText : null;
      takenAtSend.set(d, vs.taken);
      noteSending(vs, d.text, await sha256Hex(d.text));
      let adopted = false;
      const r = await sendAndConfirm(d, syncId, {
        send: async () => course.enqueue({ text: d.text, baseVersion }, syncId),
        waitLanded: async (id: string) => { await course.work(); return { status: course.status(id), own: await course.own(id) }; },
        sleep: () => course.work(),
        onOwnVersion: (landed: OwnLanded, t: string) => { if (adoptOwn(vs, landed, t, sentFrom, takenAtSend.get(d))) { adopted = true; s.rebase(landed.version); } },
        // Written, but the course holds another text because of it (combined): the newest version is read and put in
        // now, before anything more is sent from the version before (as the editor does).
        onWritten: async () => {
          if (adopted) return;
          noteUnadopted(vs, d.text, sentFromText);
          if (catchUp) apply(course.text, await course.record(course.text), d.text);
        },
      });
      return r;
    },
    onSynced: (d) => noteSent(vs, d.text, takenAtSend.get(d)),
  });
  /** The person's change (typed, or a form's): on screen, kept, synced from the screen's version. */
  const typed = (t: string) => { text = t; s.edit({ text: t, baseVersion: vs.base }); };
  /** A version put in (`sending`: the text of a save still finishing; nothing typed since, the screen just follows). */
  function apply(remote: string, version: string, sending?: string): RemoteOutcome["kind"] {
    const r = takeRemote(vs, { text: remote, version }, text, false);
    if (r.kind === "echo") s.rebase(version);
    // The screen already holds the merged text: what waits to be sent is edited from this version now.
    if (r.kind === "show" && r.text === text) s.rebase(version, text);
    if (r.kind === "show" && r.text !== text) {
      // With nothing of ours unsent, a co-author's text is already in the course (quiet); else ours on top is kept.
      if (s.hasUnsynced && text !== sending) typed(r.text); else text = r.text;
    }
    return r.kind;
  }
  return {
    getText: () => text,
    typeText: (t: string) => { if (t !== text) typed(t); return true; },
    /** A version that came in live (its text read from the course). */
    applyRemote(remote: string, version: string): RemoteOutcome["kind"] { return apply(remote, version); },
    /** The course's newest version comes in live, as the page's listener brings it. */
    async live(): Promise<RemoteOutcome["kind"]> { return this.applyRemote(course.text, await course.record(course.text)); },
    saveNow: () => s.syncNow(),
    get status() { return s.current.kind; },
    /** Something of this editor's is still to reach the course. */
    get unsynced() { return s.hasUnsynced; },
    /** The connection drops (sends fail and are tried again) or comes back. */
    setOffline(on: boolean) { offline = on; },
    /** The editor's read of the newest version after a combined save fails (true) or works again (false). */
    setCatchUpFails(on: boolean) { catchUp = !on; },
    /** The version the screen is edited from (the next save's base). */
    get base() { return vs.base; },
    /** For a test that breaks the rule on purpose: the draft names a version it wasn't edited from. */
    typeClaiming(t: string, version: string) { text = t; s.edit({ text: t, baseVersion: version }); },
  };
}
