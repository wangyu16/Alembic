"use client";

/**
 * This semester's common items as forms (course-map-v3 §5, owner 2026-12-09): announcements (a dated list), schedule
 * and assignments (tables), office hours (fields) and links (a list), each a friendlier view over its page's plain
 * text in the shape `term-forms.ts` documents. Thin client: every change is read from the editor's current text and
 * typed into the page's own editor (`type`), so it is kept, saved, synced, merged and listed in History exactly as
 * typing is; nothing here writes anywhere else. A field takes its change when the person leaves it (or presses Enter).
 */
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import {
  isTermTableKind, OFFICE_HOURS_FIELDS, readTermForm, TERM_TABLE_COLUMNS, termFormLine, termLinkUrl, todayTermDate,
  type Announcement, type TermFormKind, type TermFormValues, type TermLink, type TermTableKind,
} from "@alembic/package-contract";
import { BusyButton } from "@/components/busy-button";
import { dateText } from "@/lib/course-time";
import type { SaveStatus } from "@/lib/orz-editor/kit";
import * as ops from "@/lib/term-form-ops";
import type { FormEdit } from "@/lib/term-form-ops";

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
  saveWords: SaveStatus | null;
  saveNow(): Promise<void>;
  onEditAsText(): void;
}

const LEAD: Record<TermFormKind, string> = {
  announcements: "A dated list, newest first. The website shows this page as the list below.",
  schedule: "Week by week. The website shows it as a table.",
  assignments: "Each assignment with its due date. The website shows it as a table.",
  "office-hours": "Where and when students can find you this term.",
  links: "Useful links for the term, in this order.",
};

const WHY: Record<Exclude<FormEdit, { ok: true }>["why"], string> = {
  "not-shape": "This page's text changed into something the form can't show; it opens as text.",
  unchanged: "",
  changed: "Someone else changed this meanwhile: it shows as it is now. Make your change again if you still want it.",
  "would-leave-shape": "That would leave only the text above the list. Clear the text above first, or use Edit as text.",
};
const CANT_TYPE = "This page can't take changes right now (it is still opening, or a change is on its way into it). Try again in a moment.";

export const NOT_SHAPE = "This page's text isn't in the form's layout (it was edited as text), so it opens as text. Nothing in it was changed.";
export const CHANGED_SHAPE = "This page's text changed into something the form can't show (edited as text, or by someone else), so it shows as text. Nothing in it was changed.";

/** How a page opens: as its form while its text is in the shape; else as text, with the line saying why. */
export function formStart(kind: TermFormKind | undefined, text: string): { mode: "form" | "text"; why: string | null } {
  if (!kind) return { mode: "text", why: null };
  return readTermForm(kind, text) ? { mode: "form", why: null } : { mode: "text", why: NOT_SHAPE };
}

type Outcome = { text: string; undo?: () => void; tone?: "warn" } | null;

export function TermItemForm(p: TermItemFormProps) {
  const read = readTermForm(p.kind, p.text);
  const [outcome, setOutcome] = useState<Outcome>(null);

  /** Make a change from the editor's current text; say what happened next to the form. */
  const run = (change: (text: string) => FormEdit, done: string, undo?: () => void): boolean => {
    const now = p.current();
    if (now === null || !p.ready) { setOutcome({ text: CANT_TYPE, tone: "warn" }); return false; }
    const r = change(now);
    if (!r.ok) { if (WHY[r.why]) setOutcome({ text: WHY[r.why], tone: "warn" }); return r.why === "unchanged"; }
    if (!p.type(r.text)) { setOutcome({ text: CANT_TYPE, tone: "warn" }); return false; }
    setOutcome(undo ? { text: done, undo } : { text: done });
    return true;
  };
  const words = !p.ready ? "Opening…" : p.saveWords?.text ?? "";
  const root = useRef<HTMLDivElement>(null);
  const saveNow = useRef(p.saveNow);
  saveNow.current = p.saveNow;
  useEffect(() => {
    // A field being typed in takes its change before the page is left or hidden, and it goes to the course at once.
    const leaving = () => {
      const el = document.activeElement;
      if (el instanceof HTMLElement && root.current?.contains(el)) el.blur();
      void saveNow.current();
    };
    const onHide = () => { if (document.visibilityState === "hidden") leaving(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", leaving);
    return () => { document.removeEventListener("visibilitychange", onHide); window.removeEventListener("pagehide", leaving); };
  }, []);

  if (!read) return null; // the editor shows the text instead (DocEditor switches)
  const ctx: Ctx = { run, ready: p.ready };
  return (
    <div ref={root} className="@container min-h-0 flex-1 overflow-y-auto" data-testid="term-item-form" data-kind={p.kind}
      onKeyDown={(e) => {
        // Cmd/Ctrl+S saves now, as in the page editor (a field being typed in takes its change first).
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (e.target instanceof HTMLElement) e.target.blur();
          void p.saveNow(); // the editor's own Save now: what the blur just put in is kept first, then sent
        }
      }}>
      <div className="mx-auto w-full max-w-3xl space-y-5 p-3 sm:p-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1 basis-56 text-sm text-muted">{LEAD[p.kind]}</p>
          <span className="text-xs text-muted" aria-live="polite" data-testid="form-save-words">{words}</span>
          <BusyButton className={BTN} pending="Saving…" disabled={!p.ready} onClick={() => p.saveNow()} testId="form-save-now">Save now</BusyButton>
          <button type="button" className={GHOST} onClick={p.onEditAsText} data-testid="edit-as-text">Edit as text</button>
        </div>
        {outcome ? (
          <p className={`notice flex flex-wrap items-center gap-x-3 gap-y-1 text-sm ${outcome.tone === "warn" ? "notice-warn" : ""}`} role="status" data-testid="form-outcome">
            <span className="min-w-0 flex-1">{outcome.text}</span>
            {outcome.undo ? <button type="button" className={GHOST} onClick={() => { const u = outcome.undo!; setOutcome(null); u(); }}>Undo</button> : null}
          </p>
        ) : null}
        {read.start === "empty" && p.text.trim() !== read.head.trim() ? (
          <p className="text-xs text-muted" data-testid="form-starter-note">This page still holds the empty starter of an earlier version; your first change here replaces it.</p>
        ) : null}
        <Intro kind={p.kind} value={read.value.intro} ctx={ctx} />
        {p.kind === "announcements" ? <Announcements value={read.value as TermFormValues["announcements"]} ctx={ctx} />
          : isTermTableKind(p.kind) ? <Table kind={p.kind} value={read.value as TermFormValues["schedule"]} ctx={ctx} />
          : p.kind === "office-hours" ? <OfficeHours value={read.value as TermFormValues["office-hours"]} ctx={ctx} />
          : <Links value={read.value as TermFormValues["links"]} ctx={ctx} />}
      </div>
    </div>
  );
}

interface Ctx { run: (change: (text: string) => FormEdit, done: string, undo?: () => void) => boolean; ready: boolean }

/** A one-line field that takes its change when left (or on Enter); Escape puts the value back. Follows the page while not being typed in. */
function LineField({ label, value, onCommit, disabled, placeholder, showLabel = true, type = "text", testId }: {
  label: string; value: string; onCommit: (next: string, was: string) => boolean; disabled: boolean; placeholder?: string; showLabel?: boolean | "narrow"; type?: string; testId?: string;
}) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const dropped = useRef(false); // Escape: the blur that follows takes nothing
  useEffect(() => { if (!editing.current) setDraft(value); }, [value]);
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className={showLabel === true ? "text-xs font-medium text-muted" : showLabel === "narrow" ? "text-xs font-medium text-muted @3xl:sr-only" : "sr-only"}>{label}</span>
      <input type={type} className={INPUT} value={draft} disabled={disabled} placeholder={placeholder} data-testid={testId}
        onFocus={() => { editing.current = true; }}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => {
          editing.current = false;
          if (dropped.current) { dropped.current = false; return; }
          // Not taken (changed meanwhile, or the page can't take typing now): the field shows the page's value again.
          if (termFormLine(draft) === value || !onCommit(draft, value)) setDraft(value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { dropped.current = true; setDraft(value); e.currentTarget.blur(); }
        }} />
    </label>
  );
}

/** The optional text above the list (any Markdown), folded while empty. */
function Intro({ kind, value, ctx }: { kind: TermFormKind; value: string; ctx: Ctx }) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(value); }, [value]);
  const label = kind === "office-hours" ? "Text above the fields" : kind === "links" || kind === "announcements" ? "Text above the list" : "Text above the table";
  return (
    <details className="rounded-lg border border-edge px-3 py-2" open={value !== "" || undefined} data-testid="form-intro">
      <summary className={`cursor-pointer text-sm font-medium ${TAP} flex items-center`}>{label} <span className="ml-2 text-xs font-normal text-muted">(optional, Markdown)</span></summary>
      <textarea className="input mt-2 w-full" rows={3} value={draft} disabled={!ctx.ready} aria-label={label}
        onFocus={() => { editing.current = true; }}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => { editing.current = false; if (draft !== value && !ctx.run((t) => ops.setIntro(kind, t, value, draft), "Text above saved on this device; it goes to the course in a moment.")) setDraft(value); }} />
      <p className="mt-1 text-xs text-muted">Taken when you leave the box.</p>
    </details>
  );
}

// ——— announcements ———

const shortDate = (d: string) => dateText(`${d}T00:00:00Z`, "UTC");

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
  // Today, as this device has it (set after the page is shown, so the server's day never stands in for it).
  useEffect(() => { setDraft((d) => (d.date ? d : { ...d, date: todayTermDate() })); }, []); // eslint-disable-line react-hooks/set-state-in-effect
  const [editing, setEditing] = useState<{ index: number; was: Announcement; draft: Announcement } | null>(null);
  const post = () => {
    const a = { ...draft, date: draft.date || todayTermDate() };
    if (ctx.run((t) => ops.postAnnouncement(t, a), `Posted “${termFormLine(a.title)}”. It goes to the course in a moment.`)) setDraft({ ...blank, date: a.date });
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
              <li key={`${i}-${a.date}-${a.title}`} className="space-y-3 p-3">
                <AnnouncementFields draft={editing.draft} set={(d) => setEditing({ ...editing, draft: d })} idPrefix="edit" />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(editing.draft.title)}
                    onClick={() => { if (ctx.run((t) => ops.editAnnouncement(t, editing.index, editing.was, { ...editing.draft, date: editing.draft.date || editing.was.date }), "Saved on this device; it goes to the course in a moment.")) setEditing(null); }}>Save</button>
                  <button type="button" className={GHOST} onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </li>
            ) : (
              <li key={`${i}-${a.date}-${a.title}`} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2.5" data-testid="announcement-row">
                <span className="min-w-0 flex-1 basis-56">
                  <b className="block break-words">{a.title}</b>
                  <span className="block text-xs text-muted">{shortDate(a.date)}</span>
                  {a.text ? <span className="mt-0.5 line-clamp-2 block whitespace-pre-line break-words text-sm text-muted">{a.text}</span> : null}
                </span>
                <span className="flex shrink-0 gap-1">
                  <button type="button" className={GHOST} disabled={!ctx.ready} onClick={() => setEditing({ index: i, was: a, draft: { ...a } })} aria-label={`Edit ${a.title}`}>Edit</button>
                  <button type="button" className={`${GHOST} hover:text-danger`} disabled={!ctx.ready} aria-label={`Remove ${a.title}`}
                    onClick={() => ctx.run((t) => ops.removeAt("announcements", t, i, a), `Removed “${a.title}”.`, () => ctx.run((t) => ops.restoreAt("announcements", t, i, a), `“${a.title}” is back.`))}>Remove</button>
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

const GRID: Record<TermTableKind, string> = {
  schedule: "@3xl:grid-cols-[4.5rem_7rem_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1fr)_auto]",
  assignments: "@3xl:grid-cols-[minmax(0,2fr)_9rem_minmax(0,2fr)_auto]",
};
const ADD_ROW: Record<TermTableKind, string> = { schedule: "Add a week", assignments: "Add an assignment" };
const ROW_NAME: Record<TermTableKind, (r: readonly string[], i: number) => string> = {
  schedule: (r, i) => (r[0] ? `week ${r[0]}` : `row ${i + 1}`),
  assignments: (r, i) => r[0] || `assignment ${i + 1}`,
};

function Table({ kind, value, ctx }: { kind: TermTableKind; value: TermFormValues["schedule"]; ctx: Ctx }) {
  const cols = TERM_TABLE_COLUMNS[kind];
  return (
    <section aria-label={kind === "schedule" ? "Schedule" : "Assignments"}>
      {/* The columns' names once, above, where the rows are a table (wide); on a phone each field says its own. */}
      <div className={`hidden gap-2 px-3 pb-1 text-xs font-medium text-muted @3xl:grid ${GRID[kind]}`} aria-hidden>
        {cols.map((c) => <span key={c}>{c}</span>)}<span className="w-[8.5rem]" />
      </div>
      {value.rows.length === 0 ? <p className="text-sm text-muted">No rows yet.</p> : (
        <ul className="divide-y divide-edge-soft rounded-lg border border-edge" data-testid="table-rows">
          {value.rows.map((r, i) => (
            <li key={i} className={`grid gap-2 p-3 ${GRID[kind]}`} data-testid="table-row">
              {cols.map((c, k) => (
                <LineField key={c} label={c} value={r[k] ?? ""} showLabel="narrow" disabled={!ctx.ready} testId={`cell-${i}-${k}`}
                  onCommit={(next, was) => ctx.run((t) => ops.setCell(kind, t, i, k, was, next), `${c} saved on this device; it goes to the course in a moment.`)} />
              ))}
              <span className="flex items-end gap-1 @3xl:items-center">
                <button type="button" className={`${GHOST} ${ICON}`} disabled={!ctx.ready || i === 0} aria-label={`Move ${ROW_NAME[kind](r, i)} up`} title="Up"
                  onClick={() => ctx.run((t) => ops.move(kind, t, i, -1, r), `Moved ${ROW_NAME[kind](r, i)} up.`)}><ArrowUp aria-hidden className="size-4" /></button>
                <button type="button" className={`${GHOST} ${ICON}`} disabled={!ctx.ready || i === value.rows.length - 1} aria-label={`Move ${ROW_NAME[kind](r, i)} down`} title="Down"
                  onClick={() => ctx.run((t) => ops.move(kind, t, i, 1, r), `Moved ${ROW_NAME[kind](r, i)} down.`)}><ArrowDown aria-hidden className="size-4" /></button>
                <button type="button" className={`${GHOST} hover:text-danger`} disabled={!ctx.ready} aria-label={`Remove ${ROW_NAME[kind](r, i)}`}
                  onClick={() => ctx.run((t) => ops.removeRow(kind, t, i, r), `Removed ${ROW_NAME[kind](r, i)}.`, () => ctx.run((t) => ops.restoreRow(kind, t, i, [...r]), `${ROW_NAME[kind](r, i)} is back.`))}>Remove</button>
              </span>
            </li>
          ))}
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
        <LineField key={key} label={name} value={value[key]} disabled={!ctx.ready} placeholder={FIELD_HINT[key]} testId={`field-${key}`}
          onCommit={(next, was) => ctx.run((t) => ops.setField(t, key, was, next), `${name} saved on this device; it goes to the course in a moment.`)} />
      ))}
    </section>
  );
}

// ——— links ———

function LinkFields({ draft, set, idPrefix }: { draft: TermLink; set: (l: TermLink) => void; idPrefix: string }) {
  return (
    <div className="grid gap-3 @md:grid-cols-2">
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-muted">Title</span>
        <input className={INPUT} value={draft.title} maxLength={200} placeholder="e.g. Course textbook" onChange={(e) => set({ ...draft, title: e.currentTarget.value })} data-testid={`${idPrefix}-link-title`} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-muted">Address</span>
        <input className={INPUT} value={draft.url} inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://…" onChange={(e) => set({ ...draft, url: e.currentTarget.value })} data-testid={`${idPrefix}-link-url`} />
      </label>
    </div>
  );
}

function Links({ value, ctx }: { value: TermFormValues["links"]; ctx: Ctx }) {
  const [draft, setDraft] = useState<TermLink>({ title: "", url: "" });
  const [editing, setEditing] = useState<{ index: number; was: TermLink; draft: TermLink } | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  /** The address as the shape holds it, or a sentence why it can't be used. */
  const address = (raw: string): string | null => { const u = termLinkUrl(raw); setBad(u ? null : "That address can't be used here: give a web address (https://…), an email (mailto:…) or a page of the course."); return u || null; };
  const add = () => {
    const url = address(draft.url);
    if (!url) return;
    if (ctx.run((t) => ops.addLink(t, { title: draft.title, url }), `Added “${termFormLine(draft.title)}”.`)) setDraft({ title: "", url: "" });
  };
  return (
    <>
      <section aria-labelledby="links-list">
        <h2 id="links-list" className="mb-2 text-sm font-semibold">Links <span className="font-normal text-muted">({value.links.length})</span></h2>
        {value.links.length === 0 ? <p className="text-sm text-muted">No links yet.</p> : (
          <ul className="divide-y divide-edge-soft rounded-lg border border-edge" data-testid="link-list">
            {value.links.map((l, i) => editing?.index === i ? (
              <li key={`${i}-${l.url}`} className="space-y-3 p-3">
                <LinkFields draft={editing.draft} set={(d) => setEditing({ ...editing, draft: d })} idPrefix="edit" />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(editing.draft.title) || !termFormLine(editing.draft.url)}
                    onClick={() => {
                      const url = editing.draft.url === editing.was.url ? editing.was.url : address(editing.draft.url);
                      if (url && ctx.run((t) => ops.editLink(t, editing.index, editing.was, { title: editing.draft.title, url }), "Saved on this device; it goes to the course in a moment.")) setEditing(null);
                    }}>Save</button>
                  <button type="button" className={GHOST} onClick={() => { setEditing(null); setBad(null); }}>Cancel</button>
                </div>
              </li>
            ) : (
              <li key={`${i}-${l.url}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid="link-row">
                <span className="min-w-0 flex-1 basis-56">
                  <b className="block break-words">{l.title}</b>
                  <a className="block truncate text-xs text-muted underline" href={/^(https?:|mailto:)/i.test(l.url) ? l.url : undefined} target="_blank" rel="noopener noreferrer">{l.url}</a>
                </span>
                <span className="flex shrink-0 gap-1">
                  <button type="button" className={`${GHOST} ${ICON}`} disabled={!ctx.ready || i === 0} aria-label={`Move ${l.title} up`} title="Up"
                    onClick={() => ctx.run((t) => ops.move("links", t, i, -1, l), `Moved “${l.title}” up.`)}><ArrowUp aria-hidden className="size-4" /></button>
                  <button type="button" className={`${GHOST} ${ICON}`} disabled={!ctx.ready || i === value.links.length - 1} aria-label={`Move ${l.title} down`} title="Down"
                    onClick={() => ctx.run((t) => ops.move("links", t, i, 1, l), `Moved “${l.title}” down.`)}><ArrowDown aria-hidden className="size-4" /></button>
                  <button type="button" className={GHOST} disabled={!ctx.ready} onClick={() => { setBad(null); setEditing({ index: i, was: l, draft: { ...l } }); }} aria-label={`Edit ${l.title}`}>Edit</button>
                  <button type="button" className={`${GHOST} hover:text-danger`} disabled={!ctx.ready} aria-label={`Remove ${l.title}`}
                    onClick={() => ctx.run((t) => ops.removeAt("links", t, i, l), `Removed “${l.title}”.`, () => ctx.run((t) => ops.restoreAt("links", t, i, l), `“${l.title}” is back.`))}>Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="panel space-y-3 p-3" aria-labelledby="add-link">
        <h2 id="add-link" className="text-sm font-semibold">Add a link</h2>
        <LinkFields draft={draft} set={(d) => { setDraft(d); setBad(null); }} idPrefix="add" />
        {bad ? <p className="text-sm text-danger" role="alert">{bad}</p> : null}
        <button type="button" className={`btn btn-primary btn-sm ${TAP}`} disabled={!ctx.ready || !termFormLine(draft.title) || !termFormLine(draft.url)} onClick={add} data-testid="add-link-button">Add link</button>
      </section>
    </>
  );
}
