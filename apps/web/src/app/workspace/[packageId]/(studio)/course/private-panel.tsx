"use client";

import { useId, type ReactNode } from "react";
import { PRIVATE_FILES_FOLDER, type SourceMarks } from "@alembic/package-contract";
import { FoldSection } from "@/components/fold-section";
import { UploadAreaLabel } from "@/components/upload-area-label";
import type { DriveEntry, DriveOp, DrivePlaceView, DriveResult } from "@/lib/file-drive-types";
import { SubmitButton } from "../../../submit-button";
import type { FileTask } from "./files-task-menu";
import { PrivateFilesDrive } from "./private-files-drive";

/** A target big enough for a finger on a phone (44 px), smaller with a mouse. */
const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";

/**
 * The Private tab (owner 2026-12-03): the course's private pages with "New private page", its exams, and its private
 * files of any kind as a drive (docs/specs/v3/file-drive-v3.md, owner 2026-12-10): nested folders, upload by button or
 * drop, select, move (drag or Move to…), rename, delete, download one or a zip, sort and filter. Pages open in the
 * editor; files are only ever downloaded. Never published. When the course type keeps a sources register (contract
 * draft 18), each file and folder offers the type's file tasks (e.g. "Use as a source") and shows a Source mark on what
 * the register names.
 */
export function PrivatePanel({ packageId, show, pages, hasPages, pageCount = 0, exams, examCount = 0, examAction, kinds, drive, deleted, mayEdit, mayDelete, limitBytes, startAction, fileTasks = [], marks = null }: {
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
  /** Private → Files as a drive: its place, its files, the places Move to… offers, and its one action. */
  drive: { place: DrivePlaceView; files: DriveEntry[]; others: DrivePlaceView[]; action: (op: DriveOp) => Promise<DriveResult> } | null;
  /** Files added here and since deleted: each to its History, where an earlier version can be brought back. */
  deleted: Array<{ name: string; folder: string | null; history: string }>;
  mayEdit: boolean;
  mayDelete: boolean;
  limitBytes: number;
  startAction: (form: FormData) => Promise<void>;
  /** The course type's tasks this person may start on a file or folder (scope `files`; only when the type keeps a register). */
  fileTasks?: FileTask[];
  /** What the course type's sources register names, read at the course's head; null: the type keeps none (nothing shows). */
  marks?: SourceMarks | null;
}) {
  const ids = useId();
  const fileCount = drive?.files.length ?? 0;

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
        <p className="mt-1 text-xs text-muted" data-testid="private-rule">A page Alembic opens in its editor (a Markdown page, slides or a print page, or its .html file) is listed under Pages, wherever you put it; any other file is kept here, in the folders you make.</p>
        {drive ? (
          <PrivateFilesDrive packageId={packageId} place={drive.place} files={drive.files} others={drive.others} mayAdd={mayEdit} mayChange={mayDelete}
            limitBytes={limitBytes} action={drive.action} fileTasks={fileTasks} marks={marks} />
        ) : <p className="mt-3 text-sm text-muted" data-testid="private-files-empty">The files can't be listed right now.</p>}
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

  if (show) {
    return (
      <div data-testid={`private-${show}-page`}>
        {show === "files" ? <span id={`${ids}-files`} className="sr-only">Files</span> : null}
        {show === "pages" ? pagesBody : show === "exams" ? examsBody : filesBody}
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
        <FoldSection title={<span id={`${ids}-files`}>Files</span>} count={fileCount ? (fileCount === 1 ? "1 file" : `${fileCount} files`) : undefined} memory={`alembic.fold.${packageId}.private-files`} testId="private-files-section">
        {filesBody}
        </FoldSection>
      </div>
    </>
  );
}
