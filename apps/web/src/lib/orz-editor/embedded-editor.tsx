"use client";
import { PLAIN_THEME } from "@/lib/plain-theme";
import { clockText, timeText } from "@/lib/course-time";

/**
 * A course document in the embedded 1.x orz editor (K4 §3 step 3, A7).
 *
 * - The editor's text is kept on the device at every change (IndexedDB).
 * - The sync scheduler decides when it goes to the course (A7 cadence);
 *   Save / Cmd+S and leaving the page sync at once.
 * - `applyRemote(text)` brings in another person's synced change as one
 *   edit, keeping the cursor and the undo history, with a brief highlight.
 */
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ensurePersistentStorage, type PersistAnswer } from "@/lib/persist-storage";
import Link from "next/link";
import { ChevronDown, FileText } from "lucide-react";
import { SyncScheduler, statusLabel, type SendResult, type SyncStatus } from "@/lib/device-save/scheduler";
import { devicePerson, devicePersonSince, mayKeepAs, IndexedDbDraftStore, arrivalToCheck, claimDraft, draftKey, landingToCheck, resumeFrom, type DraftStore } from "@/lib/device-save/store";
import { draftLockName } from "@/lib/offline/flush";
import { EDITOR_WORDS, keptNow, saveWords } from "./device-status";
import type { SaveStatus } from "./kit";
import { sectionRange } from "@/lib/headings";
import { noteLivePage, noteSavedPage } from "@/lib/goto-live";
import { SEND_NOW_EVENT, reloadingSafely } from "@/lib/device-save/send-sync";
import { SIGNED_OUT_FLAG } from "@/lib/offline/stored-session";
import { diffEdit, loadKit, type OrzEditor, type OrzKind } from "./kit";
import { adoptOwn, honestBase, noteApplied, noteSending, noteSent, noteUnadopted, ownEchoText, takeRemote, versionState, type VersionState } from "./remote-version";
import { BOTH_KEPT_ON_TOP, OTHER_KEPT_ON_TOP, rebasedKept, sendAndConfirm, type OwnLanded } from "./own-landing";
import { makeHooks, resolveCoursePath } from "./hooks";
import { assembleDownload, embedFigures, linkFigures } from "./download";
import { activeProfile, MAX_UPLOAD_BYTES, sha256Hex } from "@alembic/package-contract";
import { relativePath } from "@/lib/relative-path";

/** Above this a Present post would be refused by the host before reaching Alembic. */
const PRESENT_MAX_BYTES = 4_000_000;

export interface EmbeddedEditorProps {
  /** The page's own controls (status, sharing). In the course studio they go up into its bar with the page menu. */
  bar?: React.ReactNode;
  /** The document's History, listed in the page menu. */
  historyHref?: string;
  /** Opened from what is kept on this device (the offline page, Door F stage 2): History says "offline". */
  fromDevice?: boolean;
  /**
   * Who is editing (Door F stage 2 audit round 1 H1): text kept on this device is theirs alone; another person's
   * unsent text is put aside for them, never shown or sent. Without it, the device's records are used as before.
   */
  userId?: string;
  /**
   * This page's text reached the course (the sync landed): e.g. the offline copy follows (audit round 1 M4). `own`: the
   * course holds exactly this text, as this version at this commit (the editor edits on from it).
   */
  onLanded?(text: string, own?: OwnLanded): void;
  /**
   * Who the browser says is signed in now (shared by all tabs): null = nobody, undefined = can't tell (offline). When
   * it isn't `userId` (this tab was left open after its person signed out), the editor stores and sends nothing more
   * and becomes read-only (audit round 3).
   */
  sessionUser?(): Promise<string | null | undefined>;
  /** When the open version reached the course (ms), so the Page menu can say when it was saved from the start. */
  savedAt?: number | null;
  kind: OrzKind;
  packageId: string;
  docPath: string;
  /** The synced text and its version (sha256) the editor starts from. */
  text: string;
  baseVersion: string | null;
  /** Instructor-only file: removed from the device once synced. */
  isPrivate: boolean;
  /**
   * A working document of a plain kind (SITE-TYPE-CONTRACT draft 16, owner 2026-12-04): shown in the Plain theme when
   * its header names none, and the editor offers no theme menu (FC-19 2.11.0 `defaultTheme`, `themePicker`; an older
   * editor ignores both and shows its default). The text is never changed.
   */
  plain?: boolean;
  /**
   * A page that takes the website's theme (contract draft 17, owner 2026-12-05): no theme menu; shown in `theme` (the
   * course's theme of the website's theme kind) when its header names none. The text is never changed.
   */
  front?: { theme: string | null };
  nonce?: string;
  assetUrls?: ReadonlyMap<string, string>;
  readCourseText(path: string): Promise<string | null>;
  /** Where the sync with this id is: on its way into the course, landed, or not there. Resume never resends what arrived. */
  syncStatus?(syncId: string): Promise<"pending" | "done" | "none">;
  /** The version the course holds of this page because of this sync, when it holds exactly the text sent; else null. */
  ownLanded?(syncId: string): Promise<OwnLanded | null>;
  /**
   * Wait on the server until the sync is written and learn its version with it (save speed, 2026-12-08: one request
   * instead of polling `syncStatus` and then asking `ownLanded`, which stay as its fallback).
   */
  waitLanded?(syncId: string): Promise<{ status: "pending" | "done" | "none"; own?: OwnLanded | null; kept?: boolean }>;
  /**
   * This person's save is in the course as sent and the editor now edits from its version (adopted from the save's
   * answer, before `onLanded`): versions of others still being read are checked against it (BV12 D2).
   */
  onOwnVersion?(landed: OwnLanded): void;
  /**
   * Bring the course's newest version of this page into the editor now (resolves once it is in, or can't be had): after
   * a save the course combined with a co-author's change, before anything more is sent (2026-12-10 re-check F2).
   */
  catchUp?(): Promise<void>;
  mintUid(): Promise<string>;
  /**
   * Send the text to the course (the sync entry); idempotent per syncId. `ownerId`: whose text (the course refuses it
   * for anyone else signed in); `fromOpenEditor: false`: text kept on this device, not typed in this session.
   */
  sync(a: { packageId: string; path: string; text: string; baseVersion: string | null; syncId: string; ownerId: string; fromOpenEditor: boolean }): Promise<SendResult>;
  store?: DraftStore;
  /**
   * A structured view shown instead of the text (This semester's forms, term-forms.ts): the editor stays mounted, hidden,
   * and is the one place the text lives, so the view's changes (`typeText`) are kept, saved, synced and merged exactly
   * as typing is. The editor's notices (a co-author's change, signed out) still show above it.
   */
  view?: React.ReactNode;
  /** The editor's text, once it is open and after every change (typed, a co-author's, a form's). */
  onText?(text: string): void;
  /** The save words (as the editor's own bar says them), for a view shown instead of the text. */
  onSaveWords?(words: SaveStatus): void;
}

export interface EmbeddedEditorHandle {
  /** Another person's synced text and its version. */
  applyRemote(text: string, version: string): void;
  /**
   * The text of a live update that is this editor's latest save coming back (nothing of anyone else's came in since
   * it was sent): the caller passes it to `applyRemote` without reading it from the course. Else null.
   */
  ownEcho(version: string): string | null;
  syncNow(): Promise<void>;
  /**
   * Take no typing while a change the person kept elsewhere (the assistant's Keep, §22.5) is on its way into this page,
   * so nobody types into text about to be replaced; `false` takes typing again (never for a stranger's session).
   */
  hold(on: boolean): void;
  /** The text on screen (null before the editor is open). */
  getText(): string | null;
  /**
   * Put this text in as the person's own edit (one undoable step, the smallest change): kept on this device and synced
   * as typing is. False when nothing can be typed now (not open yet, read-only, signed in as someone else, a kept
   * change on its way).
   */
  typeText(text: string): boolean;
  /** The editor's own Save now (what it shows is kept here first, then sent; done once the course has it). */
  saveNow(): Promise<void>;
}

/** A page-menu entry that needs a connection, while there is none. */
function Offline({ label }: { label: string }) {
  return <span className="flex justify-between rounded-md px-2 py-1.5 text-muted" aria-disabled="true">{label}<span className="text-xs">offline</span></span>;
}

const STRANGER = "Signed in as someone else: reload this page.";
/** Signed out on this device (in this window or another): nothing more is kept (Door F audit 1 F1). */
const SIGNED_OUT = "Signed out: sign in to keep working. What you wrote before is kept on this device for you.";
const STILL_SENDING = "Still sending: kept on this device";
const NOT_READY = "This page isn't ready to open offline yet. Open it once while online.";

export const EmbeddedEditor = forwardRef<EmbeddedEditorHandle, EmbeddedEditorProps>(function EmbeddedEditor(p, ref) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<OrzEditor | null>(null);
  const scheduler = useRef<SyncScheduler | null>(null);
  const [status, setStatus] = useState<SyncStatus>({ kind: "synced", at: p.savedAt ?? null });
  const [ready, setReady] = useState(false); // the editor is open (before that, say so, not "saved")
  const statusRef = useRef<SyncStatus["kind"]>("synced");
  const syncRef = useRef<SyncStatus>({ kind: "synced", at: null }); // the whole status, for the editor's save words
  // A send failed and none has reached the course since (hands-on re-check 2026-11-12): new edits say "Not saved yet".
  const failingRef = useRef(false);
  const [failing, setFailing] = useState(false);
  // A change is being kept (the sign-in check before keeping can take a moment): the words say so at once, never
  // "Saved to the course" in between (BV12: a 50–80 ms flash after Save mine and a link's own Save).
  const keepingRef = useRef(0);
  const [keeping, setKeeping] = useState(false);
  const keepingOn = () => { keepingRef.current++; setKeeping(true); editor.current?.refreshSaveStatus(); };
  const keepingOff = () => {
    if (--keepingRef.current > 0) return;
    keepingRef.current = 0;
    setKeeping(false);
    editor.current?.refreshSaveStatus();
  };
  // A form's change (`typeText`) counts as being kept from the moment it is made until the editor's change is kept.
  const typedHold = useRef(false);
  const releaseTyped = () => { if (!typedHold.current) return; typedHold.current = false; keepingOff(); };
  const [failed, setFailed] = useState<string | null>(null);
  // The version the screen is edited from, its text (the merge base for others' changes), and our own text the course
  // accepted last while nothing of anyone else's came in after it (its echo is not someone else's change): remote-version.ts.
  const vs = useRef<VersionState>(versionState(p.baseVersion, p.text));
  const [conflict, setConflictShown] = useState<string | null>(null);
  // A line that waits on the next save (a co-author's change met ours, a resumed text): cleared once a save lands without
  // both versions kept, so "Needs you asks which to keep" shows only when Needs you got an item (2026-12-10, F3).
  const conflictUntilSaved = useRef(false);
  const setConflict = (t: string | null, untilSaved = false) => { conflictUntilSaved.current = t !== null && untilSaved; setConflictShown(t); };
  const quiet = useRef(false); // the next change event is a remote update, not typing
  // The text of a save the course has just written as another text (combined): while its newest version is brought in,
  // a screen still showing exactly that text just follows it (nothing typed since: nothing more to keep or send).
  const catchingUpFrom = useRef<string | null>(null);
  const resuming = useRef(false); // a resumed text not yet in the course: others' versions don't merge into it (audit r4 M-1)
  const early = useRef<{ text: string; version: string } | null>(null); // another person's version that came before the editor opened (audit r5 MEDIUM-2)
  const stranger = useRef(false); // someone else is signed in in this browser now
  const keptHold = useRef(false); // a kept change is on its way into this page (hold)
  const [strangerShown, setStrangerShown] = useState<false | "stranger" | "signed-out">(false);
  const live = useRef(false); // the person typed in this session (else what is sent was kept on the device)
  const props = useRef(p);
  props.current = p;
  // Inside the course studio, the page's controls live in its bar (workspace UI v3: no extra rows over the page).
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSlot(document.getElementById("studio-page-bar")); }, []);
  /** Older editors (no reveal): show the heading in the preview by scrolling the source (Sync scroll moves the preview). */
  const scrollToHeading = (want: string) => {
    const norm = (t: string | null) => (t ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    let tries = 0;
    // The editor draws inside its own shadow root (and its preview may be a frame there): look through all of it.
    const roots = (start: ParentNode): ParentNode[] => {
      const out: ParentNode[] = [start];
      for (let k = 0; k < out.length; k++) {
        for (const el of out[k]!.querySelectorAll("*")) {
          if (el.shadowRoot) out.push(el.shadowRoot);
          if (el.tagName === "IFRAME") { try { const d = (el as HTMLIFrameElement).contentDocument; if (d) out.push(d); } catch { /* not this site's */ } }
        }
      }
      return out;
    };
    // The preview is a sealed frame (no reading in); the source is reachable: scroll it to the heading's line, and the
    // preview follows when Sync scroll is on.
    const lines = (editor.current?.getText() ?? "").split("\n");
    const at = lines.findIndex((l) => /^#{1,4}\s/.test(l) && norm(l.replace(/^#+\s*/, "")).startsWith(want));
    if (at < 0) return;
    const heading = norm(lines[at]!);
    // The editor draws only the lines near the view, so step towards the heading: read which source line is drawn
    // at the top, move by the difference, and repeat until the heading's own line is drawn.
    const firstIndexOf = (text: string, near: number) => {
      let best = -1;
      for (let k = 0; k < lines.length; k++) if (lines[k] === text && (best < 0 || Math.abs(k - near) < Math.abs(best - near))) best = k;
      return best;
    };
    let steps = 0;
    const look = () => {
      if (!host.current) return;
      const scroller = roots(host.current).map((r) => r.querySelector(".cm-scroller")).find(Boolean) as HTMLElement | undefined;
      if (!scroller || !scroller.querySelector(".cm-line")) { if (++tries < 25) setTimeout(look, 400); return; }
      const drawn = [...scroller.querySelectorAll<HTMLElement>(".cm-line")];
      const target = drawn.find((x) => norm(x.textContent) === heading);
      if (target) {
        scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
        return;
      }
      if (++steps > 12) return;
      const top = scroller.getBoundingClientRect().top;
      const shown = drawn.filter((x) => x.getBoundingClientRect().bottom > top && (x.textContent ?? "").trim());
      const ref = shown[0] ?? drawn.find((x) => (x.textContent ?? "").trim());
      const guess = Math.round((scroller.scrollTop / Math.max(1, scroller.scrollHeight)) * lines.length);
      const refAt = ref ? firstIndexOf(ref.textContent ?? "", guess) : -1;
      const lineH = drawn.length ? drawn.reduce((n, x) => n + x.offsetHeight, 0) / drawn.length : 20;
      scroller.scrollTop += refAt >= 0 ? (at - refAt) * lineH : (at / Math.max(1, lines.length)) * scroller.scrollHeight - scroller.scrollTop;
      setTimeout(look, 120);
    };
    look();
  };
  // Go to… a section ("#goto=<heading>": arriving from another page, or set by Go to… on this page): once the page is
  // ready, the editor shows that heading (D-134): the source scrolls to it, the caret goes there, the preview follows,
  // and the cursor is in the text. Editors before FC-19 2.7.0 have no reveal: the source is scrolled by hand instead.
  useEffect(() => {
    if (!ready) return;
    const goTo = (section: string) => {
      const e = editor.current;
      if (!e) return;
      if (typeof e.reveal === "function") {
        // Once the editing engine is final (a place shown in the stand-in text box would be lost when it is swapped).
        void Promise.resolve(e.ready).catch(() => undefined).then(() => {
          if (editor.current !== e) return;
          // The range of the heading Go to… listed (its words as Alembic reads them); else the editor's own match.
          const r = sectionRange(e.getText(), section);
          let shown: { from: number; to: number } | null = null;
          try { shown = e.reveal!(r ?? { heading: section }); } catch { /* not a place this editor knows */ }
          if (shown) e.focus();
        });
        return;
      }
      scrollToHeading(section.toLowerCase());
    };
    const fromHash = () => {
      const m = /^#goto=(.+)$/.exec(window.location.hash);
      if (!m) return;
      let want = "";
      try { want = decodeURIComponent(m[1]!); } catch { return; }
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
      goTo(want);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, [ready]);
  // The selected passage, for the assistant's "This selection" scope (this browser tab only; cleared when nothing is
  // selected).
  useEffect(() => {
    if (!ready || !editor.current) return;
    const key = `alembic.selection.${p.packageId}`;
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = editor.current.on("selection", (sel: { from: number; to: number }) => {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        const text = sel.to > sel.from ? (editor.current?.getText() ?? "").slice(sel.from, sel.to) : "";
        try { if (text.trim()) sessionStorage.setItem(key, JSON.stringify({ path: p.docPath, text: text.slice(0, 3000) })); else sessionStorage.removeItem(key); } catch { /* storage off */ }
      }, 200);
    });
    return () => { if (t) clearTimeout(t); off(); };
  }, [ready, p.packageId, p.docPath]);
  // Go to… lists this page's headings as they are on screen, typed a moment ago or not yet saved (2026-11-12).
  useEffect(() => {
    if (!ready || !editor.current) return;
    const e = editor.current;
    const scope = { packageId: p.packageId, person: p.userId ?? "" };
    noteLivePage(scope, p.docPath, e.getText());
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = e.on("change", () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => { if (editor.current === e) noteLivePage(scope, p.docPath, e.getText()); }, 400);
    });
    return () => { if (t) clearTimeout(t); try { off(); } catch { /* the editor is gone */ } noteLivePage(scope, p.docPath, null); };
  }, [ready, p.packageId, p.docPath, p.userId]);
  // The last view (Editor, Split, Preview) is remembered for each kind of document, on this device and per screen
  // size (workspace UI v3 §7): opening the next slides deck opens it as the last one was left.
  useEffect(() => {
    if (!ready || !editor.current) return;
    const key = `alembic.view.${p.kind}.${window.innerWidth < 768 ? "narrow" : "wide"}`;
    const saved = localStorage.getItem(key);
    if (saved === "split" || saved === "editor" || saved === "preview") { try { editor.current.setMode(saved); } catch { /* the editor refuses: keep its own */ } }
    let last = editor.current.getMode();
    const keep = () => { const m = editor.current?.getMode(); if (m && m !== last) { last = m; localStorage.setItem(key, m); } };
    const t = setInterval(keep, 2000);
    // Right after a click or a key in the editor's toolbar (the view buttons, ⌘\), not only every 2 s.
    const soon = () => setTimeout(keep, 150);
    const h = host.current;
    h?.addEventListener("pointerup", soon);
    h?.addEventListener("keyup", soon);
    window.addEventListener("pagehide", keep);
    return () => { clearInterval(t); h?.removeEventListener("pointerup", soon); h?.removeEventListener("keyup", soon); window.removeEventListener("pagehide", keep); keep(); };
  }, [ready, p.kind]);
  // ⌘P in a paged document's editor or preview prints its pages (the kit's print event), not the workspace.
  useEffect(() => {
    if (!ready || !editor.current || p.kind !== "paged") return;
    const on = editor.current.on as unknown as (event: "print", fn: () => void) => () => void;
    return on.call(editor.current, "print", () => { void printPage(); });
  }, [ready, p.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  // Go to… closing hands the cursor back to the text it came from (the editor's own focus: its shadow root keeps it).
  useEffect(() => {
    const back = () => editor.current?.focus();
    window.addEventListener("studio:editor-focus", back);
    return () => window.removeEventListener("studio:editor-focus", back);
  }, []);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const on = () => {
      setOffline(!navigator.onLine);
      editor.current?.refreshSaveStatus(); // offline / back online: the editor's save words follow at once
      // Back online: send what waits at once, not at the next retry (round 2: the warning stayed up ~20 s).
      if (navigator.onLine && statusRef.current !== "synced") void scheduler.current?.syncNow();
    };
    on();
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", on); };
  }, []);

  const handle = useRef<EmbeddedEditorHandle | null>(null);
  useImperativeHandle(ref, () => (handle.current = {
    applyRemote(text: string, version: string) {
      const e = editor.current;
      if (!e) { if (version !== vs.current.base) early.current = { text, version }; return; } // applied once the editor is open
      const local = e.getText();
      // Our own save coming back (RC.17) moves the base only; anyone else's version, also a text we had saved before that
      // is brought back by an Undo or a restore, is merged into the screen (§22.7).
      const r = takeRemote(vs.current, { text, version }, local, resuming.current && !!scheduler.current?.hasUnsynced);
      if (r.kind === "echo") { scheduler.current?.rebase(version); return; }
      if (r.kind === "same") return;
      if (r.kind === "waiting") {
        setConflict("This document changed elsewhere while your earlier text was waiting to be sent. Your text is kept; when it reaches the course, the two are combined, or both are kept and Needs you asks which to keep.", true);
        return;
      }
      if (r.kind === "conflict") {
        // Same place changed on both sides: leave the screen alone; the next sync keeps both versions.
        setConflict("Someone else also changed the part you are editing. Your text stays here; when it is saved, the two are combined, or both are kept and Needs you asks which to keep.", true);
        return;
      }
      const m = r;
      const edit = diffEdit(local, m.text);
      // The screen already holds it (merged): what waits to be sent is edited from this version now, never the one before.
      if (!edit) { scheduler.current?.rebase(version, local); return; }
      quiet.current = !scheduler.current?.hasUnsynced || local === catchingUpFrom.current;
      if (e.applyEdits([edit], { label: "update from a co-author" })) {
        e.flash([{ from: edit.from, to: edit.from + edit.insert.length }]);
      } else {
        e.setText(m.text);
      }
      quiet.current = false;
    },
    ownEcho: (version: string) => ownEchoText(vs.current, version),
    syncNow: () => scheduler.current?.syncNow() ?? Promise.resolve(),
    hold(on: boolean) {
      keptHold.current = on;
      const e = editor.current;
      if (!e) return; // applied once the editor is open
      try { e.setReadOnly(on || stranger.current); } catch { /* the editor refuses: the notice still says so */ }
    },
    getText: () => editor.current?.getText() ?? null,
    async saveNow() {
      const e = editor.current;
      if (!e) return;
      await e.save().catch(() => undefined); // its words (kept here, offline, refused) say how it went
    },
    typeText(text: string) {
      const e = editor.current;
      if (!e || stranger.current || keptHold.current) return false;
      try { if (e.isReadOnly()) return false; } catch { /* an older editor: it refuses the edit itself */ }
      const edit = diffEdit(e.getText(), text);
      if (!edit) return true;
      // Not quiet: the change handler keeps and syncs it as the person's typing. Said as kept at once (BV12).
      if (!typedHold.current) { typedHold.current = true; keepingOn(); setTimeout(releaseTyped, 1000); }
      if (!e.applyEdits([edit], { label: "form" })) e.setText(text);
      return e.getText() === text;
    },
  }), []);

  useEffect(() => {
    let disposed = false;
    const c = props.current;
    const store = c.store ?? new IndexedDbDraftStore();
    const key = draftKey(c.packageId, c.docPath);
    const assets = new Map(c.assetUrls ?? []); // grows as figures are added in this session
    // Each text kept is numbered; Save now is done once a text at least as new as its own is in the course.
    const editOf = new WeakMap<object, number>();
    // How many versions of others the editor had brought in when each text was sent (noteSent).
    const takenAtSend = new WeakMap<object, number>();
    let edits = 0;
    let landedEdit = 0;
    let lastKeptHere: string | null = null; // the text this tab last kept on the device

    const s = new SyncScheduler({
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      newSyncId: () => crypto.randomUUID(),
      send: async (d, syncId) => {
        // Remember which sync carries this text, so a lost reply can be asked about on the next visit. Started
        // alongside the request, never before it: a page that is closing must not wait on storage (RC.13).
        const noted = store.update(key, (cur) => (cur && cur.text === d.text && cur.sentId !== syncId ? { ...cur, sentId: syncId } : undefined)).catch(() => {});
        if (!(await stillMine())) return { ok: false, retryable: false, reason: STRANGER };
        // Typed now only once the person has typed in this session, and never on the offline page (audit round 2 M3).
        // Never claim a version whose text the screen wasn't in step with (2026-12-10 re-check, F2b): the course would
        // take this text as an edit of that one and put it over it whole (`honestBase`).
        const baseVersion = honestBase(vs.current, d.baseVersion);
        if (baseVersion !== d.baseVersion) console.warn("[alembic] a save named a version its text wasn't edited from; sent from the screen's own", { claimed: d.baseVersion, base: baseVersion });
        const sentFrom = baseVersion;
        const sentFromText = baseVersion === vs.current.base ? vs.current.baseText : null;
        // Its version, so its own live update needs no read from the course (`ownEcho`, save speed 2026-12-08); noted
        // with the same count of others' versions as `takenAtSend` (nothing awaited between the two).
        const sentVersion = await sha256Hex(d.text);
        takenAtSend.set(d, vs.current.taken);
        noteSending(vs.current, d.text, sentVersion);
        let adopted: OwnLanded | undefined;
        let both = false; // the course kept two versions, this one on top (Needs you got an item)
        // Accepted is not yet saved: the worker puts it into the course a few seconds later. "Saved to the course"
        // (and letting the device copy go) waits until it is there, so a reload never shows the text before it
        // (studio round 4). A slow worker never holds the person: after a while it counts as sent, as before.
        const r = await sendAndConfirm(d, syncId, {
          send: async () => {
            const sent = props.current.sync({ packageId: c.packageId, path: c.docPath, text: d.text, baseVersion, syncId, ownerId: c.userId ?? "", fromOpenEditor: live.current && !c.fromDevice });
            await noted;
            return sent;
          },
          ...(props.current.syncStatus ? { syncStatus: props.current.syncStatus } : {}),
          ...(props.current.ownLanded ? { ownLanded: props.current.ownLanded } : {}),
          ...(props.current.waitLanded ? { waitLanded: props.current.waitLanded } : {}),
          sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
          // The course holds this very text: typing since is based on it from now on, also a Save now right after
          // (2026-11-12: it went from the version before, and the course kept both). Only while nothing newer came in
          // meanwhile (a co-author's version brought into the editor is then the base, and its live update follows).
          // Written, but not as sent (combined with a co-author's change made meanwhile): the newest version comes in now,
          // merged from the text sent, before anything more is sent from the version before (a later change of the same
          // field would otherwise meet this one's own result as someone else's). At most a few seconds; else the live
          // update brings it.
          onWritten: async ({ kept }) => {
            if (adopted || disposed) return;
            noteUnadopted(vs.current, d.text, sentFromText, kept);
            // Kept beside the version on top (BV12 D2): the page follows the course's text; this one is in Needs you.
            if (kept) { both = true; setConflict(OTHER_KEPT_ON_TOP); }
            const catchUp = props.current.catchUp;
            if (!catchUp) return;
            catchingUpFrom.current = d.text;
            try { await Promise.race([catchUp().catch(() => undefined), new Promise((done) => setTimeout(done, 8000))]); }
            finally { catchingUpFrom.current = null; }
          },
          onOwnVersion: (landed, text) => {
            if (landed.both) { both = true; if (!disposed) setConflict(BOTH_KEPT_ON_TOP); }
            if (!adoptOwn(vs.current, landed, text, sentFrom, takenAtSend.get(d))) return;
            adopted = landed;
            s.rebase(landed.version);
            props.current.onOwnVersion?.(landed);
            // Text this tab kept on this device since (not yet sent) is based on it too, also after a reload; another
            // tab's text in the page's one record keeps its own base (audit 1 MEDIUM-1).
            void store.update(key, (cur) => rebasedKept(cur, { sentText: text, sentFrom, lastKeptHere, userId: c.userId, version: landed.version })).catch(() => {});
          },
        });
        if (r.ok) props.current.onLanded?.(d.text, adopted);
        // Landed without two versions kept: a line that waited on this save no longer holds (F3).
        if (r.ok && !both && conflictUntilSaved.current && !disposed) setConflict(null);
        return r;
      },
      onStatus: (x) => {
        statusRef.current = x.kind;
        syncRef.current = x;
        if (x.kind === "retrying") failingRef.current = true;
        else if (x.kind === "synced") failingRef.current = false;
        if (!disposed) setFailing(failingRef.current);
        if (!disposed) setStatus(x);
        editor.current?.refreshSaveStatus(); // the editor's save words follow Alembic's saving (D-131)
      },
      onSynced: (d) => {
        landedEdit = Math.max(landedEdit, editOf.get(d) ?? 0);
        noteSavedPage({ packageId: c.packageId, person: c.userId ?? "" }, c.docPath, d.text); // Go to… has its headings until the course's index does
        noteSent(vs.current, d.text, takenAtSend.get(d)); // our echo, unless someone else's version came in meanwhile (§22.7)
        resuming.current = false;
        // The editor's own bar says Saved only once the course has this text (RC.13).
        if (editor.current?.getText() === d.text) editor.current.markSaved();
        // Private text leaves the device once it is in the course (design §7.1).
        void store.update(key, (cur) => (cur && cur.text === d.text ? (c.isPrivate ? null : { ...cur, savedAt: Date.now(), synced: true }) : undefined));
      },
    });
    scheduler.current = s;

    // Is the browser still signed in as this tab's person? Asked before keeping or sending (at most every 2 s) and when
    // the tab comes back into view. Once not, the editor stays read-only and keeps nothing more (audit round 3).
    // Never waits long (blind check F1: offline, a sign-in check must not hold the page): an answer that doesn't come
    // within 1.5 s counts as "can't tell", which changes nothing; only a clear other person (or nobody, online) stops it.
    let checkedAt = 0;
    let checking: Promise<void> | null = null;
    const askNow = async () => {
      const ask = props.current.sessionUser;
      if (!ask || !c.userId || stranger.current) return;
      const who = await Promise.race([ask().catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500))]);
      checkedAt = Date.now();
      if (who !== undefined && !mayKeepAs(who, c.userId, c.fromDevice === true)) {
        stranger.current = true;
        try { editor.current?.setReadOnly(true); } catch { /* the editor refuses: nothing is kept anyway */ }
        if (!disposed) setStrangerShown(who === null ? "signed-out" : "stranger");
      }
    };
    const stillMine = async (): Promise<boolean> => {
      if (stranger.current) return false;
      if (Date.now() - checkedAt >= 2000 && !checking) checking = askNow().finally(() => { checking = null; });
      if (checking) await checking;
      return !stranger.current;
    };
    const onShown = () => { if (document.visibilityState === "visible") { checkedAt = 0; void stillMine(); } };
    document.addEventListener("visibilitychange", onShown);
    window.addEventListener("focus", onShown);
    // Signed out in another window of this browser (Door F audit 1 F1): ask again at once, not at the next keystroke.
    const onStorage = (e: StorageEvent) => { if (e.key === SIGNED_OUT_FLAG || e.key === null) { checkedAt = 0; void askNow(); } };
    window.addEventListener("storage", onStorage);

    // Sign-out asks every open editor to send what it holds first (audit round 2 LOW).
    const sendNow = (e: Event) => { (e as CustomEvent<{ wait(p: Promise<unknown>): void }>).detail?.wait(s.syncNow()); };
    window.addEventListener(SEND_NOW_EVENT, sendNow);

    const keep = async (text: string) => {
      // Kept as this tab's person only while they are the one signed in (audit round 3).
      if (!(await stillMine())) return;
      const draft = { text, baseVersion: vs.current.base };
      editOf.set(draft, ++edits);
      lastKeptHere = text;
      s.edit(draft);
      await store.put({ key, text, baseVersion: vs.current.base, savedAt: Date.now(), private: c.isPrivate, synced: false, ...(c.userId ? { userId: c.userId } : {}) });
      // Offline, kept on this device IS what saving means for now (blind check F3): the editor counts it as saved; its
      // save words (saveStatus) say "Offline: kept on this device" until the course has it.
      if (!navigator.onLine && editor.current?.getText() === text) editor.current.markSaved();
    };

    // While open, this page is this editor's to send: changes kept on this device are not sent from elsewhere meanwhile
    // (another tab's sending of kept changes skips it; audit round 1 M1). Taken before the kept text is read (round 2:
    // a sending of kept changes already under way finishes first), waiting a moment at most. Released on close.
    let release: () => void = () => {};
    const held = new Promise<void>((done) => { release = done; });
    let granted: () => void = () => {};
    const lockTaken = new Promise<void>((done) => { granted = done; });
    try {
      const req = navigator.locks?.request(draftLockName(key), () => { granted(); return held; });
      if (req) void req.catch(() => granted()); else granted();
    } catch { granted(); }

    void (async () => {
      try {
        const kit = await loadKit(c.kind);
        await Promise.race([lockTaken, new Promise((r) => setTimeout(r, 1500))]);
        if (disposed || !host.current) return;
        // Text from an earlier visit that never reached the course wins, and is sent again (RC.17).
        // Another person's text on this device is put aside for them first (audit round 1 H1).
        // Someone else signed in since this page was made: show the course's text, keep nothing (audit round 3).
        const mine = await stillMine();
        const person = c.userId && mine ? devicePerson(c.userId) : null;
        const kept = !mine ? null : c.userId ? await claimDraft(store, c.packageId, c.docPath, c.userId, person === c.userId, person, devicePersonSince()) : await store.get(key);
        let has = false;
        let landing = false; // the course accepted the kept text and is still writing it
        const ask = arrivalToCheck(kept, c.text);
        if (ask && c.syncStatus) {
          // Sent while the tab was closing, its reply never came back: ask whether THAT sync arrived (audit r4 H-1, r5 MEDIUM-1).
          const st = await c.syncStatus(ask).catch(() => "none" as const);
          has = st !== "none";
          landing = st === "pending";
          if (has) await store.update(key, (cur) => (cur && cur.text === kept!.text ? { ...cur, synced: true } : undefined));
        }
        const asked = landingToCheck(kept, c.text);
        if (asked && c.syncStatus) landing = (await c.syncStatus(asked).catch(() => "none" as const)) === "pending";
        const resume = resumeFrom(kept, { text: c.text, version: c.baseVersion }, has, c.userId, c.fromDevice === true);
        // Accepted but not yet written: show it, edit from its own base, and take its echo as ours (re-verifier r4 A3/j).
        if (landing && kept) {
          vs.current.base = kept.baseVersion;
          vs.current.baseText = kept.text;
          vs.current.lastSent = kept.text;
          noteApplied(vs.current, kept.baseVersion);
        }
        const startText = landing && kept ? kept.text : resume.text;
        // This device sent this very text later than the course's record says (it may not have landed when this page
        // was made): "Saved to the course at" shows the newer time (blind check F3).
        if (kept && kept.synced === true && kept.text === startText && kept.savedAt > (c.savedAt ?? 0) && statusRef.current === "synced") {
          if (!disposed) setStatus({ kind: "synced", at: kept.savedAt });
        }
        const e = kit.mountEditor(host.current, {
          text: startText,
          mode: "split",
          chrome: "full",
          ...(c.nonce ? { nonce: c.nonce } : {}),
          fileName: c.docPath.split("/").pop() ?? "document.md",
          ...(c.plain ? { defaultTheme: PLAIN_THEME, themePicker: false } : c.front ? { ...(c.front.theme ? { defaultTheme: c.front.theme } : {}), themePicker: false } : {}),
          hooks: makeHooks({
            packageId: c.packageId,
            docPath: c.docPath,
            // The editor's Save sends to the course now; it reports Saved only if the course has the text (RC.22).
            saveToDevice: async (text) => {
              await keep(text);
              const mine = edits; // this text's place among the edits: saved once a text at least this new is in the course
              const inCourse = () => landedEdit >= mine;
              if (navigator.onLine) await s.syncNow();
              // Offline (or the connection dropped while sending), Save now finishes when the course has the text, not
              // before: the editor's toast ("Saved to the course", EDITOR_WORDS) would otherwise come for a change only
              // on this device (family D-144). Meanwhile its words say "Offline: kept on this device" (no "Could not save", F3); back online
              // the text goes at once.
              // Online but the sending keeps failing: not for ever (audit 1 LOW-5); after a minute say so (kept here).
              // (The minute counts from being online: offline it waits for the connection, as above.)
              let until: number | null = null;
              while (!inCourse() && !disposed && s.current.kind !== "refused" && s.current.kind !== "synced") {
                if (!navigator.onLine) until = null;
                else if (until === null) until = Date.now() + 60_000;
                else if (Date.now() > until) break;
                if (navigator.onLine && s.current.kind === "saved") await s.syncNow();
                else await new Promise((done) => setTimeout(done, 500));
              }
              if (inCourse() || disposed || s.current.kind === "synced") return;
              const st = s.current;
              throw new Error(st.kind === "refused" ? `Not saved to the course: ${st.reason}` : STILL_SENDING);
            },
            readCourseText: (path) => props.current.readCourseText(path),
            assetUrls: assets,
            // Add a figure (contract v3 §11.2): stored on GitHub through the upload route, shown here at once.
            uploadAsset: async (file: File) => {
              if (!navigator.onLine) throw new Error("Adding a picture needs a connection: you're offline. Your text is kept on this device.");
              if (file.size > MAX_UPLOAD_BYTES) throw new Error("The file is larger than 4 MB. Make it smaller and try again.");
              const folder = activeProfile.figureFolder(c.docPath);
              const clean = file.name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^[-.]+|-+$/g, "") || "figure";
              // A short random suffix: two people adding "diagram.png" to one chapter never collide (round 1 audit M3).
              const tag = Math.random().toString(36).slice(2, 7);
              const name = clean.replace(/(\.[a-z0-9]+)?$/, `-${tag}$1`);
              const path = `${folder}/${name}`;
              const res = await fetch(`/workspace/${encodeURIComponent(c.packageId)}/upload`, {
                method: "POST",
                headers: { "x-alembic-path": encodeURIComponent(path), "x-alembic-doc": encodeURIComponent(c.docPath), "content-type": file.type || "application/octet-stream" },
                body: file,
              });
              const r = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
              if (!res.ok || !r?.ok) throw new Error(r?.message ?? "Couldn't add the file. Try again in a few minutes.");
              assets.set(path, URL.createObjectURL(file));
              return relativePath(c.docPath, path);
            },
            mintUid: () => props.current.mintUid(),
            // The editor's own save words (FC-19 2.7.0, D-131), from this page's saving: kept on this device, saving,
            // in the course, offline, refused. Its Save button then reads "Save now". The bar above stays quiet while
            // all is well (S9).
            saveStatus: ({ dirty, saving }) => saveWords({ sync: keptNow(syncRef.current, keepingRef.current > 0), offline: !navigator.onLine, dirty, saving, failing: failingRef.current }),
          }) as never,
        });
        editor.current = e;
        e.setWords(EDITOR_WORDS); // the toast after Save now in Alembic's words (D-144), not the editor's "Saved."
        if (stranger.current || keptHold.current) { try { e.setReadOnly(true); } catch { /* nothing is kept anyway */ } }
        setReady(true);
        props.current.onText?.(e.getText());
        e.on("change", ({ text }) => {
          props.current.onText?.(text);
          if (quiet.current) { e.markSaved(); return; } // a remote update with nothing of ours on top: already synced
          live.current = true; // typed in this session
          // Kept on the device at once; the editor's bar says Saved only when the course has it (onSynced). The words
          // follow at once, before the keeping's sign-in check answers.
          keepingOn();
          releaseTyped();
          void keep(text).finally(() => { if (!disposed) keepingOff(); });
        });
        if (resume.pending) {
          // The resumed text is edited from ITS base, not the course's current version (audit r3 HIGH-1): the
          // editor's base follows it, and it goes to the course at once, where the version rule merges it with
          // what changed meanwhile; the merged echo then diffs cleanly against this text.
          vs.current.base = resume.pending.baseVersion;
          vs.current.baseText = resume.text;
          noteApplied(vs.current, resume.pending.baseVersion);
          resuming.current = true;
          s.edit(resume.pending);
          void s.syncNow();
        }
        const missed = early.current;
        early.current = null;
        if (missed) handle.current?.applyRemote(missed.text, missed.version);
      } catch (err) {
        // Offline, a page whose editor files aren't kept yet says so plainly, not with a technical error (F1).
        if (!disposed) setFailed(!navigator.onLine || c.fromDevice ? NOT_READY : (err as Error).message || "The editor could not load.");
      }
    })();
    // Offline, an editor that hasn't opened within 20 s won't: say so instead of "Opening…" for ever (F1).
    const notReady = setTimeout(() => { if (!disposed && !editor.current && !navigator.onLine) setFailed(NOT_READY); }, 20_000);

    // Leaving the page counts as leaving the document; closing it with text not yet in the course asks first.
    const onHide = () => { if (document.visibilityState === "hidden") void s.syncNow(); };
    const onLeave = (ev: BeforeUnloadEvent) => {
      // A reload into a new version (app-updates.tsx) asked first and the text is kept here: no "Leave site?" then.
      if (statusRef.current !== "synced") { void s.syncNow(); if (!reloadingSafely()) ev.preventDefault(); }
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener(SEND_NOW_EVENT, sendNow);
      document.removeEventListener("visibilitychange", onShown);
      clearTimeout(notReady);
      window.removeEventListener("focus", onShown);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("beforeunload", onLeave);
      void s.syncNow().finally(() => { s.dispose(); release(); });
      editor.current?.destroy();
      editor.current = null;
    };
  }, []);

  /** Present (slides): the deck as its own page in a new tab, where it plays as a slideshow (RC.22). */
  /** Print a paged document (workspace UI v3 §7): the kit lays it out as pages and prints them, figures included. */
  const printPage = async () => {
    const e = editor.current;
    if (!e || p.kind !== "paged") return;
    const kit = (await import("orz-paged-browser")) as unknown as {
      renderPreview(text: string, o: { document: true; pages: true; nonce?: string }): Promise<string>;
      printDocument(html: string, o?: { nonce?: string; title?: string }): Promise<boolean>;
    };
    const text = await linkFigures(e.getText(), (t) => resolveCoursePath(p.docPath, t), (path) => p.assetUrls?.get(path), window.location.origin);
    const html = await kit.renderPreview(text, { document: true, pages: true, ...(p.nonce ? { nonce: p.nonce } : {}) });
    const ok = await kit.printDocument(html, { ...(p.nonce ? { nonce: p.nonce } : {}), title: "Print" });
    if (!ok) setConflict("This page couldn't be prepared for printing. Use Download, open the file, and print it from there.");
  };

  const present = async () => {
    const e = editor.current;
    if (!e) return;
    const kit = await loadKit(p.kind);
    // Small enough to post (audit r4 M-2): the engine from the CDN, figures by their signed addresses.
    const html = await kit.assemble(await linkFigures(e.getText(), (t) => resolveCoursePath(p.docPath, t), (path) => p.assetUrls?.get(path), window.location.origin), { delivery: "cdn" });
    // The deck goes to the Present route, which serves it sandboxed (RC.25): it plays, but course content
    // never runs as Alembic. A form post opens it in a new tab with no link back to this page.
    // Hosting refuses request bodies past about 4.5 MB with a bare error page (audit r5 LOW-1): say so here instead.
    if (new Blob([html]).size > PRESENT_MAX_BYTES) {
      setConflict("This deck is too large to present from here (usually pictures pasted into it). Use Download, then open the file to present it.");
      return;
    }
    const form = Object.assign(document.createElement("form"), { method: "POST", enctype: "multipart/form-data", action: `/workspace/${encodeURIComponent(p.packageId)}/present`, target: "_blank", rel: "noopener" });
    const field = Object.assign(document.createElement("textarea"), { name: "html", value: html });
    form.append(field);
    form.style.display = "none";
    document.body.append(form);
    form.submit();
    form.remove();
  };

  /** Download (K4 step 4): the current text as a self-contained file that opens and edits itself in a browser. */
  const download = async () => {
    const e = editor.current;
    if (!e) return;
    const kit = await loadKit(p.kind);
    // The figures go inside the file (RC.23): a downloaded document has no course folder next to it.
    const text = await embedFigures(e.getText(), (t) => resolveCoursePath(p.docPath, t), (path) => p.assetUrls?.get(path));
    const html = await assembleDownload(kit, text, { packageId: p.packageId, path: p.docPath, baseVersion: vs.current.base ?? "" });
    const name = (p.docPath.split("/").pop() ?? "document.md").replace(/\.md$/i, "") + ".html";
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name.endsWith(".slides.html") || name.endsWith(".paged.html") ? name : name.replace(/\.html$/, ".md.html") });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const label = statusLabel(status, (ms) => {
    const d = new Date(ms);
    const today = d.toDateString() === new Date().toDateString();
    return today ? clockText(d) : timeText(d); // the app's one date style (lib/course-time)
  });
  // Saving is quiet while all is well: a change waits a little on this device and then goes to the course, and the
  // Page menu says when. The bar speaks up only when it matters: saving now, offline (at once, not at the next try),
  // or refused.
  const pendingHere = status.kind !== "synced";
  // Door F stage 1: once a change is kept on this device, ask the browser to keep it; if it won't, say so while
  // the change is still only here.
  const [keep, setKeep] = useState<PersistAnswer | null>(null);
  useEffect(() => { if (pendingHere && keep === null) void ensurePersistentStorage().then(setKeep); }, [pendingHere, keep]);
  // The bar above the page takes no room for saving while all is well, nor while offline (S9; 2026-11-12 hands-on
  // check: "Saving…" there moved the bar's buttons about 50 px each time, and offline a long line came on top of the
  // studio's own "Offline"): the editor's own save words say it all, beside its Save now. The bar speaks only when
  // something needs the person: a refused save, or a change only on this device that the browser may clear.
  // One status only (hands-on check 2026-11-12: offline showed "Offline", "Kept for now" and the editor's own words at
  // once): the editor's words say kept/offline/trying again; a refusal to keep storage is said once, calmly, on the
  // courses page (components/storage-note.tsx), not here.
  void keep;
  const short = failed ? null : !ready ? "Opening…" : status.kind === "refused" ? "Not saved to the course" : null;
  // The full words on hover (and for screen readers): why "for now", when the browser won't keep it for good.
  const tip = label;
  // The editor's own save words, from the same rule (device-status.ts), for the screen reader and the Page menu.
  const wordsNow = saveWords({ sync: keptNow(status, keeping), offline, dirty: false, saving: false, failing });
  const words = wordsNow.text;
  // A view shown instead of the text (a form) says the same words, before the screen is drawn (never a frame of the
  // older words after a change: BV12).
  useLayoutEffect(() => { props.current.onSaveWords?.(wordsNow); }, [wordsNow.text, wordsNow.tone]); // eslint-disable-line react-hooks/exhaustive-deps
  const controls = (
    <>
      {p.bar}
      {short ? <span className={`hidden truncate text-xs sm:inline ${status.kind === "refused" ? "text-danger" : "text-muted"}`} title={tip} data-testid="sync-attention">{short}</span> : null}
      {short ? <span aria-hidden title={tip} className={`size-2 shrink-0 rounded-full sm:hidden ${status.kind === "refused" ? "bg-danger" : "bg-muted"}`} /> : null}
      {/* The same words as the editor shows (hands-on re-check: the screen reader heard other words). */}
      <span className="sr-only" data-testid="sync-status" aria-live="polite">{ready ? words : "Opening…"}</span>
      <details className="relative shrink-0" data-popover data-testid="page-menu">
        <summary className="btn btn-ghost btn-sm cursor-pointer list-none gap-1 [&::-webkit-details-marker]:hidden" title="This page"><FileText aria-hidden className="size-4 sm:hidden" /><span className="sr-only sm:not-sr-only">Page</span><ChevronDown aria-hidden className="hidden size-3.5 sm:block" /></summary>
        <div className="panel absolute right-0 z-50 mt-1 flex w-64 flex-col gap-0.5 p-1.5 text-sm shadow-lg">
          <p className="px-2 py-1.5 text-xs text-muted">{ready ? (status.kind === "synced" ? label : words) : "Opening…"}</p>
          {(offline || p.fromDevice) && (p.historyHref || p.fromDevice) ? <Offline label="History" />
            : p.historyHref ? <Link prefetch={false} href={p.historyHref} className="rounded-md px-2 py-1.5 text-ink hover:bg-elevated" data-testid="history-link">History</Link> : null}
          {p.kind === "slides" ? (offline ? <Offline label="Present" /> : <button type="button" className="rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated" disabled={!ready} data-close data-testid="present" onClick={() => void present()}>Present</button>) : null}
          {p.kind === "paged" ? <button type="button" className="rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated" disabled={!ready} data-close data-testid="print" onClick={() => void printPage()}>Print</button> : null}
          <button type="button" className="rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated disabled:text-muted" disabled={!ready} data-close data-testid="download" onClick={() => void download()}>{ready ? "Download" : "Download (opening the page…)"}</button>
        </div>
      </details>
    </>
  );
  return (
    <div className="flex h-full flex-col">
      {slot ? createPortal(controls, slot) : <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-1.5 text-sm">{controls}</div>}
      {failed ? <p className="p-4 text-danger" role="alert">{failed}</p> : null}
      {strangerShown ? <p className="notice notice-warn rounded-none border-x-0 border-t-0 px-3 py-1" role="alert" data-testid={strangerShown === "signed-out" ? "editor-signed-out" : "signed-in-as-someone-else"}>{strangerShown === "signed-out" ? SIGNED_OUT : STRANGER}</p> : null}
      {conflict ? (
        <p className="notice notice-warn rounded-none border-x-0 border-t-0 px-3 py-1" role="status">
          {conflict} <button type="button" className="underline" onClick={() => setConflict(null)}>OK</button>
        </p>
      ) : null}
      {p.view ?? null}
      <div ref={host} className={`min-h-0 flex-1 ${p.view ? "hidden" : ""}`} data-testid="orz-editor-host" />
    </div>
  );
});
