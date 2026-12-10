/**
 * The file drive's places and words (docs/specs/v3/file-drive-v3.md), pure: which places a course has (from its own
 * type's asset places, its terms and the private files' limit), what a move does to the pages that link to the files
 * (D5, D6), and the History line and outcome a change gets (D1, UI-3). The server (`file-drive-server.ts`) reads the
 * course and sends the change; nothing here reads or writes anything.
 */
import {
  addonOn, COURSE_WEBSITE, DRIVE_MAX_DEPTH, driveBaseName, fileKind, isTermItemId, MAX_UPLOAD_BYTES, normalizePath, PRIVATE_FILES_FOLDER, termFileKind,
  TERM_FILE_MAX_BYTES, type DriveMove, type DrivePlace, type SiteType,
} from "@alembic/package-contract";
import { sizeLabel } from "./size-label";

export interface LabeledPlace extends DrivePlace {
  /** Its name for people ("Private → Files", "Pictures & media", …). */
  label: string;
}

const PICTURE_KINDS = new Set(["png", "jpeg", "gif", "webp", "svg"]);
const placeRoot = (pattern: string | undefined) => (pattern ?? "").split("{doc}")[0]!.replace(/\/+$/, "");

/** The term's item folders: its stored items' ids, and folders already under files/ named as an item could be. */
export function termItemFolders(manifest: Record<string, unknown>, slug: string, paths: Iterable<string>): string[] {
  const terms = Array.isArray(manifest.terms) ? (manifest.terms as Array<{ slug?: unknown; items?: Array<{ id?: unknown }> }>) : [];
  const t = terms.find((x) => x?.slug === slug);
  const root = `current/${slug}/files`;
  const ids = new Set<string>();
  for (const i of Array.isArray(t?.items) ? t!.items : []) if (isTermItemId(i?.id)) ids.add(i.id);
  for (const p of paths) {
    if (!p.startsWith(`${root}/`)) continue;
    const rest = p.slice(root.length + 1).split("/");
    if (rest.length === 2 && isTermItemId(rest[0])) ids.add(rest[0]!);
  }
  return [...ids].map((id) => `${root}/${id}`);
}

/**
 * The places this course has: Private → Files always; Pictures & media and the private pages' pictures where the course
 * type names asset places; each term of the course website (when it is on) with its item folders.
 */
export function drivePlaces(i: { def: SiteType | undefined; manifest: Record<string, unknown>; privateLimitBytes: number; paths: Iterable<string> }): Map<string, LabeledPlace> {
  const out = new Map<string, LabeledPlace>();
  const paths = [...i.paths];
  out.set("private", {
    key: "private", label: "Private → Files", root: PRIVATE_FILES_FOLDER, visibility: "private", fixedFolders: null, maxDepth: DRIVE_MAX_DEPTH, companions: true,
    refuses: (_name, size) => (size !== null && size > i.privateLimitBytes ? `it is ${sizeLabel(size)}; a private file may be at most ${sizeLabel(i.privateLimitBytes)}.` : null),
  });
  const picture = (root: string) => (name: string, size: number | null) => {
    const k = fileKind(`${root}/${name}`);
    if (!k || !PICTURE_KINDS.has(k)) return "Pictures & media holds pictures only (PNG, JPEG, GIF, WebP, SVG).";
    return size !== null && size > MAX_UPLOAD_BYTES ? `it is ${sizeLabel(size)}; a picture may be at most ${sizeLabel(MAX_UPLOAD_BYTES)}.` : null;
  };
  const pub = placeRoot(i.def?.assets?.public);
  if (pub && !pub.startsWith("private/")) out.set("media", { key: "media", label: "Pictures & media", root: pub, visibility: "public", fixedFolders: null, maxDepth: DRIVE_MAX_DEPTH, companions: true, refuses: picture(pub) });
  const priv = placeRoot(i.def?.assets?.private);
  if (priv && priv.startsWith("private/") && !priv.startsWith(`${PRIVATE_FILES_FOLDER}`)) {
    out.set("media-private", { key: "media-private", label: "Pictures of private pages", root: priv, visibility: "private", fixedFolders: null, maxDepth: DRIVE_MAX_DEPTH, companions: true, refuses: picture(priv) });
  }
  if (addonOn(i.manifest as { addons?: never }, COURSE_WEBSITE) && Array.isArray(i.manifest.terms)) {
    for (const t of i.manifest.terms as Array<{ slug?: unknown; title?: unknown }>) {
      if (typeof t?.slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(t.slug)) continue;
      out.set(`term:${t.slug}`, {
        key: `term:${t.slug}`, label: `This semester (${typeof t.title === "string" ? t.title : t.slug})`, root: `current/${t.slug}/files`, visibility: "public",
        fixedFolders: termItemFolders(i.manifest, t.slug, paths), maxDepth: 1, companions: false,
        refuses: (name, size) => {
          if (!termFileKind(name)) return "students can't be given that kind of file here (PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV, ZIP, pictures, sound and video can).";
          if (name.includes("#")) return "a file for students can't have # in its name; rename it first.";
          return size !== null && size > TERM_FILE_MAX_BYTES ? `it is ${sizeLabel(size)}; a file for students may be at most ${sizeLabel(TERM_FILE_MAX_BYTES)}.` : null;
        },
      });
    }
  }
  return out;
}

/** A folder as people read it: the place's name for its root, else its path below the root ("Exams/2025"). */
export function folderWords(place: LabeledPlace, folder: string): string {
  if (folder === place.root) return place.label;
  const rel = folder.slice(place.root.length + 1);
  return place.fixedFolders ? `${place.label} · ${rel}` : rel;
}

/**
 * What a change does to the pages that link to its files (D5, D6), from every page's links (`links`: page → the course
 * paths it links to; null: a page that can't be read now). Moved files' links are rewritten in the pages this person
 * may change; refused when a page they can't change links to one, when a public page links to one going into Private,
 * and when any page links to a file being deleted. Pages that move themselves carry their own rewrite.
 */
export function linkDecision(i: {
  moves: readonly DriveMove[]; deletes: readonly string[]; links: ReadonlyMap<string, ReadonlySet<string> | null>;
  intoPrivate: boolean; mayWrite: (page: string) => boolean;
}): { rewrite: string[]; usedByDeleted: string[]; publicLinkers: string[]; notYours: string[] } {
  const moved = new Set(i.moves.map((m) => m.from));
  const deleted = new Set(i.deletes);
  const out = { rewrite: [] as string[], usedByDeleted: [] as string[], publicLinkers: [] as string[], notYours: [] as string[] };
  for (const [page, links] of i.links) {
    if (!links || moved.has(page) || deleted.has(page)) continue;
    let toMoved = false, toDeleted = false;
    for (const l of links) { if (moved.has(l)) toMoved = true; if (deleted.has(l)) toDeleted = true; }
    if (toDeleted) out.usedByDeleted.push(page);
    if (!toMoved) continue;
    if (i.intoPrivate && !page.startsWith("private/")) out.publicLinkers.push(page);
    else if (!i.mayWrite(page)) out.notYours.push(page);
    else out.rewrite.push(page);
  }
  for (const k of Object.keys(out) as Array<keyof typeof out>) out[k].sort();
  return out;
}

const quoted = (path: string) => `“${driveBaseName(path)}”`;
const files = (n: number) => (n === 1 ? "1 file" : `${n} files`);

/** History's line for the change (D1): one line, plain words. */
export function driveSummary(i:
  | { op: "move"; from: LabeledPlace; to: LabeledPlace; folder: string; items: number; files: number; only: string | null; links: number }
  | { op: "rename"; place: LabeledPlace; was: string; now: string; folder: boolean; files: number; links: number }
  | { op: "delete"; place: LabeledPlace; files: number; only: string | null; folder: string | null; links?: number }): string {
  const linked = "links" in i && i.links ? `; links updated in ${i.links === 1 ? "1 page" : `${i.links} pages`}` : "";
  if (i.op === "move") {
    const what = i.only ? quoted(i.only) : files(i.files);
    const where = folderWords(i.to, i.folder);
    return i.from.key === i.to.key ? `Moved ${what} to ${where}${linked}` : `Moved ${what} from ${i.from.label} to ${where === i.to.label ? where : `${i.to.label} · ${where}`}${linked}`;
  }
  if (i.op === "rename") return i.folder ? `Renamed the folder ${quoted(i.was)} to ${quoted(i.now)} (${files(i.files)})${linked}` : `Renamed ${quoted(i.was)} to ${quoted(i.now)}${linked}`;
  if (i.folder) return `Deleted the folder ${quoted(i.folder)} (${files(i.files)}) from ${i.place.label}`;
  return `Deleted ${i.only ? quoted(i.only) : files(i.files)} from ${i.place.label}`;
}

/** A list of pages for a sentence: their names, at most `max`, "and N more". */
export function pagesList(names: readonly string[], max = 6): string {
  return `${names.slice(0, max).join(", ")}${names.length > max ? ` and ${names.length - max} more` : ""}`;
}

/**
 * The registered sources a move leaves behind (D8: Alembic never writes the register, so they show as missing until
 * named again): a file named that moved, and a folder named whose files all moved (`paths`: the course's files now).
 */
export function sourcesMoved(registered: readonly string[], moves: readonly DriveMove[], paths: Iterable<string>): string[] {
  const from = new Set(moves.map((m) => m.from));
  const all = [...paths];
  return registered.filter((r) => {
    if (!r.endsWith("/")) return from.has(r);
    const under = all.filter((p) => p.startsWith(r));
    return under.length > 0 && under.every((p) => from.has(p));
  });
}

/** The course path a drive download asks for, from the address's parts (each one segment, URI-encoded), or null. */
export function driveRequestPath(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 16) return null;
  const parts: string[] = [];
  for (const r of raw) {
    let part: string;
    try { part = decodeURIComponent(String(r)); } catch { return null; }
    if (part.includes("/") || part.includes("\\")) return null;
    parts.push(part);
  }
  try { return normalizePath(parts.join("/")); } catch { return null; }
}

/** A drive file's download address. */
export const driveFileHref = (packageId: string, path: string) => `/api/drive/${encodeURIComponent(packageId)}/file/${path.split("/").map(encodeURIComponent).join("/")}`;
