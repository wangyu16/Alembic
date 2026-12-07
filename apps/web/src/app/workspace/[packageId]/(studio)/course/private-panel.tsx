"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ChevronDown, Folder } from "lucide-react";
import { PRIVATE_FILES_FOLDER, STARTER_PRIVATE_FOLDERS, type SourceMarks } from "@alembic/package-contract";
import { LocalDate } from "@/lib/local-time";
import { sizeLabel } from "@/lib/size-label";
import { FoldSection } from "@/components/fold-section";
import { UploadAreaLabel } from "@/components/upload-area-label";
import { SubmitButton } from "../../../submit-button";
import { FilesTaskMenu, type FileTask } from "./files-task-menu";

/** One of the course's private files (not a page): listed with its size and when it was added, to download. */
export interface PrivateFileRow {
  path: string;
  /** Its name in its folder (a deeper file made outside Alembic: the rest of its path). */
  name: string;
  /** Its folder (owner 2026-12-05), or null: Unsorted. */
  folder: string | null;
  /** Deeper than one folder (made outside Alembic): moved, not replaced, from here. */
  nested: boolean;
  size: number | null;
  sha: string;
  /** When it was added here (the upload's own record), if known. */
  at: string | null;
  href: string;
  /** Its versions (History). */
  history: string;
  /** Moved here: its versions from before the move (History of its old place), if known. */
  before: string | null;
}

/** The upload's folder choice for "a new folder" (a folder's name can never hold a slash). */
const NEW_FOLDER = "/new";
/** A folder with at most this many files starts open; a bigger one starts closed (the calmer view), unless it is the only group. */
const OPEN_UP_TO = 5;
/** Folders' open/closed, per course, in this browser. Unsorted is "". */
const foldersKey = (packageId: string) => `alembic.private-folders.${packageId}`;

/** The files by folder: folders by name, Unsorted last. */
function groupByFolder(files: PrivateFileRow[]): Array<{ folder: string | null; files: PrivateFileRow[] }> {
  const by = new Map<string | null, PrivateFileRow[]>();
  for (const f of files) by.set(f.folder, [...(by.get(f.folder) ?? []), f]);
  const named = [...by.keys()].filter((k): k is string => k !== null).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  return [...named.map((folder) => ({ folder, files: by.get(folder)! })), ...(by.has(null) ? [{ folder: null, files: by.get(null)! }] : [])];
}

type Upload = { id: number; name: string; state: "waiting" | "sending" | "added" | "failed"; pct: number; message?: string };

/** A target big enough for a finger on a phone (44 px), smaller with a mouse. */
const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";

/**
 * The Private tab (owner 2026-12-03): the course's private pages with "New private page", and its private files of any
 * kind — drop or choose several at once, each listed with its size and date, to Download, Replace or Delete. Pages open
 * in the editor; files are only ever downloaded. Never published. Files are grouped by folder (owner 2026-12-05: a
 * folder is only a tag, one level), each a group that opens and closes (remembered per course in this browser; a folder
 * of up to five files starts open, a bigger one closed, the only group open), Unsorted last; a new file goes to the folder chosen, and
 * "Move to…" moves one (owner or deputy). When the course type keeps a sources register (contract draft 18), each file
 * and folder offers the type's file tasks (e.g. "Use as a source") and shows a Source mark on what the register names.
 */
export function PrivatePanel({ packageId, show, pages, hasPages, pageCount = 0, exams, examCount = 0, examAction, kinds, files, deleted, mayEdit, mayDelete, limitBytes, startAction, deleteAction, moveAction, fileTasks = [], marks = null }: {
  packageId: string;
  /** One part only, on its own page (course-map-v3 §2: Private → Pages, Exams, Files); none: all three, folded. */
  show?: "pages" | "exams" | "files";
  /** The private pages' links (rendered by the overview). */
  pages: ReactNode;
  hasPages: boolean;
  /** How many private pages (the Pages section's count). */
  pageCount?: number;
  /** The private exams' links (private/exams/: exams and answer keys, never published; owner 2026-12-05). */
  exams?: ReactNode;
  examCount?: number;
  /** Starts an exam page (the overview's startTermPageAction for "exams"). */
  examAction?: (form: FormData) => void | Promise<void>;
  kinds: Array<{ format: string; label: string }>;
  files: PrivateFileRow[];
  /** Files added here and since deleted: each to its History, where an earlier version can be brought back. */
  deleted: Array<{ name: string; folder: string | null; history: string }>;
  mayEdit: boolean;
  mayDelete: boolean;
  limitBytes: number;
  startAction: (form: FormData) => Promise<void>;
  deleteAction: (path: string, sha: string, form: FormData) => Promise<void>;
  moveAction: (path: string, sha: string, form: FormData) => Promise<void>;
  /** The course type's tasks this person may start on a file or folder (scope `files`; only when the type keeps a register). */
  fileTasks?: FileTask[];
  /** What the course type's sources register names, read at the course's head; null: the type keeps none (nothing shows). */
  marks?: SourceMarks | null;
}) {
  const router = useRouter();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const [asking, setAsking] = useState<PrivateFileRow | null>(null);
  const [moving, setMoving] = useState<PrivateFileRow | null>(null);
  const groups = useMemo(() => groupByFolder(files), [files]);
  const folders = useMemo(() => groups.flatMap((g) => (g.folder === null ? [] : [g.folder])), [groups]);
  // Where new files go: Unsorted (""), a folder, or a new one typed (NEW_FOLDER).
  const [target, setTarget] = useState("");
  const [newFolder, setNewFolder] = useState("");
  // A folder chosen that has since gone (its last file moved or deleted): back to Unsorted.
  useEffect(() => { if (target !== "" && target !== NEW_FOLDER && !folders.includes(target)) setTarget(""); }, [folders, target]);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try { const v = JSON.parse(window.localStorage.getItem(foldersKey(packageId)) ?? "{}") as unknown; if (v && typeof v === "object") setOpened(v as Record<string, boolean>); } catch { /* nothing kept: the defaults */ }
  }, [packageId]);
  const remember = (key: string, open: boolean) => setOpened((all) => {
    if (all[key] === open) return all;
    const next = { ...all, [key]: open };
    try { window.localStorage.setItem(foldersKey(packageId), JSON.stringify(next)); } catch { /* private browsing: kept for this visit only */ }
    return next;
  });
  const picker = useRef<HTMLInputElement>(null);
  const replacer = useRef<HTMLInputElement>(null);
  const replacing = useRef<PrivateFileRow | null>(null);
  const nextId = useRef(1);
  const busy = uploads.some((u) => u.state === "waiting" || u.state === "sending");
  const ids = useId();
  const limit = sizeLabel(limitBytes);

  const patch = (id: number, p: Partial<Upload>) => setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...p } : u)));

  /** Send one file (as it is, its name in a header); the server names it, checks it and keeps it. */
  const send = (u: Upload, file: File, replace: PrivateFileRow | null, folder: string) => new Promise<void>((done) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/private-files/${encodeURIComponent(packageId)}/upload`);
    x.setRequestHeader("x-alembic-name", encodeURIComponent(file.name));
    x.setRequestHeader("x-alembic-replace", replace ? encodeURIComponent(replace.path) : "");
    x.setRequestHeader("x-alembic-folder", replace ? "" : encodeURIComponent(folder));
    if (replace) x.setRequestHeader("x-alembic-base-blob", replace.sha);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => { if (e.lengthComputable) patch(u.id, { state: "sending", pct: Math.round((e.loaded / e.total) * 100) }); };
    x.onload = () => {
      let body: { ok?: boolean; message?: string; path?: string } = {};
      try { body = JSON.parse(x.responseText) as typeof body; } catch { /* not JSON: said below */ }
      if (x.status === 200 && body.ok) {
        const kept = body.path?.split("/").pop() ?? file.name;
        const parts = body.path?.split("/") ?? [];
        const into = parts.length === 4 ? ` to “${parts[2]}”` : "";
        if (parts.length === 4) remember(parts[2]!, true); // the folder it went to shows it
        patch(u.id, { state: "added", pct: 100, message: replace ? `Replaced; the new version shows in a few seconds.` : kept !== file.name ? `Added${into} as “${kept}” (a file there already had that name); it shows in the list in a few seconds.` : `Added${into}; it shows in the list in a few seconds.` });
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
    const folder = target === NEW_FOLDER ? newFolder.trim() : target;
    if (!replace && target === NEW_FOLDER && folder === "") {
      setUploads((all) => [...all.filter((x) => x.state === "waiting" || x.state === "sending"), ...list.map((file) => ({ id: nextId.current++, name: file.name, state: "failed" as const, pct: 0, message: "Type the new folder’s name first (or choose a folder), then add the files again." }))]);
      return;
    }
    const queued: Array<{ u: Upload; file: File }> = [];
    const rows: Upload[] = list.map((file) => {
      const u: Upload = { id: nextId.current++, name: replace ? replace.name : file.name, state: "waiting", pct: 0 };
      if (file.size === 0) return { ...u, state: "failed", message: "The file is empty." };
      if (file.size > limitBytes) return { ...u, state: "failed", message: `It is ${sizeLabel(file.size)}; a private file may be at most ${limit}. Make it smaller (for example, split it or compress it) and add it again.` };
      queued.push({ u, file });
      return u;
    });
    setUploads((all) => [...all.filter((x) => x.state === "waiting" || x.state === "sending"), ...rows]);
    for (const q of queued) await send(q.u, q.file, replace, folder);
    if (queued.length) router.refresh();
  }, [limitBytes, limit, packageId, router, target, newFolder]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const pagesBody = (
    <>
      {hasPages ? pages : <p className="mt-2 text-sm text-muted" data-testid="private-empty">No private pages yet.</p>}
      {mayEdit && kinds.length ? (
        <form action={startAction} className="mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="new-private-page">
          <label className="sr-only" htmlFor={`${ids}-kind`}>Kind of page</label>
          <select id={`${ids}-kind`} name="kind" defaultValue={kinds[0]!.format} className={`input py-1 ${TAP}`} data-testid="private-page-kind">
            {kinds.map((k) => <option key={k.format} value={k.format}>{k.label}</option>)}
          </select>
          <input name="title" required maxLength={200} placeholder="Title, e.g. Grading notes" aria-label="Title of the new private page" className={`input min-w-0 flex-1 basis-48 py-1 ${TAP}`} data-testid="private-page-title" />
          <SubmitButton className={`btn btn-ghost btn-sm ${TAP}`} pending="Starting…">✎ New private page</SubmitButton>
        </form>
      ) : null}
    </>
  );
  const examsBody = (
    <>
      <UploadAreaLabel variant="private" testId="private-exams-label" className="mt-1" />
      <p className="mt-1 text-xs text-muted">Exams, quizzes and their answer keys, while you prepare them: private, never published. To give students a past exam to review, add it under This semester → Past exams (public).</p>
      {examCount ? exams : <p className="mt-2 text-sm text-muted" data-testid="private-exams-empty">No exams yet.</p>}
      {mayEdit && examAction ? (
        <form action={examAction} className="mt-3 flex flex-wrap items-center gap-2 text-sm" data-testid="new-private-exam">
          <input name="name" required maxLength={100} placeholder="Midterm 1" aria-label="Name of the exam page" className={`input min-w-0 flex-1 basis-48 py-1 ${TAP}`} />
          <SubmitButton className={`btn btn-ghost btn-sm ${TAP}`} pending="Starting…">✎ New exam page</SubmitButton>
        </form>
      ) : null}
    </>
  );
  const filesBody = (
    <>
        <p className="mt-1 text-xs text-muted" data-testid="private-rule">A page Alembic opens in its editor (a Markdown page, slides or a print page, or its .html file) is listed under Pages, wherever you put it; any other file goes into the folder you choose.</p>
        {mayEdit ? (
          <div
            onDragOver={(e) => { e.preventDefault(); if (!over) setOver(true); }}
            onDragEnter={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }}
            onDrop={onDrop}
            className={`mt-2 flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-5 text-center text-sm transition-colors ${over ? "border-accent bg-elevated" : "border-edge"}`}
            data-testid="private-drop"
          >
            <UploadAreaLabel variant="private" testId="private-files-label" />
            <p><span className="hidden sm:inline">Drag files here, or </span>
              <button type="button" className={`btn btn-ghost btn-sm ${TAP} align-middle`} onClick={() => picker.current?.click()} data-testid="private-choose">Choose files</button>
            </p>
            <div className="flex w-full max-w-md flex-wrap items-center justify-center gap-2" data-testid="private-upload-folder">
              <label htmlFor={`${ids}-folder`} className="text-muted">Into</label>
              <select id={`${ids}-folder`} value={target} onChange={(e) => setTarget(e.currentTarget.value)} className={`input min-w-0 max-w-full flex-1 basis-40 truncate py-1 ${TAP}`} data-testid="private-folder-choice">
                {folders.map((f) => <option key={f} value={f}>{f}</option>)}
                <option value="">Unsorted</option>
                <option value={NEW_FOLDER}>New folder…</option>
              </select>
              {target === NEW_FOLDER ? (
                <input value={newFolder} onChange={(e) => setNewFolder(e.currentTarget.value)} maxLength={60} autoFocus list={`${ids}-starters`}
                  placeholder={folders.length ? "Folder name" : "e.g. Textbooks"} aria-label="New folder’s name" className={`input min-w-0 flex-1 basis-40 py-1 ${TAP}`} data-testid="private-new-folder" />
              ) : null}
            </div>
            <p className="max-w-prose text-xs text-muted" data-testid="private-limit">Any kind of file (PDF, Word, Excel, PowerPoint, data, archives …), several at once, up to {limit} each. Kept with the course, never published.</p>
            <datalist id={`${ids}-starters`}>{folders.length ? null : STARTER_PRIVATE_FOLDERS.map((f) => <option key={f} value={f} />)}</datalist>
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
          <div role="group" className="mt-3 space-y-2" aria-labelledby={`${ids}-files`} data-testid="private-files">
            {groups.map((g) => {
              const key = g.folder ?? "";
              const open = opened[key] ?? (groups.length === 1 || g.files.length <= OPEN_UP_TO);
              const label = g.folder ?? "Unsorted";
              // Only a person's own opening or closing is remembered (not the toggle a browser fires as the page sets it).
              return (
                <details key={key} open={open} onToggle={(e) => { if (e.currentTarget.open !== open) remember(key, e.currentTarget.open); }} className="group/folder rounded-lg border border-edge-soft" data-testid="private-folder" data-folder={key}>
                  <summary className={`flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-1.5 hover:bg-[var(--elevated)] [&::-webkit-details-marker]:hidden ${TAP}`}>
                    <Folder className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.75} aria-hidden />
                    <span className={`min-w-0 truncate font-medium ${g.folder === null ? "text-muted" : ""}`} title={label}>{label}</span>
                    <span className="shrink-0 text-xs text-muted">{g.files.length === 1 ? "1 file" : `${g.files.length} files`}</span>
                    {g.folder !== null && marks?.folders.includes(g.folder) ? <span className="badge badge-accent shrink-0 text-xs" data-testid="source-badge" title="The course type has this folder as a source: every file in it, now and later">Source</span> : null}
                    <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-muted transition-transform duration-200 group-open/folder:rotate-180" strokeWidth={1.75} aria-hidden />
                  </summary>
                  <ul className="divide-y divide-edge-soft border-t border-edge-soft px-3 text-sm">
                    {g.folder !== null && fileTasks.length ? (
                      <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-testid="private-folder-tasks">
                        <span className="text-xs text-muted">The whole folder:</span>
                        <FilesTaskMenu packageId={packageId} path={`${PRIVATE_FILES_FOLDER}/${g.folder}/`} name={`the folder “${g.folder}”`} tasks={fileTasks} />
                      </li>
                    ) : null}
                    {g.files.map((f) => (
                      <li key={f.path} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-testid="private-file">
                        <span className="min-w-0 flex-1 basis-48">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="block truncate font-medium" title={f.name}>{f.name}</span>
                            {marks?.files[f.path] ? <span className="badge badge-accent shrink-0 text-xs" data-testid="source-badge">{marks.files[f.path] === "folder" ? "Source (folder)" : "Source"}</span> : null}
                          </span>
                          <span className="block text-xs text-muted">
                            {f.size !== null ? sizeLabel(f.size) : ""}{f.size !== null && f.at ? " · " : ""}{f.at ? <>added <LocalDate at={f.at} /></> : null}
                          </span>
                        </span>
                        <span className="flex flex-wrap gap-2">
                          <a className={`btn btn-ghost btn-sm ${TAP}`} href={f.href} download={f.name.split("/").pop()} data-testid="private-download" aria-label={`Download ${f.name}`}>Download</a>
                          {mayEdit && !f.nested ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={busy} onClick={() => { replacing.current = f; replacer.current?.click(); }} data-testid="private-replace" aria-label={`Replace ${f.name}`}>Replace</button> : null}
                          <a className={`btn btn-ghost btn-sm ${TAP}`} href={f.history} data-testid="private-versions" aria-label={`Earlier versions of ${f.name}`}>Versions</a>
                          {f.before ? <a className={`btn btn-ghost btn-sm ${TAP}`} href={f.before} data-testid="private-versions-before" aria-label={`Versions of ${f.name} from before it was moved`}>Before the move</a> : null}
                          {mayDelete ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => setMoving(f)} data-testid="private-move" aria-label={`Move ${f.name} to another folder`}>Move to…</button> : null}
                          {mayDelete ? <button type="button" className={`btn btn-danger btn-sm ${TAP}`} onClick={() => setAsking(f)} data-testid="private-delete" aria-label={`Delete ${f.name}`}>Delete</button> : null}
                        </span>
                        {fileTasks.length ? <FilesTaskMenu packageId={packageId} path={f.path} name={f.name} tasks={fileTasks} /> : null}
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </div>
        ) : <p className="mt-3 text-sm text-muted" data-testid="private-files-empty">No files yet.</p>}
        {marks?.missing.length ? (
          <p className="mt-2 text-xs text-muted [overflow-wrap:anywhere]" data-testid="sources-missing">
            Sources no longer here (missing): {marks.missing.map((p) => (p.endsWith("/") ? `the folder “${p.slice(PRIVATE_FILES_FOLDER.length + 1, -1)}”` : `“${p.slice(PRIVATE_FILES_FOLDER.length + 1)}”`)).join(", ")}.
          </p>
        ) : null}
        {deleted.length ? (
          <details className="mt-3 text-sm" data-testid="private-deleted">
            <summary className={`inline-flex cursor-pointer items-center text-muted ${TAP}`}>Deleted files ({deleted.length})</summary>
            <p className="mt-1 text-xs text-muted">Open one to see its versions; Restore brings it back.</p>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {deleted.map((d) => <li key={d.history} className="min-w-0 max-w-full"><a className={`part max-w-full truncate ${TAP}`} href={d.history} title={d.folder ? `${d.folder} / ${d.name}` : d.name}>{d.folder ? <span className="text-muted">{d.folder} / </span> : null}{d.name}</a></li>)}
            </ul>
          </details>
        ) : null}
    </>
  );
  const dialogs = (
    <>
      {asking ? <DeleteQuestion row={asking} action={deleteAction.bind(null, asking.path, asking.sha)} onKeep={() => setAsking(null)} /> : null}
      {moving ? <MoveQuestion row={moving} folders={folders} action={moveAction.bind(null, moving.path, moving.sha)} onKeep={() => setMoving(null)} /> : null}
    </>
  );

  if (show) {
    return (
      <div data-testid={`private-${show}-page`}>
        {show === "files" ? <span id={`${ids}-files`} className="sr-only">Files</span> : null}
        {show === "pages" ? pagesBody : show === "exams" ? examsBody : filesBody}
        {dialogs}
      </div>
    );
  }

  return (
    <>
      <p className="text-sm text-muted">For the people working on this course; never published. <strong className="font-medium text-ink" data-testid="only-private">Only Private is private; everything else is public.</strong></p>

      <FoldSection className="mt-4" title={<span id={`${ids}-pages`}>Pages</span>} count={pageCount ? (pageCount === 1 ? "1 page" : `${pageCount} pages`) : undefined} memory={`alembic.fold.${packageId}.private-pages`} testId="private-pages-section">
      {pagesBody}
      </FoldSection>

      {examAction || examCount ? (
        <div className="mt-5 border-t border-edge-soft pt-4">
          <FoldSection title="Exams" count={examCount ? (examCount === 1 ? "1 page" : `${examCount} pages`) : undefined} memory={`alembic.fold.${packageId}.private-exams`} testId="private-exams-section">
            {examsBody}
          </FoldSection>
        </div>
      ) : null}

      <div className="mt-5 border-t border-edge-soft pt-4">
        <FoldSection title={<span id={`${ids}-files`}>Files</span>} count={files.length ? (files.length === 1 ? "1 file" : `${files.length} files`) : undefined} memory={`alembic.fold.${packageId}.private-files`} testId="private-files-section">
        {filesBody}
        </FoldSection>
      </div>
      {dialogs}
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

/**
 * "Move to…" (owner 2026-12-05): another folder from the list, Unsorted, or a new folder typed (it wins over the list).
 * The file's own place is in the list but can't be chosen (a deeper file's first folder can: it moves up into it).
 */
function MoveQuestion({ row, folders, action, onKeep }: { row: PrivateFileRow; folders: string[]; action: (form: FormData) => Promise<void>; onKeep: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const id = useId();
  const here = row.nested ? undefined : (row.folder ?? "");
  const choices = [...folders.map((f) => ({ value: f, label: f })), { value: "", label: "Unsorted" }];
  const first = choices.find((c) => c.value !== here);
  return createPortal(
    <dialog ref={ref} onClose={onKeep} onCancel={(e) => { e.preventDefault(); onKeep(); }} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-labelledby={id}
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,calc(100vw-2rem))] overflow-y-auto p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="move-private-file-dialog">
      <form action={action} className="flex flex-col gap-3 p-5">
        <h3 id={id} className="text-base font-medium [overflow-wrap:anywhere]">Move “{row.name}”</h3>
        <p className="text-muted">Now in {row.folder ? <>“{row.folder}”</> : "Unsorted"}. A folder is just a group: it goes when its last file goes.</p>
        {first ? (
          <label className="flex flex-col gap-1">
            <span>To</span>
            <select name="folder" defaultValue={first.value} className={`input min-w-0 max-w-full truncate py-1 ${TAP}`} data-testid="move-folder-choice">
              {choices.map((c) => <option key={c.value} value={c.value} disabled={c.value === here}>{c.label}{c.value === here ? " (here now)" : ""}</option>)}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1">
          <span>{first ? "Or a new folder" : "To a new folder"}</span>
          <input name="newFolder" maxLength={60} required={!first} list={`${id}-starters`} placeholder={folders.length ? "Folder name" : "e.g. Textbooks"}
            className={`input min-w-0 py-1 ${TAP}`} data-testid="move-new-folder" />
          <datalist id={`${id}-starters`}>{folders.length ? null : STARTER_PRIVATE_FOLDERS.map((f) => <option key={f} value={f} />)}</datalist>
        </label>
        <p className="text-xs text-muted">Its earlier versions are kept: “Before the move” beside it opens them.</p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className={`btn btn-ghost ${TAP}`} onClick={onKeep}>Keep it here</button>
          <SubmitButton className={`btn btn-primary ${TAP}`} pending="Moving…">Move</SubmitButton>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
