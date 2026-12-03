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

/** The path of a private file by its (already safe) name. */
export const privateFilePath = (name: string): string => `${PRIVATE_FILES_FOLDER}/${name}`;
