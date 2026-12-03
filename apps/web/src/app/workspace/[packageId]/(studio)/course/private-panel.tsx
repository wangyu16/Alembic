"use client";

import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { LocalDate } from "@/lib/local-time";
import { sizeLabel } from "@/lib/size-label";
import { SubmitButton } from "../../../submit-button";

/** One of the course's private files (not a page): listed with its size and when it was added, to download. */
export interface PrivateFileRow {
  path: string;
  name: string;
  size: number | null;
  sha: string;
  /** When it was added here (the upload's own record), if known. */
  at: string | null;
  href: string;
  /** Its versions (History). */
  history: string;
}

type Upload = { id: number; name: string; state: "waiting" | "sending" | "added" | "failed"; pct: number; message?: string };

/** A target big enough for a finger on a phone (44 px), smaller with a mouse. */
const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";

/**
 * The Private tab (owner 2026-12-03): the course's private pages with "New private page", and its private files of any
 * kind — drop or choose several at once, each listed with its size and date, to Download, Replace or Delete. Pages open
 * in the editor; files are only ever downloaded. Never published.
 */
export function PrivatePanel({ packageId, pages, hasPages, kinds, files, deleted, mayEdit, mayDelete, limitBytes, startAction, deleteAction }: {
  packageId: string;
  /** The private pages' links (rendered by the overview). */
  pages: ReactNode;
  hasPages: boolean;
  kinds: Array<{ format: string; label: string }>;
  files: PrivateFileRow[];
  /** Files added here and since deleted: each to its History, where an earlier version can be brought back. */
  deleted: Array<{ name: string; history: string }>;
  mayEdit: boolean;
  mayDelete: boolean;
  limitBytes: number;
  startAction: (form: FormData) => Promise<void>;
  deleteAction: (path: string, sha: string, form: FormData) => Promise<void>;
}) {
  const router = useRouter();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const [asking, setAsking] = useState<PrivateFileRow | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const replacer = useRef<HTMLInputElement>(null);
  const replacing = useRef<PrivateFileRow | null>(null);
  const nextId = useRef(1);
  const busy = uploads.some((u) => u.state === "waiting" || u.state === "sending");
  const ids = useId();
  const limit = sizeLabel(limitBytes);

  const patch = (id: number, p: Partial<Upload>) => setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...p } : u)));

  /** Send one file (as it is, its name in a header); the server names it, checks it and keeps it. */
  const send = (u: Upload, file: File, replace: PrivateFileRow | null) => new Promise<void>((done) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/private-files/${encodeURIComponent(packageId)}/upload`);
    x.setRequestHeader("x-alembic-name", encodeURIComponent(file.name));
    x.setRequestHeader("x-alembic-replace", replace ? encodeURIComponent(replace.path) : "");
    if (replace) x.setRequestHeader("x-alembic-base-blob", replace.sha);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => { if (e.lengthComputable) patch(u.id, { state: "sending", pct: Math.round((e.loaded / e.total) * 100) }); };
    x.onload = () => {
      let body: { ok?: boolean; message?: string; path?: string } = {};
      try { body = JSON.parse(x.responseText) as typeof body; } catch { /* not JSON: said below */ }
      if (x.status === 200 && body.ok) {
        const kept = body.path?.split("/").pop() ?? file.name;
        patch(u.id, { state: "added", pct: 100, message: replace ? `Replaced; the new version shows in a few seconds.` : kept !== file.name ? `Added as “${kept}” (a file already had that name); it shows in the list in a few seconds.` : "Added; it shows in the list in a few seconds." });
      } else {
        patch(u.id, { state: "failed", message: body.message ?? (x.status === 413 ? `It is larger than ${limit}, the most a private file may be.` : "It couldn't be added. Try again.") });
      }
      done();
    };
    x.onerror = () => { patch(u.id, { state: "failed", message: "The connection dropped; it wasn't added. Try again." }); done(); };
    patch(u.id, { state: "sending", pct: 0 });
    x.send(file);
  });

  /** Several files at once: each checked for size first, then sent one after another (gentle on the course). */
  const add = useCallback(async (list: File[], replace: PrivateFileRow | null = null) => {
    if (!list.length) return;
    const queued: Array<{ u: Upload; file: File }> = [];
    const rows: Upload[] = list.map((file) => {
      const u: Upload = { id: nextId.current++, name: replace ? replace.name : file.name, state: "waiting", pct: 0 };
      if (file.size === 0) return { ...u, state: "failed", message: "The file is empty." };
      if (file.size > limitBytes) return { ...u, state: "failed", message: `It is ${sizeLabel(file.size)}; a private file may be at most ${limit}. Make it smaller (for example, split it or compress it) and add it again.` };
      queued.push({ u, file });
      return u;
    });
    setUploads((all) => [...all.filter((x) => x.state === "waiting" || x.state === "sending"), ...rows]);
    for (const q of queued) await send(q.u, q.file, replace);
    if (queued.length) router.refresh();
  }, [limitBytes, limit, packageId, router]); // eslint-disable-line react-hooks/exhaustive-deps

  // While files are being sent, leaving the page would stop them: the browser asks first.
  useEffect(() => {
    if (!busy) return;
    const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [busy]);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setOver(false);
    if (!mayEdit) return;
    void add([...(e.dataTransfer?.files ?? [])]);
  };

  return (
    <>
      <p className="text-sm text-muted">For the people working on this course; never published.</p>

      <h3 className="mt-4 font-medium" id={`${ids}-pages`}>Pages</h3>
      {hasPages ? pages : <p className="mt-2 text-sm text-muted" data-testid="private-empty">No private pages yet.</p>}
      {mayEdit && kinds.length ? (
        <form action={startAction} className="mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="new-private-page">
          <label className="sr-only" htmlFor={`${ids}-kind`}>Kind of page</label>
          <select id={`${ids}-kind`} name="kind" defaultValue={kinds[0]!.format} className={`input py-1 ${TAP}`} data-testid="private-page-kind">
            {kinds.map((k) => <option key={k.format} value={k.format}>{k.label}</option>)}
          </select>
          <input name="title" required maxLength={200} placeholder="Title, e.g. Grading notes" aria-label="Title of the new private page" className={`input min-w-0 flex-1 basis-48 py-1 ${TAP}`} data-testid="private-page-title" />
          <SubmitButton className={`btn btn-ghost btn-sm ${TAP}`} pending="Starting…">New private page</SubmitButton>
        </form>
      ) : null}

      <div className="mt-5 border-t border-edge-soft pt-4">
        <h3 className="font-medium" id={`${ids}-files`}>Files</h3>
        {mayEdit ? (
          <div
            onDragOver={(e) => { e.preventDefault(); if (!over) setOver(true); }}
            onDragEnter={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }}
            onDrop={onDrop}
            className={`mt-2 flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-5 text-center text-sm transition-colors ${over ? "border-accent bg-elevated" : "border-edge"}`}
            data-testid="private-drop"
          >
            <p><span className="hidden sm:inline">Drag files here, or </span>
              <button type="button" className={`btn btn-ghost btn-sm ${TAP} align-middle`} onClick={() => picker.current?.click()} data-testid="private-choose">Choose files</button>
            </p>
            <p className="max-w-prose text-xs text-muted" data-testid="private-limit">Any kind of file (PDF, Word, Excel, PowerPoint, data, archives …), several at once, up to {limit} each. Kept with the course, never published.</p>
            <input ref={picker} type="file" multiple className="hidden" tabIndex={-1} aria-hidden onChange={(e) => { const l = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void add(l); }} />
          </div>
        ) : null}
        <input ref={replacer} type="file" className="hidden" tabIndex={-1} aria-hidden onChange={(e) => { const l = [...(e.currentTarget.files ?? [])].slice(0, 1); e.currentTarget.value = ""; const r = replacing.current; replacing.current = null; if (r) void add(l, r); }} />

        {uploads.length ? (
          <ul className="mt-3 space-y-1.5 text-sm" aria-live="polite" data-testid="private-uploads">
            {uploads.map((u) => (
              <li key={u.id} className={`rounded-md px-3 py-2 ${u.state === "failed" ? "notice notice-danger" : u.state === "added" ? "notice notice-ok" : "border border-edge-soft"}`} data-testid="private-upload">
                <span className="font-medium [overflow-wrap:anywhere]">{u.name}</span>{" "}
                <span className="text-muted">
                  {u.state === "waiting" ? "waiting…" : u.state === "sending" ? (u.pct >= 100 ? "keeping it…" : `sending… ${u.pct}%`) : u.message}
                </span>
                {u.state === "sending" ? <progress className="mt-1 block h-1.5 w-full" max={100} value={u.pct} aria-label={`Sending ${u.name}`} /> : null}
              </li>
            ))}
          </ul>
        ) : null}

        {files.length ? (
          <ul className="mt-3 divide-y divide-edge-soft text-sm" aria-labelledby={`${ids}-files`} data-testid="private-files">
            {files.map((f) => (
              <li key={f.path} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-testid="private-file">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block font-medium [overflow-wrap:anywhere]">{f.name}</span>
                  <span className="block text-xs text-muted">
                    {f.size !== null ? sizeLabel(f.size) : ""}{f.size !== null && f.at ? " · " : ""}{f.at ? <>added <LocalDate at={f.at} /></> : null}
                  </span>
                </span>
                <span className="flex flex-wrap gap-2">
                  <a className={`btn btn-ghost btn-sm ${TAP}`} href={f.href} download={f.name} data-testid="private-download" aria-label={`Download ${f.name}`}>Download</a>
                  {mayEdit ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={busy} onClick={() => { replacing.current = f; replacer.current?.click(); }} data-testid="private-replace" aria-label={`Replace ${f.name}`}>Replace</button> : null}
                  <a className={`btn btn-ghost btn-sm ${TAP}`} href={f.history} data-testid="private-versions" aria-label={`Earlier versions of ${f.name}`}>Versions</a>
                  {mayDelete ? <button type="button" className={`btn btn-danger btn-sm ${TAP}`} onClick={() => setAsking(f)} data-testid="private-delete" aria-label={`Delete ${f.name}`}>Delete</button> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-3 text-sm text-muted" data-testid="private-files-empty">No files yet.</p>}
        {deleted.length ? (
          <details className="mt-3 text-sm" data-testid="private-deleted">
            <summary className={`inline-flex cursor-pointer items-center text-muted ${TAP}`}>Deleted files ({deleted.length})</summary>
            <p className="mt-1 text-xs text-muted">Open one to see its versions; Restore brings it back.</p>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {deleted.map((d) => <li key={d.history}><a className={`part ${TAP}`} href={d.history}>{d.name}</a></li>)}
            </ul>
          </details>
        ) : null}
      </div>
      {asking ? <DeleteQuestion row={asking} action={deleteAction.bind(null, asking.path, asking.sha)} onKeep={() => setAsking(null)} /> : null}
    </>
  );
}

/** The confirmation before a private file is deleted (History keeps its versions). */
function DeleteQuestion({ row, action, onKeep }: { row: PrivateFileRow; action: (form: FormData) => Promise<void>; onKeep: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const id = useId();
  return createPortal(
    <dialog ref={ref} onClose={onKeep} onCancel={(e) => { e.preventDefault(); onKeep(); }} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-labelledby={id}
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,calc(100vw-2rem))] overflow-y-auto p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="delete-private-file-dialog">
      <form action={action} className="flex flex-col gap-3 p-5">
        <input type="hidden" name="confirmed" value="yes" />
        <h3 id={id} className="text-base font-medium [overflow-wrap:anywhere]">Delete “{row.name}”?</h3>
        <p>It goes from the course for everyone working on it. Its versions are kept: it is listed under Deleted files, where it can be brought back.</p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {/* Keep it first and focused: Enter alone never deletes. */}
          <button type="button" className={`btn btn-ghost ${TAP}`} onClick={onKeep} autoFocus>Keep it</button>
          <SubmitButton className={`btn btn-danger ${TAP}`} pending="Deleting…">Delete file</SubmitButton>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
