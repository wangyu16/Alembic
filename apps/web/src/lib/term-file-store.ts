/**
 * A term item's uploaded files (course-map-v3 §5, owner 2026-12-06: "each term's uploaded files (past exams,
 * assignments, …) public in the term folder"): `current/<term>/files/<item>/<name>`, published while the item is on.
 * The check is pure (`checkTermUpload`, tested); `storeTermFile` follows the private files' path: the bytes go to GitHub
 * as a blob (never into the database), the upload ledger records it (kind "file"), and the queued change carries only
 * the blob's id; the committer takes a ledger blob only at such a place (`isTermFilePath`).
 */
import { canWritePath, isTermFilePath, isTermItemId, normalizePath, termFileName, termItemFilesFolder, TERM_FILE_MAX_BYTES, type Role } from "@alembic/package-contract";
import { sizeLabel } from "./size-label";
import { COURSE_MAX_BYTES, UPLOADS_PER_COURSE_HOUR, UPLOADS_PER_PERSON_HOUR, type UploadCounts } from "./upload";

export type TermFileCheck = { ok: true; path: string } | { ok: false; status: number; message: string };

const TERM = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The place a new file goes: its safe name in the item's folder, made free among `taken` ("name (2).pdf" …). */
export function termFileTarget(term: string, item: string, rawName: string, taken: ReadonlySet<string>): string | null {
  if (!TERM.test(term) || term.length > 60 || !isTermItemId(item)) return null;
  const name = termFileName(rawName);
  if (!name) return null;
  const folder = termItemFilesFolder(term, item);
  const m = /^(.*?)(\.[a-z0-9]{1,12})$/.exec(name)!;
  let path = `${folder}${name}`;
  for (let n = 2; taken.has(path) && n < 1000; n++) path = `${folder}${m[1]} (${n})${m[2]}`;
  return taken.has(path) ? null : path;
}

/** Everything checked before the bytes go anywhere: the place (fail closed), the person's right, the size and the rates. */
export function checkTermUpload(i: {
  term: string; item: string; name: string;
  /** The item's term is in the course and the item is one of its items (read at the head). */
  itemKnown: boolean;
  taken: ReadonlySet<string>; size: number; role: Role; counts: UploadCounts;
}): TermFileCheck {
  if (!i.itemKnown) return { ok: false, status: 404, message: "That item is no longer in this term. Reload the page." };
  const target = termFileTarget(i.term, i.item, i.name, i.taken);
  if (!target) return { ok: false, status: 400, message: "That kind of file can't be added here (PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV, ZIP, pictures, sound and video can). Rename or convert it and add it again." };
  let path: string;
  try { path = normalizePath(target); } catch { return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." }; }
  if (!isTermFilePath(path)) return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." };
  if (!canWritePath(i.role, path)) return { ok: false, status: 403, message: "You can't add files to this course." };
  if (i.size <= 0) return { ok: false, status: 400, message: "The file is empty." };
  if (i.size > TERM_FILE_MAX_BYTES) return { ok: false, status: 413, message: `The file is ${sizeLabel(i.size)}; a file for students may be at most ${sizeLabel(TERM_FILE_MAX_BYTES)}. Make it smaller (for example, split it or compress it) and add it again.` };
  if (i.counts.byPersonLastHour >= UPLOADS_PER_PERSON_HOUR) return { ok: false, status: 429, message: "You've added many files in the last hour. Please wait a little and try again." };
  if (i.counts.byCourseLastHour >= UPLOADS_PER_COURSE_HOUR) return { ok: false, status: 429, message: "This course has taken many files in the last hour. Please wait a little and try again." };
  if (i.counts.courseBytes + i.size > COURSE_MAX_BYTES) return { ok: false, status: 507, message: "This course has reached its storage limit (1 GB of files). Delete files it no longer needs, then try again." };
  return { ok: true, path };
}
