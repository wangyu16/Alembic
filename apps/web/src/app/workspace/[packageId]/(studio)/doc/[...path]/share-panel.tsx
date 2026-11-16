"use client";

import { plainMath } from "@/lib/plain-math";
import { useState, useTransition } from "react";
import { giveSectionIdAction, shareElementAction, stopSharingAction } from "./share-actions";

export interface ShareRow {
  kind: "figure" | "section";
  path: string;
  anchor: string | null;
  title: string;
  /** A figure's alt text or title from the page: it names the figure, with the file name secondary (blind read 2). */
  caption?: string;
  /** On the course website now (only that can be shared). */
  published: boolean;
  /** The active share, if any. */
  id: string | null;
}

/**
 * Share a page's figures and sections at permanent addresses (element-sharing-v3 §2): one click each, the
 * address shown at once to copy. What isn't on the website yet says so instead of offering to share.
 */
export function SharePanel({ packageId, page, rows: initial, canEdit, unnamed = [] }: { packageId: string; page: string; rows: ShareRow[]; canEdit: boolean; unnamed?: Array<{ line: number; title: string }> }) {
  const [rows, setRows] = useState(initial);
  const [note, setNote] = useState<string | null>(null);
  const [named, setNamed] = useState<Set<number>>(new Set());
  const [pending, start] = useTransition();
  if (!rows.length && !(canEdit && unnamed.length)) return null;
  const giveId = (h: { line: number; title: string }) => start(async () => {
    setNote(null);
    const out = await giveSectionIdAction(packageId, page, h.line, h.title);
    if (out.ok) setNamed((s) => new Set(s).add(h.line));
    setNote(out.message ?? (out.ok ? null : "Not changed."));
  });
  const key = (r: ShareRow) => `${r.path}#${r.anchor ?? ""}`;
  const set = (r: ShareRow, id: string | null) => setRows((all) => all.map((x) => (key(x) === key(r) ? { ...x, id } : x)));
  const share = (r: ShareRow) => start(async () => {
    setNote(null);
    const out = await shareElementAction(packageId, page, r.kind, r.path, r.anchor, r.caption ?? r.title);
    if (out.ok && out.id) set(r, out.id); else setNote(out.message ?? "Not shared.");
  });
  const stop = (r: ShareRow) => start(async () => {
    setNote(null);
    const out = await stopSharingAction(packageId, r.id!);
    if (out.ok) set(r, null); else setNote(out.message ?? "Not changed.");
  });
  return (
    <details className="relative hidden shrink-0 sm:block" data-popover data-testid="share-panel">
      <summary className="btn btn-ghost btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden">Share…</summary>
      <div className="panel absolute right-0 z-50 mt-1 max-h-[70vh] overflow-auto w-[26rem] max-w-[calc(100vw-1.5rem)] p-3 text-sm shadow-lg">
        <p className="text-muted">Share a figure or a section on its own, with a permanent address that credits this course.</p>
        <ul className="mt-2 space-y-1.5">
          {rows.map((r) => (
            <li key={key(r)} className="flex items-center gap-2">
              <span className="badge">{r.kind === "figure" ? "Figure" : "Section"}</span>
              {r.caption ? (
                <span className="min-w-0 flex-1" title={`${plainMath(r.caption)} (${r.title})`}>
                  <span className="block truncate">{plainMath(r.caption)}</span>
                  <span className="block truncate text-xs text-muted">{r.title}</span>
                </span>
              ) : <span className="min-w-0 flex-1 truncate" title={plainMath(r.title)}>{plainMath(r.title)}</span>}
              {r.id ? (
                <>
                  <a className="underline" href={`/e/${r.id}`} target="_blank" rel="noreferrer">link</a>
                  {canEdit ? <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => stop(r)}>Stop</button> : null}
                </>
              ) : !r.published ? (
                <span className="text-xs text-muted">publish it first</span>
              ) : canEdit ? (
                <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => share(r)}>Share</button>
              ) : null}
            </li>
          ))}
        </ul>
        {canEdit && unnamed.length ? (
          <>
            <p className="mt-3 text-muted">Sections without an address yet:</p>
            <ul className="mt-1 space-y-1.5" data-testid="unnamed-sections">
              {unnamed.map((h) => (
                <li key={h.line} className="flex items-center gap-2">
                  <span className="badge">Section</span>
                  <span className="min-w-0 flex-1 truncate" title={plainMath(h.title)}>{plainMath(h.title)}</span>
                  {named.has(h.line) ? <span className="text-xs text-muted">shareable after the next Publish</span>
                    : <button type="button" className="btn btn-ghost btn-sm" disabled={pending} onClick={() => giveId(h)}>Give it an address</button>}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {note ? <p className="mt-2 text-xs text-muted" role="status">{note}</p> : null}
      </div>
    </details>
  );
}
