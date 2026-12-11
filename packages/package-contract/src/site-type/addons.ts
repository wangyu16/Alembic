/**
 * The add-ons Alembic carries (family SITE-TYPE-CONTRACT §10; docs/specs/v3/extension-seams-v3.md §7): one row per
 * add-on, the course-website add-on first. Everything that used to name the course website by hand reads its row here
 * (its places, what Publish may take, its outline section, its starters, its front-page lines, what switching it on
 * starts), so a new add-on is a new row and never a change of an existing meaning. Pure.
 *
 * A course records the add-ons it has on in alembic.json: `addons: [{ id, major }]` (contract §10). Older courses say
 * `addons: ["course-website"]`; both are read, and the new shape is written only when an add-on is switched on or off.
 */
import type { PathClass } from "../profile/types";
import {
  COURSE_WEBSITE, EXAMS_FOLDER, HOME_PAGE, TERM_ROOT, TERM_STARTERS, termSlug,
} from "./addon-course-website";
import { itemPublicPaths, termArchiveLinked, termItemsOf, termStanding, termPathPublishes, websiteTermItems, TERM_ARCHIVE_PAGE, TERM_ARCHIVE_TITLE, type TermEntry, type TermItem, type TermTitleOf } from "./semester";
import type { StatusMap } from "./status";

/** An add-on's entry in a manifest: the old id string, or the contract's `{ id, major }`. */
export type AddonEntry = string | { id: string; major: number };

/** The parts of a manifest an add-on reads. */
export interface AddonManifest {
  title?: string;
  addons?: ReadonlyArray<AddonEntry> | undefined;
  terms?: ReadonlyArray<TermEntry> | undefined;
  currentTerm?: string | undefined;
  status?: StatusMap | undefined;
}

/** A recommended page an add-on offers as a one-click starter. */
export interface AddonStarter { id: string; label: string; file: string; body: string }

export interface AddonDef {
  readonly id: string;
  readonly major: number;
  /** What people call it. */
  readonly label: string;
  /** Root files it places (accepted in every course for now: course-website-addon §5, interim). */
  readonly rootFiles: readonly string[];
  /**
   * Its files that are retired (course-map-v3 §5, step 2): still valid in a course (the file stays, it opens in the
   * editor by its address), but no longer listed anywhere and never published, whether the add-on is on or off.
   */
  readonly retired: readonly string[];
  /** Top-level folders it places, each its own space (by name). */
  readonly folders: Readonly<Record<string, string>>;
  /** Folders it places under private/ (by their name there). */
  readonly privateSubfolders: readonly string[];
  /** The class of a path in its places, or null when the path isn't one of them. */
  pathClass(path: string): PathClass | null;
  /** Is the path one of its files (shown in its own section, not among the course-wide files, while it is on)? */
  owns(path: string): boolean;
  /**
   * May Publish take this file (K1.30)? Files outside its places: yes. `on`: whether the course has it on. `paths`: the
   * course's files (an add-on may read its places from them; Publish passes them).
   */
  /** `figures`: loose term pictures an on item's page shows (closed-loop round 2, M2; read by the caller from texts). */
  allowsPublish(path: string, m: AddonManifest, on: boolean, paths?: Iterable<string>, figures?: ReadonlySet<string>): boolean;
  /** Switching it on: the manifest's other changes and the files it starts (never over a file that is there). */
  switchOn(m: AddonManifest, paths: ReadonlySet<string>, newUid: () => string, now?: Date): { manifest: { terms?: TermEntry[]; currentTerm?: string }; writes: Array<{ path: string; content: string }> };
  /** The history line for switching it on or off. */
  summary(on: boolean): string;
  /**
   * Its places in the outline while it is on: files listed first among the course's, and its own section (the current
   * term's items that exist, in order, and the earlier terms', course-map-v3 §5).
   */
  outline(m: AddonManifest, docs: readonly string[], titleOf?: TermTitleOf): { course: Array<{ label: string; path: string }>; section: { title: string | null; paths: string[]; items?: OutlineTermItem[]; earlier?: Array<{ slug: string; title: string; items: OutlineTermItem[] }>; upcoming?: Array<{ slug: string; title: string; items: OutlineTermItem[] }> } };
  /** Recommended pages offered as one-click starters. */
  readonly starters: readonly AddonStarter[];
  /**
   * Its lines on the website's front page, before the units (only from published files: `paths`). `clean` escapes text,
   * `target` makes a link target.
   */
  front(i: { m: AddonManifest; paths: readonly string[]; clean: (t: string) => string; target: (p: string) => string }): string[];
  /** Reserved (contract draft 15): its tasks (ids prefixed with its id), the commands it grants, its task rules. */
  readonly tasks?: readonly never[];
  readonly tools?: readonly never[];
  readonly rules?: readonly never[];
}

/** A term item in the outline: its page (it exists) and whether it is on. */
export interface OutlineTermItem { id: string; title: string; path: string; on: boolean; kind: TermItem["kind"] }

/** A term's items that have their page, for the outline. */
function outlineItems(t: TermEntry, docs: readonly string[], status: StatusMap | undefined, current: boolean, titleOf?: TermTitleOf): OutlineTermItem[] {
  const has = new Set(docs);
  return termItemsOf(t, docs, status, undefined, current, titleOf).flatMap((i) => {
    const page = itemPublicPaths(t.slug, i.id, docs).find((p) => has.has(p) && /\.md$/i.test(p));
    return page ? [{ id: i.id, title: i.title, path: page, on: i.on, kind: i.kind }] : [];
  });
}


/**
 * The course-website add-on (docs/specs/v3/course-website-addon.md): This semester, Exams. Its home page (`home.md`) is
 * retired (course-map-v3 §5, step 2): the website's front page comes from Settings → Look → Front page; an existing
 * home page stays in the course, unlisted and unpublished.
 */
const courseWebsite: AddonDef = {
  id: COURSE_WEBSITE,
  major: 1,
  label: "Course website",
  rootFiles: [HOME_PAGE],
  retired: [HOME_PAGE],
  folders: { [TERM_ROOT]: TERM_ROOT },
  privateSubfolders: [EXAMS_FOLDER.split("/")[1]!],
  pathClass(path) {
    // Its places: editors write them (course-website-addon §1).
    if (path === HOME_PAGE || path.startsWith(`${TERM_ROOT}/`)) return "material";
    if (path.startsWith(`${EXAMS_FOLDER}/`)) return "private-editable";
    return null;
  },
  // Exams are private files, listed with the rest under Private (owner 2026-12-05: "all private files are in one
  // place"); editors still write them (pathClass above). This semester has Past exams, public, in the term's folder.
  owns: (path) => path === HOME_PAGE || path.startsWith(`${TERM_ROOT}/`),
  allowsPublish(path, m, on, paths, figures) {
    if (path === HOME_PAGE) return false; // retired: never published (it leaves the public copy at the next Publish)
    // course-map-v3 §5 (step 4): a term item's page and files while it is on, current and earlier terms alike (the
    // public archive); every term-shaped folder is the add-on's, declared or not (a term prepared on GitHub stays out);
    // loose files directly under current/ and a course that never had terms keep their ordinary files.
    return termPathPublishes(path, m, on, paths, undefined, figures);
  },
  switchOn(m, _paths, _newUid, now = new Date()) {
    // A first term, if the course has none yet (no home page any more: the front page is Settings → Look's).
    const writes: Array<{ path: string; content: string }> = [];
    if (m.terms?.length) return { manifest: {}, writes };
    const title = `${now.getMonth() < 5 ? "Spring" : now.getMonth() < 7 ? "Summer" : "Fall"} ${now.getFullYear()}`;
    return { manifest: { terms: [{ slug: termSlug(title), title, items: [] }], currentTerm: termSlug(title) }, writes };
  },
  summary: (on) => (on ? "Turned on the course website (this semester's pages)" : "Turned off the course website"),
  outline(m, docs, titleOf) {
    // Item titles from their pages' headers (one title, one home: `titleOf`, read once per version by the caller).
    const current = m.currentTerm ? (m.terms ?? []).find((t) => t.slug === m.currentTerm) : undefined;
    const items = current ? outlineItems(current, docs, m.status, true, titleOf) : [];
    // Earlier terms (before the current one: the public archive), newest first; terms after it are upcoming, never
    // public until current (closed-loop round 1, P-M1), listed apart in the order they will come.
    const others = (stand: string) => (m.terms ?? []).filter((t) => termStanding(m, t.slug) === stand).map((t) => ({ slug: t.slug, title: t.title, items: outlineItems(t, docs, m.status, false, titleOf) }));
    const earlier = others("earlier").reverse();
    const upcoming = others("upcoming").filter((t) => t.slug !== m.currentTerm);
    return {
      course: [], // its home page is retired: never listed
      section: { title: current?.title ?? null, paths: items.map((i) => i.path), items, earlier, upcoming },
    };
  },
  starters: TERM_STARTERS,
  front({ m, paths, clean, target }) {
    // This term's items that are on, in their order (course-map-v3 §5); then a link to the earlier terms' archive
    // (the website's generated page) when there is one. Titles are the items' (the public manifest's).
    const lines: string[] = [];
    const term = typeof m.currentTerm === "string" ? m.currentTerm : null;
    const items = websiteTermItems(m, paths);
    if (term && items.length) {
      const terms = Array.isArray(m.terms) ? (m.terms as Array<{ slug?: unknown; title?: unknown }>) : [];
      const title = terms.find((t) => t.slug === term)?.title;
      lines.push(`## This semester${typeof title === "string" ? `: ${clean(title)}` : ""}`, "");
      for (const i of items) lines.push(`- [${clean(i.title)}](${target(i.path)})`);
      lines.push("");
    }
    if (termArchiveLinked(m, paths)) lines.push(`[${clean(TERM_ARCHIVE_TITLE)}](${target(TERM_ARCHIVE_PAGE)})`, "");
    return lines;
  },
};

/** The add-ons Alembic carries, in order (their front-page lines and outline sections come in this order). */
export const ADDONS: readonly AddonDef[] = [courseWebsite];

/** A carried add-on by id, or null. */
export function addonDef(id: string): AddonDef | null {
  return ADDONS.find((a) => a.id === id) ?? null;
}

/** The ids of the add-ons a course has on (both manifest shapes; unknown ids included). */
export function addonIds(m: { addons?: ReadonlyArray<AddonEntry> | undefined } | null | undefined): string[] {
  return (m?.addons ?? []).map((a) => (typeof a === "string" ? a : a.id));
}

/**
 * Does the course have this add-on on? Only at the major Alembic carries (the old string shape is major 1): an entry
 * of another major, or an id Alembic doesn't carry, is off; it is never read as another version (audit round 1 L2).
 */
export function addonOn(m: { addons?: ReadonlyArray<AddonEntry> | undefined } | null | undefined, id: string): boolean {
  const def = addonDef(id);
  if (!def) return false;
  return (m?.addons ?? []).some((a) => (typeof a === "string" ? a === id && def.major === 1 : a.id === id && a.major === def.major));
}

/** The carried add-ons a course has on (at their carried major), in the registry's order. */
export function addonsOn(m: { addons?: ReadonlyArray<AddonEntry> | undefined } | null | undefined): AddonDef[] {
  return ADDONS.filter((a) => addonOn(m, a.id));
}

/**
 * The course's `addons` after switching `id` on or off, in the contract's shape (`{ id, major }`) for every carried
 * add-on; an id Alembic doesn't carry keeps the entry it had. Only an add-on change writes this.
 */
export function addonsAfter(m: { addons?: ReadonlyArray<AddonEntry> | undefined }, id: string, on: boolean): AddonEntry[] {
  const out: AddonEntry[] = [];
  for (const a of m.addons ?? []) {
    const aid = typeof a === "string" ? a : a.id;
    if (aid === id) continue;
    const def = addonDef(aid);
    out.push(def ? { id: def.id, major: typeof a === "string" ? def.major : a.major } : a);
  }
  if (on) out.push({ id, major: addonDef(id)?.major ?? 1 });
  return out;
}

/** May Publish take this file? Every carried add-on's rule (on or off) must allow it (K1.30). */
export function addonsAllowPublish(path: string, m: AddonManifest, paths?: Iterable<string>, figures?: ReadonlySet<string>): boolean {
  return ADDONS.every((a) => a.allowsPublish(path, m, addonOn(m, a.id), paths, figures));
}

/** The class of a path in a carried add-on's places, or null. */
export function addonPathClass(path: string): PathClass | null {
  for (const a of ADDONS) {
    const c = a.pathClass(path);
    if (c) return c;
  }
  return null;
}

/** Is the path a retired file of a carried add-on (never listed, never published: course-map-v3 §5)? */
export function addonRetired(path: string): boolean {
  return ADDONS.some((a) => a.retired.includes(path));
}

/** Is the path a file of an add-on the course has on (shown in that add-on's section)? */
export function ownedByAddonOn(m: AddonManifest, path: string): boolean {
  return addonsOn(m).some((a) => a.owns(path));
}
