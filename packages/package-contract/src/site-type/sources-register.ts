/**
 * Sources the teacher registers (family SITE-TYPE-CONTRACT §5, draft 18, owner 2026-12-05). Which private files are
 * sources is the teacher's explicit act, and the register is the course type's record (FD-10): Alembic never writes it,
 * never infers a source from a folder's name, and never reads a file's content. It only reads the register at the path
 * the type names (`sources.registry`) to show a **Source** mark on what it names. Pure.
 *
 * The register's shape (additive; unknown keys ignored here):
 * `{ "format": 1, "sources": [{ "path": "private/files/Textbooks/" | "private/files/Textbooks/chem.pdf", "since": "…" }] }`.
 * A path ending in "/" is a folder: every file in it, now and later.
 */
import { filesScopePath } from "./tasks";
import { PRIVATE_FILES_FOLDER, privateFileFolder } from "../private-files";

/** The most entries Alembic reads from a register (the rest are ignored). */
export const MAX_REGISTER_ENTRIES = 2000;

/**
 * The paths a register names (each a private file or a `private/files/<folder>/` folder, in order, without repeats),
 * or null when the text isn't a register Alembic can read (not JSON, not an object, no `sources` list). An entry whose
 * path isn't a private file or folder is skipped, never guessed at.
 */
export function registeredSourcePaths(text: string | null | undefined): string[] | null {
  if (typeof text !== "string" || text.trim() === "") return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const list = (raw as { sources?: unknown }).sources;
  if (!Array.isArray(list)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of list.slice(0, MAX_REGISTER_ENTRIES)) {
    const p = e && typeof e === "object" && !Array.isArray(e) ? filesScopePath((e as { path?: unknown }).path) : null;
    if (p !== null && !seen.has(p)) { seen.add(p); out.push(p); }
  }
  return out;
}

/** What the Private tab marks: each file named or in a named folder, the folders named, the named paths gone. */
export interface SourceMarks {
  /** Each private file that is a source: "file" (named itself) or "folder" (in a named folder). Named itself wins. */
  files: Record<string, "file" | "folder">;
  /** The folders named (their names, as listed under private/files/). */
  folders: string[];
  /** Named paths the course no longer has (a file gone, or a folder with no file left in it): shown, never removed. */
  missing: string[];
}

/**
 * The marks for the course's private files now (`files`: their paths) from what the register names. A folder covers
 * every file whose folder (the first part under private/files/) it is, including files added after it was named.
 */
export function sourceMarks(registered: readonly string[], files: readonly string[]): SourceMarks {
  const have = new Set(files);
  const named = new Set(registered.filter((p) => !p.endsWith("/")));
  const folderNames = registered.filter((p) => p.endsWith("/")).map((p) => p.slice(PRIVATE_FILES_FOLDER.length + 1, -1));
  const folderSet = new Set(folderNames);
  const marks: Record<string, "file" | "folder"> = {};
  const filled = new Set<string>();
  for (const f of files) {
    const folder = privateFileFolder(f);
    if (folder !== null && folderSet.has(folder)) filled.add(folder);
    if (named.has(f)) marks[f] = "file";
    else if (folder !== null && folderSet.has(folder)) marks[f] = "folder";
  }
  const missing = registered.filter((p) => (p.endsWith("/") ? !filled.has(p.slice(PRIVATE_FILES_FOLDER.length + 1, -1)) : !have.has(p)));
  return { files: marks, folders: folderNames.filter((f) => filled.has(f)), missing };
}
