"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SubmitButton } from "../../../../submit-button";

/**
 * This semester's small controls (course-map-v3 §5): rename in place, and a confirmation before anything goes (an item,
 * a file, a term moved to Private). Thin client: every action is a server action named by ids, never by position.
 */
export function RenameInPlace({ action, title, label, max, note, busy, testId }: {
  action: (form: FormData) => Promise<void>; title: string; label: string; max: number; note?: string; busy: boolean; testId?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  useEffect(() => { if (!editing) setValue(title); }, [editing, title]);
  const clean = value.replace(/\s+/g, " ").trim();
  const btn = "btn btn-ghost btn-sm pointer-coarse:min-h-11";
  if (!editing) return <button type="button" className={btn} disabled={busy} onClick={() => setEditing(true)} aria-label={`Rename ${label}`}>Rename</button>;
  return (
    <form action={action} className="flex w-full flex-wrap items-center gap-2" data-testid={testId}>
      <input type="hidden" name="was" value={title} />
      <input name="title" value={value} onChange={(e) => setValue(e.target.value)} maxLength={max} required autoFocus aria-label={`New name for ${label}`}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setEditing(false); } }} className="input min-w-0 flex-1 basis-48 pointer-coarse:min-h-11" />
      <SubmitButton className="btn btn-primary btn-sm pointer-coarse:min-h-11" pending="Saving…" disabled={busy || !clean || clean === title}>Save</SubmitButton>
      <button type="button" className={btn} onClick={() => setEditing(false)}>Cancel</button>
      {note ? <p className="w-full text-xs text-muted">{note}</p> : null}
    </form>
  );
}

/** A button that asks first; the dialog's own button sends `confirmed=yes` and the name the person saw (`was`). */
export function AskFirst({ action, opener, question, lines, confirm, pending, was, busy, testId, danger = true }: {
  action: (form: FormData) => Promise<void>; opener: string; question: string; lines: string[]; confirm: string; pending: string; was?: string; busy: boolean; testId?: string;
  /** Something goes (the default): the opener turns red on hover and the dialog's button is a danger button. */
  danger?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className={`btn btn-ghost btn-sm pointer-coarse:min-h-11 ${danger ? "hover:text-danger" : ""}`} disabled={busy} onClick={() => setAsking(true)} data-testid={testId}>{opener}</button>
      {asking ? <Question action={action} question={question} lines={lines} confirm={confirm} pending={pending} was={was} danger={danger} onKeep={() => setAsking(false)} /> : null}
    </>
  );
}

function Question({ action, question, lines, confirm, pending, was, danger, onKeep }: {
  action: (form: FormData) => Promise<void>; question: string; lines: string[]; confirm: string; pending: string; was?: string; danger: boolean; onKeep: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return createPortal(
    <dialog ref={ref} onClose={onKeep} onCancel={(e) => { e.preventDefault(); onKeep(); }} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-labelledby="term-ask-q"
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="term-ask-dialog">
      <form action={action} className="flex flex-col gap-3 p-5">
        <input type="hidden" name="confirmed" value="yes" />
        {was !== undefined ? <input type="hidden" name="was" value={was} /> : null}
        <h3 id="term-ask-q" className="text-base font-medium [overflow-wrap:anywhere]">{question}</h3>
        <ul className="list-disc space-y-1.5 pl-5">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {/* Keep it first and focused: Enter alone never removes or moves. */}
          <button type="button" className="btn btn-ghost pointer-coarse:min-h-11" onClick={onKeep} autoFocus>Keep it</button>
          <SubmitButton className={`btn ${danger ? "btn-danger" : "btn-primary"} pointer-coarse:min-h-11`} pending={pending}>{confirm}</SubmitButton>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
