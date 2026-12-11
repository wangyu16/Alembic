/**
 * The file drive's places as the pages show them (docs/specs/v3/file-drive-v3.md §1), from one reading of the course:
 * each place's view (its label, Public or Private, its folders; a term's folders are its items, named by their titles)
 * and the files listed in it (not a picture's description beside it, not a page Alembic edits — those are Pages').
 * Pure: the section pages read the course (courseContext) and hand it here.
 */
import { can, driveFolders, inDrivePlace, isDriveCompanion, termsWithItems, type DriveTree, type Role, type SiteType, type TermEntry } from "@alembic/package-contract";
import { drivePlaces, driveFileHref, type LabeledPlace } from "./file-drive-plan";
import type { DriveEntry, DrivePlaceView } from "./file-drive-types";

export interface DriveReading {
  packageId: string;
  role: Role;
  tree: ReadonlyArray<{ path: string; sha: string; size?: number }>;
  settings: Record<string, unknown>;
  def: SiteType | undefined;
  pageTitles: ReadonlyMap<string, string>;
  /** Is this path a page Alembic edits (listed under Pages, never as a file)? */
  isPage: (path: string) => boolean;
  privateLimitBytes: number;
}

export function driveTreeOf(r: Pick<DriveReading, "tree">): DriveTree {
  return new Map(r.tree.map((e) => [e.path, { sha: e.sha, size: typeof e.size === "number" ? e.size : null }]));
}

/** The course's places, labelled; a term's label is its title. */
export function readingPlaces(r: DriveReading): Map<string, LabeledPlace> {
  return drivePlaces({ def: r.def, manifest: r.settings, privateLimitBytes: r.privateLimitBytes, paths: r.tree.map((e) => e.path) });
}

/** One place as the drive shows it (its folders; a term's items by their titles, in the term's order). */
export function placeView(r: DriveReading, place: LabeledPlace): DrivePlaceView {
  const tree = driveTreeOf(r);
  let folders: Array<{ path: string; label: string }>;
  let label = place.label;
  if (place.fixedFolders) {
    const slug = place.root.split("/")[1]!;
    const settings = r.settings as { terms?: TermEntry[]; currentTerm?: string };
    const term = termsWithItems({ terms: settings.terms, currentTerm: settings.currentTerm }, r.tree.map((e) => e.path), undefined, (p) => r.pageTitles.get(p)).find((t) => t.slug === slug);
    const titles = new Map((term?.items ?? []).map((i) => [`${place.root}/${i.id}`, i.title]));
    const order = (term?.items ?? []).map((i) => `${place.root}/${i.id}`);
    folders = [...place.fixedFolders].sort((a, b) => (order.indexOf(a) + 1 || 1e9) - (order.indexOf(b) + 1 || 1e9)).map((p) => ({ path: p, label: titles.get(p) ?? p.split("/").pop()! }));
    label = term ? `This semester · ${term.title}` : place.label;
  } else {
    // Folders that hold a file the drive lists (one holding only pages is Pages' business, not an empty folder here).
    const listed: DriveTree = new Map(placeFiles(r, place).map((f) => [f.path, tree.get(f.path)!]));
    folders = [...driveFolders(place, listed)].sort().map((p) => ({ path: p, label: p.split("/").pop()! }));
  }
  return { key: place.key, label, visibility: place.visibility, root: place.root, fixed: !!place.fixedFolders, folders, maxDepth: place.maxDepth };
}

/** The files the drive lists in a place: every file in it but a picture's description and a page Alembic edits. */
export function placeFiles(r: DriveReading, place: LabeledPlace): DriveEntry[] {
  const tree = driveTreeOf(r);
  return r.tree
    .filter((e) => inDrivePlace(place, e.path) && !isDriveCompanion(e.path, tree) && !r.isPage(e.path))
    .map((e) => ({ path: e.path, sha: e.sha, size: typeof e.size === "number" ? e.size : null, at: null, href: driveFileHref(r.packageId, e.path) }));
}

/**
 * The places a selection in `from` may go to with Move to… (D6): between Private → Files and a public place (Pictures &
 * media, the current term's items), for people who may move private files; none otherwise.
 */
export function moveTargets(r: DriveReading, places: ReadonlyMap<string, LabeledPlace>, from: string, currentTerm: string | null): DrivePlaceView[] {
  if (!can(r.role, "delete.private")) return [];
  const term = currentTerm ? places.get(`term:${currentTerm}`) : undefined;
  const keys = from === "private" ? ["media", term?.key] : from === "media" || from.startsWith("term:") ? ["private"] : [];
  const source = places.get(from);
  const moving = source ? placeFiles(r, source) : [];
  return keys.filter((k): k is string => !!k && k !== from && places.has(k)).map((k) => {
    const target = places.get(k)!;
    const refusals: Record<string, string> = {};
    // The place's own rule, as the plan asks it of files coming in (D2): the same words the server would refuse with.
    for (const f of moving) { const why = target.refuses?.(f.path.slice(f.path.lastIndexOf("/") + 1), f.size); if (why) refusals[f.path] = why; }
    return { ...placeView(r, target), refusals };
  });
}
