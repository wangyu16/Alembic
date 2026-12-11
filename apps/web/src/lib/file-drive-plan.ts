/**
 * The file drive's places and words (docs/specs/v3/file-drive-v3.md), pure: which places a course has (from its own
 * type's asset places, its terms and the private files' limit), what a move does to the pages that link to the files
 * (D5, D6), and the History line and outcome a change gets (D1, UI-3). The server (`file-drive-server.ts`) reads the
 * course and sends the change; nothing here reads or writes anything.
 */
import {
  addonOn, COURSE_WEBSITE, DRIVE_MAX_DEPTH, driveBaseName, fileKind, isTermItemId, MAX_UPLOAD_BYTES, normalizePath, PRIVATE_FILES_FOLDER, termFileKind,
  TERM_FILE_MAX_BYTES, termsWithItems, type DriveMove, type DrivePlace, type SemesterManifest, type SiteType,
} from "@alembic/package-contract";
import { sizeLabel } from "./size-label";

export interface LabeledPlace extends DrivePlace {
  /** Its name for people ("Private → Files", "Pictures & media", …). */
  label: string;
  /** Its fixed folders' names for people (This semester: each item's title). */
  folderLabels?: ReadonlyMap<string, string>;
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

/** Each item folder's name for people: the item's title as the course keeps it (else its kind's name, else its id). */
export function termItemLabels(manifest: Record<string, unknown>, slug: string, paths: Iterable<string>): Map<string, string> {
  try {
    const term = termsWithItems(manifest as SemesterManifest, paths).find((t) => t.slug === slug);
    return new Map((term?.items ?? []).map((it) => [`current/${slug}/files/${it.id}`, it.title]));
  } catch {
    return new Map(); // a course's settings that don't read as terms: the folders' own names
  }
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
        fixedFolders: termItemFolders(i.manifest, t.slug, paths), folderLabels: termItemLabels(i.manifest, t.slug, paths), maxDepth: 1, companions: false,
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

/**
 * A folder as people read it: the place's name for its root; its path below the root with " / " between folders
 * ("Week 2 / Week 1"); an item folder of This semester by its item's title ("This semester (Fall 2026) · Assignments").
 */
export function folderWords(place: LabeledPlace, folder: string): string {
  if (folder === place.root) return place.label;
  const rel = folder.slice(place.root.length + 1);
  return place.fixedFolders ? `${place.label} · ${place.folderLabels?.get(folder) ?? rel}` : rel.split("/").join(" / ");
}

/** A folder with its place named too (a change between places): "Pictures & media · gases", the root as the place. */
export function placeFolderWords(place: LabeledPlace, folder: string): string {
  const w = folderWords(place, folder);
  return folder === place.root || place.fixedFolders ? w : `${place.label} · ${w}`;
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

/**
 * History's line for the change (D1): one line, plain words. A folder moved or deleted on its own is named as the folder
 * (never a file inside it), with the name it got where one was taken; the folders are the real ones ("to Week 2 /
 * Week 1", "from Week 2"), the place named only when the change goes between places.
 */
export function driveSummary(i:
  | { op: "move"; from: LabeledPlace; to: LabeledPlace; folder: string; items: number; files: number; only: string | null; links: number; item?: string | null; as?: string | null; fromFolder?: string | null }
  | { op: "rename"; place: LabeledPlace; was: string; now: string; folder: boolean; files: number; links: number }
  | { op: "delete"; place: LabeledPlace; files: number; only: string | null; folder: string | null; links?: number; fromFolder?: string | null }): string {
  const linked = "links" in i && i.links ? `; links updated in ${i.links === 1 ? "1 page" : `${i.links} pages`}` : "";
  if (i.op === "move") {
    const what = i.item ? `the folder ${quoted(i.item)}` : i.only ? quoted(i.only) : files(i.files);
    const tail = `${i.as ? ` as ${quoted(i.as)}` : ""}${i.item ? ` (${files(i.files)})` : ""}${linked}`;
    if (i.from.key === i.to.key) return `Moved ${what} to ${folderWords(i.to, i.folder)}${tail}`;
    return `Moved ${what} from ${placeFolderWords(i.from, i.fromFolder ?? i.from.root)} to ${placeFolderWords(i.to, i.folder)}${tail}`;
  }
  if (i.op === "rename") return i.folder ? `Renamed the folder ${quoted(i.was)} to ${quoted(i.now)} (${files(i.files)})${linked}` : `Renamed ${quoted(i.was)} to ${quoted(i.now)}${linked}`;
  const from = folderWords(i.place, i.fromFolder ?? i.place.root);
  if (i.folder) return `Deleted the folder ${quoted(i.folder)} (${files(i.files)}) from ${from}`;
  return `Deleted ${i.only ? quoted(i.only) : files(i.files)} from ${from}`;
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

/**
 * A refusal the committer gave a queued change ("<path>: <why>", or a sentence of its own), said for people: the file by
 * its name, never its path, and what to do. Never empty: a change refused without a reason says so.
 */
export function plainRefusal(reason: string | null | undefined): string {
  const r = (reason ?? "").replace(/\s+/g, " ").trim();
  if (!r) return "the course didn't take it and gave no reason; look again, then try";
  const name = (p: string) => `“${driveBaseName(p)}”`;
  const allowed = /^not allowed to change (.+)$/.exec(r);
  if (allowed) return `you may not change ${name(allowed[1]!)}`;
  // A course path never holds ":" (D3), so the first ": " after one ends it.
  const m = /^([^:\s][^:]*\/[^:]*|[^:\s/]+\.[^:\s/]+): (.+)$/.exec(r);
  if (!m) return r.replace(/\.$/, "");
  const [, path, why] = m as unknown as [string, string, string];
  if (/no longer there/.test(why)) return `${name(path)} was moved or deleted meanwhile; look again, then try`;
  if (/changed meanwhile/.test(why)) return `${name(path)} changed meanwhile; look again, then try`;
  if (/a file is already there/.test(why)) return `a file named ${name(path)} is there now; look again, then try`;
  return `${name(path)}: ${why.replace(/\.$/, "")}`;
}

/**
 * The files a change deleted, from its queue row (its payload as sent, or the stub a finished row is compacted to, and
 * its result): an entry with no text, no blob and no `movedFrom` whose outcome isn't a move. A move or rename is never
 * a deletion (its old place goes with `movedFrom`); a folder's delete lists every file in it. With the version deleted
 * when the payload still has it (`baseBlob`).
 */
export function deletesOfRow(payload: unknown, result: unknown): Array<{ path: string; sha: string | null }> {
  const files = (payload as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) return [];
  const outcomes = (result as { files?: unknown } | null)?.files;
  const movedTo = new Set(Array.isArray(outcomes) ? outcomes.filter((o) => o && typeof o === "object" && typeof (o as { movedFrom?: unknown }).movedFrom === "string").map((o) => String((o as { path?: unknown }).path)) : []);
  const out: Array<{ path: string; sha: string | null }> = [];
  for (const f of files) {
    if (!f || typeof f !== "object") continue;
    const x = f as { path?: unknown; text?: unknown; blob?: unknown; movedFrom?: unknown; baseBlob?: unknown; version?: unknown };
    if (typeof x.path !== "string" || (x.text !== undefined && x.text !== null) || (x.blob !== undefined && x.blob !== null) || x.movedFrom || x.version || movedTo.has(x.path)) continue;
    out.push({ path: x.path, sha: typeof x.baseBlob === "string" && /^[0-9a-f]{40}$/.test(x.baseBlob) ? x.baseBlob : null });
  }
  return out;
}

/**
 * Private → Files' "Deleted files": what the course's own changes really deleted there (`deletesOfRow`, newest first),
 * each path once, not in the course now, and not brought back under another name (its version deleted is nowhere in
 * the course now). A file deleted with its folder is listed; a file moved or renamed is not.
 */
export function deletedList(i: {
  rows: ReadonlyArray<{ payload: unknown; result: unknown; at: string }>; root: string; tree: ReadonlyMap<string, string>; isPage: (path: string) => boolean;
}): Array<{ path: string; at: string; sha: string | null }> {
  const shas = new Set(i.tree.values());
  const seen = new Set<string>();
  const out: Array<{ path: string; at: string; sha: string | null }> = [];
  for (const r of i.rows) {
    for (const d of deletesOfRow(r.payload, r.result)) {
      if (seen.has(d.path)) continue;
      seen.add(d.path);
      if (!d.path.startsWith(`${i.root}/`) || d.path.endsWith(".about.json") || i.isPage(d.path)) continue;
      if (i.tree.has(d.path) || (d.sha && shas.has(d.sha))) continue;
      out.push({ path: d.path, at: r.at, sha: d.sha });
    }
  }
  return out;
}
