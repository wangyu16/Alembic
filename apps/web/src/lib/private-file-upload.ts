/**
 * The course's private files (owner 2026-12-03): any kind of file added in the Private tab, kept under
 * `private/files/` in the course's private working repo. The checks before anything reaches GitHub are pure (here,
 * tested); `storePrivateFile` then follows the figures' path (store-figure.ts): the bytes go straight to GitHub as a
 * blob — never into the database or a storage bucket — the upload ledger records it (kind "file"), and the queued
 * change carries only the blob's id, so the committer accepts it and puts it in the course's private repo.
 */
import { canWritePath, isPrivateFilesPath, normalizePath, privateFileName, privateFilePath, uniquePrivateFileName, type Role } from "@alembic/package-contract";
import { sizeLabel } from "./size-label";
import { COURSE_MAX_BYTES, UPLOADS_PER_COURSE_HOUR, UPLOADS_PER_PERSON_HOUR, type UploadCounts } from "./upload";

export { sizeLabel };

export type PrivateFileCheck = { ok: true; path: string } | { ok: false; status: number; message: string };

/**
 * Where an upload goes and whether it may: a new file gets a safe name from the one it had (taken: "name (2).ext"),
 * a replacement keeps the path of the file it replaces (which must be a private file). Never outside `private/files/`:
 * the name is made safe first, the path is checked again by the contract's rules, and a path that isn't a private
 * file is refused whatever was asked.
 */
export function checkPrivateUpload(i: {
  /** The file's name on the person's computer (new files). */
  name: string;
  /** The private file it replaces, if any. */
  replace: string | null;
  /** The names already in private/files/ (and ones being added), for a new file's name. */
  taken: Iterable<string>;
  size: number;
  limitBytes: number;
  role: Role;
  counts: UploadCounts;
}): PrivateFileCheck {
  let path: string;
  if (i.replace !== null) {
    try { path = normalizePath(i.replace); } catch { return { ok: false, status: 400, message: "That file can't be replaced here." }; }
    if (!isPrivateFilesPath(path) || path.slice("private/files/".length).includes("/")) return { ok: false, status: 400, message: "That file can't be replaced here." };
  } else {
    const name = uniquePrivateFileName(privateFileName(i.name), i.taken);
    try { path = normalizePath(privateFilePath(name)); } catch { return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." }; }
  }
  // Fail closed: whatever the name was, the result is one file directly in private/files/.
  if (!isPrivateFilesPath(path) || path.split("/").length !== 3) return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." };
  if (!canWritePath(i.role, path)) return { ok: false, status: 403, message: "You can't add files to this course's private part." };
  if (i.size <= 0) return { ok: false, status: 400, message: "The file is empty." };
  if (i.size > i.limitBytes) return { ok: false, status: 413, message: `The file is ${sizeLabel(i.size)}; a private file may be at most ${sizeLabel(i.limitBytes)}. Make it smaller (for example, split it or compress it) and add it again.` };
  if (i.counts.byPersonLastHour >= UPLOADS_PER_PERSON_HOUR) return { ok: false, status: 429, message: "You've added many files in the last hour. Please wait a little and try again." };
  if (i.counts.byCourseLastHour >= UPLOADS_PER_COURSE_HOUR) return { ok: false, status: 429, message: "This course has taken many files in the last hour. Please wait a little and try again." };
  if (i.counts.courseBytes + i.size > COURSE_MAX_BYTES) return { ok: false, status: 507, message: "This course has reached its storage limit (1 GB of files). Delete files it no longer needs, then try again." };
  return { ok: true, path };
}

/** Extensions served with their own type (a download either way); anything else is application/octet-stream. */
const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  "7z": "application/x-7z-compressed",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
  // Never a type a browser runs or renders as a page: .html, .htm, .xhtml, .svg, .xml, .js … are octet-stream.
};

/** The Content-Type a private file is served with (always as an attachment). */
export function downloadType(name: string): string {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return TYPES[ext] ?? "application/octet-stream";
}

/**
 * Content-Disposition for a download: always `attachment` (the browser saves it, never shows it as a page), with an
 * ASCII fallback name and the real one in RFC 5987 form.
 */
export function attachmentDisposition(name: string): string {
  const ascii = name.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\;]/g, "_").trim() || "file";
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The headers every private-file download carries (no caching outside the person's own browser, never rendered). */
export function downloadHeaders(name: string, size: number): Record<string, string> {
  return {
    "content-type": downloadType(name),
    "content-disposition": attachmentDisposition(name),
    "content-length": String(size),
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cache-control": "private, no-store",
    "referrer-policy": "no-referrer",
  };
}

