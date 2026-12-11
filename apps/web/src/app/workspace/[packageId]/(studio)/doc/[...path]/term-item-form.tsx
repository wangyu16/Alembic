"use client";

/**
 * This semester's common items as forms (course-map-v3 §5, owner 2026-12-09): announcements (a dated list), schedule
 * and assignments (tables), office hours (fields) and links (a list), each a friendlier view over its page's plain
 * text in the shape `term-forms.ts` documents. Thin client: every change is read from the editor's current text and
 * typed into the page's own editor (`type`), so it is kept, saved, synced, merged and listed in History exactly as
 * typing is; nothing here writes anywhere else. A field takes its change when the person leaves it (or presses Enter).
 *
 * The form keeps no copy of the page (two-tab check 2026-12-08: a stale copy put a co-author's office hours back): it is
 * drawn from the editor's text on every change (`text`, also a co-author's version brought in); a field being typed in
 * keeps only what was typed and the page's value when typing started (`FieldSession`), and its change is made to the
 * editor's text as it is at that moment, to that one field only, refused if that field changed meanwhile.
 *
 * A change that can't be made at once (a co-author's newer version is still on its way into the editor) waits, shown
 * "Waiting to save…", and is made as soon as that version is in, then saved (`FormQueue`, 2026-12-10 re-check F1); the
 * form never says "Saved to the course" while a change waits or a field holds text not yet taken (F3). A field someone
 * else changed meanwhile keeps the person's text and asks: replace theirs, or discard mine (F4).
 */
import { useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import {
  isTermTableKind, OFFICE_HOURS_FIELDS, readTermForm, TERM_TABLE_COLUMNS, termFormLine, termLinkUrl, todayTermDate,
  type Announcement, type TermFormKind, type TermFormValues, type TermLink, type TermTableKind,
} from "@alembic/package-contract";
import { BusyButton } from "@/components/busy-button";
import { dateText } from "@/lib/course-time";
import type { SaveStatus } from "@/lib/orz-editor/kit";
import * as ops from "@/lib/term-form-ops";
import type { FieldSession, FormEdit } from "@/lib/term-form-ops";
import { IN_COURSE } from "@/lib/orz-editor/device-status";
import { flushQueue, FormQueue, formSaveWords, type FormOp, type OpResult } from "@/lib/term-form-queue";

/** Targets a finger can hit (≥ 44 px) on a phone and any coarse pointer. */
const TAP = "max-sm:min-h-11 pointer-coarse:min-h-11";
const ICON = "max-sm:min-w-11 pointer-coarse:min-w-11";
const BTN = `btn btn-sm ${TAP}`;
const GHOST = `btn btn-ghost btn-sm ${TAP}`;
const INPUT = `input w-full min-w-0 ${TAP}`;

export interface TermItemFormProps {
  kind: TermFormKind;
  /** The page's text as the editor has it now (re-read after every change, also a co-author's). */
  text: string;
  /** The editor is open (changes can be typed in). */
  ready: boolean;
  /** The editor's text at this moment (a change goes from it, never from an older render). */
  current(): string | null;
  /** Type the new text into the page's editor (false: it can't take typing now). */
  type(text: string): boolean;
  /** A newer version of the page is on its way into the editor (a co-author's): changes wait until it is in. */
  incoming?(): boolean;
  /** The same, as state: the form looks again at its waiting changes when it ends. */
  incomingNow?: boolean;
  saveWords: SaveStatus | null;
  saveNow(): Promise<void>;
  onEditAsText(): void;
}

const LEAD: Record<TermFormKind, string> = {
  announcements: "A dated list, newest first. The website shows this page as the list below.",
  schedule: "Week by week. The website shows it as a table.",
  assignments: "Each assignment with its due date and notes. The website shows it as a table.",
  "office-hours": "Where and when students can find you this term.",
  links: "Useful links for the term, in this order.",
};

const WHY: Record<Exclude<FormEdit, { ok: true }>["why"], string> = {
  "not-shape": "This page's text changed into something the form can't show; it opens as text.",
  unchanged: "",
  changed: "Someone else changed this meanwhile: it shows as it is now. Make your change again if you still want it.",
  "would-leave-shape": "That would leave only the text above the list. Clear the text above first, or use Edit as text.",
};
/** A change kept for a moment (F1): it is made by itself, never dropped. */
export const WAITING = "Waiting to save: a newer version of this page (someone else's change) is coming in first. Your change goes in as soon as it is here.";
/** The same field changed by someone else meanwhile (F4): the person's text stays in the field until they choose. */
export const changedMeanwhile = (field: string) => `Someone else changed ${field} meanwhile: your text is still here. Save yours to replace theirs, or Discard yours.`;

export const NOT_SHAPE = "This page's text isn't in the form's layout (it was edited as text), so it opens as text. Nothing in it was changed.";
export const CHANGED_SHAPE = "This page's text changed into something the form can't show (edited as text, or by someone else), so it shows as text. Nothing in it was changed.";

/** How a page opens: as its form while its text is in the shape; else as text, with the line saying why. */
export function formStart(kind: TermFormKind | undefined, text: string): { mode: "form" | "text"; why: string | null } {
  if (!kind) return { mode: "text", why: null };
  return readTermForm(kind, text) ? { mode: "form", why: null } : { mode: "text", why: NOT_SHAPE };
}

/**
 * What became of a change: made; refused (the form shows the page as it is); waiting (made by itself in a moment, what
 * was typed stays); or its field was changed by someone else meanwhile (what was typed stays; the person chooses).
 */
export type RunResult = "done" | "refused" | "waiting" | "conflict";
type Outcome = {
  text: string; undo?: () => void; tone?: "warn";
  /** Says a change is kept here and goes to the course: cleared once the course has it (F3). */
  kept?: true;
  /** The person's choice when their field was changed meanwhile (F4). */
  choose?: { replace: () => Promise<void>; discard: () => void };
} | null;

/** A change's options: its field's name (F4), the same change over a co-author's value, and how a waiting one ended. */
export interface RunOpts {
  key?: string;
  label?: string;
  force?: (text: string) => FormEdit;
  /** A waiting change ended (made, refused, or its field changed meanwhile) or the person discarded it. */
  settled?: (r: RunResult | "discarded") => void;
  /** The done line says the change is kept here and goes to the course in a moment (cleared once it has). */
  kept?: boolean;
}

let opSeq = 0;

export function TermItemForm(p: TermItemFormProps) {
  const read = readTermForm(p.kind, p.text);
  const [outcome, setOutcomeState] = useState<Outcome>(null);
  const root = useRef<HTMLDivElement>(null);
  const props = useRef(p);
  props.current = p;
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  // Changes that wait (F1), made from the editor's text once no newer version is on its way into it.
  const queue = useRef<FormQueue | null>(null);
  queue.current ??= new FormQueue({
    current: () => props.current.current(),
    type: (t) => props.current.type(t),
    canApply: () => props.current.ready && !props.current.incoming?.(),
  });
  const q = queue.current;
  // Fields holding text not taken yet (typed, waiting, or met a co-author's change): never "Saved to the course" then.
  const unsent = useRef(new Set<string>());
  const markUnsent = (id: string, on: boolean) => {
    if (on === unsent.current.has(id)) return;
    if (on) unsent.current.add(id); else unsent.current.delete(id);
    bump();
  };
  // The outcome line said "kept here": it goes once the course has the change (seen saving first, F3).
  const keptSeenSaving = useRef(false);
  const setOutcome = (o: Outcome) => { keptSeenSaving.current = false; setOutcomeState(o); };

  /** How a change ended, said at the bottom of the form, in view. */
  const report = (r: OpResult, op: FormOp, done: string, undo: (() => void) | undefined, o: RunOpts): RunResult => {
    switch (r.kind) {
      case "done":
        setOutcome({ text: done, ...(undo ? { undo } : {}), ...(o.kept ? { kept: true as const } : {}) });
        return "done";
      case "unchanged":
        return "done";
      case "queued":
        setOutcome({ text: WAITING });
        return "waiting";
      case "conflict":
        setOutcome({
          text: changedMeanwhile(o.label ?? "this"), tone: "warn",
          choose: {
            replace: async () => {
              // Mine over theirs, from the page as it is now (or as soon as it can be made).
              const again = q.replace(op, (x) => settle(x, op, done, undo, o));
              o.settled?.(report(again, op, done, undo, o));
              if (again.kind === "done") await props.current.saveNow();
            },
            discard: () => { q.drop(op.key); setOutcome(null); o.settled?.("discarded"); },
          },
        });
        return "conflict";
      case "refused":
        if (WHY[r.why]) setOutcome({ text: WHY[r.why], tone: "warn" });
        return "refused";
    }
  };
  const settle = (r: OpResult, op: FormOp, done: string, undo: (() => void) | undefined, o: RunOpts) => {
    const shown = report(r, op, done, undo, o);
    o.settled?.(shown);
  };

  /** Make a change from the editor's current text, or keep it until it can be made (never dropped). */
  const run = (change: (text: string) => FormEdit, done: string, undo?: () => void, o: RunOpts = {}): RunResult => {
    const op: FormOp = { key: o.key ?? `op:${++opSeq}`, change, ...(o.force ? { force: o.force } : {}) };
    const r = q.run(op, (x) => { settle(x, op, done, undo, o); bump(); });
    bump();
    return report(r, op, done, undo, o);
  };

  // Waiting changes are made as soon as they can be (the newer version is in, the editor takes typing), then saved.
  const drain = (anyway = false) => {
    if (!q.pending) return;
    const made = q.drain(anyway);
    if (made.length) bump();
    if (made.some((x) => x.kind === "done")) void props.current.saveNow();
  };
  useEffect(() => { drain(); });
  // The editor may take no typing for a moment (a kept change on its way): looked at again every second meanwhile.
  useEffect(() => {
    if (!q.pending) return;
    const t = setInterval(() => drain(), 1000);
    return () => clearInterval(t);
  }, [q.pending]); // eslint-disable-line react-hooks/exhaustive-deps
  // "… saved on this device; it goes to the course in a moment": gone once the course has it.
  useEffect(() => {
    if (!outcome?.kept) return;
    if (p.saveWords?.text !== IN_COURSE) keptSeenSaving.current = true;
    else if (keptSeenSaving.current && !q.pending) setOutcomeState(null);
  }, [p.saveWords?.text, outcome]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Save now (also Cmd/Ctrl+S, leaving the page): a field being typed in takes its change first, waiting changes are
   * made (after the newer version is in, at most ~35 s; then anyway, combined by the course), then the editor saves.
   */
  const flush = async (leaving = false) => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && root.current?.contains(el)) el.blur();
    if (q.pending) {
      await flushQueue(q, { sleep: (ms) => new Promise((done) => setTimeout(done, ms)), now: () => Date.now(), waitMs: leaving ? 0 : 35_000 });
      bump();
    }
    await props.current.saveNow();
  };

  // Focus that follows a change (a moved row's same arrow, the next row after a Remove): the first of these selectors
  // that matches an enabled control once the page's new text is drawn.
  const want = useRef<{ sel: string[]; until: number } | null>(null);
  const focus = (sel: string[]) => { want.current = { sel, until: Date.now() + 2000 }; };
  useEffect(() => {
    const w = want.current;
    if (!w || !root.current) return;
    if (Date.now() > w.until) { want.current = null; return; }
    for (const s of w.sel) {
      const el = root.current.querySelector<HTMLElement>(s);
      if (el && !(el as HTMLButtonElement).disabled) { el.focus(); want.current = null; return; }
    }
  });

  const words = !p.ready ? "Opening…" : formSaveWords(p.saveWords, { pending: q.pending, unsent: unsent.current.size > 0 })?.text ?? "";
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const drainRef = useRef(drain);
  drainRef.current = drain;
  useEffect(() => {
    // A field being typed in takes its change before the page is hidden, and it goes to the course at once; leaving the
    // page makes waiting changes too, even from the older text (the course combines them), never dropping them.
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      const el = document.activeElement;
      if (el instanceof HTMLElement && root.current?.contains(el)) el.blur();
      drainRef.current();
      void props.current.saveNow();
    };
    const onLeave = () => { void flushRef.current(true); };
    // Closing with a change still waiting (or a field's text not taken): it is made now, and the browser asks first.
    const onBefore = (ev: BeforeUnloadEvent) => {
      if (!queue.current?.pending && unsent.current.size === 0) return;
      void flushRef.current(true);
      ev.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("beforeunload", onBefore);
    return () => { document.removeEventListener("visibilitychange", onHide); window.removeEventListener("pagehide", onLeave); window.removeEventListener("beforeunload", onBefore); };
  }, []);

  if (!read) return null; // the editor shows the text instead (DocEditor switches)
  const ctx: Ctx = { run, ready: p.ready, focus, markUnsent };
  return (
    <div ref={root} className="@container min-h-0 flex-1 overflow-y-auto" data-testid="term-item-form" data-kind={p.kind}
      onKeyDown={(e) => {
        // Cmd/Ctrl+S saves now, as in the page editor (a field being typed in takes its change first).
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void flush(); // a field's change and the waiting ones first, then the editor's own Save now
        }
      }}>
      {/* Tables get the room their columns need; the other forms read best narrower. */}
      <div className={`mx-auto w-full ${isTermTableKind(p.kind) ? "max-w-6xl" : "max-w-3xl"} space-y-5 p-3 sm:p-6`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1 basis-56 text-sm text-muted">{LEAD[p.kind]}</p>
          <span className="text-xs text-muted" aria-live="polite" data-testid="form-save-words">{words}</span>
          <BusyButton className={BTN} pending="Saving…" disabled={!p.ready} onClick={() => flush()} testId="form-save-now">Save now</BusyButton>
          <button type="button" className={GHOST} onClick={p.onEditAsText} data-testid="edit-as-text">Edit as text</button>
        </div>
        {read.start === "empty" && p.text.trim() !== read.head.trim() ? (
          <p className="text-xs text-muted" data-testid="form-starter-note">This page still holds the empty starter of an earlier version; your first change here replaces it.</p>
        ) : null}
        <Intro kind={p.kind} value={read.value.intro} ctx={ctx} />
        {p.kind === "announcements" ? <Announcements value={read.value as TermFormValues["announcements"]} ctx={ctx} />
          : isTermTableKind(p.kind) ? <Table kind={p.kind} value={read.value as TermFormValues["schedule"]} ctx={ctx} />
          : p.kind === "office-hours" ? <OfficeHours value={read.value as TermFormValues["office-hours"]} ctx={ctx} />
          : <Links value={read.value as TermFormValues["links"]} ctx={ctx} />}
      </div>
      {/* What a change did, at the bottom of the view wherever the person is in the list (a phone included): never
          scrolled away above the row they acted on (2026-12-08: Removed/Undo was off-screen at 390 px). */}
      {outcome ? (
        <div className="pointer-events-none sticky bottom-0 z-10 px-3 pb-3 sm:px-6">
          <p className={`notice pointer-events-auto mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 text-sm shadow-lg ${outcome.tone === "warn" ? "notice-warn" : ""}`} role="status" data-testid="form-outcome">
            <span className="min-w-0 flex-1">{outcome.text}</span>
            {outcome.undo ? <button type="button" className={GHOST} data-testid="form-undo" onClick={() => { const u = outcome.undo!; setOutcome(null); u(); }}>Undo</button> : null}
            {outcome.choose ? (
              <>
                <BusyButton className={`btn btn-primary btn-sm ${TAP}`} pending="Saving…" onClick={() => outcome.choose!.replace()} testId="form-replace">Save mine</BusyButton>
                <button type="button" className={GHOST} data-testid="form-discard" onClick={() => outcome.choose!.discard()}>Discard mine</button>
              </>
            ) : <button type="button" className={GHOST} aria-label="Close this message" onClick={() => setOutcome(null)}>OK</button>}
          </p>
        </div>
      ) : null}
    </div>
  );
}

interface Ctx {
  run: (change: (text: string) => FormEdit, done: string, undo?: () => void, o?: RunOpts) => RunResult;
  ready: boolean;
  /** A field holds text not taken yet (or not): the save words never say "Saved to the course" meanwhile. */
  markUnsent: (id: string, on: boolean) => void;
  /** Focus the first enabled control these selectors find once the change is drawn. */
  focus: (sel: string[]) => void;
}

/** A row's controls by its place (focus after a move or a Remove). */
const rowSel = (i: number) => `[data-row="${i}"]`;
const FIRST = ":is(input,textarea,button,a[href]):not(:disabled)";

/**
 * A field the person types in, drawn from the page: while not typed in it shows the page's value (a co-author's change
 * included); once typed in, what was typed and the value it started from (its change is checked against that).
 */
function useFieldSession(value: string) {
  const [s, setS] = useState<FieldSession | null>(null);
  // The page changed while the field is open and untouched: it follows (set while rendering, from its own state).
  const followed = ops.followPage(s, value);
  if (followed !== s) setS(followed);
  return {
    shown: s ? s.draft : value,
    start: () => setS((x) => x ?? { was: value, draft: value }),
    type: (draft: string) => setS((x) => ({ was: x?.was ?? value, draft })),
    drop: () => setS(null),
    session: s,
  };
}

/**
 * A field's text not yet in the page: typed, waiting to go in (F1), or met a co-author's change (F4). Reported to the
 * form (its save words) while so; `held` keeps the session while the change waits or the person chooses.
 */
function useUnsent(ctx: Ctx, f: ReturnType<typeof useFieldSession>, same: (a: string, b: string) => boolean) {
  const id = useId();
  const [held, setHeld] = useState<"waiting" | "conflict" | null>(null);
  const typed = !!f.session && !same(f.session.draft, f.session.was);
  const on = typed || held !== null;
  useEffect(() => { ctx.markUnsent(id, on); }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => ctx.markUnsent(id, false), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** After a change was asked for: made or refused, the field shows the page again; waiting or met: what was typed stays. */
  const after = (r: RunResult) => {
    if (r === "waiting" || r === "conflict") setHeld(r);
    else { setHeld(null); f.drop(); }
  };
  const settled = (r: RunResult | "discarded") => {
    if (r === "conflict" || r === "waiting") { setHeld(r); return; }
    setHeld(null);
    f.drop();
  };
  return { held, after, settled, key: id };
}

/** A one-line field that takes its change when left (or on Enter); Escape puts the value back. Follows the page while not being typed in. */
function LineField<T = undefined>({ label, value, onCommit, start, disabled, placeholder, showLabel = true, type = "text", testId, ctx }: {
  label: string; value: string;
  /** The change, from the value when typing started (`was`) and what `start` noted then (e.g. the row as it was seen). */
  onCommit: (next: string, was: string, started: T, o: RunOpts) => RunResult;
  start?: () => T;
  disabled: boolean; placeholder?: string; showLabel?: boolean | "narrow"; type?: string; testId?: string;
  ctx: Ctx;
}) {
  const f = useFieldSession(value);
  const same = (a: string, b: string) => termFormLine(a) === termFormLine(b);
  const u = useUnsent(ctx, f, same);
  const dropped = useRef(false); // Escape: the blur that follows takes nothing
  const started = useRef<T>(undefined as T);
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={showLabel === true ? "text-xs font-medium text-muted" : showLabel === "narrow" ? "text-xs font-medium text-muted @3xl:sr-only" : "sr-only"}>{label}</span>
      <input type={type} className={INPUT} value={f.shown} title={f.shown || undefined} disabled={disabled} placeholder={placeholder} data-testid={testId}
        onFocus={() => { if (!f.session && start) started.current = start(); f.start(); }}
        onChange={(e) => f.type(e.currentTarget.value)}
        onBlur={() => {
          // Escape: the value back (a waiting change of this field stays: it was asked for before).
          if (dropped.current) { dropped.current = false; if (u.held === null) f.drop(); return; }
          const s = f.session;
          const change = s && ops.leaveField(s, same);
          if (!change) { if (u.held === null) f.drop(); return; }
          // Made, or refused: the field shows the page's value again; waiting, or met a co-author's change: what was
          // typed stays (it goes in by itself, or the person chooses).
          u.after(onCommit(change.next, change.was, started.current, { key: u.key, label, settled: u.settled, kept: true }));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { dropped.current = true; e.currentTarget.blur(); }
        }} />
      {u.held === "waiting" ? <span className="text-xs text-muted" data-testid="field-waiting">Waiting to save…</span> : null}
    </label>
  );
}

/** The optional text above the list (any Markdown), folded while empty. */
function Intro({ kind, value, ctx }: { kind: TermFormKind; value: string; ctx: Ctx }) {
  const f = useFieldSession(value);
  const u = useUnsent(ctx, f, (a, b) => a === b);
  const label = kind === "office-hours" ? "Text above the fields" : kind === "links" || kind === "announcements" ? "Text above the list" : "Text above the table";
  return (
    <details className="rounded-lg border border-edge px-3 py-2" open={value !== "" || undefined} data-testid="form-intro">
      <summary className={`cursor-pointer text-sm font-medium ${TAP} flex items-center`}>{label} <span className="ml-2 text-xs font-normal text-muted">(optional, Markdown)</span></summary>
      <textarea className="input mt-2 w-full" rows={3} value={f.shown} disabled={!ctx.ready} aria-label={label}
        onFocus={f.start}
        onChange={(e) => f.type(e.currentTarget.value)}
        onBlur={() => {
          const s = f.session;
          const change = s && ops.leaveField(s, (a, b) => a === b);
          if (!change) { if (u.held === null) f.drop(); return; }
          u.after(ctx.run((t) => ops.setIntro(kind, t, change.was, change.next), "Text above saved on this device; it goes to the course in a moment.", undefined,
            { key: u.key, label: "the text above", force: (t) => ops.setIntroOver(kind, t, change.next), settled: u.settled, kept: true }));
        }} />
      {u.held === "waiting" ? <span className="text-xs text-muted" data-testid="field-waiting">Waiting to save…</span> : null}
      <p className="mt-1 text-xs text-muted">Taken when you leave the box.</p>
    </details>
  );
}

// ——— announcements ———

const shortDate = (d: string) => dateText(`${d}T00:00:00Z`, "UTC");

/**
 * The project's safe Markdown for a short preview (@alembic/renderer's reply renderer: the one parser, an allowlist of
 * plain elements, raw HTML shown as text, only http(s)/mailto links), loaded once after the form shows; plain text until then.
 */
function useSafeMarkdown(): ((s: string) => string) | null {
  const [render, setRender] = useState<((s: string) => string) | null>(null);
  useEffect(() => {
    let on = true;
    import("@alembic/renderer/chat").then((m) => { if (on) setRender(() => m.renderChatMarkdown); }).catch(() => { /* plain text stays */ });
    return () => { on = false; };
  }, []);
  return render;
}

function AnnouncementFields({ draft, set, idPrefix }: { draft: Announcement; set: (a: Announcement) => void; idPrefix: string }) {
  return (
    <div className="grid gap-3 @md:grid-cols-[minmax(0,1fr)_11rem]">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-muted">Title</span>
        <input className={INPUT} value={draft.title} maxLength={200} placeholder="e.g. No class on Thursday" onChange={(e) => set({ ...draft, title: e.currentTarget.value })} data-testid={`${idPrefix}-title`} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-muted">Date</span>
        <input type="date" className={INPUT} value={draft.date} onChange={(e) => set({ ...draft, date: e.currentTarget.value })} data-testid={`${idPrefix}-date`} />
      </label>
      <label className="flex min-w-0 flex-col gap-1 @md:col-span-2">
        <span className="text-xs font-medium text-muted">Text <span className="font-normal">(optional, Markdown)</span></span>
        <textarea className="input w-full" rows={3} value={draft.text} onChange={(e) => set({ ...draft, text: e.currentTarget.value })} data-testid={`${idPrefix}-text`} />
      </label>
    </div>
  );
}

function Announcements({ value, ctx }: { value: TermFormValues["announcements"]; ctx: Ctx }) {
  const blank = { title: "", date: "", text: "" };
  const [draft, setDraft] = useState<Announcement>(blank);
  const md = useSafeMarkdown();
  // Today, as this device has it (set after the page is shown, so the server's day never stands in for it).
  useEffect(() => { setDraft((d) => (d.date ? d : { ...d, date: todayTermDate() })); }, []); // eslint-disable-line react-hooks/set-state-in-effect
  const [editing, setEditing] = useState<{ index: number; was: Announcement; draft: Announcement } | null>(null);
  const post = () => {
    const a = { ...draft, date: draft.date || todayTermDate() };
    // Posted: the next one starts empty, dated today again (a date picked for this one isn't carried over).
    // Made, or waiting to go in by itself: the next one starts empty either way (this one is never dropped).
    const r = ctx.run((t) => ops.postAnnouncement(t, a), `Posted “${termFormLine(a.title)}”. It goes to the course in a moment.`, undefined, { kept: true });
    if (r === "done" || r === "waiting") setDraft({ ...blank, date: todayTermDate() });
  };
  return (
    <>
      <section className="panel space-y-3 p-3" aria-labelledby="post-announcement">
        <h2 id="post-announcement" className="text-sm font-semibold">Post an announcement</h2>
        <AnnouncementFields draft={draft} set={setDraft} idPrefix="post" />
        <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(draft.title)} onClick={post} data-testid="post-announcement">Post</button>
      </section>
      <section aria-labelledby="posted">
        <h2 id="posted" className="mb-2 text-sm font-semibold">Posted <span className="font-normal text-muted">({value.items.length})</span></h2>
        {value.items.length === 0 ? <p className="text-sm text-muted">Nothing posted yet.</p> : (
          <ul className="divide-y divide-edge-soft rounded-lg border border-edge" data-testid="announcement-list">
            {value.items.map((a, i) => editing?.index === i ? (
              <li key={`${i}-${a.date}-${a.title}`} className="space-y-3 p-3" data-row={i}>
                <AnnouncementFields draft={editing.draft} set={(d) => setEditing({ ...editing, draft: d })} idPrefix="edit" />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(editing.draft.title)}
                    onClick={() => { ctx.run((t) => ops.editAnnouncement(t, editing.index, editing.was, { ...editing.draft, date: editing.draft.date || editing.was.date }), "Saved on this device; it goes to the course in a moment.", undefined, { kept: true }); setEditing(null); }}>Save</button>
                  <button type="button" className={GHOST} onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </li>
            ) : (
              <li key={`${i}-${a.date}-${a.title}`} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2.5" data-testid="announcement-row" data-row={i}>
                <span className="min-w-0 flex-1 basis-56">
                  <b className="block break-words">{a.title}</b>
                  <span className="block text-xs text-muted">{shortDate(a.date)}</span>
                  {a.text ? (md
                    ? <span className="chat-md mt-0.5 line-clamp-3 block break-words text-sm text-muted" data-testid="announcement-preview" dangerouslySetInnerHTML={{ __html: md(a.text) }} />
                    : <span className="mt-0.5 line-clamp-2 block whitespace-pre-line break-words text-sm text-muted" data-testid="announcement-preview">{a.text}</span>) : null}
                </span>
                <span className="flex shrink-0 gap-1">
                  <button type="button" className={GHOST} disabled={!ctx.ready} onClick={() => setEditing({ index: i, was: a, draft: { ...a } })} aria-label={`Edit ${a.title}`}>Edit</button>
                  <button type="button" className={`${GHOST} hover:text-danger`} disabled={!ctx.ready} aria-label={`Remove ${a.title}`}
                    onClick={() => {
                      if (ctx.run((t) => ops.removeAt("announcements", t, i, a), `Removed “${a.title}”.`, () => ctx.run((t) => ops.restoreAt("announcements", t, i, a), `“${a.title}” is back.`)) === "done") {
                        ctx.focus([`${rowSel(i)} ${FIRST}`, '[data-testid="form-undo"]']);
                      }
                    }}>Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

// ——— tables ———

/** The columns, the same for the names above and every row (the actions' column fixed, so the names sit over their fields). */
const GRID: Record<TermTableKind, string> = {
  schedule: "@3xl:grid-cols-[4.5rem_8rem_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1fr)_9.5rem]",
  assignments: "@3xl:grid-cols-[minmax(0,2fr)_9rem_minmax(0,2fr)_9.5rem]",
};
const ADD_ROW: Record<TermTableKind, string> = { schedule: "Add a week", assignments: "Add an assignment" };
/** A row as the messages and buttons name it ("Week 2", "Problem set 1"). */
const ROW_NAME: Record<TermTableKind, (r: readonly string[], i: number) => string> = {
  schedule: (r, i) => (r[0] ? `Week ${r[0]}` : `Row ${i + 1}`),
  assignments: (r, i) => r[0] || `Assignment ${i + 1}`,
};

function Table({ kind, value, ctx }: { kind: TermTableKind; value: TermFormValues["schedule"]; ctx: Ctx }) {
  const cols = TERM_TABLE_COLUMNS[kind];
  return (
    <section aria-label={kind === "schedule" ? "Schedule" : "Assignments"}>
      {/* The columns' names once, above, where the rows are a table (wide); on a phone each field says its own. Same
          grid, padding and border width as the rows, so each name sits over its field. */}
      <div className={`hidden gap-2 border-x border-transparent px-3 pb-1 text-xs font-medium text-muted @3xl:grid ${GRID[kind]}`} aria-hidden>
        {cols.map((c) => <span key={c}>{c}</span>)}<span />
      </div>
      {value.rows.length === 0 ? <p className="text-sm text-muted">No rows yet.</p> : (
        <ul className="divide-y divide-edge-soft rounded-lg border border-edge" data-testid="table-rows">
          {value.rows.map((r, i) => {
            const name = ROW_NAME[kind](r, i);
            return (
              <li key={i} className={`grid gap-2 p-3 ${GRID[kind]}`} data-testid="table-row" data-row={i}>
                {cols.map((c, k) => (
                  <LineField key={c} label={c} value={r[k] ?? ""} showLabel="narrow" disabled={!ctx.ready} testId={`cell-${i}-${k}`} ctx={ctx}
                    // The row as the person saw it when they started typing in this cell (found where it is now, even if a
                    // co-author added a row above meanwhile): only this cell changes.
                    start={() => [...r]}
                    onCommit={(next, was, row, o) => {
                      const seen = (row ?? r).map((x, j) => (j === k ? was : x));
                      return ctx.run((t) => ops.setCell(kind, t, i, k, seen, next), `${c} saved on this device; it goes to the course in a moment.`, undefined,
                        { ...o, label: `${c} of ${ROW_NAME[kind](seen, i)}`, force: (t) => ops.setCellOver(kind, t, i, k, seen, next) });
                    }} />
                ))}
                <span className="flex items-end gap-1 @3xl:items-center @3xl:justify-end">
                  <button type="button" className={`${GHOST} ${ICON}`} data-move="up" disabled={!ctx.ready || i === 0} aria-label={`Move ${name} up`} title="Up"
                    onClick={() => { if (ctx.run((t) => ops.move(kind, t, i, -1, r), `Moved “${name}” up.`) === "done") ctx.focus([`${rowSel(i - 1)} [data-move="up"]`, `${rowSel(i - 1)} [data-move="down"]`]); }}><ArrowUp aria-hidden className="size-4" /></button>
                  <button type="button" className={`${GHOST} ${ICON}`} data-move="down" disabled={!ctx.ready || i === value.rows.length - 1} aria-label={`Move ${name} down`} title="Down"
                    onClick={() => { if (ctx.run((t) => ops.move(kind, t, i, 1, r), `Moved “${name}” down.`) === "done") ctx.focus([`${rowSel(i + 1)} [data-move="down"]`, `${rowSel(i + 1)} [data-move="up"]`]); }}><ArrowDown aria-hidden className="size-4" /></button>
                  <button type="button" className={`${GHOST} hover:text-danger`} disabled={!ctx.ready} aria-label={`Remove ${name}`}
                    onClick={() => {
                      if (ctx.run((t) => ops.removeRow(kind, t, i, r), `Removed “${name}”.`, () => ctx.run((t) => ops.restoreRow(kind, t, i, [...r]), `“${name}” is back.`)) === "done") {
                        ctx.focus([`${rowSel(i)} ${FIRST}`, '[data-testid="form-undo"]']);
                      }
                    }}>Remove</button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className={`${BTN} mt-3`} disabled={!ctx.ready} onClick={() => ctx.run((t) => ops.addRow(kind, t), `${ADD_ROW[kind].replace(/^Add an? /, "A new ")} row is at the end.`)} data-testid="add-row">{ADD_ROW[kind]}</button>
    </section>
  );
}

// ——— office hours ———

const FIELD_HINT: Record<string, string> = { who: "e.g. Dr. Lee; TA: Sam Park", when: "e.g. Mon and Wed, 2–4 pm", where: "e.g. Room 214, or online", book: "e.g. Drop in, or book at …" };

function OfficeHours({ value, ctx }: { value: TermFormValues["office-hours"]; ctx: Ctx }) {
  return (
    <section className="grid gap-3 @xl:grid-cols-2" aria-label="Office hours">
      {OFFICE_HOURS_FIELDS.map(([key, name]) => (
        <LineField key={key} label={name} value={value[key]} disabled={!ctx.ready} placeholder={FIELD_HINT[key]} testId={`field-${key}`} ctx={ctx}
          onCommit={(next, was, _s, o) => ctx.run((t) => ops.setField(t, key, was, next), `${name} saved on this device; it goes to the course in a moment.`, undefined,
            { ...o, force: (t) => ops.setFieldOver(t, key, next) })} />
      ))}
    </section>
  );
}

// ——— links ———

const BAD_ADDRESS = "That address can't be used here: give a web address (https://…), an email (mailto:…) or a page of the course.";

export function LinkFields({ draft, set, idPrefix, error, onEnter }: { draft: TermLink; set: (l: TermLink) => void; idPrefix: string; error?: string | null; onEnter?: () => void }) {
  const id = useId();
  const errId = `${id}-url-error`;
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } };
  return (
    <div className="grid gap-3 @md:grid-cols-2">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-muted">Title</span>
        <input className={INPUT} value={draft.title} maxLength={200} placeholder="e.g. Course textbook" onChange={(e) => set({ ...draft, title: e.currentTarget.value })} data-testid={`${idPrefix}-link-title`} />
      </label>
      <div className="flex min-w-0 flex-col gap-1">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-medium text-muted">Address</span>
          <input className={INPUT} value={draft.url} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://…" onChange={(e) => set({ ...draft, url: e.currentTarget.value })} onKeyDown={enter}
            aria-invalid={error ? true : undefined} aria-describedby={error ? errId : undefined} data-testid={`${idPrefix}-link-url`} />
        </label>
        {error ? <p id={errId} className="text-sm text-danger" role="alert" data-testid={`${idPrefix}-link-url-error`}>{error}</p> : null}
      </div>
    </div>
  );
}

function Links({ value, ctx }: { value: TermFormValues["links"]; ctx: Ctx }) {
  const [draft, setDraft] = useState<TermLink>({ title: "", url: "" });
  const [editing, setEditing] = useState<{ index: number; was: TermLink; draft: TermLink } | null>(null);
  // An address that can't be used, said on the form it was typed in: the new link's, or the link being edited.
  const [bad, setBad] = useState<{ at: "add" | "edit"; text: string } | null>(null);
  /** The address as the shape holds it, or null (and the line why, at `at`). */
  const address = (raw: string, at: "add" | "edit"): string | null => { const u = termLinkUrl(raw); setBad(u ? null : { at, text: BAD_ADDRESS }); return u || null; };
  const add = () => {
    if (!ctx.ready || !termFormLine(draft.title) || !termFormLine(draft.url)) return;
    const url = address(draft.url, "add");
    if (!url) return;
    const r = ctx.run((t) => ops.addLink(t, { title: draft.title, url }), `Added “${termFormLine(draft.title)}”.`, undefined, { kept: true });
    if (r === "done" || r === "waiting") setDraft({ title: "", url: "" });
  };
  const saveEdit = () => {
    if (!editing || !ctx.ready || !termFormLine(editing.draft.title) || !termFormLine(editing.draft.url)) return;
    const url = editing.draft.url === editing.was.url ? editing.was.url : address(editing.draft.url, "edit");
    if (!url) return;
    ctx.run((t) => ops.editLink(t, editing.index, editing.was, { title: editing.draft.title, url }), "Saved on this device; it goes to the course in a moment.", undefined, { kept: true });
    setEditing(null);
  };
  return (
    <>
      <section aria-labelledby="links-list">
        <h2 id="links-list" className="mb-2 text-sm font-semibold">Links <span className="font-normal text-muted">({value.links.length})</span></h2>
        {value.links.length === 0 ? <p className="text-sm text-muted">No links yet.</p> : (
          <ul className="divide-y divide-edge-soft rounded-lg border border-edge" data-testid="link-list">
            {value.links.map((l, i) => editing?.index === i ? (
              <li key={`${i}-${l.url}`} className="space-y-3 p-3" data-row={i}>
                <LinkFields draft={editing.draft} set={(d) => { setEditing({ ...editing, draft: d }); if (bad?.at === "edit") setBad(null); }} idPrefix="edit" error={bad?.at === "edit" ? bad.text : null} onEnter={saveEdit} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(editing.draft.title) || !termFormLine(editing.draft.url)} onClick={saveEdit}>Save</button>
                  <button type="button" className={GHOST} onClick={() => { setEditing(null); setBad(null); }}>Cancel</button>
                </div>
              </li>
            ) : (
              <li key={`${i}-${l.url}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid="link-row" data-row={i}>
                <span className="min-w-0 flex-1 basis-56">
                  {/* The title is the link (a target of at least 24 px); the address under it is plain text. */}
                  {/^(https?:|mailto:)/i.test(l.url)
                    ? <a className="inline-flex min-h-6 items-center break-words font-semibold underline-offset-2 hover:underline" href={l.url} target="_blank" rel="noopener noreferrer">{l.title}</a>
                    : <b className="block break-words">{l.title}</b>}
                  <span className="block truncate text-xs text-muted" data-testid="link-address">{l.url}</span>
                </span>
                <span className="flex shrink-0 gap-1">
                  <button type="button" className={`${GHOST} ${ICON}`} data-move="up" disabled={!ctx.ready || i === 0} aria-label={`Move ${l.title} up`} title="Up"
                    onClick={() => { if (ctx.run((t) => ops.move("links", t, i, -1, l), `Moved “${l.title}” up.`) === "done") ctx.focus([`${rowSel(i - 1)} [data-move="up"]`, `${rowSel(i - 1)} [data-move="down"]`]); }}><ArrowUp aria-hidden className="size-4" /></button>
                  <button type="button" className={`${GHOST} ${ICON}`} data-move="down" disabled={!ctx.ready || i === value.links.length - 1} aria-label={`Move ${l.title} down`} title="Down"
                    onClick={() => { if (ctx.run((t) => ops.move("links", t, i, 1, l), `Moved “${l.title}” down.`) === "done") ctx.focus([`${rowSel(i + 1)} [data-move="down"]`, `${rowSel(i + 1)} [data-move="up"]`]); }}><ArrowDown aria-hidden className="size-4" /></button>
                  <button type="button" className={GHOST} disabled={!ctx.ready} onClick={() => { setBad(null); setEditing({ index: i, was: l, draft: { ...l } }); }} aria-label={`Edit ${l.title}`}>Edit</button>
                  <button type="button" className={`${GHOST} hover:text-danger`} disabled={!ctx.ready} aria-label={`Remove ${l.title}`}
                    onClick={() => {
                      if (ctx.run((t) => ops.removeAt("links", t, i, l), `Removed “${l.title}”.`, () => ctx.run((t) => ops.restoreAt("links", t, i, l), `“${l.title}” is back.`)) === "done") {
                        ctx.focus([`${rowSel(i)} ${FIRST}`, '[data-testid="form-undo"]']);
                      }
                    }}>Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel space-y-3 p-3" aria-labelledby="add-link">
        <h2 id="add-link" className="text-sm font-semibold">Add a link</h2>
        <LinkFields draft={draft} set={(d) => { setDraft(d); if (bad?.at === "add") setBad(null); }} idPrefix="add" error={bad?.at === "add" ? bad.text : null} onEnter={add} />
        <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(draft.title) || !termFormLine(draft.url)} onClick={add} data-testid="add-link-button">Add link</button>
      </section>
    </>
  );
}
