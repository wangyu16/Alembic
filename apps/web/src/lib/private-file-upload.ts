/**
 * The course's private files (owner 2026-12-03): any kind of file added in the Private tab, kept under
 * `private/files/` in the course's private working repo. The checks before anything reaches GitHub are pure (here,
 * tested); `storePrivateFile` then follows the figures' path (store-figure.ts): the bytes go straight to GitHub as a
 * blob — never into the database or a storage bucket — the upload ledger records it (kind "file"), and the queued
 * change carries only the blob's id, so the committer accepts it and puts it in the course's private repo.
 */
import { canWritePath, isPrivateFilesPath, normalizePath, privateFileFolder, privateFileName, privateFilePath, PRIVATE_FILES_FOLDER, resolvePrivateFolder, uniquePrivateFileName, type Role } from "@alembic/package-contract";
import { sizeLabel } from "./size-label";
import { COURSE_MAX_BYTES, UPLOADS_PER_COURSE_HOUR, UPLOADS_PER_PERSON_HOUR, type UploadCounts } from "./upload";

export { sizeLabel };

export type PrivateFileCheck = { ok: true; path: string } | { ok: false; status: number; message: string };

/** The folders among the paths under private/files/ (relative to it): each file's first part, when it has one. */
export function foldersOf(taken: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const t of taken) { const f = privateFileFolder(`${PRIVATE_FILES_FOLDER}/${t}`); if (f) out.add(f); }
  return [...out];
}

/**
 * A private file's place: directly in private/files/ ("Unsorted"), or in exactly one folder whose name is already a
 * safe folder name. Anything else (deeper, `..`, another private area, a folder name Alembic wouldn't make) is not a
 * place Alembic writes a private file to.
 */
export function isPrivateFilePlace(path: string): boolean {
  if (!isPrivateFilesPath(path)) return false;
  try { normalizePath(path); } catch { return false; }
  const parts = path.slice(PRIVATE_FILES_FOLDER.length + 1).split("/");
  if (parts.length === 1) return true;
  return parts.length === 2 && resolvePrivateFolder(parts[0], []) === parts[0];
}

/**
 * Where a new file goes in a folder (null: Unsorted) among the paths already there, under a safe, free name; null when
 * it can't (the folder's name is a file's). `taken`: paths relative to private/files/.
 */
export function privateTarget(i: { name: string; folder: unknown; taken: Iterable<string> }): string | null {
  const taken = [...i.taken];
  const folder = resolvePrivateFolder(i.folder, foldersOf(taken));
  // A folder can't share its name with a file directly in private/files/ (the course couldn't hold both).
  if (folder !== null && taken.some((t) => t.toLowerCase() === folder.toLowerCase())) return null;
  const inFolder = taken.filter((t) => privateFileFolder(`${PRIVATE_FILES_FOLDER}/${t}`) === folder && (folder === null ? !t.includes("/") : t.split("/").length === 2))
    .map((t) => t.split("/").pop()!);
  // Directly in private/files/, a file can't take a folder's name either.
  if (folder === null) inFolder.push(...foldersOf(taken));
  const name = uniquePrivateFileName(privateFileName(i.name), inFolder);
  return privateFilePath(folder, name);
}

/**
 * Where a private file moves to (owner 2026-12-05): the folder chosen or typed (empty: Unsorted), under its own name
 * made safe, or "Name (2).ext" when a file there already has it; only from the version the person saw (`sha`, at `from`
 * in `tree`: the course's files now). Never outside private/files/, never deeper than one folder.
 */
export function planPrivateMove(i: { from: string; sha: string; folder: unknown; tree: ReadonlyArray<{ path: string; sha: string }> }):
  { ok: true; to: string } | { ok: false; message: string } {
  let from: string;
  try { from = normalizePath(i.from); } catch { return { ok: false, message: "That file can't be found." }; }
  if (!isPrivateFilesPath(from)) return { ok: false, message: "That file can't be moved here." };
  const src = i.tree.find((e) => e.path === from);
  if (!src) return { ok: false, message: "That file is no longer there (moved or deleted meanwhile); nothing was moved." };
  if (src.sha !== i.sha) return { ok: false, message: "That file changed meanwhile; look at it again, then move it." };
  const taken = i.tree.filter((e) => e.path !== from && isPrivateFilesPath(e.path)).map((e) => e.path.slice(PRIVATE_FILES_FOLDER.length + 1));
  const to = privateTarget({ name: from.split("/").pop()!, folder: i.folder, taken });
  if (to === null) return { ok: false, message: "A file already has that folder's name. Choose another folder name." };
  if (!isPrivateFilePlace(to)) return { ok: false, message: "That folder name can't be used. Choose another one." };
  const ext = (p: string) => (p.split("/").pop() ?? "").toLowerCase().replace(/^[^.]*/, "");
  if (ext(to) !== ext(from)) return { ok: false, message: "This file's name can't be kept as it is in a folder. Download it, rename it, and add it again." };
  if (to === from) {
    const f = privateFileFolder(from);
    return { ok: false, message: f ? `It is already in “${f}”.` : "It is already in Unsorted." };
  }
  return { ok: true, to };
}

/**
 * Where an upload goes and whether it may: a new file gets a safe name from the one it had (taken: "name (2).ext") in
 * the folder chosen (none: Unsorted), a replacement keeps the path of the file it replaces (which must be a private
 * file in a place Alembic writes). Never outside `private/files/`, never deeper than one folder: the name and folder
 * are made safe first, the path is checked again by the contract's rules, and a path that isn't such a private file is
 * refused whatever was asked.
 */
export function checkPrivateUpload(i: {
  /** The file's name on the person's computer (new files). */
  name: string;
  /** The folder chosen for a new file, as typed or chosen (empty or none: Unsorted). */
  folder?: unknown;
  /** The private file it replaces, if any. */
  replace: string | null;
  /** The paths already under private/files/, relative to it (and ones being added), for a new file's name. */
  taken: Iterable<string>;
  size: number;
  limitBytes: number;
  role: Role;
  counts: UploadCounts;
}): PrivateFileCheck {
  let path: string;
  if (i.replace !== null) {
    try { path = normalizePath(i.replace); } catch { return { ok: false, status: 400, message: "That file can't be replaced here." }; }
    if (!isPrivateFilePlace(path)) return { ok: false, status: 400, message: "That file can't be replaced here." };
  } else {
    const target = privateTarget({ name: i.name, folder: i.folder, taken: i.taken });
    if (target === null) return { ok: false, status: 409, message: "A file already has that folder's name. Choose another folder name." };
    try { path = normalizePath(target); } catch { return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." }; }
  }
  // Fail closed: whatever the name and folder were, the result is one file in private/files/ or one folder in it.
  if (!isPrivateFilePlace(path)) return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." };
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


/** The private file a download asks for, from the address's parts (each may still be URI-encoded), or null. */
export function privateFileRequestPath(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) return null;
  const parts: string[] = [];
  for (const r of raw) {
    let part: string;
    try { part = decodeURIComponent(String(r)); } catch { return null; }
    if (part.includes("/") || part.includes("\\")) return null;
    parts.push(part);
  }
  try {
    const path = normalizePath(`${PRIVATE_FILES_FOLDER}/${parts.join("/")}`);
    return isPrivateFilesPath(path) ? path : null;
  } catch {
    return null;
  }
}
