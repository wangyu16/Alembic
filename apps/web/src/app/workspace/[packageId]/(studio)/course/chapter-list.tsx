"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { createPortal, useFormStatus } from "react-dom";
import { ArrowDown, ArrowUp, Pencil, Trash2, Undo2 } from "lucide-react";
import { SubmitButton } from "../../../submit-button";
import { LocalTime } from "@/lib/local-time";
import type { RemovedChapter } from "@/lib/chapter-outcome";
import { moveChapterAction, removeChapterAction, renameChapterAction, restoreRemovedChapterAction } from "./actions";

/**
 * The chapters on the Chapters page (owner 2026-11-27; its own page since course-map-v3 step 2a): for each, in the course's order, rename (its title, in place),
 * move up / move down, and remove (after a confirmation that says what happens to its pages); then the chapters
 * removed lately, each with Bring it back. A thin client: every action is one course operation, named by the chapter's
 * place name (`slug`), never its position. While a chapter change is on its way (`busy`), the buttons wait: the list
 * may still show the order before it.
 */
export interface ChapterRow {
  slug: string;
  title: string;
  /** What removing it does, line by line (lib/chapter-outcome removalLines). */
  removal: string[];
  /** Its own page (course-map-v3 §2: a chapter's documents), linked from its title. */
  href?: string;
  /** A short line under its title, e.g. "1 of 5 completed". */
  note?: string;
}

const focusKey = (packageId: string) => `alembic.chapters.focus.${packageId}`;

/** An icon button with its name as a tooltip (hover and keyboard focus; kept on screen), as the overview's tools. */
function IconAction({ icon: Icon, label, tip, onClick, disabled, type = "button", formAction, focus, danger, pendingLabel }: {
  icon: ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>;
  label: string; tip: string; onClick?: () => void; disabled?: boolean; type?: "button" | "submit";
  formAction?: () => void | Promise<void>; focus: string; danger?: boolean;
  /** A submit's name while its form's action runs, e.g. "Moving “Atoms” up…". */
  pendingLabel?: string;
}) {
  const [show, setShow] = useState(false);
  const [shift, setShift] = useState(0);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    if (!show || !tipRef.current) { setShift(0); return; }
    const r = tipRef.current.getBoundingClientRect();
    const room = document.documentElement.clientWidth - 8;
    const base = r.left - shift;
    setShift(base < 8 ? 8 - base : base + r.width > room ? room - (base + r.width) : 0);
  }, [show]); // eslint-disable-line react-hooks/exhaustive-deps
  const { pending } = useFormStatus();
  const [pressed, setPressed] = useState(false);
  useEffect(() => { if (!pending) setPressed(false); }, [pending]);
  const busyHere = pending && pressed;
  const props = {
    formAction,
    "data-focus-key": focus,
    onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === "mouse") setShow(true); },
    onPointerLeave: () => setShow(false),
    onFocus: (e: React.FocusEvent<HTMLButtonElement>) => { if (e.currentTarget.matches(":focus-visible")) setShow(true); },
    onBlur: () => setShow(false),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Escape" && show) { e.stopPropagation(); setShow(false); } },
    className: `inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors enabled:hover:bg-elevated disabled:opacity-35 sm:size-9 pointer-coarse:size-11 ${danger ? "enabled:hover:text-danger" : "enabled:hover:text-ink"}`,
  };
  return (
    <span className="relative inline-flex">
      {type === "submit" ? (
        // A submit waits on its form's action: disabled while it runs, the pressed one says what it is doing (UI-1).
        <button type="submit" disabled={disabled || pending} aria-busy={busyHere || undefined} {...props}
          aria-label={busyHere && pendingLabel ? pendingLabel : label}
          onClick={() => { setPressed(true); onClick?.(); }}>
          <Icon aria-hidden className="size-5" strokeWidth={1.75} />
        </button>
      ) : (
        <button type="button" disabled={disabled} {...props} aria-label={label} onClick={onClick}>
          <Icon aria-hidden className="size-5" strokeWidth={1.75} />
        </button>
      )}
      {show ? (
        <span ref={tipRef} aria-hidden role="presentation" style={{ transform: `translateX(calc(-50% + ${shift}px))` }}
          className="pointer-events-none absolute left-1/2 top-full z-30 mt-1.5 w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-md border border-edge bg-surface px-2 py-1 text-xs text-ink shadow-md">
          {tip}
        </span>
      ) : null}
    </span>
  );
}

/** The confirmation before a chapter is removed: what happens to its pages, then Remove or Keep it. */
function RemoveQuestion({ n, row, action, onKeep }: { n: number; row: ChapterRow; action: (form: FormData) => Promise<void>; onKeep: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const id = `remove-q-${row.slug}`;
  return createPortal(
    // Esc closes only the question, never the panel under it (a portal's keys still reach the panel in React's tree).
    <dialog ref={ref} onClose={onKeep} onCancel={(e) => { e.preventDefault(); onKeep(); }} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-labelledby={id}
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="remove-chapter-dialog">
      <form action={action} className="flex flex-col gap-3 p-5">
        <input type="hidden" name="confirmed" value="yes" />
        <input type="hidden" name="was" value={row.title} />
        <h3 id={id} className="text-base font-medium [overflow-wrap:anywhere]">Remove chapter {n}, “{row.title}”?</h3>
        <ul className="list-disc space-y-1.5 pl-5 text-ink" data-testid="remove-chapter-lines">
          {row.removal.map((l) => <li key={l}>{l}</li>)}
        </ul>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {/* Keep it first in the tab order and focused: Enter alone never removes. */}
          <button type="button" className="btn btn-ghost pointer-coarse:min-h-11" onClick={onKeep} autoFocus>Keep it</button>
          <SubmitButton className="btn btn-danger pointer-coarse:min-h-11" pending="Removing…">Remove chapter</SubmitButton>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}

function Row({ packageId, n, row, prev, next, nonce, busy, editing, setEditing, asking, setAsking }: {
  packageId: string; n: number; row: ChapterRow; prev: string | null; next: string | null; nonce: string; busy: boolean;
  editing: boolean; setEditing: (on: boolean) => void; asking: boolean; setAsking: (on: boolean) => void;
}) {
  const [title, setTitle] = useState(row.title);
  useEffect(() => { if (!editing) setTitle(row.title); }, [editing, row.title]);
  // Leaving the title as it was (Esc, Cancel): focus goes back to its Rename button, once that is in the page again.
  const backToRename = useRef(false);
  const renameRef = useRef<HTMLLIElement | null>(null);
  const stopEditing = () => { backToRename.current = true; setEditing(false); };
  useEffect(() => {
    if (editing || !backToRename.current) return;
    backToRename.current = false;
    (renameRef.current?.querySelector(`[data-focus-key="rename:${CSS.escape(row.slug)}"]`) as HTMLElement | null)?.focus();
  }, [editing, row.slug]);
  const remember = (verb: string) => { try { sessionStorage.setItem(focusKey(packageId), `${verb}:${row.slug}`); } catch { /* private mode: fine */ } };
  const clean = title.replace(/\s+/g, " ").trim();
  const name = `“${row.title}”`;
  return (
    <li ref={renameRef} className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-edge-soft py-1.5 last:border-b-0" data-testid={`manage-${row.slug}`} data-focus-row={row.slug}>
      <span className={`w-6 shrink-0 text-right text-sm tabular-nums text-muted ${editing ? "self-start pt-2.5" : ""}`}>{n}</span>
      {editing ? (
        <form action={renameChapterAction.bind(null, packageId, row.slug, nonce)} onSubmit={() => remember("rename")}
          className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-2">
          <input type="hidden" name="was" value={row.title} />
          <input name="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoFocus
            aria-label={`New title for chapter ${n}`} aria-describedby={`rename-hint-${row.slug}`}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); stopEditing(); } }}
            className="input min-w-0 flex-1 basis-full sm:basis-48 pointer-coarse:min-h-11" />
          <SubmitButton className="btn btn-primary btn-sm pointer-coarse:min-h-11" pending="Saving…" disabled={busy || !clean || clean === row.title}>Save</SubmitButton>
          <button type="button" className="btn btn-ghost btn-sm pointer-coarse:min-h-11" onClick={stopEditing}>Cancel</button>
          <p id={`rename-hint-${row.slug}`} className="w-full text-xs text-muted">
            {clean ? `${clean.length} of 200 characters. ` : "A title can’t be empty. "}Its pages and their addresses stay as they are; the website shows the new title after your next Publish.
          </p>
        </form>
      ) : (
        <>
          <span className="min-w-0 flex-1 basis-40 text-sm text-ink [overflow-wrap:anywhere]">
            {row.href ? <a className="hover:text-accent" href={row.href}>{row.title}</a> : row.title}
            {row.note ? <span className="block text-xs text-muted">{row.note}</span> : null}
          </span>
          <form action={moveChapterAction.bind(null, packageId, row.slug, "up", prev ?? "", n - 2, nonce)}
            className="ml-auto flex shrink-0 items-center" role="group" aria-label={`Chapter ${n}`}>
            <IconAction icon={Pencil} label={`Rename chapter ${n}, ${name}`} tip="Rename" focus={`rename:${row.slug}`} disabled={busy} onClick={() => setEditing(true)} />
            <IconAction icon={ArrowUp} type="submit" label={`Move ${name} up`} pendingLabel={`Moving ${name} up…`} tip="Move up" focus={`up:${row.slug}`} disabled={busy || !prev} onClick={() => remember("up")} />
            <IconAction icon={ArrowDown} type="submit" label={`Move ${name} down`} pendingLabel={`Moving ${name} down…`} tip="Move down" focus={`down:${row.slug}`} disabled={busy || !next}
              formAction={next ? moveChapterAction.bind(null, packageId, row.slug, "down", next, n, nonce) : undefined}
              onClick={() => remember("down")} />
            <IconAction icon={Trash2} label={`Remove ${name}…`} tip="Remove…" focus={`remove:${row.slug}`} disabled={busy} onClick={() => setAsking(true)} danger />
          </form>
        </>
      )}
      {asking ? (
        <RemoveQuestion n={n} row={row} action={removeChapterAction.bind(null, packageId, row.slug, nonce)}
          onKeep={() => { setAsking(false); requestAnimationFrame(() => (document.querySelector(`[data-focus-key="remove:${row.slug}"]`) as HTMLElement | null)?.focus()); }} />
      ) : null}
    </li>
  );
}

export function ChapterList({ packageId, chapters, removed, nonce, busy, children, add }: {
  packageId: string; chapters: ChapterRow[]; removed: RemovedChapter[]; nonce: string; busy: boolean; children?: ReactNode;
  /** ✎ Add chapters, at the list's end, before the removed ones (course-map-v3 §2 mock-up). */
  add?: ReactNode;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  // A new rendering after an action: no title stays open for editing; focus goes back to the control used, once the
  // list can be used again (keyboard: press Move up again and again without hunting for the button).
  useEffect(() => { setEditing(null); }, [chapters]);
  useEffect(() => {
    if (busy) return;
    let key: string | null = null;
    try { key = sessionStorage.getItem(focusKey(packageId)); } catch { key = null; }
    if (!key) return;
    try { sessionStorage.removeItem(focusKey(packageId)); } catch { /* fine */ }
    const slug = key.slice(key.indexOf(":") + 1);
    const want = document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`) as HTMLButtonElement | null;
    const row = document.querySelector(`[data-focus-row="${CSS.escape(slug)}"]`);
    const target = want && !want.disabled ? want : (row?.querySelector("button:not(:disabled)") as HTMLElement | null);
    target?.focus();
  }, [busy, chapters, packageId]);
  const slugs = chapters.map((c) => c.slug);
  return (
    <div data-testid="manage-chapters">
      {children}
      {/* Add chapters first, above the list (owner 2026-11-27). */}
      {add}
      {chapters.length ? (
        <ol className={children ? "mt-4 border-t border-edge-soft pt-2" : "mt-2"} aria-label="Chapters in order">
          {chapters.map((row, k) => (
            <Row key={row.slug} packageId={packageId} n={k + 1} row={row} prev={slugs[k - 1] ?? null} next={slugs[k + 1] ?? null}
              nonce={nonce} busy={busy} editing={editing === row.slug} setEditing={(on) => setEditing(on ? row.slug : null)}
              asking={asking === row.slug} setAsking={(on) => setAsking(on ? row.slug : null)} />
          ))}
        </ol>
      ) : <p className={`text-sm text-muted ${children ? "mt-4 border-t border-edge-soft pt-3" : "mt-2"}`}>No chapters yet.</p>}
      {removed.length ? (
        <section className="mt-4 border-t border-edge-soft pt-3 text-sm" aria-labelledby="removed-chapters" data-testid="removed-chapters">
          <h3 id="removed-chapters" className="font-medium">Removed chapters</h3>
          <p className="text-muted">Bring it back puts the chapter back at its old place (after the chapter that was before it), with its pages as they were when it was removed.</p>
          <ul className="mt-2 space-y-1.5">
            {removed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">{r.line}{r.at ? <span className="text-muted"> · <LocalTime at={r.at} /></span> : null}</span>
                <form action={restoreRemovedChapterAction.bind(null, packageId, r.id)}>
                  <SubmitButton className="btn btn-ghost btn-sm pointer-coarse:min-h-11" pending="Bringing it back…" disabled={busy}>
                    <Undo2 aria-hidden className="size-4" strokeWidth={1.75} />Bring it back
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
