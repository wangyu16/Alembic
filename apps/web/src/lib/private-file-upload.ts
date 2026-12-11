/**
 * The course's private files (owner 2026-12-03): any kind of file added in the Private tab, kept under
 * `private/files/` in the course's private working repo. The checks before anything reaches GitHub are pure (here,
 * tested); `storePrivateFile` then follows the figures' path (store-figure.ts): the bytes go straight to GitHub as a
 * blob — never into the database or a storage bucket — the upload ledger records it (kind "file"), and the queued
 * change carries only the blob's id, so the committer accepts it and puts it in the course's private repo.
 */
import { canWritePath, checkDriveName, DRIVE_MAX_DEPTH, isPrivateFilesPath, normalizePath, privateFileName, privateFilePath, privateFolderName, PRIVATE_FILES_FOLDER, uniquePrivateFileName, type Role } from "@alembic/package-contract";
import { sizeLabel } from "./size-label";
import { COURSE_MAX_BYTES, UPLOADS_PER_COURSE_HOUR, UPLOADS_PER_PERSON_HOUR, type UploadCounts } from "./upload";

export { sizeLabel };

export type PrivateFileCheck = { ok: true; path: string } | { ok: false; status: number; message: string };

/** The folders among the paths under private/files/ (relative to it), nested: every folder that holds a file. */
export function foldersOf(taken: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const t of taken) { const parts = t.split("/"); for (let k = 1; k < parts.length; k++) out.add(parts.slice(0, k).join("/")); }
  return [...out];
}

/**
 * A private file's place: directly in private/files/ or in folders below it (file-drive-v3: nested, at most 6 levels),
 * each folder's name one a person could give it (`checkDriveName`, D3). Anything else (deeper, `..`, another private
 * area, a name Alembic wouldn't make) is not a place Alembic writes a private file to.
 */
export function isPrivateFilePlace(path: string): boolean {
  if (!isPrivateFilesPath(path)) return false;
  try { normalizePath(path); } catch { return false; }
  const parts = path.slice(PRIVATE_FILES_FOLDER.length + 1).split("/");
  if (parts.length - 1 > DRIVE_MAX_DEPTH) return false;
  return parts.slice(0, -1).every((p) => { const c = checkDriveName(p, "folder"); return c.ok && c.name === p; });
}

/**
 * Where a new file goes in a folder (a path of folders under private/files/, "a/b"; empty or "Unsorted": directly in
 * it) among the paths already there, under a safe, free name. An existing folder at each level is used whatever its
 * letter case; a new one must be a name (D3), never where a file of that name is, never deeper than 6 levels.
 * `taken`: paths relative to private/files/. A string: the path; else why not.
 */
export function privateTarget(i: { name: string; folder: unknown; taken: Iterable<string> }): string | { refused: string } {
  const taken = [...i.taken];
  const raw = String(i.folder ?? "").normalize("NFC").trim();
  const legacy = !raw.includes("/") && privateFolderName(raw) === null; // "" or "Unsorted": directly in private/files/
  const parts = legacy ? [] : raw.split("/").map((p) => p.trim());
  if (parts.length > DRIVE_MAX_DEPTH) return { refused: `Folders go at most ${DRIVE_MAX_DEPTH} levels deep.` };
  const folders = foldersOf(taken);
  let at = "";
  for (const part of parts) {
    const here = folders.filter((f) => f.split("/").length === (at ? at.split("/").length + 1 : 1) && (at === "" || f.startsWith(`${at}/`)));
    const hit = here.find((f) => f.split("/").pop()!.toLowerCase() === part.toLowerCase());
    if (hit) { at = hit; continue; }
    const named = checkDriveName(part, "folder");
    if (!named.ok) return { refused: named.message };
    const next = at ? `${at}/${named.name}` : named.name;
    // A folder can't share its name with a file in the same folder (the course couldn't hold both).
    if (taken.some((t) => t.toLowerCase() === next.toLowerCase())) return { refused: "A file already has that folder's name. Choose another folder name." };
    at = next;
  }
  const inFolder = taken.filter((t) => (at === "" ? !t.includes("/") : t.startsWith(`${at}/`) && !t.slice(at.length + 1).includes("/"))).map((t) => t.split("/").pop()!);
  // A file can't take a folder's name either.
  inFolder.push(...folders.filter((f) => (at === "" ? !f.includes("/") : f.startsWith(`${at}/`) && !f.slice(at.length + 1).includes("/"))).map((f) => f.split("/").pop()!));
  const name = uniquePrivateFileName(privateFileName(i.name), inFolder);
  return at === "" ? privateFilePath(name) : `${PRIVATE_FILES_FOLDER}/${at}/${name}`;
}

/**
 * Where an upload goes and whether it may: a new file gets a safe name from the one it had (taken: "name (2).ext") in
 * the folder chosen (none: Unsorted), a replacement keeps the path of the file it replaces (which must be a private
 * file in a place Alembic writes). Never outside `private/files/`, never deeper than 6 folders: the name and folder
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
    if (typeof target !== "string") return { ok: false, status: 409, message: target.refused };
    try { path = normalizePath(target); } catch { return { ok: false, status: 400, message: "That file name can't be used. Rename the file and add it again." }; }
  }
  // Fail closed: whatever the name and folder were, the result is one file in private/files/ or its folders.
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
