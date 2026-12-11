/**
 * The file drive's view, pure (docs/specs/v3/file-drive-v3.md §2): the rows of one folder (its folders, then its files),
 * the filter across the whole place, sorting, the range a shift-click selects, and what a selection is as items for an
 * operation. No React here: the component (`file-drive.tsx`) only shows what this computes.
 */
import { checkDriveName, DRIVE_NAME_MAX, driveBaseName, driveEnding, driveParent, type DriveItem } from "@alembic/package-contract";
import type { DriveEntry, DrivePlaceView } from "@/lib/file-drive-types";

export type SortBy = "name" | "date" | "size";
export type Row =
  | { kind: "folder"; key: string; path: string; name: string; label: string; count: number; empty: boolean; where?: string; arriving?: undefined }
  | { kind: "file"; key: string; path: string; name: string; entry: DriveEntry; where?: string; /** Sent, on its way into the course: "Adding…" */ arriving?: boolean };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Every folder of the place: those holding files (each up to the root), the place's own, and new ones kept here. */
export function allFolders(place: DrivePlaceView, files: readonly DriveEntry[], made: readonly string[]): string[] {
  const out = new Set<string>(place.folders.map((f) => f.path));
  for (const f of files) for (let d = driveParent(f.path); d.length > place.root.length; d = driveParent(d)) out.add(d);
  for (const m of made) if (m.startsWith(`${place.root}/`)) for (let d = m; d.length > place.root.length; d = driveParent(d)) out.add(d);
  return [...out].sort((a, b) => collator.compare(a, b));
}

/** A folder's name to show: the place's label for an item folder, else its own name. */
export function folderLabel(place: DrivePlaceView, path: string): string {
  return place.folders.find((f) => f.path === path)?.label ?? driveBaseName(path);
}

/**
 * The rows of `cwd`: its folders by name, then its files sorted; with a filter, every match in the place. Files sent and
 * not in the course yet (`arriving`) are listed in their folder at once, marked, until the course has them.
 */
export function rowsOf(i: { place: DrivePlaceView; files: readonly DriveEntry[]; folders: readonly string[]; cwd: string; filter: string; sort: SortBy; desc: boolean; arriving?: ReadonlyArray<{ path: string; size: number }> }): Row[] {
  const words = i.filter.toLowerCase().split(/\s+/).filter(Boolean);
  const countUnder = (folder: string) => i.files.filter((f) => f.path.startsWith(`${folder}/`)).length;
  const rel = (p: string) => driveParent(p) === i.place.root ? undefined : driveParent(p).slice(i.place.root.length + 1);
  const folderRow = (p: string, where?: string): Row => { const n = countUnder(p); return { kind: "folder", key: `d:${p}`, path: p, name: driveBaseName(p), label: folderLabel(i.place, p), count: n, empty: n === 0, ...(where ? { where } : {}) }; };
  const fileRow = (f: DriveEntry, where?: string): Row => ({ kind: "file", key: `f:${f.path}`, path: f.path, name: driveBaseName(f.path), entry: f, ...(where ? { where } : {}) });
  let folders: Row[];
  let files: Row[];
  if (words.length) {
    const match = (s: string) => words.every((w) => s.toLowerCase().includes(w));
    folders = i.folders.filter((p) => match(folderLabel(i.place, p))).map((p) => folderRow(p, rel(p)));
    files = i.files.filter((f) => match(`${driveBaseName(f.path)} ${f.words ?? ""}`)).map((f) => fileRow(f, rel(f.path)));
  } else {
    folders = i.folders.filter((p) => driveParent(p) === i.cwd).map((p) => folderRow(p));
    files = i.files.filter((f) => driveParent(f.path) === i.cwd).map((f) => fileRow(f));
  }
  const have = new Set(i.files.map((f) => f.path));
  for (const a of i.arriving ?? []) {
    if (have.has(a.path) || driveParent(a.path) !== i.cwd || words.length) continue;
    files.push({ kind: "file", key: `a:${a.path}`, path: a.path, name: driveBaseName(a.path), arriving: true, entry: { path: a.path, sha: "", size: a.size, at: null, href: "" } });
  }
  folders.sort((a, b) => collator.compare((a as { label: string }).label, (b as { label: string }).label));
  const dir = i.desc ? -1 : 1;
  files.sort((a, b) => {
    const x = (a as { entry: DriveEntry }).entry, y = (b as { entry: DriveEntry }).entry;
    let c = 0;
    if (i.sort === "date") c = (x.at ? Date.parse(x.at) : 0) - (y.at ? Date.parse(y.at) : 0);
    else if (i.sort === "size") c = (x.size ?? 0) - (y.size ?? 0);
    if (c === 0) c = collator.compare(a.name, b.name);
    return c * dir;
  });
  return [...folders, ...files];
}

/** The keys a shift-click selects: every row from the last one clicked to this one (in the order shown). */
export function rangeKeys(rows: readonly Row[], anchor: string | null, to: string): string[] {
  const a = anchor ? rows.findIndex((r) => r.key === anchor) : -1;
  const b = rows.findIndex((r) => r.key === to);
  if (b < 0) return [];
  if (a < 0) return [to];
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return rows.slice(lo, hi + 1).map((r) => r.key);
}

/** The selection as items for an operation (only rows still listed; new empty folders kept here are no item). */
export function selectedItems(selected: ReadonlySet<string>, files: readonly DriveEntry[], folders: readonly string[], made: readonly string[]): DriveItem[] {
  const out: DriveItem[] = [];
  for (const key of selected) {
    const path = key.slice(2);
    if (key.startsWith("f:")) { const f = files.find((x) => x.path === path); if (f) out.push({ kind: "file", path, sha: f.sha }); }
    else if (key.startsWith("d:") && folders.includes(path) && files.some((f) => f.path.startsWith(`${path}/`)) && !made.includes(path)) out.push({ kind: "folder", path });
  }
  return out;
}

/** The folders a selection can't go to: each selected folder and everything in it, and where every selected item is now. */
export function blockedTargets(items: readonly DriveItem[], folders: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const it of items) if (it.kind === "folder") for (const f of folders) if (f === it.path || f.startsWith(`${it.path}/`)) out.add(f);
  const parents = new Set(items.map((x) => driveParent(x.path)));
  if (parents.size === 1) out.add([...parents][0]!);
  return out;
}

/** A new folder's place in `cwd`, or why it can't be made (a name, free there, not too deep). */
export function newFolderPath(place: DrivePlaceView, cwd: string, raw: string, folders: readonly string[], files: readonly DriveEntry[]): { ok: true; path: string } | { ok: false; message: string } {
  if (place.fixed) return { ok: false, message: "The folders here are the items; add an item on This semester." };
  const named = checkDriveName(raw, "folder");
  if (!named.ok) return named;
  const depth = cwd === place.root ? 0 : cwd.slice(place.root.length + 1).split("/").length;
  if (depth + 1 > place.maxDepth) return { ok: false, message: `Folders go at most ${place.maxDepth} levels deep.` };
  const taken = [...folders, ...files.map((f) => f.path)].filter((p) => driveParent(p) === cwd).map((p) => driveBaseName(p).toLowerCase());
  if (taken.includes(named.name.toLowerCase())) return { ok: false, message: `“${named.name}” is already here.` };
  return { ok: true, path: `${cwd}/${named.name}` };
}

/** The crumbs from the place's root to `cwd`, each with its label. */
export function crumbs(place: DrivePlaceView, cwd: string): Array<{ path: string; label: string }> {
  const out = [{ path: place.root, label: place.label }];
  if (cwd === place.root) return out;
  const parts = cwd.slice(place.root.length + 1).split("/");
  for (let k = 0; k < parts.length; k++) { const p = `${place.root}/${parts.slice(0, k + 1).join("/")}`; out.push({ path: p, label: folderLabel(place, p) }); }
  return out;
}

/** A name free among the names in a folder (lower-case), "name (2)" … as the server makes them. */
export function freeUploadName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const m = /^(.*?)(\.[^.]+)?$/.exec(name)!;
  for (let n = 2; n < 10_000; n++) { const next = `${m[1]} (${n})${m[2] ?? ""}`; if (!taken.has(next.toLowerCase())) return next; }
  return name;
}

/** "1 file here", "3 files here". */
export const filesHere = (n: number): string => (n === 1 ? "1 file here" : `${n} files here`);

/** The address's key for a place's open folder (two drives on one page each keep their own). */
export const folderParam = (place: Pick<DrivePlaceView, "key">): string => (place.key === "media-private" ? "private-folder" : "folder");

/**
 * The folder the address opens (`?folder=Exams/2025`, below the place's root), or the root: never outside the place, never
 * a path that isn't one (".." or an empty part read as the root).
 */
export function relOf(place: Pick<DrivePlaceView, "root" | "maxDepth">, rel: string | null): string {
  if (!rel) return place.root;
  const parts = rel.split("/");
  if (parts.length > place.maxDepth || parts.some((p) => !p || p === "." || p === ".." || /[\\\u0000-\u001f]/.test(p))) return place.root;
  return `${place.root}/${parts.join("/")}`;
}

/** A sort as kept ("date:desc"), or name A–Z. */
export function readSort(v: string | null | undefined): { sort: SortBy; desc: boolean } {
  const [s, d] = String(v ?? "").split(":");
  return s === "name" || s === "date" || s === "size" ? { sort: s, desc: d === "desc" } : { sort: "name", desc: false };
}

/**
 * Where a drop goes: the nearest element under the pointer that says (`data-drop`), at the drop, never a highlight left
 * from before. A folder row or a crumb: that folder; the list: the folder open; a file row ("") is no target for rows
 * (nothing moves), and for files from the computer means the folder open.
 */
export function dropTargetOf(el: EventTarget | null, kind: "rows" | "files", cwd: string): string | null {
  const hit = el && typeof (el as Element).closest === "function" ? (el as Element).closest("[data-drop]") : null;
  if (!hit) return null;
  const t = hit.getAttribute("data-drop") ?? "";
  if (t) return t;
  return kind === "files" ? cwd : null;
}

/**
 * A delete the page can refuse at once, before the confirm dialog (D5): a file a page uses, when the place knows its
 * pages (Pictures & media). "unknown": the server is asked first (a place that doesn't list them, a folder of such files).
 */
export function deleteRefusal(items: readonly DriveItem[], files: readonly DriveEntry[]): { state: "ok" | "unknown" } | { state: "refused"; message: string } {
  const affected = items.flatMap((x) => (x.kind === "file" ? files.filter((f) => f.path === x.path) : files.filter((f) => f.path.startsWith(`${x.path}/`))));
  if (affected.some((f) => f.usedBy === undefined)) return { state: "unknown" };
  const used = affected.filter((f) => f.usedBy!.length);
  if (!used.length) return { state: "ok" };
  const pages = [...new Set(used.flatMap((f) => f.usedBy!))];
  const one = used.length === 1;
  const list = `${pages.slice(0, 6).map((p) => `“${p}”`).join(", ")}${pages.length > 6 ? ` and ${pages.length - 6} more` : ""}`;
  return { state: "refused", message: `${one ? `“${driveBaseName(used[0]!.path)}” is` : `${used.length} of them are`} on ${pages.length === 1 ? "a page" : "pages"}: ${list}. Take ${one ? "it" : "them"} out of ${pages.length === 1 ? "that page" : "those pages"} first; nothing was deleted.` };
}

/**
 * A rename's obvious refusals, said at once without asking the server (which checks again, at the course's newest
 * version): the name's own rules (D3: empty, too long, a forbidden or invisible character, "..", a leading dot), the
 * file's ending (kept when left out; another one refused), its name already, and a name taken in its folder as listed
 * here (letter case aside). The same words as the server's (`planDriveRename`). Null: nothing obvious.
 */
export function renameProblem(item: DriveItem, raw: string, files: readonly DriveEntry[], folders: readonly string[]): string | null {
  const named = checkDriveName(raw, item.kind);
  if (!named.ok) return named.message;
  const old = driveBaseName(item.path);
  const was = item.kind === "file" ? driveEnding(old) : "";
  const name = was && !driveEnding(named.name) ? `${named.name}${old.slice(old.length - was.length)}` : named.name;
  if ([...name].length > DRIVE_NAME_MAX) return `A file's name may be at most ${DRIVE_NAME_MAX} characters.`;
  if (name === old) return "That is its name already.";
  if (item.kind === "file" && driveEnding(name) !== was) return was ? `Keep its ending “${was}” (it says what kind of file it is): for example “${name.replace(/\.[^.]*$/, "")}${was}”.` : "This file has no ending; its new name can't add one.";
  const parent = driveParent(item.path);
  const taken = new Set([...files.map((f) => f.path), ...folders].filter((p) => p !== item.path && driveParent(p) === parent).map((p) => driveBaseName(p).toLowerCase()));
  if (taken.has(name.toLowerCase())) return `“${name}” is already taken in this folder. Choose another name.`;
  return null;
}

/** The delete dialog's question: the file by name, a folder by name with its files, or how many files. */
export function deleteTitle(items: readonly DriveItem[], files: number): string {
  const n = files === 1 ? "1 file" : `${files} files`;
  if (items.length === 1 && items[0]!.kind === "file") return `Delete “${driveBaseName(items[0]!.path)}”?`;
  if (items.length === 1) return `Delete the folder “${driveBaseName(items[0]!.path)}” and its ${n}?`;
  return `Delete ${n}?`;
}

/** One destination Move to… lists: a place's root (its head) or one of its folders, and why it can't be chosen. */
export interface MoveChoice {
  place: DrivePlaceView;
  folder: string;
  label: string;
  depth: number;
  head: boolean;
  /** Why it can't be chosen (shown next to it), or null. */
  off: string | null;
  /** The reason is the whole place's, said once on its head: not repeated on each of its folders. */
  quiet?: boolean;
}

/** The files a selection moves (a folder: every file in it), by path. */
const movingFiles = (items: readonly DriveItem[], files: readonly DriveEntry[]): string[] =>
  [...new Set(items.flatMap((x) => (x.kind === "file" ? [x.path] : files.filter((f) => f.path.startsWith(`${x.path}/`)).map((f) => f.path))))];

/** Folder levels a selection brings along (a folder: itself and its folders; files: none). */
function levelsOf(items: readonly DriveItem[], files: readonly DriveEntry[]): number {
  let most = 0;
  for (const x of items) {
    if (x.kind !== "folder") continue;
    let deepest = 0;
    for (const f of files) {
      if (!f.path.startsWith(`${x.path}/`)) continue;
      const dir = driveParent(f.path);
      deepest = Math.max(deepest, dir === x.path ? 0 : dir.slice(x.path.length + 1).split("/").length);
    }
    most = Math.max(most, 1 + deepest);
  }
  return most;
}

/**
 * Every destination Move to… offers, each with why it can't be chosen (file-drive-v3 D2, D4, D6): never a place or
 * folder that would then refuse. In this place: not where everything is now, not a folder being moved or one inside
 * it, not deeper than the place allows. Another place: not a file it doesn't take (its own rule, as the server says
 * it), not folders into a place of item folders, not its root when its folders are items.
 */
export function moveChoices(i: { place: DrivePlaceView; others: readonly DrivePlaceView[]; folders: readonly string[]; items: readonly DriveItem[]; files: readonly DriveEntry[] }): MoveChoice[] {
  const levels = levelsOf(i.items, i.files);
  const depthOf = (p: DrivePlaceView, f: string) => (f === p.root ? 0 : f.slice(p.root.length + 1).split("/").length);
  const tooDeep = (p: DrivePlaceView, f: string) => (levels && depthOf(p, f) + levels > p.maxDepth ? `Too deep: folders go at most ${p.maxDepth} levels here` : null);
  const parents = new Set(i.items.map((x) => driveParent(x.path)));
  const here = parents.size === 1 ? [...parents][0]! : null;
  const moving = i.items.filter((x) => x.kind === "folder").map((x) => x.path);
  const own = [i.place.root, ...i.folders].map((f): MoveChoice => {
    const off = f === here ? (i.items.length === 1 ? "It is here now" : "They are here now")
      : moving.includes(f) ? "The folder being moved"
        : moving.some((m) => f.startsWith(`${m}/`)) ? "Inside the folder being moved"
          : i.place.fixed && f === i.place.root ? "Choose one of its items"
            : tooDeep(i.place, f);
    return { place: i.place, folder: f, label: f === i.place.root ? i.place.label : folderLabel(i.place, f), depth: depthOf(i.place, f), head: f === i.place.root, off };
  });
  const paths = movingFiles(i.items, i.files);
  const rest = i.others.flatMap((o) => {
    const refused = paths.filter((p) => o.refusals?.[p]);
    const first = refused[0];
    const whole = first ? `“${driveBaseName(first)}”${refused.length > 1 ? ` and ${refused.length - 1} more` : ""}: ${o.refusals![first]!.replace(/\.$/, "")}`
      : moving.length && o.fixed ? "Folders can't go here; choose the files in them"
        : null;
    return [o.root, ...o.folders.map((f) => f.path)].map((f): MoveChoice => {
      const head = f === o.root;
      const off = whole ?? (o.fixed && head ? "Choose one of its items" : tooDeep(o, f));
      return { place: o, folder: f, label: head ? o.label : folderLabel(o, f), depth: head ? 0 : depthOf(o, f), head, off, ...(whole && !head ? { quiet: true } : {}) };
    });
  });
  return [...own, ...rest];
}
