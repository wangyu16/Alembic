/**
 * The open editor's saving against a course that applies the real version rule (decideFile), as `EmbeddedEditor` does
 * it: shared by the editor's own tests (own-landing.test.ts) and This semester's forms (term-form write path), so a
 * form's change is tested through exactly the path typing takes. Test support only (no app code imports it).
 */
import { decideFile, keepPageHeader, kindForPath, ownLandedVersion } from "@alembic/package-ops";
import { sha256Hex } from "@alembic/package-contract";
import { SyncScheduler, type Draft, type SendResult } from "@/lib/device-save/scheduler";
import { BOTH_KEPT_ON_TOP, OTHER_KEPT_ON_TOP, sendAndConfirm, type OwnLanded } from "./own-landing";
import { LiveOrder, type LiveTicket } from "./live-read";
import { adoptOwn, honestBase, noteSending, noteSent, noteUnadopted, ownEchoText, takeRemote, versionState, type RemoteOutcome } from "./remote-version";

type Row = { syncId: string; path: string; text: string; baseVersion: string | null; status: "queued" | "done"; result: { head: string; files: Array<{ path: string; outcome: string }> } | null };

/** A course with one page: the worker writes queued syncs by the version rule when it gets a turn. */
export class Course {
  head: string;
  commits = 0;
  versions = new Map<string, string>(); // version → text (doc_versions)
  rows: Row[] = [];
  /** The page's version at each commit (doc_versions rows, in the order recorded: what open pages hear announced). */
  recorded: Array<{ version: string; commit: string }> = [];
  private listeners: Array<(row: { version: string; commit: string }) => void> = [];
  /** Called as each version is recorded (an open page's live listener). */
  onRecorded(fn: (row: { version: string; commit: string }) => void) { this.listeners.push(fn); }
  /** The page already has an open Both changed item with someone (H-5): the current text stays on top. */
  openItemWithOther = false;
  constructor(readonly path: string, public text: string) { this.head = this.commit(); }
  /** The version the page had at `commit`. */
  versionAt(commit: string): string | undefined { return [...this.recorded].reverse().find((r) => r.commit === commit)?.version; }
  /** `commit` is older than `than` (the server's older-commit check). */
  older(commit: string, than: string | null): boolean { return than !== null && Number(commit) < Number(than); }
  private commit() { return String(++this.commits).padStart(40, "0"); }
  async record(text: string) { const v = await sha256Hex(text); this.versions.set(v, text); return v; }
  enqueue(d: Draft, syncId: string): SendResult {
    if (!this.rows.some((r) => r.syncId === syncId)) this.rows.push({ syncId, path: this.path, text: d.text, baseVersion: d.baseVersion, status: "queued", result: null });
    for (const w of this.queueWaiters.filter((x) => this.rows.length >= x.n)) { this.queueWaiters.splice(this.queueWaiters.indexOf(w), 1); w.done(); }
    return { ok: true };
  }
  private queueWaiters: Array<{ n: number; done(): void }> = [];
  /**
   * Resolves once `n` saves are in the queue. Two saves started together reach the queue in an order set by Web
   * Crypto's hashing (a thread pool, not the event loop): a test that means "A's save arrives first" starts B's after
   * `queued(1)` (BV12 D2 flake, 2026-12-10).
   */
  queued(n: number): Promise<void> {
    return this.rows.length >= n ? Promise.resolve() : new Promise<void>((done) => { this.queueWaiters.push({ n, done }); });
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
      // As the course committer: the page keeps its header whatever text comes (2026-12-11), and a text written not as
      // sent is never reported "landed".
      const incoming = keepPageHeader(r.path, this.text, r.text);
      const d0 = await decideFile({
        path: r.path, kind: kindForPath(r.path), baseVersion: r.baseVersion,
        baseText: r.baseVersion === null ? null : this.versions.get(r.baseVersion), currentText: this.text, incomingText: incoming, fromOpenEditor: true,
        openItemWithOther: this.openItemWithOther,
      });
      const d = incoming !== r.text && d0.outcome === "landed" ? { ...d0, outcome: "combined" as const, write: d0.write ?? this.text } : d0;
      if (d.outcome === "landed" || d.outcome === "combined") this.text = d.write ?? this.text;
      if (d.outcome === "both-changed") this.text = d.top ?? this.text;
      this.head = this.commit();
      const row = { version: await this.record(this.text), commit: this.head };
      this.recorded.push(row);
      for (const fn of this.listeners) fn(row);
      r.status = "done";
      r.result = { head: this.head, files: [{ path: r.path, outcome: d.outcome }] };
    }
  }
  status(id: string): "pending" | "done" | "none" { const r = this.rows.find((x) => x.syncId === id); return !r ? "none" : r.status === "done" ? "done" : "pending"; }
  /** As the server (own-landed.ts): exactly the text sent, landed or kept on top (the version recorded at its commit). */
  async own(id: string) {
    const r = this.rows.find((x) => x.syncId === id);
    return r ? ownLandedVersion({ status: r.status, payload: { files: [{ path: r.path, text: r.text }] }, result: r.result }, r.path, async (v, c) => this.versionAt(c) === v) : null;
  }
  /** The server's wait: written or not, the version because of it, and whether it was kept beside the version on top. */
  async wait(id: string) {
    await this.work();
    const status = this.status(id);
    if (status !== "done") return { status };
    const own = await this.own(id);
    const kept = own === null && this.rows.find((x) => x.syncId === id)?.result?.files[0]?.outcome === "both-changed";
    return kept ? { status, own, kept: true } : { status, own };
  }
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
 * An open editor with its text and its live updates, as `EmbeddedEditor` and the page (doc-editor) keep them: the
 * screen's text, `typeText` (a form's change or typing: kept and synced), `applyRemote` (a version that came in live, by
 * the version rules of remote-version.ts: merged into the screen, our own echo only moving the base), `announce` (a
 * version announced live, taken as the page's `take` does: our own echo at once, another's when its read is back, in
 * the order announced, `LiveOrder`), the line beside the page (`banner`), and saving as above (the server's wait).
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
  // The page's side (doc-editor): the newest commit it holds, and the order versions are taken in.
  let have: string | null = course.head;
  const order = new LiveOrder();
  // The line beside the page (embedded-editor's setConflict); `untilSaved`: cleared by a save that lands without both.
  let banner: string | null = null;
  let untilSaved = false;
  const setBanner = (t: string | null, until = false) => { banner = t; untilSaved = t !== null && until; };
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
      let both = false;
      const r = await sendAndConfirm(d, syncId, {
        send: async () => course.enqueue({ text: d.text, baseVersion }, syncId),
        waitLanded: (id: string) => course.wait(id),
        sleep: () => course.work(),
        onOwnVersion: (landed: OwnLanded, t: string) => {
          if (landed.both) { both = true; setBanner(BOTH_KEPT_ON_TOP); }
          if (adoptOwn(vs, landed, t, sentFrom, takenAtSend.get(d))) {
            adopted = true;
            s.rebase(landed.version);
            order.adopted();
            if (landed.commit && !landed.behind) have = landed.commit;
          }
        },
        // Written, but the course holds another text because of it (combined, or kept beside the version on top): the
        // newest version is read and put in now, before anything more is sent from the version before (as the editor does).
        onWritten: async ({ kept }) => {
          if (adopted) return;
          noteUnadopted(vs, d.text, sentFromText, kept);
          if (kept) { both = true; setBanner(OTHER_KEPT_ON_TOP); }
          if (catchUp) { const t = order.announce(); order.took(t); have = course.head; apply(course.text, await course.record(course.text), d.text); }
        },
      });
      if (r.ok && !both && untilSaved) setBanner(null);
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
    if (r.kind === "conflict") setBanner("Someone else also changed the part you are editing.", true);
    // The screen already holds the merged text: what waits to be sent is edited from this version now.
    if (r.kind === "show" && r.text === text) s.rebase(version, text);
    if (r.kind === "show" && r.text !== text) {
      // With nothing of ours unsent, a co-author's text is already in the course (quiet); else ours on top is kept.
      if (s.hasUnsynced && text !== sending) typed(r.text); else text = r.text;
    }
    return r.kind;
  }
  /**
   * The page's `take`: a version announced live. Our own echo is put in at once; another's is read (the server skips a
   * commit older than the one the page holds, at the time it is asked), and put in when `finish` is called.
   */
  function announce(row: { version: string; commit: string }, ticket?: LiveTicket) {
    const t = ticket ?? order.announce();
    const own = ownEchoText(vs, row.version);
    let open: () => void = () => {};
    const gate = own !== null || ticket ? Promise.resolve() : new Promise<void>((done) => { open = done; });
    const read = own !== null ? Promise.resolve(own) : (async () => {
      const skip = course.older(row.commit, have) || course.versionAt(row.commit) !== row.version;
      const t2 = course.versions.get(row.version)!;
      await gate;
      return skip ? null : t2;
    })();
    const done: Promise<RemoteOutcome["kind"] | "dropped" | null> = read.then((txt) => {
      if (txt === null) return null;
      const now = order.verdict(t);
      if (now === "drop") return "dropped";
      if (now === "ask-again" && own === null) return announce(row, order.again(t)).done;
      order.took(t);
      have = row.commit;
      return apply(txt, row.version);
    });
    return { done, finish: () => open() };
  }
  return {
    getText: () => text,
    typeText: (t: string) => { if (t !== text) typed(t); return true; },
    /** A version that came in live (its text read from the course). */
    applyRemote(remote: string, version: string): RemoteOutcome["kind"] { return apply(remote, version); },
    /** The course's newest version comes in live, as the page's listener brings it. */
    async live(): Promise<RemoteOutcome["kind"]> { return this.applyRemote(course.text, await course.record(course.text)); },
    announce,
    saveNow: () => s.syncNow(),
    get status() { return s.current.kind; },
    /** The line beside the page (null: none). */
    get banner() { return banner; },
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
