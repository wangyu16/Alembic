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
import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, FileText, Folder, FolderPlus, Upload } from "lucide-react";
import { driveBaseName, driveParent, privateFileName } from "@alembic/package-contract";
import { LocalDate } from "@/lib/local-time";
import { sizeLabel } from "@/lib/size-label";
import { UploadAreaLabel } from "@/components/upload-area-label";
import type { DriveEntry, DriveItem, DriveOp, DrivePlaceView, DriveResult } from "@/lib/file-drive-types";
import { allFolders, blockedTargets, crumbs, deleteRefusal, deleteTitle, dropTargetOf, filesHere, folderLabel, folderParam, freeUploadName, moveChoices, newFolderPath, rangeKeys, readSort, relOf, renameProblem, rowsOf, selectedItems, type Row, type SortBy } from "./drive-view";
import { useLanding, type QueueLook } from "./use-landing";
import { returnFocus } from "./focus-return";

/** A target big enough for a finger on a phone (44 px), smaller with a mouse. */
const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";
const DRAG_TYPE = "application/x-alembic-drive";
/** How long a change that has landed waits for the list to show it before its words are said anyway (ms). */
const SETTLE_MS = 10_000;
/** A link in a row's small print: at least 24 px tall (44 with a finger). */
const SMALL_LINK = "inline-flex min-h-6 items-center underline pointer-coarse:min-h-11";

export interface DriveUpload {
  /** Which way the bytes go in (each place's own upload, its checks and its ledger). */
  kind: "private" | "media" | "term";
  limitBytes: number;
  /** What it takes, in a few words ("Any kind of file", "Pictures (PNG, JPEG …)"). */
  hint: string;
}

/** One file being added, with the folder it goes into (its line shows there only once it has finished or failed). */
type Upload = { id: number; name: string; folder: string; state: "waiting" | "sending" | "added" | "failed"; pct: number; message?: string; path?: string };
/** A file sent and on its way into the course: listed at once as "Adding…" until the course has it. */
type Arriving = { path: string; size: number; upload: number };
type Dialog =
  | { kind: "move" }
  | { kind: "rename"; item: DriveItem; name: string }
  | { kind: "delete"; items: DriveItem[]; files: number }
  | { kind: "new-folder" }
  | { kind: "ask"; op: DriveOp; ask: NonNullable<DriveResult["ask"]> };

export function FileDrive({ packageId, place, files, others = [], mayAdd, mayChange, upload, action, labelNote, fileExtras, folderExtras, emptyText = "No files yet.", testId = "file-drive", look }: {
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
  /** How a change on its way is watched (tests give their own). */
  look?: QueueLook;
}) {
  const router = useRouter();
  const watch = useLanding(packageId, look);
  const madeKey = `alembic.drive-folders.${packageId}.${place.key}`;
  const [made, setMade] = useState<string[]>([]);
  const [madeRead, setMadeRead] = useState(false);
  useEffect(() => {
    try { const v = JSON.parse(window.localStorage.getItem(madeKey) ?? "[]") as unknown; if (Array.isArray(v)) setMade(v.filter((x): x is string => typeof x === "string")); } catch { /* none kept */ }
    setMadeRead(true);
  }, [madeKey]);
  const keepMade = useCallback((next: string[]) => { setMade(next); try { window.localStorage.setItem(madeKey, JSON.stringify(next)); } catch { /* private browsing: this visit only */ } }, [madeKey]);
  // A new folder is kept on this device only until a file is in it (then the course has it).
  useEffect(() => {
    const still = made.filter((m) => !files.some((f) => f.path.startsWith(`${m}/`)));
    if (still.length !== made.length) keepMade(still);
  }, [files, made, keepMade]);
  const folders = useMemo(() => allFolders(place, files, made), [place, files, made]);
  // The open folder is in the address (?folder=Exams/2025): a reload keeps it, and the browser's Back goes up a level
  // (each folder opened is a step in the browser's history; the page is never read again for it).
  const param = folderParam(place);
  /** A folder change the drive made itself (the open folder went away): what was just said stays. */
  const quietMove = useRef<string | null>(null);
  const search = useSearchParams();
  const cwd = relOf(place, search?.get(param) ?? null);
  const setCwd = useCallback((path: string, how: "push" | "replace" = "push") => {
    const url = new URL(window.location.href);
    if (path === place.root) url.searchParams.delete(param);
    else url.searchParams.set(param, path.slice(place.root.length + 1));
    if (url.href === window.location.href) return;
    if (how === "push") window.history.pushState({ driveSteps: true }, "", url);
    else { quietMove.current = path; window.history.replaceState({ ...(window.history.state ?? {}), driveSteps: true }, "", url); }
  }, [param, place.root]);
  // Opened at a folder (a link, a reload of an address from elsewhere): its parents become the steps Back goes through.
  useEffect(() => {
    if (cwd === place.root || (window.history.state as { driveSteps?: boolean } | null)?.driveSteps) return;
    const chain: string[] = [];
    for (let up = driveParent(cwd); up.length > place.root.length; up = driveParent(up)) chain.unshift(up);
    setCwd(place.root, "replace");
    for (const f of chain) setCwd(f);
    setCwd(cwd);
    // Once, for the address the page was opened at.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The folder open has gone (moved, renamed, its last file deleted): up to the nearest that is still there.
  // (Only once this device's new folders are read: an address that opens one is kept.)
  useEffect(() => {
    if (!madeRead || cwd === place.root || folders.includes(cwd)) return;
    let up = driveParent(cwd);
    while (up.length > place.root.length && !folders.includes(up)) up = driveParent(up);
    setCwd(up.length > place.root.length ? up : place.root, "replace");
  }, [madeRead, cwd, folders, place.root, setCwd]);
  const [filter, setFilter] = useState("");
  // The sort chosen is kept for this place, on this device.
  const sortKey = `alembic.drive-sort.${packageId}.${place.key}`;
  const [{ sort, desc }, setSortBy] = useState<{ sort: SortBy; desc: boolean }>({ sort: "name", desc: false });
  useEffect(() => { try { setSortBy(readSort(window.localStorage.getItem(sortKey))); } catch { /* the default */ } }, [sortKey]);
  const chooseSort = (v: string) => { const next = readSort(v); setSortBy(next); try { window.localStorage.setItem(sortKey, `${next.sort}:${next.desc ? "desc" : "asc"}`); } catch { /* this visit only */ } };
  const [arriving, setArriving] = useState<Arriving[]>([]);
  const arrivingNow = useRef(arriving);
  arrivingNow.current = arriving;
  // A file the course has now is no longer "on its way".
  useEffect(() => { setArriving((a) => { const keep = a.filter((x) => !files.some((f) => f.path === x.path)); return keep.length === a.length ? a : keep; }); }, [files]);
  const rows = useMemo(() => rowsOf({ place, files, folders, cwd, filter, sort, desc, arriving: arriving.map((a) => ({ path: a.path, size: a.size })) }), [place, files, folders, cwd, filter, sort, desc, arriving]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  // What is selected stays only while it is listed.
  useEffect(() => { setSelected((s) => { const keep = new Set([...s].filter((k) => rows.some((r) => r.key === k))); return keep.size === s.size ? s : keep; }); }, [rows]);
  const items = useMemo(() => selectedItems(selected, files, folders, made), [selected, files, folders, made]);
  const [dialog, setDialogState] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** While a change is on its way: what the bar says (the server's words), the button keeping its busy words. */
  const [busyNote, setBusyNote] = useState<string | null>(null);
  /** An outcome line; `folder`: a hint about that folder (it goes once a file is in it). */
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string; folder?: string } | null>(null);
  // What happened is said only once the list shows it (2026-12-10: "Moved…" said while the rows were still the old
  // ones): a change that has landed waits for the page's next reading of the files, then says it; the busy words stay
  // until then. (No reading within a while: said anyway, and the page read once more.)
  const [settle, setSettle] = useState<{ sig: string; outcome: { ok: boolean; message: string } } | null>(null);
  const filesSig = useMemo(() => files.map((f) => `${f.path}\u0000${f.sha}`).join("\n"), [files]);
  const sigNow = useRef(filesSig);
  sigNow.current = filesSig;
  const said = useCallback((o: { ok: boolean; message: string }) => { setSettle(null); setBusy(null); setBusyNote(null); if (o.ok) setSelected(new Set()); setOutcome(o); }, []);
  useEffect(() => { if (settle && filesSig !== settle.sig) said(settle.outcome); }, [filesSig, settle, said]);
  useEffect(() => {
    if (!settle) return;
    const t = setTimeout(() => { said(settle.outcome); router.refresh(); }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [settle, said, router]);
  // A hint about a new folder ("is open: add files to it") goes once a file is in it.
  useEffect(() => {
    if (outcome?.folder && files.some((f) => f.path.startsWith(`${outcome.folder}/`))) setOutcome(null);
  }, [files, outcome]);
  // A refusal said inside the dialog that caused it (a name to correct): never carried into the next dialog or kept
  // after Cancel; the outcome line next to the bar is cleared when a dialog opens and when another folder is opened.
  const [dialogError, setDialogError] = useState<string | null>(null);
  const setDialog = (d: Dialog | null) => { setDialogError(null); if (d) setOutcome(null); setDialogState(d); };
  const [over, setOver] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const nextId = useRef(1);
  const picker = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The selection bar: where the focus goes after a dialog whose button has gone (its outcome is said there). */
  const barRef = useRef<HTMLDivElement>(null);
  const uploading = uploads.some((u) => u.state === "waiting" || u.state === "sending");
  // Another folder opened: what was said about the last one goes (uploads still on their way stay).
  const shownAt = useRef(cwd);
  useEffect(() => {
    if (shownAt.current === cwd) return;
    shownAt.current = cwd;
    if (quietMove.current === cwd) { quietMove.current = null; return; }
    setOutcome(null);
    setUploads((all) => all.filter((u) => u.state === "waiting" || u.state === "sending" || (u.state === "added" && arriving.some((a) => a.upload === u.id))));
  }, [cwd, arriving]);
  // An upload's line shows in its own folder only (an error never carries into another folder; one still being sent
  // shows wherever the person is).
  const shownUploads = uploads.filter((u) => u.folder === cwd || u.state === "waiting" || u.state === "sending");
  // An upload line goes once its file is listed (it says nothing more than the list then).
  useEffect(() => {
    setUploads((all) => { const keep = all.filter((u) => !(u.state === "added" && u.path && files.some((f) => f.path === u.path))); return keep.length === all.length ? all : keep; });
  }, [files]);

  const toggle = (key: string, shift: boolean) => {
    // The next action clears the last outcome line (a selection changed, an upload, another folder).
    if (!settle) setOutcome(null);
    setSelected((s) => {
      const next = new Set(s);
      if (shift && anchor.current) { for (const k of rangeKeys(rows, anchor.current, key)) next.add(k); }
      else if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!shift) anchor.current = key;
  };
  const selectable = rows.filter((r) => !(r.kind === "folder" && r.empty) && !r.arriving);
  const allOn = selectable.length > 0 && selectable.every((r) => selected.has(r.key));

  /**
   * Run one operation on the server (UI-1, UI-3, UI-4): its busy words at once; a refusal said next to the bar (a
   * rename's in its dialog); a change that is made is said only once the list shows it (`settle`), the busy words
   * staying until then.
   */
  const run = async (op: DriveOp, words: string) => {
    setBusy(words);
    setBusyNote(null);
    setOutcome(null);
    setDialogError(null);
    let waiting = false;
    try {
      const r = await action(op);
      if (r.ask) { setDialog({ kind: "ask", op, ask: r.ask }); return; }
      // A name refused stays in its box to be corrected (said there only); anything else is said next to the bar.
      if (!r.ok && op.op === "rename") { setDialogError(r.message); return; }
      setDialog(null);
      if (!r.ok) { setOutcome({ ok: false, message: r.message }); return; }
      waiting = true;
      if (r.pending && r.syncId) {
        setBusyNote(r.message);
        watch(r.syncId, (st) => {
          if (st === "done") setSettle({ sig: sigNow.current, outcome: { ok: true, message: r.done ?? r.message } });
          else said({ ok: false, message: "The course didn't take that change; nothing was changed. Look again, then try." });
        });
      } else {
        // Landed already: the page is read again now, and the words wait for it.
        setSettle({ sig: sigNow.current, outcome: { ok: true, message: r.message } });
        router.refresh();
      }
    } catch {
      waiting = false;
      setOutcome({ ok: false, message: "Couldn't reach Alembic; nothing was changed. Try again." });
    } finally {
      if (!waiting) setBusy(null);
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
      const taken = new Set([...files.map((f) => f.path), ...arrivingNow.current.map((a) => a.path)].filter((p) => driveParent(p) === folder).map((p) => driveBaseName(p).toLowerCase()));
      x.open("POST", `/workspace/${encodeURIComponent(packageId)}/upload`);
      x.setRequestHeader("x-alembic-path", encodeURIComponent(`${folder}/${freeUploadName(privateFileName(file.name), taken)}`));
      x.setRequestHeader("x-alembic-doc", "");
    }
    x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => { if (e.lengthComputable) patch(u.id, { state: "sending", pct: Math.round((e.loaded / e.total) * 100) }); };
    x.onload = () => {
      let body: { ok?: boolean; message?: string; path?: string; syncId?: string } = {};
      try { body = JSON.parse(x.responseText) as typeof body; } catch { /* said below */ }
      const ok = x.status === 200 && !!body.ok;
      const kept = body.path ? driveBaseName(body.path) : file.name;
      patch(u.id, ok
        ? { state: "added", pct: 100, message: kept !== file.name ? `Adding as “${kept}” (a file there already had its name)…` : "Adding…", ...(body.path ? { path: body.path } : {}) }
        : { state: "failed", message: body.message ?? (x.status === 413 ? `It is larger than ${sizeLabel(upload.limitBytes)}, the most a file may be here.` : "It couldn't be added. Try again.") });
      // Listed at once as "Adding…"; the page is read again the moment the course has it.
      if (ok && body.path) {
        const path = body.path;
        setArriving((a) => [...a.filter((x) => x.path !== path), { path, size: file.size, upload: u.id }]);
        if (body.syncId) watch(`sync:${body.syncId}`, (st) => {
          if (st === "done") return;
          setArriving((a) => a.filter((x) => x.path !== path));
          patch(u.id, { state: "failed", message: "The course didn't take it; it wasn't added. Try again." });
        });
      }
      done(ok);
    };
    x.onerror = () => { patch(u.id, { state: "failed", message: "The connection dropped; it wasn't added. Try again." }); done(false); };
    patch(u.id, { state: "sending", pct: 0 });
    x.send(file);
  });
  const add = async (list: File[], folder: string) => {
    if (!list.length || !upload || !mayAdd) return;
    if (!settle) setOutcome(null);
    const noFolder = place.fixed && folder === place.root;
    const queued: Array<{ u: Upload; file: File }> = [];
    const lines: Upload[] = list.map((file) => {
      const u: Upload = { id: nextId.current++, name: file.name, folder, state: "waiting", pct: 0 };
      if (noFolder) return { ...u, state: "failed", message: "Open an item’s folder first (or drop the file on one): files here belong to an item." };
      if (file.size === 0) return { ...u, state: "failed", message: "The file is empty." };
      if (file.size > upload.limitBytes) return { ...u, state: "failed", message: `It is ${sizeLabel(file.size)}; a file here may be at most ${sizeLabel(upload.limitBytes)}. Make it smaller (for example, split or compress it) and add it again.` };
      queued.push({ u, file });
      return u;
    });
    setUploads((all) => [...all.filter((x) => x.state === "waiting" || x.state === "sending" || (x.state === "added" && arrivingNow.current.some((a) => a.upload === x.id))), ...lines]);
    for (const q of queued) await send(q.u, q.file, folder);
  };

  // While files are being sent, leaving the page would stop them: the browser asks first.
  useEffect(() => {
    if (!uploading) return;
    const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [uploading]);

  // ---- Drag: rows onto a folder or a crumb (same place: no question); files from the computer onto the list or a folder.
  // The target is always the element under the pointer at the drop (its `data-drop`), never a highlight left from
  // before; a file row is no target for rows (nothing moves). Dragging never changes the selection: the bar would
  // appear and push the list down under the pointer (2026-12-10: a drop on an empty folder landed on the row above).
  const dragKind = (e: DragEvent) => (e.dataTransfer.types.includes(DRAG_TYPE) ? "rows" : e.dataTransfer.types.includes("Files") ? "files" : null);
  const accepts = (e: DragEvent) => { const k = dragKind(e); return (k === "rows" && mayChange && !busy) || (k === "files" && mayAdd && !!upload) ? k : null; };
  const dragged = useRef<DriveItem[]>([]);
  const dropZone = {
    onDragOver: (e: DragEvent) => {
      const k = accepts(e);
      if (!k) return;
      const t = dropTargetOf(e.target, k, cwd);
      e.preventDefault();
      e.dataTransfer.dropEffect = t === null || (k === "rows" && blockedTargets(dragged.current, folders).has(t)) ? "none" : k === "rows" ? "move" : "copy";
      const show = t !== null && !(k === "rows" && blockedTargets(dragged.current, folders).has(t)) ? t : null;
      if (over !== show) setOver(show);
    },
    onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) setOver(null); },
    onDrop: (e: DragEvent) => {
      const k = accepts(e);
      setOver(null);
      if (!k) return;
      e.preventDefault();
      const target = dropTargetOf(e.target, k, cwd);
      if (target === null) return;
      if (k === "files") { void add([...e.dataTransfer.files], target); return; }
      let list: DriveItem[] = [];
      try { list = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as DriveItem[]; } catch { list = []; }
      if (busy || !list.length || blockedTargets(list, folders).has(target)) return;
      moveTo({ place: place.key, folder: target }, list);
    },
  };
  const dragRow = (r: Row) => ({
    draggable: mayChange && !busy && !r.arriving && !(r.kind === "folder" && (r.empty || place.fixed)),
    onDragStart: (e: DragEvent) => {
      // Dragging a row that isn't selected drags that row alone (the selection stays as it is).
      const list = selected.has(r.key) ? items : selectedItems(new Set([r.key]), files, folders, made);
      dragged.current = list;
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(list));
      e.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => { dragged.current = []; setOver(null); },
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

  /** Delete: refused at once, before the confirm dialog, when a page uses a file (D5); asked of the server when this place doesn't know. */
  const askDelete = async () => {
    const list = items;
    const n = countFiles(list);
    const known = deleteRefusal(list, files);
    if (known.state === "refused") { setOutcome({ ok: false, message: known.message }); return; }
    if (known.state === "unknown") {
      setBusy("Checking…");
      setOutcome(null);
      try {
        const r = await action({ op: "delete", place: place.key, items: list, check: true });
        if (!r.ok) { setOutcome({ ok: false, message: r.message }); return; }
      } catch {
        setOutcome({ ok: false, message: "Couldn't reach Alembic; nothing was changed. Try again." });
        return;
      } finally {
        setBusy(null);
      }
    }
    setDialog({ kind: "delete", items: list, files: n });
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
            <button type="button" onClick={() => setCwd(c.path)} {...dropZone} data-drop={c.path} aria-current={c.path === cwd ? "location" : undefined}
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
          <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => setDialog({ kind: "new-folder" })} data-testid="drive-new-folder" data-return-focus={`${testId}:new-folder`}>
            <FolderPlus aria-hidden className="size-4" /> New folder
          </button>
        ) : null}
        <input value={filter} onChange={(e) => setFilter(e.currentTarget.value)} placeholder="Filter by name…" aria-label="Filter files by name"
          className={`input min-w-0 flex-1 basis-40 py-1 ${TAP}`} data-testid="drive-filter" />
        <label className="flex items-center gap-1 text-muted">
          <span className="sr-only sm:not-sr-only">Sort</span>
          <select value={`${sort}:${desc ? "desc" : "asc"}`} onChange={(e) => chooseSort(e.currentTarget.value)}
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

      {shownUploads.length ? (
        <ul className="mt-2 space-y-1 text-sm" aria-live="polite" data-testid="drive-uploads">
          {shownUploads.map((u) => (
            <li key={u.id} className={`rounded-md px-3 py-1.5 ${u.state === "failed" ? "notice notice-danger" : u.state === "added" ? "notice notice-ok" : "border border-edge-soft"}`} data-testid="drive-upload-line">
              <span className="font-medium [overflow-wrap:anywhere]">{u.name}</span>{" "}
              <span className="text-muted">{u.state === "waiting" ? "waiting…" : u.state === "sending" ? (u.pct >= 100 ? "keeping it…" : `sending… ${u.pct}%`) : u.message}</span>
              {u.state === "failed" ? <button type="button" className={`btn btn-ghost btn-sm ml-2 ${TAP}`} onClick={() => setUploads((all) => all.filter((x) => x.id !== u.id))} aria-label={`Dismiss the message about ${u.name}`}>Dismiss</button> : null}
              {u.state === "sending" ? <progress className="mt-1 block h-1.5 w-full" max={100} value={u.pct} aria-label={`Sending ${u.name}`} /> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {/* The selection bar: how many, and what can be done with them. */}
      {items.length || busy || outcome ? (
        <div ref={barRef} tabIndex={-1} className="sticky top-0 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-edge bg-surface px-3 py-2 text-sm shadow-sm outline-none" role="region" aria-label="Selected files" data-testid="drive-bar">
          {items.length ? <span className="font-medium" data-testid="drive-count">{items.length === 1 ? "1 selected" : `${items.length} selected`}</span> : null}
          {items.length && mayChange ? (
            <>
              <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => setDialog({ kind: "move" })} data-testid="drive-move" data-return-focus={`${testId}:move`}>{busy === "Moving…" ? "Moving…" : "Move to…"}</button>
              {one && !(one.kind === "folder" && place.fixed) ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => setDialog({ kind: "rename", item: one, name: driveBaseName(one.path) })} data-testid="drive-rename" data-return-focus={`${testId}:rename`}>{busy === "Renaming…" ? "Renaming…" : "Rename"}</button> : null}
            </>
          ) : null}
          {oneFile ? <a className={`btn btn-ghost btn-sm ${TAP}`} href={oneFile.href} download={driveBaseName(oneFile.path)} data-testid="drive-download">Download</a> : null}
          {items.length && !oneFile ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => void zip()} data-testid="drive-zip">{busy === "Preparing the zip…" ? "Preparing the zip…" : "Download as zip"}</button> : null}
          {items.length && mayChange && !items.some((x) => x.kind === "folder" && place.fixed) ? <button type="button" className={`btn btn-danger btn-sm ${TAP}`} disabled={disabled} onClick={() => void askDelete()} data-testid="drive-delete" data-return-focus={`${testId}:delete`}>{busy === "Deleting…" ? "Deleting…" : busy === "Checking…" ? "Checking…" : "Delete"}</button> : null}
          {items.length ? <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={disabled} onClick={() => { setOutcome(null); setSelected(new Set()); }}>Clear</button> : null}
          {busy ? <span className="text-muted [overflow-wrap:anywhere]" role="status" data-testid="drive-busy">{busyNote ?? busy}</span> : null}
          {outcome && !busy ? <p className={`basis-full text-sm [overflow-wrap:anywhere] ${outcome.ok ? "text-ok" : "text-warn"}`} role="status" data-testid="drive-outcome">{outcome.message}</p> : null}
        </div>
      ) : null}

      {/* The list: the open folder's folders, then its files (or every match of the filter). */}
      <div {...dropZone} data-drop={cwd} ref={listRef} tabIndex={-1} className={`mt-3 rounded-lg border outline-none ${over === cwd ? "border-accent bg-elevated" : "border-edge-soft"}`} data-testid="drive-list">
        <div className="flex items-center gap-2 border-b border-edge-soft px-2 py-1 text-xs text-muted">
          <label className={`flex items-center gap-2 px-1 ${TAP}`}>
            <input type="checkbox" checked={allOn} disabled={!selectable.length} onChange={() => { if (!settle) setOutcome(null); setSelected(allOn ? new Set() : new Set(selectable.map((r) => r.key))); }} className="size-4" data-testid="drive-select-all" />
            <span>{allOn ? "Clear all" : "Select all"}</span>
          </label>
          <span className="ml-auto">{filter ? `${rows.length} found in ${place.label}` : filesHere(rows.filter((r) => r.kind === "file" && !r.arriving).length)}</span>
        </div>
        {rows.length ? (
          <ul className="divide-y divide-edge-soft">
            {rows.map((r) => (
              <li key={r.key} {...dragRow(r)} data-drop={r.kind === "folder" ? r.path : ""}
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-sm ${selected.has(r.key) ? "bg-[var(--elevated)]" : ""} ${r.kind === "folder" && over === r.path ? "ring-1 ring-inset ring-accent" : ""} ${r.arriving ? "opacity-70" : ""}`}
                data-testid={r.kind === "folder" ? "drive-folder" : r.arriving ? "drive-arriving" : "drive-file"} data-path={r.path}>
                {(r.kind === "folder" && r.empty) || r.arriving ? (
                  <span className={`flex w-8 items-center justify-center ${TAP}`} aria-hidden />
                ) : (
                  <label className={`flex w-8 items-center justify-center ${TAP}`}>
                    <input type="checkbox" checked={selected.has(r.key)} onChange={() => { /* the click below decides (shift: a range) */ }}
                      onClick={(e) => toggle(r.key, e.shiftKey)} className="size-4" aria-label={`Select ${r.kind === "folder" ? r.label : r.name}`} data-testid="drive-select" />
                  </label>
                )}
                {r.kind === "folder" ? (
                  <>
                    <button type="button" onClick={() => { setCwd(r.path); setFilter(""); }} className={`flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-x-2 text-left hover:text-accent ${TAP}`} data-testid="drive-open">
                      <Folder aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
                      <span className="min-w-0 max-w-full shrink-0 truncate font-medium" title={r.label}>{r.label}</span>
                      <span className="min-w-0 text-xs text-muted">{r.empty ? (made.includes(r.path) ? "empty: kept on this device until you add a file" : "no files yet") : r.count === 1 ? "1 file" : `${r.count} files`}{r.where ? ` · in ${r.where}` : ""}</span>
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
                        {r.arriving
                          ? <span className="block min-h-6 truncate font-medium leading-6">{r.name}</span>
                          : <a href={r.entry.href} download={r.name} className="block min-h-6 truncate font-medium leading-6 hover:text-accent" title={`Download ${r.name}`} data-testid="drive-file-link">{r.name}</a>}
                        <span className="block text-xs text-muted">
                          {r.arriving ? <span role="status">Adding… </span> : null}
                          {[r.entry.size !== null ? sizeLabel(r.entry.size) : null, r.where ? `in ${r.where}` : null, r.entry.note ?? null].filter(Boolean).join(" · ")}
                          {r.entry.at ? <> · added <LocalDate at={r.entry.at} /></> : null}
                        </span>
                        {r.entry.history || r.entry.before ? (
                          <span className="flex flex-wrap items-center gap-x-4 text-xs text-muted" data-testid="drive-file-links">
                            {r.entry.history ? <a className={SMALL_LINK} href={r.entry.history}>Versions</a> : null}
                            {r.entry.before ? <a className={SMALL_LINK} href={r.entry.before}>{r.entry.beforeWhat === "rename" ? "Before the rename" : "Before the move"}</a> : null}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    {r.arriving ? null : fileExtras?.(r.entry)}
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
        <MoveDialog place={place} others={others} folders={folders} items={items} files={files} busy={busy} onClose={() => setDialog(null)} onMove={(to) => moveTo(to)} returnTo={`${testId}:move`} fallback={[barRef, listRef]} />
      ) : null}
      {dialog?.kind === "rename" ? (
        <Modal title={`Rename “${driveBaseName(dialog.item.path)}”`} onClose={() => setDialog(null)} testId="drive-rename-dialog" returnTo={`${testId}:rename`} fallback={[barRef, listRef]}>
          {/* The obvious refusals are said at once, here (the server checks again). Esc or Cancel only closes it: the selection stays. */}
          <form className="flex flex-col gap-3" noValidate onSubmit={(e) => {
            e.preventDefault();
            const why = renameProblem(dialog.item, dialog.name, files, folders);
            if (why) { setDialogError(why); return; }
            void run({ op: "rename", place: place.key, item: dialog.item, name: dialog.name }, "Renaming…");
          }}>
            <label className="flex flex-col gap-1">
              <span>New name</span>
              <input value={dialog.name} onChange={(e) => { const name = e.currentTarget.value; setDialogState({ ...dialog, name }); const why = renameProblem(dialog.item, name, files, folders); setDialogError(why === "That is its name already." ? null : why); }} maxLength={120} autoFocus required
                aria-invalid={dialogError ? true : undefined} aria-describedby={dialogError ? "drive-rename-why" : undefined}
                onFocus={(e) => { const v = e.currentTarget.value; const dot = dialog.item.kind === "file" ? v.lastIndexOf(".") : -1; e.currentTarget.setSelectionRange(0, dot > 0 ? dot : v.length); }}
                className={`input py-1 ${TAP}`} data-testid="drive-rename-input" />
            </label>
            <p className="text-xs text-muted">{dialog.item.kind === "folder" ? "Every file in it moves with it. " : endingHint(dialog.item.path)}Pages that link to {dialog.item.kind === "folder" ? "them" : "it"} are updated in the same change.</p>
            {dialogError ? <p id="drive-rename-why" className="text-sm text-warn" role="status" data-testid="drive-rename-error">{dialogError}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={`btn btn-ghost ${TAP}`} onClick={() => setDialog(null)}>Cancel</button>
              <button type="submit" disabled={disabled || dialogError !== null} className={`btn btn-primary ${TAP}`} data-testid="drive-rename-save">{busy === "Renaming…" ? "Renaming…" : "Rename"}</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {dialog?.kind === "delete" ? (
        <Modal title={deleteTitle(dialog.items, dialog.files)} onClose={() => setDialog(null)} testId="drive-delete-dialog" returnTo={`${testId}:delete`} fallback={[barRef, listRef]}>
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
        <NewFolderDialog place={place} cwd={cwd} folders={folders} files={files} onClose={() => setDialog(null)} returnTo={`${testId}:new-folder`} fallback={[listRef]}
          onMake={(path) => { keepMade([...made, path]); setCwd(path); setDialog(null); shownAt.current = path; setOutcome({ ok: true, folder: path, message: `“${driveBaseName(path)}” is open: add files to it. An empty folder is kept on this device until a file is in it.` }); }} />
      ) : null}
      {dialog?.kind === "ask" ? (
        <Modal title={dialog.ask.title} onClose={() => setDialog(null)} testId="drive-ask-dialog" returnTo={`${testId}:move`} fallback={[barRef, listRef]}>
          {dialog.ask.lines.map((l) => <p key={l} className="[overflow-wrap:anywhere]">{l}</p>)}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" className={`btn btn-ghost ${TAP}`} onClick={() => setDialog(null)} autoFocus>{dialog.ask.keep ?? "Keep them where they are"}</button>
            <button type="button" className={`btn btn-primary ${TAP}`} disabled={disabled} onClick={() => void run({ ...(dialog.op as Extract<DriveOp, { op: "move" }>), confirmed: true }, "Moving…")} data-testid="drive-ask-confirm">{busy === "Moving…" ? "Moving…" : dialog.ask.confirm}</button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/**
 * A modal dialog (Escape or Cancel closes it), on top of the page. When it closes, the focus goes back to the button
 * that opened it (`returnTo`: its `data-return-focus`, found again after the page has re-drawn it; while it is busy,
 * once it isn't), or, when that button has gone (the selection it acted on is done), to the first of `fallback` there
 * (the selection bar, where the outcome is said; else the list). Never taken back from wherever the person has put it.
 */
function Modal({ title, onClose, children, testId, returnTo, fallback = [] }: { title: string; onClose: () => void; children: ReactNode; testId: string; returnTo?: string; fallback?: Array<RefObject<HTMLElement | null>> }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { returnFocus(returnTo, opener, fallback); };
    // Once, for the dialog's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
function NewFolderDialog({ place, cwd, folders, files, onClose, onMake, returnTo, fallback }: { place: DrivePlaceView; cwd: string; folders: string[]; files: DriveEntry[]; onClose: () => void; onMake: (path: string) => void; returnTo?: string; fallback?: Array<RefObject<HTMLElement | null>> }) {
  const [name, setName] = useState("");
  const [why, setWhy] = useState<string | null>(null);
  return (
    <Modal title={`New folder in ${cwd === place.root ? place.label : folderLabel(place, cwd)}`} onClose={onClose} testId="drive-new-folder-dialog" returnTo={returnTo} fallback={fallback}>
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
 * Move to…: a folder of this place (a tree of choices), or of another place (marked Public or Private; the move then
 * asks first). A destination that would refuse can't be chosen, and says why next to it (`moveChoices`): never offered,
 * then refused. Everything a drag does, by keyboard or touch.
 */
function MoveDialog({ place, others, folders, items, files, busy, onClose, onMove, returnTo, fallback }: {
  place: DrivePlaceView; others: DrivePlaceView[]; folders: string[]; items: DriveItem[]; files: DriveEntry[]; busy: string | null; onClose: () => void; onMove: (to: { place: string; folder: string }) => void;
  returnTo?: string; fallback?: Array<RefObject<HTMLElement | null>>;
}) {
  const options = useMemo(() => moveChoices({ place, others, folders, items, files }), [place, others, folders, items, files]);
  // Nothing is chosen for the person: "Move here" waits until a folder is picked (2026-12-10 browser check: the first
  // folder was picked already, and one press moved the files somewhere nobody chose).
  const [pick, setPick] = useState("");
  const chosen = options.find((o) => `${o.place.key}\u0000${o.folder}` === pick);
  const name = useId();
  const n = items.reduce((k, x) => k + (x.kind === "file" ? 1 : files.filter((f) => f.path.startsWith(`${x.path}/`)).length), 0);
  return (
    <Modal title={items.length === 1 ? `Move “${driveBaseName(items[0]!.path)}” to…` : `Move ${items.length} items to…`} onClose={onClose} testId="drive-move-dialog" returnTo={returnTo} fallback={fallback}>
      <fieldset className="flex max-h-[50vh] flex-col overflow-y-auto rounded border border-edge-soft p-1" data-testid="drive-move-choices">
        <legend className="sr-only">Where to</legend>
        {options.map((o, k) => {
          const key = `${o.place.key}\u0000${o.folder}`;
          const why = o.off && !o.quiet ? o.off : null;
          const whyId = `${name}-${k}-why`;
          return (
            <div key={key}>
              {o.head && k > 0 ? <div className="mt-2 border-t border-edge-soft pt-2" /> : null}
              <label className={`flex items-center gap-2 rounded px-2 ${TAP} ${o.off ? "text-faint" : "cursor-pointer hover:bg-[var(--elevated)]"}`} style={{ paddingLeft: `${0.5 + o.depth * 1.1}rem` }} data-testid="drive-move-choice" data-off={o.off ? "" : undefined}>
                <input type="radio" name={name} value={key} checked={pick === key} disabled={!!o.off} onChange={() => setPick(key)} className="size-4 shrink-0" aria-describedby={why ? whyId : undefined} />
                <Folder aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
                <span className="min-w-0 py-1">
                  <span className="block truncate">{o.label}</span>
                  {why ? <span id={whyId} className="block text-xs text-muted [overflow-wrap:anywhere]" data-testid="drive-move-why">{why}</span> : null}
                </span>
                {o.head ? <span className={`ml-auto shrink-0 rounded border px-1 text-[10px] font-semibold uppercase ${o.place.visibility === "public" ? "border-edge" : "border-accent text-accent"}`}>{o.place.visibility === "public" ? "Public" : "Private"}</span> : null}
              </label>
            </div>
          );
        })}
      </fieldset>
      {!chosen ? <p className="text-xs text-muted" data-testid="drive-move-hint">Choose a folder.</p> : null}
      {chosen && chosen.place.key !== place.key ? (
        <p className="text-xs text-muted">{chosen.place.visibility !== place.visibility ? `That is ${chosen.place.visibility === "public" ? `a public place: ${n === 1 ? "it becomes" : "they become"} public` : `Private: ${n === 1 ? "it becomes" : "they become"} private`}. You’ll be asked first.` : "Another place of the course."}</p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <button type="button" className={`btn btn-ghost ${TAP}`} onClick={onClose}>Cancel</button>
        <button type="button" className={`btn btn-primary ${TAP}`} disabled={!chosen || !!chosen.off || busy !== null} onClick={() => { if (chosen) onMove({ place: chosen.place.key, folder: chosen.folder }); }} data-testid="drive-move-here">
          {busy === "Moving…" ? "Moving…" : "Move here"}
        </button>
      </div>
    </Modal>
  );
}

/** What the rename dialog says of a file's ending. */
function endingHint(path: string): string {
  const name = driveBaseName(path);
  const m = /(\.[^./]+)$/.exec(name);
  return m && m.index > 0 ? `Its ending “${m[1]}” stays (it says what kind of file it is); leave it out and it is kept for you. ` : "";
}
