"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SubmitButton } from "../../../submit-button";
import { moveCoursePageAction, removeCoursePageAction, renameCoursePageAction } from "./actions";

/**
 * One of the course's own pages on the Course page (owner 2026-12-06): Rename (its title, in place), Up / Down, and
 * Remove… (after a confirmation). A thin client: every action is one course operation named by the page's path, never
 * its position. `busy`: a change to the course is on its way (the list may still show the order before it).
 */
export function CoursePageControls({ packageId, path, title, prev, next, nonce, busy }: {
  packageId: string; path: string; title: string; prev: string | null; next: string | null; nonce: string; busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [value, setValue] = useState(title);
  useEffect(() => { if (!editing) setValue(title); }, [editing, title]);
  const clean = value.replace(/\s+/g, " ").trim();
  const name = `“${title}”`;
  const btn = "btn btn-ghost btn-sm pointer-coarse:min-h-11";
  if (editing) {
    return (
      <form action={renameCoursePageAction.bind(null, packageId, path, nonce)} className="flex w-full flex-wrap items-center gap-2" data-testid="rename-course-page">
        <input type="hidden" name="was" value={title} />
        <input name="title" value={value} onChange={(e) => setValue(e.target.value)} maxLength={200} required autoFocus
          aria-label={`New title for ${name}`} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setEditing(false); } }}
          className="input min-w-0 flex-1 basis-48 pointer-coarse:min-h-11" />
        <SubmitButton className="btn btn-primary btn-sm pointer-coarse:min-h-11" pending="Saving…" disabled={busy || !clean || clean === title}>Save</SubmitButton>
        <button type="button" className={btn} onClick={() => setEditing(false)}>Cancel</button>
        <p className="w-full text-xs text-muted">Its address stays as it is; the website shows the new title after your next Publish.</p>
      </form>
    );
  }
  return (
    <span className="flex shrink-0 flex-wrap items-center gap-1" role="group" aria-label={`Page ${name}`}>
      <button type="button" className={btn} disabled={busy} onClick={() => setEditing(true)} aria-label={`Rename ${name}`}>Rename</button>
      <form action={moveCoursePageAction.bind(null, packageId, path, "up", prev ?? "", nonce)}>
        <SubmitButton className={btn} pending="Moving…" disabled={busy || !prev} title={`Move ${name} up`}>↑<span className="sr-only">{`Move ${name} up`}</span></SubmitButton>
      </form>
      <form action={moveCoursePageAction.bind(null, packageId, path, "down", next ?? "", nonce)}>
        <SubmitButton className={btn} pending="Moving…" disabled={busy || !next} title={`Move ${name} down`}>↓<span className="sr-only">{`Move ${name} down`}</span></SubmitButton>
      </form>
      <button type="button" className={`${btn} hover:text-danger`} disabled={busy} onClick={() => setAsking(true)} aria-label={`Remove ${name}…`}>Remove…</button>
      {asking ? <RemoveQuestion title={title} action={removeCoursePageAction.bind(null, packageId, path, nonce)} onKeep={() => setAsking(false)} /> : null}
    </span>
  );
}

/** The confirmation before a course page is removed: what happens to it, then Remove or Keep it. */
function RemoveQuestion({ title, action, onKeep }: { title: string; action: (form: FormData) => Promise<void>; onKeep: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return createPortal(
    <dialog ref={ref} onClose={onKeep} onCancel={(e) => { e.preventDefault(); onKeep(); }} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-labelledby="remove-course-page-q"
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="remove-course-page-dialog">
      <form action={action} className="flex flex-col gap-3 p-5">
        <input type="hidden" name="confirmed" value="yes" />
        <input type="hidden" name="was" value={title} />
        <h3 id="remove-course-page-q" className="text-base font-medium [overflow-wrap:anywhere]">Remove the page “{title}”?</h3>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>It goes from the course for everyone. If it is on the website, it comes off at your next Publish.</li>
          <li>Its versions stay in History, so it can be brought back from there.</li>
        </ul>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {/* Keep it first and focused: Enter alone never removes. */}
          <button type="button" className="btn btn-ghost pointer-coarse:min-h-11" onClick={onKeep} autoFocus>Keep it</button>
          <SubmitButton className="btn btn-danger pointer-coarse:min-h-11" pending="Removing…">Remove page</SubmitButton>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
