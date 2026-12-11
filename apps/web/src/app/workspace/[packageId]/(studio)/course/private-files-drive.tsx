"use client";
/**
 * Private → Files as a drive (docs/specs/v3/file-drive-v3.md; owner 2026-12-10: "like a mini cloud storage"): the
 * drive of the course's private files, nested folders, with what only Private has on each row — Replace, the course
 * type's file tasks (the Assistant… menu, e.g. "Use as a source") on files and folders, and the Source marks the type's
 * register names (a folder named covers its subfolders, D8). Files are only ever downloaded, never shown (PF.6).
 */
import { useState } from "react";
import { PRIVATE_FILES_FOLDER, type SourceMarks } from "@alembic/package-contract";
import { FileDrive } from "@/components/file-drive/file-drive";
import { useLanding } from "@/components/file-drive/use-landing";
import type { DriveEntry, DriveOp, DrivePlaceView, DriveResult } from "@/lib/file-drive-types";
import { FilesTaskMenu, type FileTask } from "./files-task-menu";

const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";

export function PrivateFilesDrive({ packageId, place, files, others, mayAdd, mayChange, limitBytes, action, fileTasks, marks }: {
  packageId: string;
  place: DrivePlaceView;
  files: DriveEntry[];
  others: DrivePlaceView[];
  mayAdd: boolean;
  mayChange: boolean;
  limitBytes: number;
  action: (op: DriveOp) => Promise<DriveResult>;
  fileTasks: FileTask[];
  marks: SourceMarks | null;
}) {
  const watch = useLanding(packageId);
  /** The computer's file chooser for one file (made when asked: the drive's own area carries the Private label, V7). */
  const choose = (f: DriveEntry) => {
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = () => { const file = input.files?.[0]; if (file) replace(f, file); };
    input.click();
  };
  const [replacing, setReplacing] = useState<string | null>(null);
  const [said, setSaid] = useState<{ path: string; ok: boolean; message: string } | null>(null);

  /** Replace one file with a new version (the version seen, `baseBlob`; changed meanwhile: both are kept). */
  const replace = (f: DriveEntry, file: File) => {
    if (file.size > limitBytes) { setSaid({ path: f.path, ok: false, message: "That file is larger than a private file may be." }); return; }
    setReplacing(f.path);
    setSaid(null);
    const x = new XMLHttpRequest();
    x.open("POST", `/api/private-files/${encodeURIComponent(packageId)}/upload`);
    x.setRequestHeader("x-alembic-name", encodeURIComponent(file.name));
    x.setRequestHeader("x-alembic-replace", encodeURIComponent(f.path));
    x.setRequestHeader("x-alembic-folder", "");
    x.setRequestHeader("x-alembic-base-blob", f.sha);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.onload = () => {
      let body: { ok?: boolean; message?: string; syncId?: string | null } = {};
      try { body = JSON.parse(x.responseText) as typeof body; } catch { /* said below */ }
      const ok = x.status === 200 && !!body.ok;
      setSaid({ path: f.path, ok, message: ok ? (body.syncId ? "Replacing…" : "It is the same file; nothing changed.") : body.message ?? "It couldn't be replaced. Try again." });
      setReplacing(null);
      // The page is read again the moment the new version is kept (never before it, so it never shows the old one).
      if (ok && body.syncId) watch(`sync:${body.syncId}`, (st) => setSaid({ path: f.path, ok: st === "done", message: st === "done" ? "Replaced." : "The course didn't take the new version; nothing changed. Try again." }));
    };
    x.onerror = () => { setSaid({ path: f.path, ok: false, message: "The connection dropped; nothing was replaced. Try again." }); setReplacing(null); };
    x.send(file);
  };

  const rel = (p: string) => p.slice(PRIVATE_FILES_FOLDER.length + 1);
  return (
    <>
      <FileDrive packageId={packageId} place={place} files={files} others={others} mayAdd={mayAdd} mayChange={mayChange} action={action} testId="private-drive"
        upload={{ kind: "private", limitBytes, hint: "Any kind of file (PDF, Word, Excel, PowerPoint, data, archives …)" }}
        labelNote="Kept with the course for the people working on it."
        emptyText="No files yet."
        fileExtras={(f) => (
          <span className="flex flex-wrap items-center gap-2">
            {marks?.files[f.path] ? <span className="badge badge-accent shrink-0 text-xs" data-testid="source-badge">{marks.files[f.path] === "folder" ? "Source (folder)" : "Source"}</span> : null}
            {mayAdd ? (
              <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={replacing !== null} onClick={() => choose(f)} data-testid="private-replace" aria-label={`Replace ${f.path.split("/").pop()}`}>
                {replacing === f.path ? "Replacing…" : "Replace"}
              </button>
            ) : null}
            {fileTasks.length ? <FilesTaskMenu packageId={packageId} path={f.path} name={f.path.split("/").pop()!} tasks={fileTasks} /> : null}
            {said?.path === f.path ? <span className={`basis-full text-xs ${said.ok ? "text-ok" : "text-warn"}`} role="status">{said.message}</span> : null}
          </span>
        )}
        folderExtras={(p) => (
          <span className="flex flex-wrap items-center gap-2">
            {marks?.folders.includes(rel(p)) ? <span className="badge badge-accent shrink-0 text-xs" data-testid="source-badge" title="The course type has this folder as a source: every file in it and its folders, now and later">Source</span> : null}
            {fileTasks.length ? <FilesTaskMenu packageId={packageId} path={`${p}/`} name={`the folder “${p.split("/").pop()}”`} tasks={fileTasks} /> : null}
          </span>
        )} />
    </>
  );
}
