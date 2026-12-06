/**
 * The course's private files (owner 2026-12-03): any kind of file (PDF, Word, Excel, PowerPoint, data, archives,
 * pictures…) kept in the course's private part, under `private/files/`. Alembic's own place, like `private/sources/`
 * (SITE-TYPE-CONTRACT §4: a type definition can't place anything there). Mechanism only: a file is private by where
 * it is, never by what it says, and Alembic never looks inside one. Never projectable (the private space), so Publish,
 * Door C's public-repo check and Adapt keep them out by the same rule as every private file. Pure.
 */

/** The folder, without its trailing slash. */
export const PRIVATE_FILES_FOLDER = "private/files";

/** Largest private file by default, in MB (the admin setting "Largest private file"). */
export const PRIVATE_FILE_DEFAULT_MB = 25;
/** The setting's hard maximum, in MB: GitHub refuses a file over 100 MB, and the upload carries some overhead. */
export const PRIVATE_FILE_HARD_MAX_MB = 95;
/** One MB, as the setting means it (what people's computers show as MB). */
export const MB = 1024 * 1024;

/**
 * Is this path one of the course's private files? By the raw prefix only (never by what the name says): every such
 * path is also in the private space (`inPrivateSpace`), so this only ever narrows the private space.
 */
export function isPrivateFilesPath(path: string): boolean {
  return typeof path === "string" && path.startsWith(`${PRIVATE_FILES_FOLDER}/`) && path.length > PRIVATE_FILES_FOLDER.length + 1;
}

/** The setting as a whole number of MB within 1…95 (anything else: the default). */
export function clampPrivateFileMb(n: unknown): number {
  const v = typeof n === "string" && n.trim() !== "" ? Number(n) : n;
  if (typeof v !== "number" || !Number.isFinite(v)) return PRIVATE_FILE_DEFAULT_MB;
  return Math.min(PRIVATE_FILE_HARD_MAX_MB, Math.max(1, Math.floor(v)));
}

const MAX_NAME_BYTES = 120;
const bytes = (s: string) => new TextEncoder().encode(s).length;

/** Split a file name into its stem and extension (".tar.gz" counts as one ending; a leading dot is no ending). */
function splitName(name: string): { stem: string; ext: string } {
  const m = /^(.+?)((?:\.tar)?\.[A-Za-z0-9]{1,12})$/.exec(name);
  return m ? { stem: m[1]!, ext: m[2]! } : { stem: name, ext: "" };
}

/** Cut a string to at most `max` UTF-8 bytes, never inside a character. */
function cut(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (bytes(out + ch) > max) break;
    out += ch;
  }
  return out;
}

/**
 * A safe name for an uploaded file, from the name it had on the person's computer: only its last part (no folders,
 * so never `..` or a path outside `private/files/`), in Unicode NFC, without control or format characters, without
 * `%`, `/`, `\` and the characters some computers can't save (`<>:"|?*`), no leading dots or spaces, at most 120
 * bytes with its ending kept. An empty result is "file".
 */
export function privateFileName(raw: string): string {
  let name = String(raw ?? "").normalize("NFC");
  name = name.split(/[\\/]/).pop() ?? "";
  name = name
    .replace(/[\u0000-\u001f\u007f]|\p{Cf}/gu, "")
    .replace(/[%<>:"|?*]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "");
  if (name === "" || name === "." || name === "..") return "file";
  const { stem, ext } = splitName(name);
  if (bytes(name) > MAX_NAME_BYTES) {
    const e = bytes(ext) <= 20 ? ext : "";
    name = `${cut(stem, MAX_NAME_BYTES - bytes(e)).trim() || "file"}${e}`;
  }
  return name;
}

/**
 * The name to use when `name` is already taken in the folder: "Report (2).pdf", "Report (3).pdf", … Compared without
 * regard to letter case (two names differing only so would overwrite each other on many computers).
 */
export function uniquePrivateFileName(name: string, taken: Iterable<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  if (!lower.has(name.toLowerCase())) return name;
  const { stem, ext } = splitName(name);
  const base = stem.replace(/ \(\d+\)$/, "");
  for (let n = 2; n < 10_000; n++) {
    const next = `${cut(base, MAX_NAME_BYTES - bytes(ext) - 8)} (${n})${ext}`;
    if (!lower.has(next.toLowerCase())) return next;
  }
  return `${cut(base, 60)} (${Date.now()})${ext}`;
}

/**
 * The path of a private file by its (already safe) name, directly in `private/files/` ("Unsorted") or in one folder
 * (an already safe folder name, `privateFolderName`). One folder level only: Alembic never makes a deeper one.
 */
export function privateFilePath(name: string): string;
export function privateFilePath(folder: string | null, name: string): string;
export function privateFilePath(a: string | null, b?: string): string {
  if (b === undefined) return `${PRIVATE_FILES_FOLDER}/${a}`;
  return a === null ? `${PRIVATE_FILES_FOLDER}/${b}` : `${PRIVATE_FILES_FOLDER}/${a}/${b}`;
}

/*
 * Folders (owner 2026-12-05): "private files organized in folders, simply grouped by tags". A folder is a tag, nothing
 * more: one optional level, `private/files/<folder>/<name>`; a file directly in `private/files/` is Unsorted. A folder
 * exists only while a file is in it (no empty folders, nothing kept about it anywhere but the paths).
 */

/** The longest folder name, in UTF-8 bytes. */
export const MAX_FOLDER_BYTES = 60;
/** What a file directly in private/files/ is listed under (not a folder: typing it means "no folder"). */
export const UNSORTED_LABEL = "Unsorted";
/** Starter folder names offered (never created until a file goes in one) while a course has no folder yet. */
export const STARTER_PRIVATE_FOLDERS = ["Textbooks", "Articles", "My documents", "Exams"] as const;

/**
 * A safe folder name from what a person typed, or null for "no folder" (Unsorted): Unicode NFC, without control or
 * format characters, `/` `\` `%` and `<>:"|?*` each become "-" (so a name is always exactly one path segment and can
 * never climb out or reach another folder), runs of dots become one (no `..` anywhere in it), spaces collapsed, no
 * leading or trailing dots or spaces, at most 60 bytes. Empty, only dots, or "Unsorted" (any case): null.
 */
export function privateFolderName(raw: unknown): string | null {
  let name = String(raw ?? "").normalize("NFC");
  name = name
    .replace(/[\u0000-\u001f\u007f]|\p{Cf}/gu, "")
    .replace(/[\\/%<>:"|?*]/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "");
  if (bytes(name) > MAX_FOLDER_BYTES) name = cut(name, MAX_FOLDER_BYTES).replace(/[.\s]+$/, "");
  if (name === "" || /^\.+$/.test(name) || name.toLowerCase() === UNSORTED_LABEL.toLowerCase()) return null;
  return name;
}

/**
 * The folder a private file is listed under: the first part of its path after `private/files/`, or null (Unsorted)
 * for a file directly in it. A deeper path (made outside Alembic, e.g. `private/files/A/B/c.pdf`) is listed under its
 * first part ("A"). Not a private file: null.
 */
export function privateFileFolder(path: string): string | null {
  if (!isPrivateFilesPath(path)) return null;
  const rest = path.slice(PRIVATE_FILES_FOLDER.length + 1);
  const at = rest.indexOf("/");
  return at > 0 ? rest.slice(0, at) : null;
}

/**
 * The folder to use for what a person typed or chose, among the folders the course has: an existing folder spelled
 * differently only in letter case is that folder (two folders differing only so would be one on many computers).
 */
export function resolvePrivateFolder(raw: unknown, existing: Iterable<string>): string | null {
  const name = privateFolderName(raw);
  if (name === null) return null;
  for (const f of existing) if (f.toLowerCase() === name.toLowerCase()) return f;
  return name;
}
