/**
 * The file drive's view, pure (docs/specs/v3/file-drive-v3.md §2): the rows of one folder (its folders, then its files),
 * the filter across the whole place, sorting, the range a shift-click selects, and what a selection is as items for an
 * operation. No React here: the component (`file-drive.tsx`) only shows what this computes.
 */
import { checkDriveName, driveBaseName, driveParent, type DriveItem } from "@alembic/package-contract";
import type { DriveEntry, DrivePlaceView } from "@/lib/file-drive-types";

export type SortBy = "name" | "date" | "size";
export type Row =
  | { kind: "folder"; key: string; path: string; name: string; label: string; count: number; empty: boolean; where?: string }
  | { kind: "file"; key: string; path: string; name: string; entry: DriveEntry; where?: string };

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

/** The rows of `cwd`: its folders by name, then its files sorted; with a filter, every match in the place. */
export function rowsOf(i: { place: DrivePlaceView; files: readonly DriveEntry[]; folders: readonly string[]; cwd: string; filter: string; sort: SortBy; desc: boolean }): Row[] {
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
