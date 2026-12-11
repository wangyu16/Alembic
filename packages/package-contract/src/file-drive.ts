/**
 * The file drive (docs/specs/v3/file-drive-v3.md, owner 2026-12-10): one way to keep files in every place that holds
 * them (Private → Files, Pictures & media, This semester's item files). Pure: names, folders, and the plans of a move,
 * a rename and a delete over the course's files at one version. A plan is only ever a list of moves (the same bytes
 * at a new place, the committer's `movedFrom`) and deletes, each from the version seen; the caller sends it as ONE
 * change through the one write path. Never a reading of what a file says: a file's place decides everything.
 */
import { normalizePath } from "./path-hygiene";

/** Folder levels below a place's root, at most. */
export const DRIVE_MAX_DEPTH = 6;
/** A new name's length, at most, in characters. */
export const DRIVE_NAME_MAX = 120;
/** Files one operation may touch (a folder counts its files). */
export const DRIVE_MAX_ITEMS = 500;
/** A zip of a selection: at most this many files … */
export const DRIVE_ZIP_MAX_FILES = 500;
/** … and at most this many bytes, all files together. */
export const DRIVE_ZIP_MAX_BYTES = 200 * 1024 * 1024;
/** What travels with a file of its own (a picture's description, contract draft 12). */
export const COMPANION_SUFFIX = ".about.json";

export type DriveVisibility = "public" | "private";

/** A place that holds files (the server builds them from the course's type; see file-drive-v3 §1). */
export interface DrivePlace {
  key: string;
  /** Its folder in the course, without a trailing slash. */
  root: string;
  visibility: DriveVisibility;
  /**
   * null: folders are free (made, renamed, moved, nested up to `maxDepth`). A list: the only folders (full paths, one
   * level), never made, renamed, moved or deleted here (This semester's items: the item binding).
   */
  fixedFolders: readonly string[] | null;
  maxDepth: number;
  /** Does it keep a file's description beside it? (No: a description moved in is deleted, its versions in History.) */
  companions: boolean;
  /** Why a file of this name and size can't be in this place (plain words), or null. Only asked of files coming in. */
  refuses?: (name: string, size: number | null) => string | null;
}

export interface DriveFile { sha: string; size?: number | null }
/** The course's files at one version: path → its blob (and size when known). */
export type DriveTree = ReadonlyMap<string, DriveFile>;

export type DriveItem = { kind: "file"; path: string; sha: string } | { kind: "folder"; path: string };
export interface DriveMove { from: string; to: string; sha: string }
export type DrivePlan =
  | {
    ok: true;
    moves: DriveMove[];
    deletes: Array<{ path: string; sha: string }>;
    /** Files and folders given another name because theirs was taken where they went ("name (2)"). */
    renamed: Array<{ from: string; to: string; folder?: true }>;
    /** A rename's new name as it is kept (its ending added back when it was left out). */
    name?: string;
    /** Files the person sees (descriptions not counted). */
    files: number;
    /** Items left where they were (already there). */
    skipped: number;
  }
  | { ok: false; message: string };

const fail = (message: string): DrivePlan => ({ ok: false, message });
const lower = (s: string) => s.toLowerCase();
export const driveBaseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const driveParent = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** A file's ending as the kind rule reads it ("" when none; ".tar.gz" reads ".gz"). */
export const driveEnding = (name: string): string => { const m = /(\.[^./]+)$/.exec(name); return m && m.index > 0 ? m[1]!.toLowerCase() : ""; };

/** Is this a description file (a picture's `.about.json`) whose own file is in the tree? Then it travels, unseen. */
export function isDriveCompanion(path: string, tree: DriveTree): boolean {
  return path.endsWith(COMPANION_SUFFIX) && tree.has(path.slice(0, -COMPANION_SUFFIX.length));
}

/** Is `path` inside the place (a file or folder below its root)? By the raw prefix only, then the path rules. */
export function inDrivePlace(place: DrivePlace, path: string): boolean {
  if (typeof path !== "string" || !path.startsWith(`${place.root}/`) || path.length <= place.root.length + 1) return false;
  try { normalizePath(path); } catch { return false; }
  return true;
}

/** Folder levels of a folder below its place's root (the root: 0). */
export const driveFolderDepth = (place: DrivePlace, folder: string): number => (folder === place.root ? 0 : folder.slice(place.root.length + 1).split("/").length);

const FORBIDDEN = /[\\/:*?"<>|%]/;
const INVISIBLE = /[\u0000-\u001f\u007f]|\p{Cf}/u;

/**
 * A name a person typed for a file or folder (rename, new folder): Unicode NFC, spaces at the ends dropped and runs of
 * spaces made one; refused (in plain words) when empty, longer than 120 characters, holding `/` `\` `:` `*` `?` `"`
 * `<` `>` `|` `%`, a control or invisible character, `..`, or starting with a dot. Never silently changed otherwise.
 */
export function checkDriveName(raw: unknown, what: "file" | "folder" = "file"): { ok: true; name: string } | { ok: false; message: string } {
  const name = String(raw ?? "").normalize("NFC").replace(/[ \t]+/g, " ").trim();
  const noun = what === "file" ? "A file's name" : "A folder's name";
  if (!name) return { ok: false, message: `Type a name for the ${what}.` };
  if ([...name].length > DRIVE_NAME_MAX) return { ok: false, message: `${noun} may be at most ${DRIVE_NAME_MAX} characters.` };
  if (INVISIBLE.test(name)) return { ok: false, message: `${noun} can't hold line breaks or invisible characters.` };
  if (FORBIDDEN.test(name)) return { ok: false, message: `${noun} can't hold / \\ : * ? " < > | or %.` };
  if (name.includes("..")) return { ok: false, message: `${noun} can't hold two dots in a row.` };
  if (name.startsWith(".")) return { ok: false, message: `${noun} can't start with a dot.` };
  return { ok: true, name };
}

/**
 * "Report (2).pdf", "Report (3).pdf", … the first free among `taken` (lower-case names), its ending kept. A folder has
 * no ending ("Week 1.5" → "Week 1.5 (2)").
 */
export function freeDriveName(name: string, taken: ReadonlySet<string>, what: "file" | "folder" = "file"): string {
  if (!taken.has(lower(name))) return name;
  const ext = what === "folder" ? "" : driveEnding(name);
  const stem = (ext ? name.slice(0, -ext.length) : name).replace(/ \(\d+\)$/, "");
  const keep = ext ? name.slice(name.length - ext.length) : "";
  for (let n = 2; n < 100_000; n++) {
    const cut = [...stem].slice(0, DRIVE_NAME_MAX - keep.length - 8).join("");
    const next = `${cut} (${n})${keep}`;
    if (!taken.has(lower(next))) return next;
  }
  return `${stem} (${Date.now()})${keep}`;
}

/** Every folder of the place that holds a file (each file's folders up to the root), and its fixed folders. */
export function driveFolders(place: DrivePlace, tree: DriveTree): Set<string> {
  const out = new Set<string>(place.fixedFolders ?? []);
  for (const p of tree.keys()) {
    if (!inDrivePlace(place, p)) continue;
    for (let f = driveParent(p); f.length > place.root.length; f = driveParent(f)) out.add(f);
  }
  return out;
}

/** The files under a folder (any depth), from the tree. */
export const driveFilesUnder = (tree: DriveTree, folder: string): string[] => [...tree.keys()].filter((p) => p.startsWith(`${folder}/`));

/** The names directly in a folder (files and folders), lower-case. */
function namesIn(tree: DriveTree, folder: string): Set<string> {
  const out = new Set<string>();
  for (const p of tree.keys()) {
    if (!p.startsWith(`${folder}/`)) continue;
    out.add(lower(p.slice(folder.length + 1).split("/")[0]!));
  }
  return out;
}

/** The folders directly in a folder, lower-case name → their path. */
function foldersIn(tree: DriveTree, folder: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of tree.keys()) {
    if (!p.startsWith(`${folder}/`)) continue;
    const rest = p.slice(folder.length + 1).split("/");
    if (rest.length > 1) out.set(lower(rest[0]!), `${folder}/${rest[0]}`);
  }
  return out;
}

/**
 * A folder a person chose as the target (a folder of the place, its root, or a new one not in the course yet): its
 * new parts must be names (D3), never deeper than the place allows, never where a file is; a place with fixed folders
 * takes only those. The folder as it should be written (an existing folder's letter case wins), or why not.
 */
export function driveTargetFolder(place: DrivePlace, tree: DriveTree, folder: string): { ok: true; folder: string } | { ok: false; message: string } {
  if (place.fixedFolders) {
    const hit = place.fixedFolders.find((f) => f === folder);
    return hit ? { ok: true, folder: hit } : { ok: false, message: "Choose one of the folders in the list." };
  }
  if (folder === place.root) return { ok: true, folder };
  if (!inDrivePlace(place, folder)) return { ok: false, message: "That folder isn't in this place." };
  const parts = folder.slice(place.root.length + 1).split("/");
  if (parts.length > place.maxDepth) return { ok: false, message: `Folders go at most ${place.maxDepth} levels deep.` };
  let at = place.root;
  for (const part of parts) {
    const existing = foldersIn(tree, at).get(lower(part));
    if (existing) { at = existing; continue; }
    const named = checkDriveName(part, "folder");
    if (!named.ok) return named;
    if (namesIn(tree, at).has(lower(named.name))) return { ok: false, message: `A file named “${named.name}” is already there; a folder can't share its name.` };
    at = `${at}/${named.name}`;
  }
  return { ok: true, folder: at };
}

interface Expanded { from: string; to: string; sha: string; companion: boolean }

/** The checks every plan ends with: count, the new places' paths, what the target place takes in. */
function finish(i: {
  tree: DriveTree; from: DrivePlace; to: DrivePlace; moves: Expanded[]; deletes: Array<{ path: string; sha: string }>;
  renamed: Array<{ from: string; to: string; folder?: true }>; skipped: number; name?: string;
}): DrivePlan {
  const visible = i.moves.filter((m) => !m.companion).length + i.deletes.filter((d) => !isDriveCompanion(d.path, i.tree)).length;
  if (visible > DRIVE_MAX_ITEMS) return fail(`That is ${visible} files; one change can take at most ${DRIVE_MAX_ITEMS}. Do it in parts.`);
  const seen = new Set<string>();
  for (const m of i.moves) {
    try { normalizePath(m.to); } catch { return fail(`“${driveBaseName(m.from)}” can't go there: its new place would be too long or not a name.`); }
    if (!inDrivePlace(i.to, m.to)) return fail("That isn't a place in this course's files.");
    const depth = driveFolderDepth(i.to, driveParent(m.to));
    if (depth > i.to.maxDepth) return fail(i.to.maxDepth === 1 ? "Files go directly into an item's folder here." : `Folders go at most ${i.to.maxDepth} levels deep; “${driveBaseName(m.from)}” would be deeper.`);
    if (i.to.fixedFolders && !i.to.fixedFolders.includes(driveParent(m.to))) return fail("Files go into one of the item folders here.");
    if (seen.has(lower(m.to)) || (i.tree.has(m.to) && m.to !== m.from)) return fail(`Two files would have the same place (${driveBaseName(m.to)}); nothing was changed.`);
    seen.add(lower(m.to));
  }
  if (i.from.key !== i.to.key && i.to.refuses) {
    const refused: string[] = [];
    for (const m of i.moves) {
      if (m.companion) continue;
      const why = i.to.refuses(driveBaseName(m.to), i.tree.get(m.from)?.size ?? null);
      if (why) refused.push(`“${driveBaseName(m.from)}”: ${why}`);
    }
    if (refused.length) return fail(`Nothing was moved. ${refused.slice(0, 5).join(" ")}${refused.length > 5 ? ` And ${refused.length - 5} more.` : ""}`);
  }
  const moves = i.moves.filter((m) => m.from !== m.to).map(({ from, to, sha }) => ({ from, to, sha }));
  if (!moves.length && !i.deletes.length) return fail(i.skipped ? "It is already there; nothing was moved." : "Nothing to do.");
  return { ok: true, moves, deletes: i.deletes, renamed: i.renamed, files: visible, skipped: i.skipped, ...(i.name ? { name: i.name } : {}) };
}

/** The selected items, checked at the version read: each in the place, each file still the version seen, no repeats. */
function checkItems(place: DrivePlace, tree: DriveTree, items: readonly DriveItem[]): { ok: true; items: DriveItem[] } | { ok: false; message: string } {
  if (!items.length) return { ok: false, message: "Select a file or folder first." };
  if (items.length > DRIVE_MAX_ITEMS) return { ok: false, message: `One change can take at most ${DRIVE_MAX_ITEMS} files. Do it in parts.` };
  for (const it of items) {
    if (!inDrivePlace(place, it.path)) return { ok: false, message: "That isn't one of this place's files." };
    if (it.kind === "file") {
      const now = tree.get(it.path);
      if (!now) return { ok: false, message: `“${driveBaseName(it.path)}” is no longer there (moved or deleted meanwhile); look again.` };
      if (now.sha !== it.sha) return { ok: false, message: `“${driveBaseName(it.path)}” changed meanwhile; look again, then try.` };
    } else {
      if (place.fixedFolders) return { ok: false, message: "An item's folder goes with its item: change items on This semester." };
      if (!driveFilesUnder(tree, it.path).length) return { ok: false, message: `The folder “${driveBaseName(it.path)}” has no files (or is gone); nothing to change.` };
    }
  }
  // A file or folder inside a selected folder goes with that folder.
  const folders = items.filter((x) => x.kind === "folder").map((x) => x.path);
  const out: DriveItem[] = [];
  const keys = new Set<string>();
  for (const it of items) {
    if (folders.some((f) => it.path.startsWith(`${f}/`))) continue;
    const key = `${it.kind}:${it.path}`;
    if (keys.has(key)) continue;
    keys.add(key);
    out.push(it);
  }
  return { ok: true, items: out };
}

/** A file's description, moved beside it (or deleted when the place keeps none). */
function withCompanion(tree: DriveTree, to: DrivePlace, from: string, dest: string, moves: Expanded[], deletes: Array<{ path: string; sha: string }>, covered: (p: string) => boolean): void {
  const c = `${from}${COMPANION_SUFFIX}`;
  const got = tree.get(c);
  if (!got || covered(c)) return;
  if (to.companions) moves.push({ from: c, to: `${dest}${COMPANION_SUFFIX}`, sha: got.sha, companion: true });
  else deletes.push({ path: c, sha: got.sha });
}

/**
 * Move the selected files and folders into `folder` of the place `to` (the same place, or another: the caller asks
 * first, file-drive-v3 D6). A file or folder whose name is taken there gets "name (2)" (folders are never merged); a
 * folder into itself or one of its own folders, or deeper than the place allows, is refused.
 */
export function planDriveMove(i: { tree: DriveTree; from: DrivePlace; to: DrivePlace; items: readonly DriveItem[]; folder: string }): DrivePlan {
  const checked = checkItems(i.from, i.tree, i.items);
  if (!checked.ok) return checked;
  const target = driveTargetFolder(i.to, i.tree, i.folder);
  if (!target.ok) return target;
  const T = target.folder;
  const taken = namesIn(i.tree, T);
  const folderNames = foldersIn(i.tree, T);
  const moves: Expanded[] = [];
  const deletes: Array<{ path: string; sha: string }> = [];
  const renamed: Array<{ from: string; to: string; folder?: true }> = [];
  let skipped = 0;
  const folders = checked.items.filter((x) => x.kind === "folder").map((x) => x.path);
  const covered = (p: string) => folders.some((f) => p.startsWith(`${f}/`)) || checked.items.some((x) => x.path === p);
  for (const it of checked.items) {
    const name = driveBaseName(it.path);
    if (driveParent(it.path) === T) { skipped++; continue; }
    if (it.kind === "folder") {
      if (T === it.path || T.startsWith(`${it.path}/`)) return fail(`The folder “${name}” can't go into itself or one of its own folders.`);
      // A name taken there (a folder or a file of that name): the folder goes as "name (2)", as a file would; folders
      // are never merged.
      const fresh = freeDriveName(name, taken, "folder");
      taken.add(lower(fresh));
      folderNames.set(lower(fresh), it.path);
      const dest = `${T}/${fresh}`;
      if (fresh !== name) renamed.push({ from: it.path, to: dest, folder: true });
      for (const p of driveFilesUnder(i.tree, it.path).sort()) {
        const to = `${dest}${p.slice(it.path.length)}`;
        if (p.endsWith(COMPANION_SUFFIX) && !i.to.companions && isDriveCompanion(p, i.tree)) { deletes.push({ path: p, sha: i.tree.get(p)!.sha }); continue; }
        moves.push({ from: p, to, sha: i.tree.get(p)!.sha, companion: isDriveCompanion(p, i.tree) });
      }
    } else {
      const fresh = freeDriveName(name, taken);
      taken.add(lower(fresh));
      const dest = `${T}/${fresh}`;
      if (fresh !== name) renamed.push({ from: it.path, to: dest });
      moves.push({ from: it.path, to: dest, sha: it.sha, companion: false });
      withCompanion(i.tree, i.to, it.path, dest, moves, deletes, covered);
    }
  }
  return finish({ tree: i.tree, from: i.from, to: i.to, moves, deletes, renamed, skipped });
}

/**
 * Rename one file or folder in its folder. A file keeps its ending (its kind: left out, it is added back; another one is
 * refused); a name taken there is refused (never a silent "(2)" on a name the person typed); a folder's rename moves
 * every file in it.
 */
export function planDriveRename(i: { tree: DriveTree; place: DrivePlace; item: DriveItem; name: string }): DrivePlan {
  const checked = checkItems(i.place, i.tree, [i.item]);
  if (!checked.ok) return checked;
  const named = checkDriveName(i.name, i.item.kind);
  if (!named.ok) return named;
  const old = driveBaseName(i.item.path);
  // A file's ending is its kind: left out, it is kept for the person ("beta" → "beta.txt"); only another ending is refused.
  const was = i.item.kind === "file" ? driveEnding(old) : "";
  const name = was && !driveEnding(named.name) ? `${named.name}${old.slice(old.length - was.length)}` : named.name;
  if ([...name].length > DRIVE_NAME_MAX) return fail(`A file's name may be at most ${DRIVE_NAME_MAX} characters.`);
  if (name === old) return fail("That is its name already.");
  const parent = driveParent(i.item.path);
  const siblings = namesIn(i.tree, parent);
  siblings.delete(lower(old));
  if (siblings.has(lower(name))) return fail(`“${name}” is already taken in this folder. Choose another name.`);
  const moves: Expanded[] = [];
  const deletes: Array<{ path: string; sha: string }> = [];
  const dest = `${parent}/${name}`;
  if (i.item.kind === "file") {
    if (driveEnding(name) !== was) return fail(was ? `Keep its ending “${was}” (it says what kind of file it is): for example “${name.replace(/\.[^.]*$/, "")}${was}”.` : "This file has no ending; its new name can't add one.");
    if (i.place.refuses) { const why = i.place.refuses(name, i.tree.get(i.item.path)?.size ?? null); if (why) return fail(why); }
    moves.push({ from: i.item.path, to: dest, sha: i.item.sha, companion: false });
    withCompanion(i.tree, i.place, i.item.path, dest, moves, deletes, () => false);
  } else {
    for (const p of driveFilesUnder(i.tree, i.item.path).sort()) moves.push({ from: p, to: `${dest}${p.slice(i.item.path.length)}`, sha: i.tree.get(p)!.sha, companion: isDriveCompanion(p, i.tree) });
  }
  // A rename only in letter case: the new places differ from the old only so (the tree still has the old ones).
  const caseOnly = lower(name) === lower(old);
  const tree = caseOnly ? new Map([...i.tree].filter(([p]) => !moves.some((m) => m.from === p))) : i.tree;
  return finish({ tree, from: i.place, to: i.place, moves, deletes, renamed: [], skipped: 0, name });
}

/** Delete the selected files and folders (a folder: every file in it; a file: its description too). */
export function planDriveDelete(i: { tree: DriveTree; place: DrivePlace; items: readonly DriveItem[] }): DrivePlan {
  const checked = checkItems(i.place, i.tree, i.items);
  if (!checked.ok) return checked;
  const deletes: Array<{ path: string; sha: string }> = [];
  const seen = new Set<string>();
  const add = (p: string) => { const f = i.tree.get(p); if (f && !seen.has(p)) { seen.add(p); deletes.push({ path: p, sha: f.sha }); } };
  for (const it of checked.items) {
    if (it.kind === "folder") driveFilesUnder(i.tree, it.path).sort().forEach(add);
    else { add(it.path); add(`${it.path}${COMPANION_SUFFIX}`); }
  }
  return finish({ tree: i.tree, from: i.place, to: i.place, moves: [], deletes, renamed: [], skipped: 0 });
}

/** What a move between two places makes of the files: public, private, or neither (the same visibility). */
export function driveCrossing(from: DrivePlace, to: DrivePlace): "to-public" | "to-private" | null {
  if (from.visibility === to.visibility) return null;
  return to.visibility === "public" ? "to-public" : "to-private";
}

/** The files a zip of the selection holds (folders expanded; descriptions left out), in order, or why not. */
export function driveZipSelection(place: DrivePlace, tree: DriveTree, paths: readonly string[]): { ok: true; files: Array<{ path: string; name: string; sha: string; size: number | null }>; bytes: number } | { ok: false; message: string } {
  if (!paths.length) return { ok: false, message: "Select a file or folder first." };
  const out = new Map<string, DriveFile>();
  for (const raw of paths.slice(0, DRIVE_ZIP_MAX_FILES + 1)) {
    const folder = raw.endsWith("/");
    const p = folder ? raw.slice(0, -1) : raw;
    if (!inDrivePlace(place, p)) return { ok: false, message: "That isn't one of this place's files." };
    const list = folder ? driveFilesUnder(tree, p) : [p];
    for (const f of list) { const got = tree.get(f); if (got && !isDriveCompanion(f, tree)) out.set(f, got); }
  }
  if (!out.size) return { ok: false, message: "Those files are no longer there." };
  if (out.size > DRIVE_ZIP_MAX_FILES) return { ok: false, message: `A zip holds at most ${DRIVE_ZIP_MAX_FILES} files; select fewer.` };
  const bytes = [...out.values()].reduce((n, f) => n + (f.size ?? 0), 0);
  if (bytes > DRIVE_ZIP_MAX_BYTES) return { ok: false, message: `Those files come to more than ${DRIVE_ZIP_MAX_BYTES / 1024 / 1024} MB, the most one zip holds; select fewer.` };
  // Names inside the zip: relative to the deepest folder all of them share (one file: its name).
  const files = [...out.keys()].sort();
  let common = driveParent(files[0]!);
  while (common && !files.every((f) => f.startsWith(`${common}/`))) common = driveParent(common);
  return { ok: true, bytes, files: files.map((f) => ({ path: f, name: common ? f.slice(common.length + 1) : f, sha: out.get(f)!.sha, size: out.get(f)!.size ?? null })) };
}

/** A file a change deleted, as it was just before (its path and blob then). */
export interface DriveDeleted { path: string; sha: string; size: number | null }

/**
 * "Bring them back" (History's line of a drive delete, file-drive-v3 D9): the files one change deleted, each back in
 * its folder, in ONE change. A file whose very bytes are in the course now (brought back already, or moved or renamed
 * since: the course has it under another name) is left out, never made twice; a name taken now gets "name (2)", as a
 * move's, and is said. A picture's description comes back beside it, under its new name. Never a page (Pages' own).
 */
export function planDriveBringBack(i: { deleted: readonly DriveDeleted[]; tree: DriveTree; isPage?: (path: string) => boolean }):
  {
    ok: true; files: Array<{ path: string; from: string; sha: string; size: number | null }>; renamed: Array<{ from: string; to: string }>; already: string[];
    /** Each file left out, by its deleted path and where its bytes are now (the same path: added again since). */
    alreadyAs: Array<{ from: string; at: string }>;
  } | { ok: false; message: string } {
  const there = new Map<string, string>();
  for (const [p, f] of i.tree) if (!there.has(f.sha)) there.set(f.sha, p);
  const byPath = new Map(i.deleted.map((d) => [d.path, d]));
  const files: Array<{ path: string; from: string; sha: string; size: number | null }> = [];
  const renamed: Array<{ from: string; to: string }> = [];
  const already: string[] = [];
  const alreadyAs: Array<{ from: string; at: string }> = [];
  const takenIn = new Map<string, Set<string>>();
  const taken = (folder: string) => { let s = takenIn.get(folder); if (!s) { s = namesIn(i.tree, folder); takenIn.set(folder, s); } return s; };
  const mains = i.deleted.filter((d) => !(d.path.endsWith(COMPANION_SUFFIX) && byPath.has(d.path.slice(0, -COMPANION_SUFFIX.length))));
  if (mains.length > DRIVE_MAX_ITEMS) return { ok: false, message: `That is ${mains.length} files; one change can bring back at most ${DRIVE_MAX_ITEMS}.` };
  for (const d of [...mains].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    try { normalizePath(d.path); } catch { continue; }
    if (i.isPage?.(d.path)) continue;
    if (i.tree.get(d.path)?.sha === d.sha || there.has(d.sha)) {
      const at = i.tree.get(d.path)?.sha === d.sha ? d.path : there.get(d.sha)!;
      already.push(at);
      alreadyAs.push({ from: d.path, at });
      continue;
    }
    const folder = driveParent(d.path);
    const name = freeDriveName(driveBaseName(d.path), taken(folder));
    taken(folder).add(lower(name));
    const to = `${folder}/${name}`;
    if (to !== d.path) renamed.push({ from: d.path, to });
    files.push({ path: to, from: d.path, sha: d.sha, size: d.size });
    const c = byPath.get(`${d.path}${COMPANION_SUFFIX}`);
    if (c && !i.tree.has(`${to}${COMPANION_SUFFIX}`)) files.push({ path: `${to}${COMPANION_SUFFIX}`, from: c.path, sha: c.sha, size: c.size });
  }
  if (!files.length) return already.length ? { ok: false, message: already.length === 1 ? "It is in the course already; nothing to bring back." : "They are in the course already; nothing to bring back." } : { ok: false, message: "Nothing to bring back." };
  return { ok: true, files, renamed, already, alreadyAs };
}
