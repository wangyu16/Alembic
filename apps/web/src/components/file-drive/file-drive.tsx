"use client";
/**
 * The file drive (docs/specs/v3/file-drive-v3.md, owner 2026-12-10): one place's files and folders, as a small cloud
 * drive. Upload (a button, or files dropped on the list or on a folder; each with its progress; the limit shown);
 * folders (new, open, a path to go up); select (a box per row, all, shift for a range) with a bar of actions; move
 * (drag onto a folder or a crumb, or Move to… — which does everything without dragging); rename; delete (asks; History
 * keeps every version); download (one file, or a zip of the selection); sort and filter. Every change is made on the
 * server, as one change through the one write path; each control answers at once (UI-1…4) and the outcome is said next
 * to the bar. The place says Public or Private on itself, every time (V7).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ChevronRight, FileText, Folder, FolderPlus, Upload } from "lucide-react";
import { driveBaseName, driveParent, privateFileName } from "@alembic/package-contract";
import { LocalDate } from "@/lib/local-time";
import { sizeLabel } from "@/lib/size-label";
import { UploadAreaLabel } from "@/components/upload-area-label";
import type { DriveEntry, DriveItem, DriveOp, DrivePlaceView, DriveResult } from "@/lib/file-drive-types";
import { allFolders, blockedTargets, crumbs, folderLabel, freeUploadName, newFolderPath, rangeKeys, rowsOf, selectedItems, type Row, type SortBy } from "./drive-view";

/** A target big enough for a finger on a phone (44 px), smaller with a mouse. */
const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";
const DRAG_TYPE = "application/x-alembic-drive";

export interface DriveUpload {
  /** Which way the bytes go in (each place's own upload, its checks and its ledger). */
  kind: "private" | "media" | "term";
  limitBytes: number;
  /** What it takes, in a few words ("Any kind of file", "Pictures (PNG, JPEG …)"). */
  hint: string;
}

type Upload = { id: number; name: string; state: "waiting" | "sending" | "added" | "failed"; pct: number; message?: string };
type Dialog =
  | { kind: "move" }
  | { kind: "rename"; item: DriveItem; name: string }
  | { kind: "delete"; items: DriveItem[]; files: number }
  | { kind: "new-folder" }
  | { kind: "ask"; op: DriveOp; ask: NonNullable<DriveResult["ask"]> };

export function FileDrive({ packageId, place, files, others = [], mayAdd, mayChange, upload, action, labelNote, fileExtras, folderExtras, emptyText = "No files yet.", testId = "file-drive" }: {
  packageId: string;
  place: DrivePlaceView;
  files: DriveEntry[];
  /** Other places a selection may go to with Move to… (between Private and a public place: asked first). */
  others?: DrivePlaceView[];
  mayAdd: boolean;
  mayChange: boolean;
  upload: DriveUpload | null;
  action: (op: DriveOp) => Promise<DriveResult>;
  labelNote?: ReactNode;
  fileExtras?: (f: DriveEntry) => ReactNode;
  folderExtras?: (path: string) => ReactNode;
  emptyText?: string;
  testId?: string;
}) {
  const router = useRouter();
  const madeKey = `alembic.drive-folders.${packageId}.${place.key}`;
  const [made, setMade] = useState<string[]>([]);
  useEffect(() => { try { const v = JSON.parse(window.localStorage.getItem(madeKey) ?? "[]") as unknown; if (Array.isArray(v)) setMade(v.filter((x): x is string => typeof x === "string")); } catch { /* none kept */ } }, [madeKey]);
  const keepMade = useCallback((next: string[]) => { setMade(next); try { window.localStorage.setItem(madeKey, JSON.stringify(next)); } catch { /* private browsing: this visit only */ } }, [madeKey]);
  // A new folder is kept on this device only until a file is in it (then the course has it).
  useEffect(() => {
    const still = made.filter((m) => !files.some((f) => f.path.startsWith(`${m}/`)));
    if (still.length !== made.length) keepMade(still);
  }, [files, made, keepMade]);
  const folders = useMemo(() => allFolders(place, files, made), [place, files, made]);
  const [cwd, setCwd] = useState(place.root);
  // The folder open has gone (moved, renamed, its last file deleted): up to the nearest that is still there.
  useEffect(() => {
    if (cwd === place.root || folders.includes(cwd)) return;
    let up = driveParent(cwd);
    while (up.length > place.root.length && !folders.includes(up)) up = driveParent(up);
    setCwd(up.length > place.root.length ? up : place.root);
  }, [cwd, folders, place.root]);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<SortBy>("name");
  const [desc, setDesc] = useState(false);
  const rows = useMemo(() => rowsOf({ place, files, folders, cwd, filter, sort, desc }), [place, files, folders, cwd, filter, sort, desc]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  // What is selected stays only while it is listed.
  useEffect(() => { setSelected((s) => { const keep = new Set([...s].filter((k) => rows.some((r) => r.key === k))); return keep.size === s.size ? s : keep; }); }, [rows]);
  const items = useMemo(() => selectedItems(selected, files, folders, made), [selected, files, folders, made]);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const nextId = useRef(1);
  const picker = useRef<HTMLInputElement>(null);
  const uploading = uploads.some((u) => u.state === "waiting" || u.state === "sending");

  const toggle = (key: string, shift: boolean) => {
    setSelected((s) => {
      const next = new Set(s);
      if (shift && anchor.current) { for (const k of rangeKeys(rows, anchor.current, key)) next.add(k); }
      else if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!shift) anchor.current = key;
  };
  const selectable = rows.filter((r) => !(r.kind === "folder" && r.empty));
  const allOn = selectable.length > 0 && selectable.every((r) => selected.has(r.key));

  /** Run one operation on the server; its words go next to the bar; the list follows (UI-1, UI-3). */
  const run = async (op: DriveOp, words: string) => {
    setBusy(words);
    setOutcome(null);
    try {
      const r = await action(op);
      if (r.ask) { setDialog({ kind: "ask", op, ask: r.ask }); return; }
      // A name refused stays in its box to be corrected; anything else is said next to the bar.
      if (r.ok || op.op !== "rename") setDialog(null);
      setOutcome({ ok: r.ok, message: r.message });
      if (r.ok) { setSelected(new Set()); router.refresh(); }
    } catch {
      setOutcome({ ok: false, message: "Couldn't reach Alembic; nothing was changed. Try again." });
    } finally {
      setBusy(null);
    }
  };

  const moveTo = (to: { place: string; folder: string }, list: DriveItem[] = items) => {
    if (!list.length) return;
    void run({ op: "move", place: place.key, items: list, to }, "Moving…");
  };

  // ---- Upload: each place's own way in, one file after another, each with its progress.
  const patch = (id: number, p: Partial<Upload>) => setUploads((all) => all.map((u) => (u.id === id ? { ...u, ...p } : u)));
  const send = (u: Upload, file: File, folder: string) => new Promise<boolean>((done) => {
    if (!upload) { done(false); return; }
    const x = new XMLHttpRequest();
    const rel = folder === place.root ? "" : folder.slice(place.root.length + 1);
    if (upload.kind === "private") {
      x.open("POST", `/api/private-files/${encodeURIComponent(packageId)}/upload`);
      x.setRequestHeader("x-alembic-name", encodeURIComponent(file.name));
      x.setRequestHeader("x-alembic-replace", "");
      x.setRequestHeader("x-alembic-folder", encodeURIComponent(rel));
    } else if (upload.kind === "term") {
      x.open("POST", `/api/term-files/${encodeURIComponent(packageId)}/upload`);
      x.setRequestHeader("x-alembic-name", encodeURIComponent(file.name));
      x.setRequestHeader("x-alembic-term", encodeURIComponent(place.root.split("/")[1] ?? ""));
      x.setRequestHeader("x-alembic-item", encodeURIComponent(rel));
    } else {
      const taken = new Set(files.filter((f) => driveParent(f.path) === folder).map((f) => driveBaseName(f.path).toLowerCase()));
      x.open("POST", `/workspace/${encodeURIComponent(packageId)}/upload`);
      x.setRequestHeader("x-alembic-path", encodeURIComponent(`${folder}/${freeUploadName(privateFileName(file.name), taken)}`));
      x.setRequestHeader("x-alembic-doc", "");
    }
    x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => { if (e.lengthComputable) patch(u.id, { state: "sending", pct: Math.round((e.loaded / e.total) * 100) }); };
    x.onload = () => {
      let body: { ok?: boolean; message?: string; path?: string } = {};
      try { body = JSON.parse(x.responseText) as typeof body; } catch { /* said below */ }
      const ok = x.status === 200 && !!body.ok;
      const kept = body.path ? driveBaseName(body.path) : file.name;
      patch(u.id, ok
        ? { state: "added", pct: 100, message: kept !== file.name ? `Added as “${kept}” (a file there already had its name); it shows in a few seconds.` : "Added; it shows in a few seconds." }
        : { state: "failed", message: body.message ?? (x.status === 413 ? `It is larger than ${sizeLabel(upload.limitBytes)}, the most a file may be here.` : "It couldn't be added. Try again.") });
      done(ok);
    };
    x.onerror = () => { patch(u.id, { state: "failed", message: "The connection dropped; it wasn't added. Try again." }); done(false); };
    patch(u.id, { state: "sending", pct: 0 });
    x.send(file);
  });
  const add = async (list: File[], folder: string) => {
    if (!list.length || !upload || !mayAdd) return;
    const noFolder = place.fixed && folder === place.root;
    const queued: Array<{ u: Upload; file: File }> = [];
    const lines: Upload[] = list.map((file) => {
      const u: Upload = { id: nextId.current++, name: file.name, state: "waiting", pct: 0 };
      if (noFolder) return { ...u, state: "failed", message: "Open an item’s folder first (or drop the file on one): files here belong to an item." };
      if (file.size === 0) return { ...u, state: "failed", message: "The file is empty." };
      if (file.size > upload.limitBytes) return { ...u, state: "failed", message: `It is ${sizeLabel(file.size)}; a file here may be at most ${sizeLabel(upload.limitBytes)}. Make it smaller (for example, split or compress it) and add it again.` };
      queued.push({ u, file });
      return u;
    });
    setUploads((all) => [...all.filter((x) => x.state === "waiting" || x.state === "sending"), ...lines]);
    let any = false;
    for (const q of queued) any = (await send(q.u, q.file, folder)) || any;
    if (any) router.refresh();
  };
  // While files are being sent, leaving the page would stop them: the browser asks first.
  useEffect(() => {
    if (!uploading) return;
    const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [uploading]);

  // ---- Drag: rows onto a folder or a crumb (same place: no question); files from the computer onto the list or a folder.
  const dragKind = (e: DragEvent) => (e.dataTransfer.types.includes(DRAG_TYPE) ? "rows" : e.dataTransfer.types.includes("Files") ? "files" : null);
  const dropOn = (target: string) => ({
    onDragOver: (e: DragEvent) => { const k = dragKind(e); if ((k === "rows" && mayChange) || (k === "files" && mayAdd && upload)) { e.preventDefault(); e.stopPropagation(); if (over !== target) setOver(target); } },
    onDragLeave: (e: DragEvent) => { if (e.currentTarget === e.target && over === target) setOver(null); },
    onDrop: (e: DragEvent) => {
      const k = dragKind(e);
      if (!k) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(null);
      if (k === "files") { void add([...e.dataTransfer.files], target); return; }
      let dragged: DriveItem[] = [];
      try { dragged = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as DriveItem[]; } catch { dragged = []; }
      if (busy || !dragged.length || blockedTargets(dragged, folders).has(target)) return;
      moveTo({ place: place.key, folder: target }, dragged);
    },
  });
  const dragRow = (r: Row) => ({
    draggable: mayChange && !busy && !(r.kind === "folder" && (r.empty || place.fixed)),
    onDragStart: (e: DragEvent) => {
      // Dragging a row that isn't selected drags that row alone.
      const list = selected.has(r.key) ? items : selectedItems(new Set([r.key]), files, folders, made);
      if (!selected.has(r.key)) setSelected(new Set([r.key]));
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(list));
      e.dataTransfer.effectAllowed = "move";
    },
  });

  // ---- Download: one file by its link; a selection as one zip, made by the server as it is sent.
  const zip = async () => {
    setBusy("Preparing the zip…");
    setOutcome(null);
    try {
      const paths = items.map((x) => (x.kind === "folder" ? `${x.path}/` : x.path));
      const res = await fetch(`/api/drive/${encodeURIComponent(packageId)}/zip`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ place: place.key, paths }) });
      if (!res.ok) {
        let m = "The zip couldn't be made. Try again.";
        try { m = ((await res.json()) as { message?: string }).message ?? m; } catch { /* the words above */ }
        setOutcome({ ok: false, message: m });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1] ? decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition")!)![1]!) : "files.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setOutcome({ ok: true, message: `Downloaded ${res.headers.get("x-alembic-files") ?? "the"} files as one zip.` });
    } catch {
      setOutcome({ ok: false, message: "The connection dropped; the zip wasn't downloaded. Try again." });
    } finally {
      setBusy(null);
    }
  };

  const one = items.length === 1 ? items[0]! : null;
  const oneFile = one?.kind === "file" ? files.find((f) => f.path === one.path) ?? null : null;
  const countFiles = (list: DriveItem[]) => list.reduce((n, x) => n + (x.kind === "file" ? 1 : files.filter((f) => f.path.startsWith(`${x.path}/`)).length), 0);
  const trail = crumbs(place, cwd);
  const disabled = busy !== null;

  return (
    <div className="mt-2" data-testid={testId} data-place={place.key}>
      <UploadAreaLabel variant={place.visibility} testId={`${testId}-label`}>{labelNote}</UploadAreaLabel>

      {/* Where you are, and the way up: each crumb is a place to drop rows on. */}
      <nav aria-label="Folder path" className="mt-3 flex min-w-0 flex-wrap items-center gap-1 text-sm" data-testid="drive-path">
        {trail.map((c, k) => (
          <span key={c.path} className="flex min-w-0 items-center gap-1">
            {k ? <ChevronRight aria-hidden className="size-3.5 shrink-0 text-faint" /> : null}
            <button type="button" onClick={() => setCwd(c.path)} {...dropOn(c.path)} aria-current={c.path === cwd ? "location" : undefined}
              className={`max-w-[16rem] truncate rounded px-1.5 ${TAP} ${c.path === cwd ? "font-medium text-ink" : "text-muted hover:text-accent"} ${over === c.path ? "bg-elevated ring-1 ring-accent" : ""}`}
              data-testid="drive-crumb">{c.label}</button>
          </span>
        ))}
        <span className={`ml-1 rounded border px-1.5 text-[11px] font-semibold uppercase tracking-wide ${place.visibility === "public" ? "border-edge text-ink" : "border-accent text-accent"}`} data-testid="drive-visibility">{place.visibility === "public" ? "Public" : "Private"}</span>
      </nav>

      {/* The tools: add, new folder, filter, sort. */}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        {mayAdd && upload ? (
          <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => picker.current?.click()} disabled={uploading} data-testid="drive-upload">
            <Upload aria-hidden className="size-4" /> {uploading ? "Adding…" : "Add files"}
          </button>
        ) : null}
        {mayAdd && !place.fixed ? (
          <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => setDialog({ kind: "new-folder" })} data-testid="drive-new-folder">
            <FolderPlus aria-hidden className="size-4" /> New folder
          </button>
        ) : null}
        <input value={filter} onChange={(e) => setFilter(e.currentTarget.value)} placeholder="Filter by name…" aria-label="Filter files by name"
          className={`input min-w-0 flex-1 basis-40 py-1 ${TAP}`} data-testid="drive-filter" />
        <label className="flex items-center gap-1 text-muted">
          <span className="sr-only sm:not-sr-only">Sort</span>
          <select value={`${sort}:${desc ? "desc" : "asc"}`} onChange={(e) => { const [s, d] = e.currentTarget.value.split(":"); setSort(s as SortBy); setDesc(d === "desc"); }}
            className={`input py-1 ${TAP}`} aria-label="Sort files" data-testid="drive-sort">
            <option value="name:asc">Name (A–Z)</option>
            <option value="name:desc">Name (Z–A)</option>
            <option value="date:desc">Newest first</option>
            <option value="date:asc">Oldest first</option>
            <option value="size:desc">Largest first</option>
            <option value="size:asc">Smallest first</option>
          </select>
        </label>
        {upload ? <input ref={picker} type="file" multiple className="hidden" tabIndex={-1} aria-hidden onChange={(e) => { const l = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void add(l, cwd); }} /> : null}
      </div>
      {mayAdd && upload ? (
        <p className="mt-1 text-xs text-muted" data-testid="drive-limit">
          <span className="hidden sm:inline">Drop files on the list or on a folder, or use Add files. </span>{upload.hint}, several at once, up to {sizeLabel(upload.limitBytes)} each.
        </p>
      ) : null}

      {uploads.length ? (
        <ul className="mt-2 space-y-1 text-sm" aria-live="polite" data-testid="drive-uploads">
          {uploads.map((u) => (
            <li key={u.id} className={`rounded-md px-3 py-1.5 ${u.state === "failed" ? "notice notice-danger" : u.state === "added" ? "notice notice-ok" : "border border-edge-soft"}`} data-testid="drive-upload-line">
              <span className="font-medium [overflow-wrap:anywhere]">{u.name}</span>{" "}
              <span className="text-muted">{u.state === "waiting" ? "waiting…" : u.state === "sending" ? (u.pct >= 100 ? "keeping it…" : `sending… ${u.pct}%`) : u.message}</span>
              {u.state === "sending" ? <progress className="mt-1 block h-1.5 w-full" max={100} value={u.pct} aria-label={`Sending ${u.name}`} /> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {/* The selection bar: how many, and what can be done with them. */}
      {items.length || busy || outcome ? (
        <div className="sticky top-0 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-edge bg-surface px-3 py-2 text-sm shadow-sm" role="region" aria-label="Selected files" data-testid="drive-bar">
          {items.length ? <span className="font-medium" data-testid="drive-count">{items.length === 1 ? "1 selected" : `${items.length} selected`}</span> : null}
          {items.length && mayChange ? (
            <>
              <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => setDialog({ kind: "move" })} data-testid="drive-move">{busy === "Moving…" ? "Moving…" : "Move to…"}</button>
              {one && !(one.kind === "folder" && place.fixed) ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => setDialog({ kind: "rename", item: one, name: driveBaseName(one.path) })} data-testid="drive-rename">{busy === "Renaming…" ? "Renaming…" : "Rename"}</button> : null}
            </>
          ) : null}
          {oneFile ? <a className={`btn btn-ghost btn-sm ${TAP}`} href={oneFile.href} download={driveBaseName(oneFile.path)} data-testid="drive-download">Download</a> : null}
          {items.length && !oneFile ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => void zip()} data-testid="drive-zip">{busy === "Preparing the zip…" ? "Preparing the zip…" : "Download as zip"}</button> : null}
          {items.length && mayChange && !items.some((x) => x.kind === "folder" && place.fixed) ? <button type="button" className={`btn btn-danger btn-sm ${TAP}`} disabled={disabled} onClick={() => setDialog({ kind: "delete", items, files: countFiles(items) })} data-testid="drive-delete">{busy === "Deleting…" ? "Deleting…" : "Delete"}</button> : null}
          {items.length ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => setSelected(new Set())}>Clear</button> : null}
          {busy ? <span className="text-muted" role="status">{busy}</span> : null}
          {outcome && !busy ? <p className={`basis-full text-sm [overflow-wrap:anywhere] ${outcome.ok ? "text-ok" : "text-warn"}`} role="status" data-testid="drive-outcome">{outcome.message}</p> : null}
        </div>
      ) : null}

      {/* The list: the open folder's folders, then its files (or every match of the filter). */}
      <div {...dropOn(cwd)} className={`mt-3 rounded-lg border ${over === cwd ? "border-accent bg-elevated" : "border-edge-soft"}`} data-testid="drive-list">
        <div className="flex items-center gap-2 border-b border-edge-soft px-2 py-1 text-xs text-muted">
          <label className={`flex items-center gap-2 px-1 ${TAP}`}>
            <input type="checkbox" checked={allOn} disabled={!selectable.length} onChange={() => setSelected(allOn ? new Set() : new Set(selectable.map((r) => r.key)))} className="size-4" data-testid="drive-select-all" />
            <span>{allOn ? "Clear all" : "Select all"}</span>
          </label>
          <span className="ml-auto">{filter ? `${rows.length} found in ${place.label}` : `${rows.filter((r) => r.kind === "file").length} files here`}</span>
        </div>
        {rows.length ? (
          <ul className="divide-y divide-edge-soft">
            {rows.map((r) => (
              <li key={r.key} {...dragRow(r)} {...(r.kind === "folder" ? dropOn(r.path) : {})}
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-sm ${selected.has(r.key) ? "bg-[var(--elevated)]" : ""} ${over === r.path ? "ring-1 ring-inset ring-accent" : ""}`}
                data-testid={r.kind === "folder" ? "drive-folder" : "drive-file"} data-path={r.path}>
                {r.kind === "folder" && r.empty ? (
                  <span className={`flex w-8 items-center justify-center ${TAP}`} aria-hidden />
                ) : (
                  <label className={`flex w-8 items-center justify-center ${TAP}`}>
                    <input type="checkbox" checked={selected.has(r.key)} onChange={() => { /* the click below decides (shift: a range) */ }}
                      onClick={(e) => toggle(r.key, e.shiftKey)} className="size-4" aria-label={`Select ${r.kind === "folder" ? r.label : r.name}`} data-testid="drive-select" />
                  </label>
                )}
                {r.kind === "folder" ? (
                  <>
                    <button type="button" onClick={() => { setCwd(r.path); setFilter(""); }} className={`flex min-w-0 flex-1 basis-48 items-center gap-2 text-left hover:text-accent ${TAP}`} data-testid="drive-open">
                      <Folder aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
                      <span className="min-w-0 truncate font-medium" title={r.label}>{r.label}</span>
                      <span className="shrink-0 text-xs text-muted">{r.empty ? "empty: kept on this device until you add a file" : r.count === 1 ? "1 file" : `${r.count} files`}{r.where ? ` · in ${r.where}` : ""}</span>
                    </button>
                    {r.empty && made.includes(r.path) ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => keepMade(made.filter((m) => m !== r.path && !m.startsWith(`${r.path}/`)))}>Remove</button> : null}
                    {!r.empty ? folderExtras?.(r.path) : null}
                  </>
                ) : (
                  <>
                    <span className="flex min-w-0 flex-1 basis-48 items-center gap-2">
                      {r.entry.thumb
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={r.entry.thumb} alt="" loading="lazy" className="size-10 shrink-0 rounded border border-edge-soft bg-white object-contain" />
                        : <FileText aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />}
                      <span className="min-w-0">
                        <a href={r.entry.href} download={r.name} className="block truncate font-medium hover:text-accent" title={`Download ${r.name}`} data-testid="drive-file-link">{r.name}</a>
                        <span className="block text-xs text-muted">
                          {[r.entry.size !== null ? sizeLabel(r.entry.size) : null, r.where ? `in ${r.where}` : null, r.entry.note ?? null].filter(Boolean).join(" · ")}
                          {r.entry.at ? <> · added <LocalDate at={r.entry.at} /></> : null}
                          {r.entry.history ? <> · <a className="underline" href={r.entry.history}>Versions</a></> : null}
                          {r.entry.before ? <> · <a className="underline" href={r.entry.before}>Before the move</a></> : null}
                        </span>
                      </span>
                    </span>
                    {fileExtras?.(r.entry)}
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 py-4 text-sm text-muted" data-testid="drive-empty">{filter ? "Nothing matches." : cwd === place.root ? emptyText : "This folder is empty."}{mayAdd && upload && !filter ? " Drop files here, or use Add files." : ""}</p>
        )}
      </div>

      {dialog?.kind === "move" ? (
        <MoveDialog place={place} others={others} folders={folders} items={items} busy={busy} onClose={() => setDialog(null)} onMove={(to) => moveTo(to)} />
      ) : null}
      {dialog?.kind === "rename" ? (
        <Modal title={`Rename “${driveBaseName(dialog.item.path)}”`} onClose={() => setDialog(null)} testId="drive-rename-dialog">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void run({ op: "rename", place: place.key, item: dialog.item, name: dialog.name }, "Renaming…"); }}>
            <label className="flex flex-col gap-1">
              <span>New name</span>
              <input value={dialog.name} onChange={(e) => setDialog({ ...dialog, name: e.currentTarget.value })} maxLength={120} autoFocus required
                onFocus={(e) => { const v = e.currentTarget.value; const dot = dialog.item.kind === "file" ? v.lastIndexOf(".") : -1; e.currentTarget.setSelectionRange(0, dot > 0 ? dot : v.length); }}
                className={`input py-1 ${TAP}`} data-testid="drive-rename-input" />
            </label>
            <p className="text-xs text-muted">{dialog.item.kind === "folder" ? "Every file in it moves with it. " : "Its ending stays (it says what kind of file it is). "}Pages that link to {dialog.item.kind === "folder" ? "them" : "it"} are updated in the same change.</p>
            {outcome && !outcome.ok ? <p className="text-sm text-warn" role="status">{outcome.message}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={`btn btn-ghost ${TAP}`} onClick={() => setDialog(null)}>Cancel</button>
              <button type="submit" disabled={disabled} className={`btn btn-primary ${TAP}`} data-testid="drive-rename-save">{busy === "Renaming…" ? "Renaming…" : "Rename"}</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {dialog?.kind === "delete" ? (
        <Modal title={dialog.files === 1 && dialog.items.length === 1 && dialog.items[0]!.kind === "file" ? `Delete “${driveBaseName(dialog.items[0]!.path)}”?` : `Delete ${dialog.files === 1 ? "1 file" : `${dialog.files} files`}?`} onClose={() => setDialog(null)} testId="drive-delete-dialog">
          <p>{dialog.files === 1 ? "It goes" : "They go"} from the course for everyone working on it. Every version is kept: History brings {dialog.files === 1 ? "it" : "them"} back.</p>
          {place.visibility === "public" ? <p className="text-muted">If {dialog.files === 1 ? "it is" : "they are"} on the website now, {dialog.files === 1 ? "it leaves" : "they leave"} at your next Publish.</p> : null}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            {/* Keep them first and focused: Enter alone never deletes. */}
            <button type="button" className={`btn btn-ghost ${TAP}`} onClick={() => setDialog(null)} autoFocus>{dialog.files === 1 ? "Keep it" : "Keep them"}</button>
            <button type="button" className={`btn btn-danger ${TAP}`} disabled={disabled} onClick={() => void run({ op: "delete", place: place.key, items: dialog.items }, "Deleting…")} data-testid="drive-delete-confirm">{busy === "Deleting…" ? "Deleting…" : "Delete"}</button>
          </div>
        </Modal>
      ) : null}
      {dialog?.kind === "new-folder" ? (
        <NewFolderDialog place={place} cwd={cwd} folders={folders} files={files} onClose={() => setDialog(null)}
          onMake={(path) => { keepMade([...made, path]); setCwd(path); setDialog(null); setOutcome({ ok: true, message: `“${driveBaseName(path)}” is open: add files to it. An empty folder is kept on this device until a file is in it.` }); }} />
      ) : null}
      {dialog?.kind === "ask" ? (
        <Modal title={dialog.ask.title} onClose={() => setDialog(null)} testId="drive-ask-dialog">
          {dialog.ask.lines.map((l) => <p key={l} className="[overflow-wrap:anywhere]">{l}</p>)}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" className={`btn btn-ghost ${TAP}`} onClick={() => setDialog(null)} autoFocus>Keep them where they are</button>
            <button type="button" className={`btn btn-primary ${TAP}`} disabled={disabled} onClick={() => void run({ ...(dialog.op as Extract<DriveOp, { op: "move" }>), confirmed: true }, "Moving…")} data-testid="drive-ask-confirm">{busy === "Moving…" ? "Moving…" : dialog.ask.confirm}</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/** A modal dialog (Escape or Cancel closes it), on top of the page. */
function Modal({ title, onClose, children, testId }: { title: string; onClose: () => void; children: ReactNode; testId: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const id = useId();
  return createPortal(
    <dialog ref={ref} onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }} aria-labelledby={id}
      className="panel m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid={testId}>
      <div className="flex flex-col gap-3 p-5">
        <h3 id={id} className="text-base font-medium [overflow-wrap:anywhere]">{title}</h3>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

/** A new folder in the folder open: its name checked here as the server checks it; kept on this device until a file is in it. */
function NewFolderDialog({ place, cwd, folders, files, onClose, onMake }: { place: DrivePlaceView; cwd: string; folders: string[]; files: DriveEntry[]; onClose: () => void; onMake: (path: string) => void }) {
  const [name, setName] = useState("");
  const [why, setWhy] = useState<string | null>(null);
  return (
    <Modal title={`New folder in ${cwd === place.root ? place.label : folderLabel(place, cwd)}`} onClose={onClose} testId="drive-new-folder-dialog">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); const r = newFolderPath(place, cwd, name, folders, files); if (r.ok) onMake(r.path); else setWhy(r.message); }}>
        <label className="flex flex-col gap-1">
          <span>Name</span>
          <input value={name} onChange={(e) => { setName(e.currentTarget.value); setWhy(null); }} maxLength={120} autoFocus required placeholder="e.g. Exams 2025" className={`input py-1 ${TAP}`} data-testid="drive-new-folder-name" />
        </label>
        {why ? <p className="text-sm text-warn" role="status">{why}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={`btn btn-ghost ${TAP}`} onClick={onClose}>Cancel</button>
          <button type="submit" disabled={!name.trim()} className={`btn btn-primary ${TAP}`} data-testid="drive-new-folder-make">Make it</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Move to…: a folder of this place (a tree of choices; its own folders and where it is now can't be chosen), or of
 * another place (marked Public or Private; the move then asks first). Everything a drag does, by keyboard or touch.
 */
function MoveDialog({ place, others, folders, items, busy, onClose, onMove }: {
  place: DrivePlaceView; others: DrivePlaceView[]; folders: string[]; items: DriveItem[]; busy: string | null; onClose: () => void; onMove: (to: { place: string; folder: string }) => void;
}) {
  const blocked = useMemo(() => blockedTargets(items, folders), [items, folders]);
  const hasFolder = items.some((x) => x.kind === "folder");
  const options = useMemo(() => {
    const own = [place.root, ...folders].map((f) => ({ place, folder: f, label: f === place.root ? place.label : folderLabel(place, f), depth: f === place.root ? 0 : f.slice(place.root.length + 1).split("/").length, off: blocked.has(f) || (place.fixed && f === place.root) }));
    const rest = others.flatMap((o) => [o.root, ...o.folders.map((f) => f.path)].map((f) => ({ place: o, folder: f, label: f === o.root ? o.label : folderLabel(o, f), depth: f === o.root ? 0 : 1, off: (o.fixed && f === o.root) || (hasFolder && o.fixed) })));
    return [...own, ...rest];
  }, [place, others, folders, blocked, hasFolder]);
  const first = options.find((o) => !o.off);
  const [pick, setPick] = useState(first ? `${first.place.key}\u0000${first.folder}` : "");
  const chosen = options.find((o) => `${o.place.key}\u0000${o.folder}` === pick);
  const name = useId();
  return (
    <Modal title={items.length === 1 ? `Move “${driveBaseName(items[0]!.path)}” to…` : `Move ${items.length} items to…`} onClose={onClose} testId="drive-move-dialog">
      <fieldset className="flex max-h-[50vh] flex-col overflow-y-auto rounded border border-edge-soft p-1" data-testid="drive-move-choices">
        <legend className="sr-only">Where to</legend>
        {options.map((o, k) => {
          const key = `${o.place.key}\u0000${o.folder}`;
          const head = o.folder === o.place.root;
          return (
            <div key={key}>
              {head && k > 0 ? <div className="mt-2 border-t border-edge-soft pt-2" /> : null}
              <label className={`flex items-center gap-2 rounded px-2 ${TAP} ${o.off ? "text-faint" : "cursor-pointer hover:bg-[var(--elevated)]"}`} style={{ paddingLeft: `${0.5 + o.depth * 1.1}rem` }}>
                <input type="radio" name={name} value={key} checked={pick === key} disabled={o.off} onChange={() => setPick(key)} className="size-4" />
                <Folder aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
                <span className="min-w-0 truncate">{o.label}</span>
                {head ? <span className={`ml-auto shrink-0 rounded border px-1 text-[10px] font-semibold uppercase ${o.place.visibility === "public" ? "border-edge" : "border-accent text-accent"}`}>{o.place.visibility === "public" ? "Public" : "Private"}</span> : null}
              </label>
            </div>
          );
        })}
      </fieldset>
      {chosen && chosen.place.key !== place.key ? (
        <p className="text-xs text-muted">{chosen.place.visibility !== place.visibility ? `That is ${chosen.place.visibility === "public" ? "a public place: they become public" : "Private: they become private"}. You’ll be asked first.` : "Another place of the course."}</p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <button type="button" className={`btn btn-ghost ${TAP}`} onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary ${TAP}`} disabled={!chosen || chosen.off || busy !== null} onClick={() => { if (chosen) onMove({ place: chosen.place.key, folder: chosen.folder }); }} data-testid="drive-move-here">
          {busy === "Moving…" ? "Moving…" : "Move here"}
        </button>
      </div>
    </Modal>
  );
}
