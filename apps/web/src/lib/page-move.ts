/**
 * Moving a page into or out of Private (course-map-v3 V1, V5, V6; step 2b). Pure: what may move, where it goes, which
 * of its pictures go with it, and its links rewritten for the new place. The move itself is the committer's (a sync row
 * with `movedFrom` and the version seen, `baseBlob`; the page and its pictures in one commit), which re-checks the
 * rights: moving out of Private is the owner's or deputy's (deleting under private/ is theirs), and the course type's
 * own pages never move into Private.
 *
 * Path detection only, never a reading of what a page says (a picture is "used" by a page that links to it by path).
 */
import { COURSE_PAGES_FOLDER, freeCoursePagePath, freeTermItemId, isCoursePagePath, pageKindOf, termFolder, termPlace, type SiteType } from "@alembic/package-contract";
import { relativeLinks } from "@alembic/package-ops";

const isPrivate = (p: string) => p === "private" || p.startsWith("private/");
/** A page Alembic opens in its editor (any Markdown carrier), in Private or not. */
const isPage = (p: string) => /\.md$/i.test(p) && p !== "alembic.json";

/** Why this page can't move into Private, in plain words; null when it can. */
export function intoPrivateRefusal(def: SiteType | undefined, path: string, label?: string): string | null {
  if (isPrivate(path)) return "It is already in Private.";
  if (!isPage(path)) return "Only pages move into Private this way.";
  const kind = def ? pageKindOf(def, path) : undefined;
  if (kind) {
    return `${label ?? `The ${kind.label.toLowerCase()}`} is one of the pages every course of this type has, so it can't move into Private. Keep it a draft while you work on it: drafts are never published.`;
  }
  return null;
}

/** Why this person can't move this page out of Private; null when they can. */
export function outOfPrivateRefusal(path: string, lead: boolean): string | null {
  if (!isPrivate(path)) return "It isn't in Private.";
  if (!isPage(path)) return "Only pages move out of Private this way.";
  if (!lead) return "Only the owner or deputy moves a page out of Private: it becomes public.";
  return null;
}

/** The file's name split into a stem and its whole ending (a carrier's double ending kept whole). */
function splitName(path: string): { stem: string; ending: string } {
  const name = path.split("/").pop() ?? path;
  const m = /^(.*?)((?:\.(?:slides|paged))?\.[^./]+)$/i.exec(name);
  return m && m[1] ? { stem: m[1], ending: m[2]! } : { stem: name, ending: "" };
}

/** `folder/name`, made free among `taken` with "-2", "-3" … before the ending. */
export function freePath(folder: string, name: string, taken: ReadonlySet<string>): string {
  const f = folder.replace(/\/+$/, "");
  const { stem, ending } = splitName(name);
  let p = `${f}/${stem}${ending}`;
  for (let n = 2; taken.has(p) && n < 1000; n++) p = `${f}/${stem}-${n}${ending}`;
  return p;
}

/** Where a page moving into Private goes: the type's place for private pages, under its own name (free there). */
export function privatePlaceFor(privateFolder: string, path: string, taken: ReadonlySet<string>): string {
  return freePath(privateFolder, path.split("/").pop() ?? path, taken);
}

export interface OutPlace { id: "origin" | "page" | "term"; label: string; path: string }

/**
 * Where a private page may go out to (owner or deputy): back where it came from, when that is known (it was moved into
 * Private through Alembic) and still free and writable; a course page of the course's own (owner 2026-12-06:
 * `pages/<slug>.md`, for a plain page; the default when where it came from isn't known); and This semester, while
 * semester pages are on with a current term.
 */
export function outOfPrivatePlaces(i: {
  path: string;
  taken: ReadonlySet<string>;
  /** Where it was before it was moved into Private (from the course's own record of the move), if known. */
  origin: string | null;
  /**
   * The current term while semester pages are on, else null; `items`: the ids its list names (closed-loop round 1,
   * O-M1: a stored item whose page isn't there yet still holds its id, so a page never lands on it).
   */
  term: { slug: string; title: string; items?: readonly string[] } | null;
  mayWrite: (path: string) => boolean;
  originLabel?: string;
}): OutPlace[] {
  const out: OutPlace[] = [];
  const name = i.path.split("/").pop() ?? i.path;
  const { stem, ending } = splitName(i.path);
  if (i.origin && !isPrivate(i.origin) && !i.taken.has(i.origin) && splitName(i.origin).ending.toLowerCase() === ending.toLowerCase() && i.mayWrite(i.origin)) {
    // Back into This semester (P-M2): onto an item's page, that item is switched off in the same commit; into an item's
    // folder (closed-loop round 2, L5), it lands as a draft there and its item stays as it is; anywhere else in a term's
    // folder it has no place (never listed, never published). The label says which.
    const at = termPlace(i.origin);
    const how = at === null ? "" : at.how === "page" ? ", switched off until you switch it on"
      : at.how === "folder" ? ", as a draft in its item (published only once marked completed, while its item is on)"
        : ", kept in the term’s folder but not listed in This semester and not published";
    out.push({ id: "origin", label: `Back where it was${i.originLabel ? `: ${i.originLabel}` : ""}${how}`, path: i.origin });
  }
  // A course page: plain pages only (slides and printable pages have no place there), its name made a free slug.
  if (ending.toLowerCase() === ".md") {
    const p = freeCoursePagePath(stem, i.taken);
    if (isCoursePagePath(p) && p.startsWith(`${COURSE_PAGES_FOLDER}/`) && i.mayWrite(p) && p !== out[0]?.path) out.push({ id: "page", label: "A course page (listed under Course)", path: p });
  }
  // This semester (course-map-v3 §5): a plain page becomes one of the term's own pages, `<id>.md` (its id a free slug),
  // listed switched off until the owner or deputy switches it on there.
  if (i.term && ending.toLowerCase() === ".md") {
    const ids = new Set([...[...i.taken].map((t) => termPlace(t)).filter((x) => x?.term === i.term!.slug && x.id).map((x) => x!.id!), ...(i.term.items ?? [])]);
    const p = `${termFolder(i.term.slug)}${freeTermItemId(stem, ids)}.md`;
    if (!i.taken.has(p) && i.mayWrite(p) && !out.some((x) => x.path === p)) out.push({ id: "term", label: `This semester (${i.term.title}), switched off until you switch it on there`, path: p });
  }
  return out;
}

/** The pictures and other files (not pages) a page links to by path, among `files`, in the given place (`under`). */
export function linkedFiles(pagePath: string, text: string, files: ReadonlySet<string>, under: (p: string) => boolean): string[] {
  return relativeLinks(pagePath, text).filter((t) => files.has(t) && !isPage(t) && under(t)).sort();
}

/**
 * Which of a page's files only that page uses (`others`: every other page's links; null for a page that couldn't be
 * read). A file another page links to, or one whose use can't be told (an unreadable page), is never moved.
 */
export function onlyUsedHere(candidates: readonly string[], others: ReadonlyMap<string, ReadonlySet<string> | null>): { only: string[]; shared: string[] } {
  const unknown = [...others.values()].some((v) => v === null);
  const only: string[] = [];
  const shared: string[] = [];
  for (const c of candidates) {
    const used = unknown || [...others.values()].some((links) => links?.has(c));
    (used ? shared : only).push(c);
  }
  return { only, shared };
}

// The link rewriting itself is package-ops' (pure; the term moves in and out of Private use it too).
export { relativeHref, retargetLinks, rewriteLinksForMove } from "@alembic/package-ops";

/**
 * Which pages a move should rewrite, and which it must not (owner 2026-12-06), from every other page's links (path
 * detection only; `links`: page → the paths it links to, null for a page that couldn't be read). `movedFrom` → `to`.
 * Into Private: a private page that links to it follows it; a public page never does (a public page that links into
 * Private can't be published: step 1's rule), so it is named instead, its link left to stop working on the website.
 * Out of Private: every page that links to it follows it, private pages too. `mayWrite`: pages this person can't change
 * are named, never rewritten.
 */
export function linkFollowers(i: {
  movedFrom: string; to: string; links: ReadonlyMap<string, ReadonlySet<string> | null>; mayWrite: (path: string) => boolean;
}): { rewrite: string[]; publicLinkers: string[]; notYours: string[] } {
  const into = !isPrivate(i.movedFrom) && isPrivate(i.to);
  const rewrite: string[] = [];
  const publicLinkers: string[] = [];
  const notYours: string[] = [];
  for (const [page, links] of i.links) {
    if (page === i.movedFrom || page === i.to || !links?.has(i.movedFrom)) continue;
    if (into && !isPrivate(page)) publicLinkers.push(page);
    else if (!i.mayWrite(page)) notYours.push(page);
    else rewrite.push(page);
  }
  return { rewrite: rewrite.sort(), publicLinkers: publicLinkers.sort(), notYours: notYours.sort() };
}

/** The pictures' new places next to the page's new place (`folder`: the course type's place for that page's figures). */
export function filesTo(folder: string, files: readonly string[], taken: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set(taken);
  for (const f of files) {
    const p = freePath(folder, f.split("/").pop() ?? f, used);
    used.add(p);
    out.set(f, p);
  }
  return out;
}

/**
 * The files that came out of Private (V5's mark in the Publish dialog): from the moves since the last Publish, in the
 * order they landed, the places now holding a file whose way there started under private/ (a move out, or a move on
 * from such a place). A file moved back into Private is no longer marked.
 */
export function cameOutOfPrivate(moves: ReadonlyArray<{ from: string; to: string }>): Set<string> {
  const out = new Set<string>();
  for (const { from, to } of moves) {
    const wasOut = isPrivate(from) || out.has(from);
    out.delete(from);
    if (wasOut && !isPrivate(to)) out.add(to);
    else out.delete(to);
  }
  return out;
}
