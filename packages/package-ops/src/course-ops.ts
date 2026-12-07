/**
 * Course operations (package-contract-v3 §13): the only way the course
 * settings (`alembic.json`) change. A queued `courseop` row stores the
 * operation and its arguments; the committer applies it here to the manifest
 * and file list **at the head**, so operations made at the same moment land
 * in order instead of overwriting each other. Pure.
 *
 * Validity is the content profile's (FD-09, FD-10): the manifest schema, the
 * licence list and the tree-aware unit rule.
 */
import { commonTermItem, freeTermItemId, legacyOnPages, termPagesStatusWritten, freeTermSlug, hasDirectiveBraces, isCommonTermKind, isTermItemId, itemPublicPaths, MAX_PRIVATE_TERMS, MAX_TERM_ITEMS, privatePagesFolder, privateTermFiles, privateTermFileTo, privateTermPlaces, privateTermRecordPlaced, privateTermsOf, storedTermItem, termItemPath, termItemTitle, termOverflow, termPlace, termsWithItems, type PrivateTermRecord, type TermItem } from "@alembic/package-contract";
import { adoptGeneratedBlock, derivedDetails, generatedDocument, regenerate, coursePagesInOrder, coursePageText, coursePageTitle, coursePageTitleOf, courseOrderOf, freeCoursePagePath, isCoursePagePath, MAX_COURSE_PAGES, moveCoursePageInOrder, type CoursePageEntry, followFiles, themePagesOf, ThemeKeySchema, addonDef, addonsAfter, profileFor, siteTypeOf, SITE_TYPES, UnknownCourseType, termSlug, isPage, normalizePath, setStatuses, statusOf, takesStatus, WorkingManifestV3Schema, type SiteType, type StatusChange, type WorkingManifestV3 } from "@alembic/package-contract";
import { addChapters, chapterPartPath, chapterPartText, chapterParts, withTheme } from "./chapter-parts";
import { detailsChangedLine } from "./course-details";
import { canonical, chapterKinds, frontPageChoice, frontPageLine, parseFrontPage, type FrontBlock } from "./front-page";
import { editHeader, readHeader, withoutHeader } from "orz-markdown/carrier";
import { retargetLinks, rewriteLinksForMove } from "./link-rewrite";

export type CourseOp =
  /** `slugs`: each chapter's place, fixed (an original's chapter, audit round 6 C): already there, nothing is added. */
  | { op: "addChapters"; titles: string[]; startParts: boolean; slugs?: string[] }
  | { op: "renameChapter"; slug: string; title: string }
  /**
   * `before` / `after`: the chapter it goes next to, by its place name (owner 2026-11-27, the overview's move up / move
   * down): then the move is decided at the course as it is when it lands, never by a position a person saw before
   * someone else's change; that chapter gone meanwhile refuses it. Without either, `toIndex` (the assistant's).
   */
  | { op: "moveChapter"; slug: string; toIndex: number; before?: string; after?: string }
  /** `was`: its title as the person saw it (the overview's Remove): a chapter renamed or replaced at that place since is refused. */
  | { op: "removeChapter"; slug: string; was?: string }
  /** The title and the course's details, by the site type's detail ids (`details`; an empty text removes one). */
  | { op: "setCourseDetails"; title?: string; details?: Record<string, string> }
  | { op: "setLicense"; license: string }
  | { op: "restoreChapter"; slug: string; fromCommit: string }
  /** Files' status (family SITE-TYPE-CONTRACT §7), many at once: mark pages draft or completed; take files off the website or bring them back. */
  | { op: "setStatus"; paths: string[]; status: StatusChange; onlyIfGone?: boolean }
  /** A course option (owner/deputy): `editReturnsToDraft` — a saved edit to a completed page makes it a draft again. */
  | { op: "setOption"; option: "editReturnsToDraft"; value: boolean }
  /** The course-website add-on (course-website-addon): on/off, terms, the current term. */
  | { op: "setAddon"; addon: string; on: boolean }
  | { op: "addTerm"; title: string; copyFrom?: string; makeCurrent?: boolean }
  | { op: "setCurrentTerm"; slug: string }
  /**
   * This semester as a catalogue (course-map-v3 §5, step 4; owner/deputy; site-type/semester.ts): rename a term (its
   * folder stays), switch an item on or off (a common item not yet listed joins the end, its page started), add the
   * teacher's own page, rename, move (next to another item, by id) and remove an item (its page and files; History
   * keeps them), and move a term to Private (its folder under `private/`, the term off the list: never published).
   */
  | { op: "renameTerm"; term: string; title: string }
  | { op: "setTermItem"; term: string; id: string; on: boolean }
  | { op: "addTermItem"; term: string; title: string }
  | { op: "renameTermItem"; term: string; id: string; title: string }
  | { op: "moveTermItem"; term: string; id: string; before?: string; after?: string }
  | { op: "removeTermItem"; term: string; id: string; was?: string }
  /**
   * `followers` (closed-loop round 1, O-M3): other pages that link into the term, found by the caller; the committer
   * reads them at the head and their links follow the move in the same commit (into Private: private pages only; a
   * public page that links in is named in the confirmation, never rewritten).
   */
  | { op: "moveTermToPrivate"; term: string; was?: string; followers?: string[] }
  /** A term moved to Private, back as an earlier term (owner 2026-12-07), by its record's `place` (alembic.json `privateTerms`). */
  | { op: "moveTermOutOfPrivate"; place: string; followers?: string[] }
  /** A term record in Private whose folders are gone (deleted or moved on): forgotten (owner or deputy; round 1). */
  | { op: "forgetPrivateTerm"; place: string }
  /**
   * The course's theme for one kind of page (owner 2026-11-26; owner/deputy): `doc` is the course type's document id,
   * `theme` the carrier's theme id, `name` its name for people. Every page of that kind gets it in its header (pages
   * with their own theme too) in one commit, and new pages of that kind start with it (`options.themes`).
   */
  | { op: "applyTheme"; doc: string; theme: string; name?: string }
  /**
   * The website's front page (owner 2026-11-28; owner/deputy): orz-site's template (null = the simple list) and the
   * blocks in order (`kinds`: the course type's document ids the chapter list shows). `options.frontPage`.
   */
  | { op: "setFrontPage"; template: string | null; blocks: FrontBlock[] }
  /**
   * The course's own pages (owner 2026-12-06; owner/deputy, site-type/course-pages.ts): add one (`pages/<slug>.md`,
   * the slug from the title, free at the head), rename it (its title in the list and in its header), move it next to
   * another one (by path, as chapters move by place name), remove it (`was`: its title as the person saw it).
   */
  | { op: "addCoursePage"; title: string }
  | { op: "renameCoursePage"; path: string; title: string }
  | { op: "moveCoursePage"; path: string; before?: string; after?: string }
  | { op: "removeCoursePage"; path: string; was?: string }
  /**
   * How a derived detail is filled (contract draft 21, course-map-v3 §4.1; owner/deputy): "from" its document's section
   * (the one home from then on), or "typed" in Settings again. Only a detail the course type derives.
   */
  | { op: "setDetailSource"; id: string; source: "typed" | "from" }
  /**
   * Bring the course type's generated block up to date (contract draft 21, course-map-v3 §4.2; owner/deputy): the
   * teacher's explicit confirmation, the only way the block is added to an existing document the first time.
   */
  | { op: "refreshGeneratedBlock" };

/**
 * What a chapter operation did to the course type's generated block (course-map-v3 §4.2), for the queue's result and
 * Needs you: "written" (the list follows the chapters); "repair" (the document's markers aren't one well-formed pair
 * under the heading, or the heading is there twice: left untouched); `replaced`: the region held edits, now replaced
 * (the earlier text is in History). Nothing when the document or its markers aren't there yet (the offer is shown).
 */
export interface GeneratedOutcome { doc: string; path: string; label: string; outcome: "written" | "repair"; why?: string; replaced?: true }

/** The most files one status change may name (a whole course at once). */
export const MAX_STATUS_PATHS = 1000;
/** The most pages one theme change rewrites (one commit; the committer reads each page once). */
export const MAX_THEME_PAGES = 500;

/** What restoreChapter brings back: the chapter's entry and its part files as they were at `fromCommit` (read by the committer). */
export interface ChapterSnapshot {
  chapter: { slug: string; title: string };
  files: Array<{ path: string; content: string }>;
  /** Its pages' statuses then (completed, off the website): they come back with them (SITE-TYPE-CONTRACT §7). */
  status?: Record<string, "completed" | "withdrawn">;
  /**
   * Its place then (owner 2026-11-27): the chapter just before it, by place name (null: it was first), and its index.
   * It comes back right after that chapter if it is still there, else at its old index (clamped), else at the end.
   */
  place?: { after: string | null; index: number };
}

/**
 * The definitions an operation's shape is checked against before the course is read (`parseCourseOp`): the course's
 * own when given, else every carried type's (any of them may be the course's). `applyCourseOp` then checks the
 * operation against the course's own type.
 */
const carriedDefinitions = () => [...SITE_TYPES.values()].map((t) => t.definition);

export const COURSE_OPS = ["addChapters", "renameChapter", "moveChapter", "removeChapter", "setCourseDetails", "setLicense", "restoreChapter"] as const;

/** The operations that change the course's units (and so its generated block, course-map-v3 §4.2). */
export const CHAPTER_OPS: ReadonlySet<CourseOp["op"]> = new Set(["addChapters", "renameChapter", "moveChapter", "removeChapter", "restoreChapter"]);

/** The operations on This semester (course-map-v3 §5): owner or deputy; each writes every term's items (migration). */
export const TERM_OPS: ReadonlySet<CourseOp["op"]> = new Set(["addTerm", "setCurrentTerm", "renameTerm", "setTermItem", "addTermItem", "renameTermItem", "moveTermItem", "removeTermItem", "moveTermToPrivate", "moveTermOutOfPrivate", "forgetPrivateTerm"]);
/** The most other pages a term move rewrites links in (one commit; the committer reads each once). */
export const MAX_TERM_FOLLOWERS = 500;
/** The term operations that name one item: the committer reads that item's page (its title lives in its header). */
export const TERM_ITEM_OPS: ReadonlySet<CourseOp["op"]> = new Set(["setTermItem", "renameTermItem", "moveTermItem", "removeTermItem"]);

/** A file a course operation writes: text (null deletes it), or an existing blob reused (a copied figure). */
export type CourseOpWrite = { path: string; content: string | null } | { path: string; blobSha: string; mode?: "100644" | "100755" };

export type CourseOpResult =
  | { ok: true; manifest: WorkingManifestV3; writes: CourseOpWrite[]; summary: string; generated?: GeneratedOutcome }
  | { ok: false; reason: string };

const oneLine = (t: unknown, max: number) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Check an operation's shape (it arrives as JSON from a client). `def`: the course's own type definition, when the
 * caller has the course; without it, details and licences any carried type declares pass here and the course's own
 * type decides in `applyCourseOp`.
 */
export function parseCourseOp(raw: unknown, def?: SiteType): CourseOp | null {
  const defs = def ? [def] : carriedDefinitions();
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const slugOk = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 60;
  switch (r.op) {
    case "addChapters":
      if (r.slugs !== undefined && !(Array.isArray(r.slugs) && Array.isArray(r.titles) && r.slugs.length === r.titles.length && r.slugs.every(slugOk))) return null;
      return Array.isArray(r.titles) && r.titles.length <= 200 && r.titles.every((t) => typeof t === "string" && t.length <= 1000) && typeof r.startParts === "boolean"
        ? { op: "addChapters", titles: r.titles as string[], startParts: r.startParts, ...(r.slugs ? { slugs: r.slugs as string[] } : {}) } : null;
    case "renameChapter":
      return slugOk(r.slug) && oneLine(r.title, 200) ? { op: "renameChapter", slug: r.slug, title: oneLine(r.title, 200) } : null;
    case "moveChapter": {
      if (!slugOk(r.slug) || !Number.isInteger(r.toIndex) || (r.toIndex as number) < 0) return null;
      // At most one neighbour, never the chapter itself.
      if (r.before !== undefined && r.after !== undefined) return null;
      const next = r.before ?? r.after;
      if (next !== undefined && (!slugOk(next) || next === r.slug)) return null;
      return { op: "moveChapter", slug: r.slug, toIndex: r.toIndex as number, ...(r.before !== undefined ? { before: r.before as string } : {}), ...(r.after !== undefined ? { after: r.after as string } : {}) };
    }
    case "removeChapter": {
      if (!slugOk(r.slug)) return null;
      if (r.was === undefined) return { op: "removeChapter", slug: r.slug };
      const was = oneLine(r.was, 200);
      return was ? { op: "removeChapter", slug: r.slug, was } : null;
    }
    case "setCourseDetails": {
      // The details the site type declares (`details`: id, type, max); anything else is refused.
      const out: { op: "setCourseDetails"; title?: string; details?: Record<string, string> } = { op: "setCourseDetails" };
      if (r.title !== undefined) {
        if (typeof r.title !== "string" || !oneLine(r.title, 200)) return null;
        out.title = oneLine(r.title, 200);
      }
      if (r.details !== undefined && (!r.details || typeof r.details !== "object" || Array.isArray(r.details))) return null;
      const details = defs.flatMap((x) => x.details ?? []);
      // In `details`, or (as older proposals sent them) at the top level under a detail id.
      const given: Record<string, unknown> = { ...Object.fromEntries(details.filter((d) => r[d.id] !== undefined).map((d) => [d.id, r[d.id]])), ...((r.details ?? {}) as Record<string, unknown>) };
      for (const [id, v] of Object.entries(given as Record<string, unknown>)) {
        const d = details.find((x) => x.id === id);
        if (!d || typeof v !== "string") return null;
        const text = d.type === "text" ? v.trim().slice(0, d.max) : oneLine(v, d.max);
        if (d.type === "url" && text && !/^https:\/\/[^\s]+$/.test(text)) return null;
        (out.details ??= {})[id] = text;
      }
      return out.title !== undefined || out.details ? out : null;
    }
    case "setLicense":
      return typeof r.license === "string" && defs.some((x) => (x.licences?.choices ?? []).some((c) => c.id === r.license)) ? { op: "setLicense", license: r.license } : null;
    case "setStatus": {
      if (!Array.isArray(r.paths) || r.paths.length === 0 || r.paths.length > MAX_STATUS_PATHS) return null;
      if (r.status !== "draft" && r.status !== "completed" && r.status !== "withdrawn" && r.status !== "public") return null;
      const paths: string[] = [];
      for (const p of r.paths) {
        if (typeof p !== "string") return null;
        try { paths.push(normalizePath(p)); } catch { return null; }
      }
      return { op: "setStatus", paths: [...new Set(paths)], status: r.status, ...(r.onlyIfGone === true ? { onlyIfGone: true } : {}) };
    }
    case "setAddon":
      // Any add-on Alembic carries (the registry, extension-seams-v3 §7).
      return typeof r.addon === "string" && addonDef(r.addon) && typeof r.on === "boolean" ? { op: "setAddon", addon: r.addon, on: r.on } : null;
    case "addTerm": {
      const title = oneLine(r.title, 100);
      // A term's name is shown on the website as written: never a directive (closed-loop round 2, L4, as renameTerm).
      if (!title || hasDirectiveBraces(title)) return null;
      if (r.copyFrom !== undefined && !slugOk(r.copyFrom)) return null;
      return { op: "addTerm", title, ...(r.copyFrom ? { copyFrom: r.copyFrom as string } : {}), ...(r.makeCurrent === true ? { makeCurrent: true } : {}) };
    }
    case "setCurrentTerm":
      return slugOk(r.slug) ? { op: "setCurrentTerm", slug: r.slug } : null;
    case "renameTerm": {
      const title = oneLine(r.title, 100);
      return slugOk(r.term) && title && !hasDirectiveBraces(title) ? { op: "renameTerm", term: r.term, title } : null;
    }
    case "setTermItem":
      return slugOk(r.term) && isTermItemId(r.id) && typeof r.on === "boolean" ? { op: "setTermItem", term: r.term, id: r.id, on: r.on } : null;
    case "addTermItem": {
      const title = typeof r.title === "string" && r.title.length <= 1000 ? termItemTitle(r.title) : "";
      return slugOk(r.term) && title ? { op: "addTermItem", term: r.term, title } : null;
    }
    case "renameTermItem": {
      const title = typeof r.title === "string" && r.title.length <= 1000 ? termItemTitle(r.title) : "";
      return slugOk(r.term) && isTermItemId(r.id) && title ? { op: "renameTermItem", term: r.term, id: r.id, title } : null;
    }
    case "moveTermItem": {
      if (!slugOk(r.term) || !isTermItemId(r.id)) return null;
      if ((r.before === undefined) === (r.after === undefined)) return null; // exactly one neighbour
      const beside = r.before ?? r.after;
      if (!isTermItemId(beside) || beside === r.id) return null;
      return { op: "moveTermItem", term: r.term, id: r.id, ...(r.before !== undefined ? { before: beside } : { after: beside }) };
    }
    case "removeTermItem": {
      if (!slugOk(r.term) || !isTermItemId(r.id)) return null;
      if (r.was === undefined) return { op: "removeTermItem", term: r.term, id: r.id };
      const was = typeof r.was === "string" && r.was.length <= 1000 ? termItemTitle(r.was) : "";
      return was ? { op: "removeTermItem", term: r.term, id: r.id, was } : null;
    }
    case "moveTermToPrivate": {
      if (!slugOk(r.term)) return null;
      const followers = parseFollowers(r.followers);
      if (followers === null) return null;
      const f = followers.length ? { followers } : {};
      if (r.was === undefined) return { op: "moveTermToPrivate", term: r.term, ...f };
      const was = oneLine(r.was, 100);
      return was ? { op: "moveTermToPrivate", term: r.term, was, ...f } : null;
    }
    case "moveTermOutOfPrivate": {
      const followers = parseFollowers(r.followers);
      return slugOk(r.place) && followers !== null ? { op: "moveTermOutOfPrivate", place: r.place, ...(followers.length ? { followers } : {}) } : null;
    }
    case "forgetPrivateTerm":
      return slugOk(r.place) ? { op: "forgetPrivateTerm", place: r.place } : null;
    case "setOption":
      return r.option === "editReturnsToDraft" && typeof r.value === "boolean" ? { op: "setOption", option: r.option, value: r.value } : null;
    case "applyTheme": {
      // Shapes only: which kinds the course has is its type's (applyCourseOp); which themes a carrier has, the kit's (the caller's).
      if (!slugOk(r.doc) || !ThemeKeySchema.safeParse(r.theme).success) return null;
      const name = r.name === undefined ? undefined : oneLine(r.name, 80);
      if (r.name !== undefined && (!name || hasDirectiveBraces(name))) return null;
      return { op: "applyTheme", doc: r.doc, theme: r.theme as string, ...(name ? { name } : {}) };
    }
    case "setFrontPage": {
      const fp = parseFrontPage(r);
      return fp ? { op: "setFrontPage", template: fp.template, blocks: fp.blocks } : null;
    }
    case "addCoursePage": {
      const title = typeof r.title === "string" && r.title.length <= 1000 ? coursePageTitle(r.title) : "";
      return title ? { op: "addCoursePage", title } : null;
    }
    case "renameCoursePage": {
      const title = typeof r.title === "string" && r.title.length <= 1000 ? coursePageTitle(r.title) : "";
      return typeof r.path === "string" && isCoursePagePath(r.path) && title ? { op: "renameCoursePage", path: r.path, title } : null;
    }
    case "moveCoursePage": {
      if (typeof r.path !== "string" || !isCoursePagePath(r.path)) return null;
      if ((r.before === undefined) === (r.after === undefined)) return null; // exactly one neighbour
      const beside = r.before ?? r.after;
      if (typeof beside !== "string" || !isCoursePagePath(beside) || beside === r.path) return null;
      return { op: "moveCoursePage", path: r.path, ...(r.before !== undefined ? { before: beside } : { after: beside }) };
    }
    case "removeCoursePage": {
      if (typeof r.path !== "string" || !isCoursePagePath(r.path)) return null;
      if (r.was === undefined) return { op: "removeCoursePage", path: r.path };
      const was = typeof r.was === "string" && r.was.length <= 1000 ? coursePageTitle(r.was) : "";
      return was ? { op: "removeCoursePage", path: r.path, was } : null;
    }
    case "setDetailSource":
      // Shapes only: which details a course derives is its type's (applyCourseOp).
      return slugOk(r.id) && (r.source === "typed" || r.source === "from") && defs.some((x) => derivedDetails(x).some((d) => d.detail.id === r.id))
        ? { op: "setDetailSource", id: r.id, source: r.source } : null;
    case "refreshGeneratedBlock":
      return defs.some((x) => generatedDocument(x)) ? { op: "refreshGeneratedBlock" } : null;
    case "restoreChapter":
      return slugOk(r.slug) && typeof r.fromCommit === "string" && /^[0-9a-f]{40}$/.test(r.fromCommit) ? { op: "restoreChapter", slug: r.slug, fromCommit: r.fromCommit } : null;
    default:
      return null;
  }
}

/** A term move's other pages (pages only, each once, at most MAX_TERM_FOLLOWERS); null: not such a list. */
function parseFollowers(raw: unknown): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_TERM_FOLLOWERS) return null;
  const out = new Set<string>();
  for (const p of raw) {
    if (typeof p !== "string") return null;
    let n: string;
    try { n = normalizePath(p); } catch { return null; }
    if (!/\.md$/i.test(n)) return null;
    out.add(n);
  }
  return [...out];
}

/** Plain words for history and the queue's summary. */
function describe(op: CourseOp, m: WorkingManifestV3): string {
  const title = (slug: string) => m.units.find((c) => c.slug === slug)?.title ?? slug;
  switch (op.op) {
    case "addChapters": return op.titles.filter((t) => t.trim()).length === 1 ? `Added chapter “${oneLine(op.titles.find((t) => t.trim()), 120)}”` : "Added chapters";
    // Rename, move and remove make their own line where they apply (they need the place and the pages).
    case "renameChapter": return `Renamed chapter “${title(op.slug)}” to “${op.title}”`;
    case "moveChapter": return `Moved chapter “${title(op.slug)}”`;
    case "removeChapter": return `Removed chapter “${title(op.slug)}”`;
    case "setCourseDetails": return "Changed the course details";
    case "setLicense": return `Changed the licence to ${op.license}`;
    case "restoreChapter": return `Restored chapter “${op.slug}”`;
    case "setAddon": return addonDef(op.addon)?.summary(op.on) ?? (op.on ? `Turned on ${op.addon}` : `Turned off ${op.addon}`);
    case "addTerm": return `Added the term “${op.title}”${op.copyFrom ? " from the last term's pages" : ""}`;
    case "setCurrentTerm": return `Made “${m.terms?.find((t) => t.slug === op.slug)?.title ?? op.slug}” the current term`;
    // The term operations make their own line where they apply (they need the term's and the item's names).
    case "renameTerm": return `Renamed a term to “${op.title}”`;
    case "setTermItem": return op.on ? "Switched on a semester item" : "Switched off a semester item";
    case "addTermItem": return `Added the semester page “${oneLine(op.title, 120)}”`;
    case "renameTermItem": return `Renamed a semester item to “${oneLine(op.title, 120)}”`;
    case "moveTermItem": return "Moved a semester item";
    case "removeTermItem": return "Removed a semester item";
    case "moveTermToPrivate": return "Moved a term to Private";
    case "moveTermOutOfPrivate": return "Moved a term back out of Private";
    case "forgetPrivateTerm": return "Forgot a term kept in Private";
    case "setOption": return op.value ? "An edit now returns a completed page to draft" : "An edit no longer changes a page's status";
    case "applyTheme": return `Theme “${op.name ?? op.theme}” for every ${op.doc} page`; // the full line is made when it applies
    case "setFrontPage": return "Front page changed"; // the full line is made when it applies
    case "addCoursePage": return `Added the course page “${oneLine(op.title, 120)}”`;
    case "renameCoursePage": return `Renamed a course page to “${oneLine(op.title, 120)}”`;
    case "moveCoursePage": return "Moved a course page";
    case "removeCoursePage": return "Removed a course page";
    case "setDetailSource": return op.source === "from" ? "A course detail now comes from its page" : "A course detail is typed in Settings again"; // the full line is made when it applies
    case "refreshGeneratedBlock": return "Brought the chapter list up to date"; // the full line is made when it applies
    case "setStatus": {
      const what = op.paths.length === 1 ? (op.paths[0]!.split("/").pop() ?? op.paths[0]!) : `${op.paths.length} files`;
      return op.status === "completed" ? `Marked ${what} completed` : op.status === "draft" ? `Marked ${what} draft` : op.status === "withdrawn" ? `Took ${what} off the website` : `Brought ${what} back to the website`;
    }
  }
}

/** The line's note when the course has more own pages than its list keeps in order (O-L2), else "". */
const pagesPastList = (order: ReadonlyArray<unknown>) => (order.length > MAX_COURSE_PAGES
  ? `; the course has ${order.length} pages of its own, more than the ${MAX_COURSE_PAGES} its list keeps in order: the other ${order.length - MAX_COURSE_PAGES} are listed after them by name` : "");

/** The manifest with the course's own pages in this order (paths only: a title lives in its page; the key left out when there are none). */
function withCoursePages(m: WorkingManifestV3, order: ReadonlyArray<{ path: string }>): WorkingManifestV3 {
  // At most MAX_COURSE_PAGES are kept in order (closed-loop round 1, O-L2): pages past it (put in pages/ on GitHub)
  // stay listed after them by name, as any page the list doesn't name; never a reason to refuse the change.
  const next = { ...m, pages: order.slice(0, MAX_COURSE_PAGES).map((e) => e.path) };
  if (!next.pages.length) delete (next as { pages?: unknown }).pages;
  return next;
}

/**
 * A page's text with its header's title changed (FC-18 §9, the kit's header writer). `add`: a page without a header
 * gets one (a course page's title lives only there); else such a page is left as it is. `was` (closed-loop round 1,
 * O-L3): the title it had; the page's first top heading (`# …`, outside code), when it says exactly that, says the new
 * title too (orz-markdown never shows the header's title on the page, so the starters' heading is the visible one).
 * Nothing else in the body changes.
 */
export function withHeaderTitle(text: string, title: string, opts: { add?: boolean; was?: string } = {}): string {
  try {
    if (!opts.add && !readHeader(text)) return text;
    const next = editHeader(text, { title });
    // A header added in front of a page that had none is followed by a blank line: the body is the same after it.
    const body = (t: string) => withoutHeader(t).body.replace(/^(?:\r?\n)+/, "");
    if (body(next) !== body(text)) return text;
    return opts.was ? withFirstHeading(next, opts.was, title) : next;
  } catch {
    return text;
  }
}

/** The text with its first top heading renamed from `was` to `title` when it says exactly `was` (its block id kept). */
function withFirstHeading(text: string, was: string, title: string): string {
  const header = /^\uFEFF?\{\{nyml[ \t]*\r?\n[\s\S]*?\r?\n\}\}/.exec(text);
  const start = header ? header[0].length : 0;
  let fence: string | null = null;
  let at = start;
  for (const line of text.slice(start).split(/(?<=\n)/)) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) fence = fence === f[1] ? null : fence ?? f[1]!;
    else if (!fence) {
      const m = /^( {0,3}#[ \t]+)(.*?)((?:[ \t]*\{\{attrs\[[^\]]*\]\}\})?[ \t]*#*[ \t]*)(\r?\n?)$/.exec(line);
      if (m) {
        if (coursePageTitle(m[2]!) !== coursePageTitle(was)) return text;
        return `${text.slice(0, at)}${m[1]}${title}${m[3]}${m[4]}${text.slice(at + line.length)}`;
      }
    }
    at += line.length;
  }
  return text;
}

type TermOp = Extract<CourseOp, { op: "addTerm" | "setCurrentTerm" | "renameTerm" | "setTermItem" | "addTermItem" | "renameTermItem" | "moveTermItem" | "removeTermItem" | "moveTermToPrivate" | "moveTermOutOfPrivate" | "forgetPrivateTerm" }>;

/** A term item's page: its header and title (as a course page's), and a common item's documented starting form. */
function termItemText(item: Pick<TermItem, "kind" | "title">, uid: string): string {
  const body = commonTermItem(item.kind)?.body ?? "";
  return `${coursePageText(item.title, uid)}${body}`;
}

/**
 * This semester's operations (course-map-v3 §5, step 4). Each writes every term's items (an older term's read from
 * its folder: `termsWithItems`, with the public copy's paths so a page on the website now starts on), then changes
 * one thing. Decided on the course as it is at the head; the same request twice changes nothing the second time.
 * An item's title lives in its page's header (owner 2026-12-07): read from `ctx.pages` (the pages the caller read at
 * the head); the items are written as `{ id, kind, on }`, a stored title kept only as a fallback.
 */
function applyTermOp(m: WorkingManifestV3, paths: ReadonlySet<string>, op: TermOp, newUid: () => string,
  ctx: { termFiles?: Array<{ path: string; content: string } | { path: string; blobSha: string }>; termPublished?: readonly string[]; termBlobs?: ReadonlyArray<{ path: string; blobSha: string }>; pages?: ReadonlyArray<{ path: string; content: string }>; followers?: ReadonlyArray<{ path: string; content: string }> },
  def: SiteType):
  { ok: true; manifest: WorkingManifestV3; writes: CourseOpWrite[]; summary: string } | { ok: false; reason: string } {
  const texts = new Map((ctx.pages ?? []).map((f) => [f.path, f.content]));
  const titleOf = (p: string) => (texts.has(p) ? coursePageTitleOf(texts.get(p)) : null);
  const terms = termsWithItems(m, paths, new Set(ctx.termPublished ?? []), titleOf);
  // Stored titles (fallbacks only: an older item's, or one whose page doesn't exist yet), by "<term>/<id>".
  const stored = new Map<string, string>();
  for (const t of m.terms ?? []) for (const i of t.items ?? []) if (i.title) stored.set(`${t.slug}/${i.id}`, i.title);
  let records = privateTermsOf(m.privateTerms);
  const writes: CourseOpWrite[] = [];
  // Pages marked completed in this change (round 1, O-H1): switching an item on, or adding an own page, makes its pages
  // completed, so "on" publishes them; a draft inside an on item keeps its last published version (or stays out).
  const completed: string[] = [];
  const done = (t: ReadonlyArray<{ slug: string; title: string; items: TermItem[] }>, summary: string, extra: Partial<WorkingManifestV3> = {}) => {
    // A term's list holds at most MAX_TERM_ITEMS (O-L2): never silently dropped — clamped, and the line says so.
    const over = t.map((x) => ({ x, extra: (m.terms ?? []).find((e) => e.slug === x.slug && !Array.isArray(e.items)) ? termOverflow({ slug: x.slug, title: x.title }, paths) : [] })).filter((o) => o.extra.length);
    let next: WorkingManifestV3 = { ...m, ...extra, terms: t.map((x) => ({ slug: x.slug, title: x.title, items: x.items.slice(0, MAX_TERM_ITEMS).map((i) => storedTermItem(i, stored.get(`${x.slug}/${i.id}`))) })) };
    if (records.length) next = { ...next, privateTerms: records };
    else delete (next as { privateTerms?: unknown }).privateTerms;
    // Statuses follow their files (deleted or moved term files lose theirs); pages switched on are completed.
    const gone = writes.filter((w) => "content" in w && w.content === null).map((w) => w.path);
    let status: Record<string, "completed" | "withdrawn"> | null = gone.length ? followFiles(m.status, { deletes: gone }) : null;
    // The one-time rule (closed-loop round 2, L5): pages of items switched on before term pages kept a status are
    // written completed by the first term operation that knows the public copy, which then marks it done.
    // Only on a public copy read for sure and holding term pages (closed-loop round 3): an empty or unread copy can't
    // tell which pages the rule names, so the flag waits for an operation that can.
    if (ctx.termPublished?.length && !termPagesStatusWritten(m)) {
      const legacy = legacyOnPages(m, paths, new Set(ctx.termPublished)).filter((p) => !gone.includes(p));
      if (legacy.length) status = setStatuses(status ?? m.status, legacy, "completed");
      next = { ...next, options: { ...(m.options ?? {}), termPagesStatus: true } };
    }
    if (completed.length) status = setStatuses(status ?? m.status, completed.filter((p) => !gone.includes(p)), "completed");
    if (status) {
      next = { ...next, status };
      if (Object.keys(status).length === 0) delete (next as { status?: unknown }).status;
    }
    const note = over.map((o) => ` “${oneLine(o.x.title, 80)}” has ${o.extra.length} more ${o.extra.length === 1 ? "page or folder" : "pages or folders"} than a term lists (${MAX_TERM_ITEMS}); ${o.extra.length === 1 ? "it stays" : "they stay"} in the course, not listed and not published: ${o.extra.slice(0, 5).join(", ")}${o.extra.length > 5 ? " …" : ""}.`).join("");
    return { ok: true as const, manifest: next, writes, summary: note ? `${summary}.${note}` : summary };
  };
  /** The pages of an item in the course now (its page, its folder's pages). */
  const itemPages = (term: string, id: string) => itemPublicPaths(term, id, paths).filter((p) => isPage(p));
  const termOf = (slug: string) => terms.find((t) => t.slug === slug);
  const q = (t: string, n = 120) => `“${oneLine(t, n)}”`;
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  /**
   * Move files (each `from` → `to`) in one commit, every file keeping its kind: a page by its text with its links
   * written for its new place (the moved files' too), anything else by its blob. null: a file or a page's text the
   * caller didn't read (the course changed meanwhile).
   */
  const moveFiles = (moves: ReadonlyArray<{ from: string; to: string }>): CourseOpWrite[] | null => {
    const blobs = new Map((ctx.termBlobs ?? []).map((f) => [f.path, f.blobSha]));
    const moved = new Map(moves.map((x) => [x.from, x.to]));
    const out: CourseOpWrite[] = [];
    for (const { from, to } of moves) {
      if (/\.md$/i.test(from)) {
        const text = texts.get(from);
        if (text === undefined) return null;
        out.push({ path: to, content: rewriteLinksForMove(text, from, to, moved) });
      } else {
        const sha = blobs.get(from);
        if (!sha) return null;
        out.push({ path: to, blobSha: sha });
      }
      out.push({ path: from, content: null });
    }
    return out;
  };
  /**
   * Other pages' links to the moved files, in the same commit (O-M3, as a page's move): `ctx.followers` (read by the
   * committer at the head). Into Private only private pages follow (a public page linking in is named in the
   * confirmation, never rewritten); out of Private every page does. Returns the pages rewritten.
   */
  const follow = (moves: ReadonlyArray<{ from: string; to: string }>, into: boolean): string[] => {
    const moved = new Map(moves.map((x) => [x.from, x.to]));
    const done: string[] = [];
    for (const f of ctx.followers ?? []) {
      if (moved.has(f.path) || writes.some((w) => w.path === f.path) || !paths.has(f.path)) continue;
      if (into && !(f.path === "private" || f.path.startsWith("private/"))) continue;
      const text = retargetLinks(f.content, f.path, moved);
      if (text === f.content) continue;
      writes.push({ path: f.path, content: text });
      done.push(f.path);
    }
    return done;
  };
  const followLine = (n: number) => (n ? `; links in ${plural(n, "other page")} follow it` : "");
  switch (op.op) {
    case "addTerm": {
      if (terms.some((t) => t.title.toLowerCase() === op.title.toLowerCase())) return { ok: false, reason: `there is already a term called ${q(op.title)}` };
      if (terms.length >= 60) return { ok: false, reason: "the course already has 60 terms" };
      // Its folder: the title's slug, made free (O-L1) among the terms and the terms kept in Private (a term moved back
      // takes its old folder). A folder prepared on GitHub with no term is adopted, never written over.
      const taken = new Set([...terms.map((t) => t.slug), ...records.map((r) => r.slug)]);
      const slug = freeTermSlug(op.title, taken);
      // A copy (§5): the items' kinds and order and their pages' text (titles with them, in their headers; a new
      // document id), all switched off; never the uploaded files (a copied Past exams starts empty), never over a file.
      const from = op.copyFrom ? termOf(op.copyFrom) : undefined;
      if (op.copyFrom && !from) return { ok: false, reason: "the term to start from is no longer in the course" };
      const items: TermItem[] = (from?.items ?? []).map((i) => ({ ...i, on: false }));
      for (const i of items) { const st = stored.get(`${from!.slug}/${i.id}`); if (st) stored.set(`${slug}/${i.id}`, st); }
      const copied = new Map((ctx.termFiles ?? []).flatMap((f) => ("content" in f ? [[f.path, f.content] as const] : [])));
      // The copies' links (O-M2): a link to another copied page points at its copy; every other relative address is
      // written for the new folder, so a link to a file not copied (an uploaded exam, a picture) still reaches the
      // earlier term's file, where it stays.
      const copies = new Map(items.filter((i) => copied.has(termItemPath(from!.slug, i.id)) && !paths.has(termItemPath(slug, i.id))).map((i) => [termItemPath(from!.slug, i.id), termItemPath(slug, i.id)]));
      for (const [fromPath, to] of copies) {
        const text = rewriteLinksForMove(copied.get(fromPath)!, fromPath, to, copies);
        writes.push({ path: to, content: text.replace(/^\uFEFF?\{\{nyml\r?\n[\s\S]*?\r?\n\}\}/, (header) => header.replace(/^uid:[ \t]*[^\s\r]+/m, `uid: ${newUid()}`)) });
      }
      const makeCurrent = op.makeCurrent || !m.currentTerm;
      return done([...terms, { slug, title: op.title, items }],
        `Started the term ${q(op.title)}${from ? ` from ${q(from.title)}’s items (all switched off)` : ""}${makeCurrent ? "; it is the current term" : "; it is upcoming: not public until you make it current"}`,
        makeCurrent ? { currentTerm: slug } : {});
    }
    case "setCurrentTerm": {
      const t = termOf(op.slug);
      if (!t) return { ok: false, reason: "that term isn't in the course" };
      if (m.currentTerm === op.slug) return { ok: false, reason: `${q(t.title)} is already the current term` };
      // Terms after it in the list are upcoming (closed-loop round 1, P-M1): they leave the website at the next Publish.
      const later = terms.slice(terms.findIndex((x) => x.slug === op.slug) + 1).filter((x) => x.items.some((i) => i.on));
      return done(terms, `Made ${q(t.title)} the current term${later.length ? `; ${later.map((x) => q(x.title, 60)).join(", ")} ${later.length === 1 ? "is" : "are"} upcoming now, not public until current (${later.length === 1 ? "it leaves" : "they leave"} the website at the next Publish)` : ""}`, { currentTerm: op.slug });
    }
    case "renameTerm": {
      const t = termOf(op.term);
      if (!t) return { ok: false, reason: "that term isn't in the course" };
      if (t.title === op.title) return { ok: false, reason: `that term is already called ${q(op.title)}` };
      // Its folder (slug) stays: links and the website's addresses don't change.
      return done(terms.map((x) => (x.slug === op.term ? { ...x, title: op.title } : x)), `Renamed the term ${q(t.title, 80)} to ${q(op.title)}`);
    }
    case "setTermItem": {
      const t = termOf(op.term);
      if (!t) return { ok: false, reason: "that term isn't in the course" };
      let item = t.items.find((i) => i.id === op.id);
      let items = t.items;
      if (!item) {
        // A common item not listed yet joins the end when switched on; an own page that isn't there can't be.
        if (!op.on || !isCommonTermKind(op.id)) return { ok: false, reason: "that item is no longer in this term" };
        if (items.length >= MAX_TERM_ITEMS) return { ok: false, reason: `a term lists at most ${MAX_TERM_ITEMS} items` };
        item = { id: op.id, kind: op.id, title: commonTermItem(op.id)!.label, on: true };
        items = [...items, item];
      } else {
        if (item.on === op.on) return { ok: false, reason: `${q(item.title)} is already ${op.on ? "on" : "off"}` };
        items = items.map((i) => (i.id === op.id ? { ...i, on: op.on } : i));
      }
      // Switched on without its page (a common item the first time, or its page removed on GitHub): its page starts,
      // with the title it is listed by in its header (its one home from then on).
      const page = termItemPath(t.slug, item.id);
      if (op.on && !paths.has(page)) {
        writes.push({ path: page, content: termItemText(item, newUid()) });
        stored.delete(`${t.slug}/${item.id}`);
      }
      // On: only the item's own page is marked completed (closed-loop round 2, M1): a page the teacher took off the website
      // stays off, and the other pages in its folder keep their status (a draft there is never published by a switch:
      // it waits until it is marked completed, and the line says so). Off: statuses stay (they don't apply).
      let held = "";
      if (op.on) {
        const own = statusOf(m.status, page);
        if (own !== "withdrawn") completed.push(page);
        const drafts = itemPages(t.slug, item.id).filter((p) => p !== page && statusOf(m.status, p) === "draft").length;
        const offs = itemPages(t.slug, item.id).filter((p) => p !== page && statusOf(m.status, p) === "withdrawn").length + (own === "withdrawn" ? 1 : 0);
        held = [drafts ? `; ${plural(drafts, "draft")} in it ${drafts === 1 ? "stays" : "stay"} off the website until marked completed` : "",
          offs ? `; ${plural(offs, "page")} in it taken off the website ${offs === 1 ? "stays" : "stay"} off until brought back` : ""].join("");
      }
      return done(terms.map((x) => (x.slug === t.slug ? { ...x, items } : x)),
        op.on ? `Switched on ${q(item.title)} in ${q(t.title, 80)} (public at the next Publish${held})` : `Switched off ${q(item.title)} in ${q(t.title, 80)} (it leaves the website at the next Publish; nothing is deleted)`);
    }
    case "addTermItem": {
      const t = termOf(op.term);
      if (!t) return { ok: false, reason: "that term isn't in the course" };
      if (t.items.length >= MAX_TERM_ITEMS) return { ok: false, reason: `a term lists at most ${MAX_TERM_ITEMS} items` };
      // Its id: the title's slug, free among the term's items and the files in its folder (never a common kind's).
      const taken = new Set([...t.items.map((i) => i.id), ...[...paths].map((p) => termPlace(p)).filter((x) => x?.term === t.slug && x.id).map((x) => x!.id!)]);
      const id = freeTermItemId(op.title, taken);
      const page = termItemPath(t.slug, id);
      if (paths.has(page)) return { ok: false, reason: "no free name for that page; give it another title" };
      // An own page starts on (the catalogue's "Add page"): it is listed as becoming public in the next Publish. Its
      // title goes in its page's header only.
      const item: TermItem = { id, kind: "page", title: op.title, on: true };
      writes.push({ path: page, content: termItemText(item, newUid()) });
      completed.push(page);
      return done(terms.map((x) => (x.slug === t.slug ? { ...x, items: [...x.items, item] } : x)), `Added the page ${q(op.title)} to ${q(t.title, 80)}`);
    }
    case "renameTermItem": {
      const t = termOf(op.term);
      const item = t?.items.find((i) => i.id === op.id);
      if (!t || !item) return { ok: false, reason: "that item is no longer in this term" };
      if (item.title === op.title) return { ok: false, reason: `that item is already called ${q(op.title)}` };
      // The title's one home is the page's header (owner 2026-12-07): renaming edits it (adds a header to a page without
      // one); its address stays. An item whose page doesn't exist yet keeps the title as its stored fallback.
      const page = termItemPath(t.slug, item.id);
      const key = `${t.slug}/${item.id}`;
      if (paths.has(page)) {
        const text = texts.get(page);
        if (text === undefined) return { ok: false, reason: "that page can't be read right now; nothing was changed, try again" };
        const after = withHeaderTitle(text, op.title, { add: true, was: item.title });
        if (after === text) return { ok: false, reason: "that page's title can't be changed here; change it in the page's own settings" };
        writes.push({ path: page, content: after });
        stored.delete(key);
      } else {
        stored.set(key, op.title);
      }
      return done(terms.map((x) => (x.slug === t.slug ? { ...x, items: x.items.map((i) => (i.id === item.id ? { ...i, title: op.title } : i)) } : x)), `Renamed ${q(item.title, 80)} to ${q(op.title)} in ${q(t.title, 80)}`);
    }
    case "moveTermItem": {
      const t = termOf(op.term);
      if (!t) return { ok: false, reason: "that term isn't in the course" };
      const from = t.items.findIndex((i) => i.id === op.id);
      if (from < 0) return { ok: false, reason: "that item is no longer in this term" };
      const beside = op.before ?? op.after!;
      const rest = t.items.filter((i) => i.id !== op.id);
      const k = rest.findIndex((i) => i.id === beside);
      if (k < 0) return { ok: false, reason: "the item next to it changed meanwhile, so nothing was moved; look again and try once more" };
      const at = op.before !== undefined ? k : k + 1;
      if (at === from) return { ok: false, reason: `${q(t.items[from]!.title)} is already there` };
      const items = [...rest.slice(0, at), t.items[from]!, ...rest.slice(at)];
      return done(terms.map((x) => (x.slug === t.slug ? { ...x, items } : x)), `Moved ${q(t.items[from]!.title)} ${at < from ? "up" : "down"} in ${q(t.title, 80)}`);
    }
    case "removeTermItem": {
      const t = termOf(op.term);
      const item = t?.items.find((i) => i.id === op.id);
      if (!t || !item) return { ok: false, reason: "that item is no longer in this term" };
      // Named by the title the person saw (its page's header): an item renamed meanwhile is not removed.
      if (op.was !== undefined && item.title !== op.was) return { ok: false, reason: `that item changed meanwhile (it is now called ${q(item.title)}), so nothing was removed; look again` };
      // Its page, its folder's pages and its uploaded files go (History keeps them); a common item can be switched on again.
      const gone = itemPublicPaths(t.slug, item.id, paths);
      for (const p of gone) writes.push({ path: p, content: null });
      stored.delete(`${t.slug}/${item.id}`);
      return done(terms.map((x) => (x.slug === t.slug ? { ...x, items: x.items.filter((i) => i.id !== item.id) } : x)),
        `Removed ${q(item.title)} from ${q(t.title, 80)}${gone.length > 1 ? ` with its ${gone.length - 1 === 1 ? "file" : `${gone.length - 1} files`}` : ""}`);
    }
    case "moveTermToPrivate": {
      const t = termOf(op.term);
      if (!t) return { ok: false, reason: "that term isn't in the course" };
      if (op.was !== undefined && t.title !== op.was) return { ok: false, reason: `that term changed meanwhile (it is now called ${q(t.title)}), so nothing was moved; look again` };
      if (m.currentTerm === t.slug) return { ok: false, reason: "the current term can't be moved to Private; make another term current first" };
      if (records.length >= MAX_PRIVATE_TERMS) return { ok: false, reason: `the course already keeps ${MAX_PRIVATE_TERMS} terms in Private` };
      // Its folder moves under Private (V1: a place), every file keeping its kind (owner 2026-12-07): its pages to the
      // private pages' place, a folder for the term (they stay pages people open and edit), its other files to Private
      // → Files → semesters/<slug>/. The term leaves the list, so neither it nor its name is ever published again (V2);
      // the record kept in alembic.json (never public) is what Move back out of Private restores.
      const prefix = `current/${t.slug}/`;
      const inFolder = [...paths].filter((p) => p.startsWith(prefix));
      const blobs = (ctx.termBlobs ?? []).filter((f) => f.path.startsWith(prefix));
      if (blobs.length !== inFolder.length || !inFolder.every((p) => blobs.some((f) => f.path === p))) return { ok: false, reason: "the course changed while the term was being moved; try again" };
      const places = privateTermPlaces(privatePagesFolder(def), t.slug, paths, records);
      const moves = inFolder.sort().map((p) => ({ from: p, to: privateTermFileTo(places, p.slice(prefix.length)) }));
      const w = moveFiles(moves);
      if (!w) return { ok: false, reason: "the course changed while the term was being moved; try again" };
      writes.push(...w);
      const followed = follow(moves, true);
      const at = terms.findIndex((x) => x.slug === t.slug);
      const rec: PrivateTermRecord = { place: places.place, slug: t.slug, title: t.title, items: t.items.map((i) => storedTermItem(i, stored.get(`${t.slug}/${i.id}`))), pages: places.pages, files: places.files, at };
      records = [...records, rec];
      const pages = moves.filter((x) => x.to.startsWith(places.pages) && /\.md$/i.test(x.to)).length;
      const files = moves.length - pages;
      const where = [pages ? `${plural(pages, "page")} to Private → Pages (${places.pages.replace(/\/$/, "")})` : null, files ? `${plural(files, "file")} to Private → Files → semesters/${places.place}` : null].filter(Boolean).join(", ");
      return done(terms.filter((x) => x.slug !== t.slug), `Moved the term ${q(t.title)} to Private${where ? `: ${where}` : ""}${followLine(followed.length)}; it leaves the website at the next Publish`);
    }
    case "moveTermOutOfPrivate": {
      // Back as an earlier term (owner 2026-12-07): its folder back at current/<slug>/, its items from the record (in
      // their order, all switched off: nothing in Private becomes public without the teacher switching it on).
      const rec = records.find((r) => r.place === op.place);
      if (!rec) return { ok: false, reason: "that term is no longer in Private" };
      // Only from the folders Alembic made for it (P-L2): a record edited on GitHub to name other private folders is refused.
      if (!privateTermRecordPlaced(rec, privatePagesFolder(def))) return { ok: false, reason: `its record names other places in Private than the ones Alembic made for it (${privateTermPlaces(privatePagesFolder(def), rec.place, []).pages.replace(/\/$/, "")}), so nothing was moved; move its pages back by hand, page by page` };
      const clash = terms.find((x) => x.slug === rec.slug);
      if (clash) return { ok: false, reason: `the term ${q(clash.title)} uses its place in This semester now (current/${rec.slug}/), so it can't come back; move that one to Private first` };
      if ([...paths].some((p) => p.startsWith(`current/${rec.slug}/`))) return { ok: false, reason: `files are in its place in This semester now (current/${rec.slug}/), so it can't come back` };
      if (terms.length >= 60) return { ok: false, reason: "the course already has 60 terms" };
      const moves = privateTermFiles(rec, paths);
      if (!moves.length) return { ok: false, reason: `its pages and files are no longer in Private (${rec.pages.replace(/\/$/, "")}), so there is nothing to bring back` };
      const targets = new Set(moves.map((x) => x.to));
      if (targets.size !== moves.length) return { ok: false, reason: "two of its files would land in the same place; rename one in Private first" };
      if (moves.some((x) => termPlace(x.to) === null)) return { ok: false, reason: "one of its files has a name This semester can't hold; rename it in Private first" };
      const w = moveFiles(moves);
      if (!w) return { ok: false, reason: "the course changed while the term was being moved; try again" };
      writes.push(...w);
      const followed = follow(moves, false);
      records = records.filter((r) => r !== rec);
      for (const i of rec.items) if (i.title) stored.set(`${rec.slug}/${i.id}`, i.title);
      const items: TermItem[] = rec.items.map((i) => ({ id: i.id, kind: i.kind, title: i.title ?? i.id, on: false }));
      // Back as an earlier term (round 2, L3): never after the current term (that would make it upcoming).
      const current = terms.findIndex((x) => x.slug === m.currentTerm);
      const at = Math.min(rec.at, current >= 0 ? current : terms.length);
      const next = [...terms.slice(0, at), { slug: rec.slug, title: rec.title, items }, ...terms.slice(at)];
      return done(next, `Moved the term ${q(rec.title)} back out of Private as an earlier term (${plural(moves.length, "file")})${followLine(followed.length)}; its items are switched off: switch on what students should see`);
    }
    case "forgetPrivateTerm": {
      // A record whose folders are gone (deleted, or moved on by hand): nothing to bring back, so the owner or deputy may
      // forget it. Refused while anything is left in its folders (Move back out of Private is the way then).
      const rec = records.find((r) => r.place === op.place);
      if (!rec) return { ok: false, reason: "that term is no longer in Private" };
      const left = privateTermFiles(rec, paths).length;
      if (left) return { ok: false, reason: `${plural(left, "file")} of it ${left === 1 ? "is" : "are"} still in Private (${rec.pages.replace(/\/$/, "")}); move it back out of Private, or delete those first` };
      records = records.filter((r) => r !== rec);
      return done(terms, `Forgot the term ${q(rec.title)} kept in Private (its pages and files were no longer there)`);
    }
  }
}

/**
 * Apply `op` to the manifest text and the file list at the head. `newUid`
 * mints document ids for started parts. Refuses (nothing written) when the
 * operation no longer applies or the result isn't valid under the profile.
 */
export function applyCourseOp(manifestText: string | null, paths: ReadonlySet<string>, op: CourseOp, newUid: () => string, ctx: { snapshot?: ChapterSnapshot; citation?: string | null; termFiles?: Array<{ path: string; content: string } | { path: string; blobSha: string }>; pages?: ReadonlyArray<{ path: string; content: string }>;
  /** The course type's generated-block document as it is at the head (null: the course doesn't have it), read by the caller for chapter operations. */
  generatedDoc?: { path: string; content: string | null };
  /** This semester (term operations): the paths in the public copy now (an older term's items start on when published). */
  termPublished?: readonly string[];
  /**
   * A term moved to Private, or back out: every file in its folders at the head, by blob (moved as they are), with its
   * pages' texts in `pages` (their links are written for their new place).
   */
  termBlobs?: ReadonlyArray<{ path: string; blobSha: string }>;
  /** A term moved into or out of Private: other pages that link into it, at the head (their links follow, O-M3). */
  followers?: ReadonlyArray<{ path: string; content: string }> } = {}): CourseOpResult {
  let m: WorkingManifestV3;
  try {
    m = WorkingManifestV3Schema.parse(JSON.parse(manifestText ?? "null"));
  } catch {
    return { ok: false, reason: "the course settings can't be read" };
  }
  // The course's own type (never the default's in its place: an unknown type is refused, extension-seams-v3 §6).
  let profile: ReturnType<typeof profileFor>;
  let type: ReturnType<typeof siteTypeOf>;
  try {
    type = siteTypeOf(m);
    profile = profileFor(m);
  } catch (e) {
    if (e instanceof UnknownCourseType) return { ok: false, reason: e.plain };
    throw e;
  }
  // The operation against the course's own type (its details and licences), as it came from a client.
  if ((op.op === "setCourseDetails" || op.op === "setLicense" || op.op === "setDetailSource" || op.op === "refreshGeneratedBlock") && !parseCourseOp(op, type.definition)) {
    return { ok: false, reason: op.op === "setLicense" ? "this course type doesn't offer that licence" : op.op === "refreshGeneratedBlock" ? "this course type keeps no chapter list in a page" : "this course type doesn't have that detail" };
  }
  const parts = chapterParts(profile);
  let summary = describe(op, m);
  // New pages of a kind with a course theme start with it (owner 2026-11-26).
  const themes = m.options?.themes;
  const has = (slug: string) => m.units.some((c) => c.slug === slug);
  const writes: CourseOpWrite[] = [];
  let next: WorkingManifestV3;
  // The course type's generated block (course-map-v3 §4.2), for the chapter operations and its own refresh.
  const gen = generatedDocument(type.definition);
  let generated: GeneratedOutcome | undefined;
  switch (op.op) {
    case "addChapters": {
      let r: ReturnType<typeof addChapters>;
      try {
        r = addChapters(m, op.titles, op.slugs ? { slugs: op.slugs } : {});
      } catch (e) {
        return { ok: false, reason: e instanceof RangeError ? e.message : "the chapters can't be added" };
      }
      if (!r.added.length) return { ok: false, reason: op.slugs ? "that chapter is already in the course" : "no chapter title given" };
      next = r.manifest;
      for (const ch of r.added) {
        for (const { part } of parts) {
          const path = chapterPartPath(part, ch.slug, profile);
          // Without startParts each chapter starts with the parts the profile requires (its study guide).
          if ((op.startParts || profile.requiredParts.includes(part)) && !paths.has(path)) writes.push({ path, content: chapterPartText(part, ch.title, newUid(), profile, themes) });
        }
      }
      break;
    }
    case "renameChapter": {
      if (!has(op.slug)) return { ok: false, reason: "that chapter is no longer in the course" };
      const at = m.units.findIndex((c) => c.slug === op.slug);
      const was = m.units[at]!.title;
      // The same title again (a second click, a late copy): no change, nothing written.
      if (was === op.title) return { ok: false, reason: `chapter ${at + 1} is already called “${oneLine(op.title, 120)}”` };
      next = { ...m, units: m.units.map((c) => (c.slug === op.slug ? { ...c, title: op.title } : c)) };
      summary = `Renamed chapter ${at + 1} to “${oneLine(op.title, 120)}” (was “${oneLine(was, 80)}”)`;
      break;
    }
    case "moveChapter": {
      if (!has(op.slug)) return { ok: false, reason: "that chapter is no longer in the course" };
      const from = m.units.findIndex((c) => c.slug === op.slug);
      const rest = m.units.filter((c) => c.slug !== op.slug);
      const ch = m.units[from]!;
      let at = Math.min(op.toIndex, rest.length);
      const beside = op.before ?? op.after;
      if (beside !== undefined) {
        // Next to the chapter the person saw there, wherever it is now (stable names, not positions).
        const k = rest.findIndex((c) => c.slug === beside);
        if (k < 0) return { ok: false, reason: "the chapter next to it changed meanwhile, so nothing was moved; look again and try once more" };
        at = op.before !== undefined ? k : k + 1;
      }
      // Already there (a second click, two people moving it the same way): no change, nothing written.
      if (at === from) return { ok: false, reason: `“${oneLine(ch.title, 120)}” is already there` };
      next = { ...m, units: [...rest.slice(0, at), ch, ...rest.slice(at)] };
      const step = Math.abs(at - from) === 1 ? (at < from ? "up" : "down") : null;
      summary = `Moved “${oneLine(ch.title, 120)}” ${step ? `${step} ` : ""}to chapter ${at + 1}`;
      break;
    }
    case "removeChapter": {
      if (!has(op.slug)) return { ok: false, reason: "that chapter is no longer in the course" };
      const at = m.units.findIndex((c) => c.slug === op.slug);
      // Renamed, or a new chapter at the same place, since the person asked: not the chapter they meant to remove.
      if (op.was !== undefined && m.units[at]!.title !== op.was) return { ok: false, reason: `that chapter changed meanwhile (it is now called “${oneLine(m.units[at]!.title, 120)}”), so nothing was removed; look again` };
      next = { ...m, units: m.units.filter((c) => c.slug !== op.slug) };
      // Its parts go with it, at their current versions (§13.4); history keeps them for restoreChapter.
      const gone: string[] = [];
      for (const { part } of parts) {
        const path = chapterPartPath(part, op.slug, profile);
        if (paths.has(path)) { writes.push({ path, content: null }); gone.push(path); }
      }
      // Their statuses go with them (a status follows its file, SITE-TYPE-CONTRACT §7): a later chapter at the same
      // place starts its pages as drafts; restoreChapter brings them back from the snapshot.
      const status = followFiles(m.status, { deletes: gone });
      if (status) {
        next = { ...next, status };
        if (Object.keys(status).length === 0) delete (next as { status?: unknown }).status;
      }
      summary = `Removed chapter ${at + 1}, “${oneLine(m.units[at]!.title, 120)}”${gone.length ? `, and its ${gone.length === 1 ? "page" : `${gone.length} pages`}` : ""}`;
      break;
    }
    case "setCourseDetails": {
      // Only the details named change; every other one (also one this Alembic's type doesn't declare) is kept as it is.
      const details = { ...(m.details ?? {}) };
      const changed: string[] = [];
      for (const [id, v] of Object.entries(op.details ?? {})) {
        if ((details[id] ?? "") === v) continue;
        changed.push(id);
        if (v) details[id] = v; else delete details[id];
      }
      const renamed = op.title !== undefined && op.title !== m.title;
      // Nothing that would change: no commit (a details-only change; a rename to the same name stays as before).
      if (op.title === undefined && !changed.length) return { ok: false, reason: "the course details are already as given" };
      next = { ...m, ...(op.title !== undefined ? { title: op.title } : {}), details };
      if (!Object.keys(details).length) delete (next as { details?: unknown }).details;
      // History's line (owner 2026-11-26): which details, by the type's labels.
      const lines = [...(renamed ? [`Renamed the course to “${op.title}”`] : []), ...(changed.length ? [detailsChangedLine(type.definition, changed)] : [])];
      if (lines.length) summary = lines.map((l, k) => (k ? l.charAt(0).toLowerCase() + l.slice(1) : l)).join("; ");
      break;
    }
    case "setLicense": {
      // The licence's files follow in the same commit (contract v3 §13.1, K1.18), as the site type hands them
      // (`licences.choices[].files`); the old licence's files the new one doesn't have go. An existing citation file
      // (`licences.citation.file`, Citation File Format) keeps everything but its `license:` line (it holds author
      // data this module doesn't have); the line is there only for an open licence.
      const t = type;
      const choices = t.definition.licences?.choices ?? [];
      const to = choices.find((c) => c.id === op.license);
      if (!to) return { ok: false, reason: "this course type doesn't offer that licence" };
      next = { ...m, license: op.license };
      const from = choices.find((c) => c.id === m.license);
      for (const [name, file] of Object.entries(to.files)) writes.push({ path: name, content: t.files[file] ?? "" });
      for (const name of Object.keys(from?.files ?? {})) if (!(name in to.files) && paths.has(name)) writes.push({ path: name, content: null });
      const cff = t.definition.licences?.citation?.file;
      if (cff && ctx.citation != null) {
        const lines = ctx.citation.split("\n").filter((l) => !/^license:/.test(l));
        if (to.open) lines.splice(Math.max(1, lines.findIndex((l) => /^title:/.test(l)) + 1), 0, `license: ${op.license}`);
        writes.push({ path: cff, content: lines.join("\n") });
      }
      break;
    }
    case "setAddon": {
      // The registry's row (extension-seams-v3 §7); `addons` is written in the contract's shape ({ id, major }) only here.
      const addon = addonDef(op.addon);
      if (!addon) return { ok: false, reason: "Alembic doesn't have that add-on" };
      next = { ...m, addons: addonsAfter(m, addon.id, op.on) };
      if (!next.addons!.length) delete (next as { addons?: unknown }).addons;
      if (op.on) {
        const on = addon.switchOn(m, paths, newUid);
        next = { ...next, ...on.manifest };
        writes.push(...on.writes);
      }
      break;
    }
    case "addTerm":
    case "setCurrentTerm":
    case "renameTerm":
    case "setTermItem":
    case "addTermItem":
    case "renameTermItem":
    case "moveTermItem":
    case "removeTermItem":
    case "moveTermToPrivate":
    case "moveTermOutOfPrivate":
    case "forgetPrivateTerm": {
      const r = applyTermOp(m, paths, op, newUid, ctx, type.definition);
      if (!r.ok) return r;
      next = r.manifest;
      writes.push(...r.writes);
      summary = r.summary;
      break;
    }
    case "setOption": {
      next = { ...m, options: { ...(m.options ?? {}), [op.option]: op.value } };
      break;
    }
    case "applyTheme": {
      const kind = type.definition.documents.find((d) => d.id === op.doc);
      if (!kind) return { ok: false, reason: "this course type has no such kind of page" };
      // A kind nobody edits (the type's `who: "fixed"`) keeps what the type gave it.
      if (kind.who === "fixed") return { ok: false, reason: "pages of that kind can't be changed" };
      // A plain kind takes no theme; a "front" kind takes the website's (contract drafts 16, 17).
      if (kind.look === "plain") return { ok: false, reason: "pages of that kind are shown plain; they take no theme" };
      if (kind.look === "front") return { ok: false, reason: "pages of that kind take the website's theme" };
      // Its own pages, and the About page when this is the website's theme kind (contract draft 17).
      const pages = themePagesOf(type.definition, op.doc, paths);
      if (pages.length > MAX_THEME_PAGES) return { ok: false, reason: `that's more than ${MAX_THEME_PAGES} pages at once` };
      const texts = new Map((ctx.pages ?? []).map((f) => [f.path, f.content]));
      // Every page of the kind, read at the head by the caller: one missing means the course changed meanwhile.
      if (pages.some((p) => !texts.has(p))) return { ok: false, reason: "the course changed while the theme was being applied; try again" };
      const changed: string[] = [];
      const left: string[] = [];
      let already = 0;
      for (const path of pages) {
        const text = texts.get(path)!;
        if (readHeader(text)?.fields["theme"] === op.theme) { already++; continue; }
        // Only the header's theme line (FC-18 §9, the kit's header writer); a page whose header can't take it is left as it is.
        const after = withTheme(text, op.theme);
        if (after === text) { left.push(path); continue; }
        writes.push({ path, content: after });
        changed.push(path);
      }
      const sameDefault = themes?.[op.doc] === op.theme;
      if (!changed.length && sameDefault) return { ok: false, reason: pages.length ? `every page of that kind already uses “${op.name ?? op.theme}”` : `new pages of that kind already start with “${op.name ?? op.theme}”` };
      next = { ...m, options: { ...(m.options ?? {}), themes: { ...(themes ?? {}), [op.doc]: op.theme } } };
      // Applying a theme is an edit: with "an edit returns a completed page to draft" on, a completed page it changes is a draft again.
      const drafts = m.options?.editReturnsToDraft === true ? changed.filter((p) => m.status?.[p] === "completed") : [];
      if (drafts.length) {
        const status = setStatuses(m.status, drafts, "draft");
        next = { ...next, status };
        if (Object.keys(status).length === 0) delete (next as { status?: unknown }).status;
      }
      const n = (k: number) => (k === 1 ? "1 page" : `${k} pages`);
      const label = kind.label.toLowerCase();
      summary = `Theme “${oneLine(op.name ?? op.theme, 80)}” for every ${label} page: ${changed.length ? `${n(changed.length)} now use${changed.length === 1 ? "s" : ""} it` : "no page changed"}`
        + (already ? `; ${already === 1 ? "1 was" : `${already} were`} already on it` : "")
        + (left.length ? `; ${n(left.length)} left as ${left.length === 1 ? "it was" : "they were"} (no page settings at the top)` : "")
        + (drafts.length ? `; ${drafts.length === 1 ? "1 completed page is a draft" : `${drafts.length} completed pages are drafts`} again` : "")
        + (pages.length ? "" : "; new pages of this kind start with it");
      break;
    }
    case "setFrontPage": {
      // Kinds are the course's own type's; blocks this build doesn't know (and a known block's options it doesn't
      // know) are kept as they were stored (extensible by design, owner 2026-11-26).
      const kinds = chapterKinds(type.definition);
      for (const b of op.blocks) if (b.kinds?.some((k) => !kinds.some((x) => x.id === k))) return { ok: false, reason: "this course type has no such kind of page for the chapter list" };
      const stored = m.options?.frontPage;
      const was = new Map((stored?.blocks ?? []).map((b) => [b.id, b]));
      const given = new Set(op.blocks.map((b) => b.id));
      const blocks = [
        ...op.blocks.map((b) => {
          const keep = { ...(was.get(b.id) ?? {}) } as FrontBlock;
          delete keep.kinds;
          return { ...keep, id: b.id, on: b.on !== false, ...(b.kinds ? { kinds: b.kinds } : {}) };
        }),
        ...(stored?.blocks ?? []).filter((b) => !given.has(b.id)),
      ];
      const frontPage = { ...(stored ?? {}), template: op.template, blocks };
      // The same choice again (a second click): nothing written.
      if (stored && canonical(frontPageChoice(type.definition, stored)) === canonical(frontPageChoice(type.definition, frontPage))) return { ok: false, reason: "the front page is already set like that" };
      next = { ...m, options: { ...(m.options ?? {}), frontPage } };
      summary = frontPageLine(type.definition, frontPage);
      break;
    }
    case "setStatus": {
      // Clearing a status (draft, bring back) may name a file that is gone (Door C drops the status of a file deleted on
      // GitHub). Otherwise a page deleted since the person looked is skipped, not a reason to refuse the rest.
      const clearing = op.status === "draft" || op.status === "public";
      // Door C's drop of statuses for files deleted on GitHub applies only to files still gone when it runs (round 2 L3).
      const named = op.onlyIfGone ? op.paths.filter((p) => !paths.has(p)) : op.paths;
      if (op.onlyIfGone && !named.length) return { ok: false, reason: "those files are back; their statuses stay" };
      const present = clearing ? named.filter((p) => paths.has(p) || m.status?.[p] !== undefined) : named.filter((p) => paths.has(p));
      if (!present.length) return { ok: false, reason: op.paths.length === 1 ? `${op.paths[0]!.split("/").pop()} is no longer in the course` : "those pages are no longer in the course" };
      for (const p of present.filter((x) => paths.has(x))) {
        if (!takesStatus(p)) return { ok: false, reason: `${p.split("/").pop()} is instructor-only and never published` };
        if ((op.status === "draft" || op.status === "completed") && !isPage(p)) return { ok: false, reason: `${p.split("/").pop()} isn't a page; take it off the website instead` };
      }
      // A term page's status while the one-time rule still reads (closed-loop round 2, L5): the rule's pages are written
      // completed first, so a page set to draft now stays a draft (the rule never reads it again).
      const legacy = ctx.termPublished?.length && !termPagesStatusWritten(m) && present.some((p) => p.startsWith("current/")) ? legacyOnPages(m, paths, new Set(ctx.termPublished)) : null;
      const status = setStatuses(legacy?.length ? setStatuses(m.status, legacy, "completed") : m.status, present, op.status);
      next = { ...m, status, ...(legacy ? { options: { ...(m.options ?? {}), termPagesStatus: true as const } } : {}) };
      if (Object.keys(status).length === 0) delete (next as { status?: unknown }).status;
      break;
    }
    case "addCoursePage": {
      const order = coursePagesInOrder(m.pages, paths);
      if (order.length >= MAX_COURSE_PAGES) return { ok: false, reason: `the course already has ${MAX_COURSE_PAGES} pages of its own` };
      // Its place: the slug from the title, free among the files at the head (and the entries the list still names).
      const taken = new Set([...paths, ...courseOrderOf(m.pages)]);
      const path = freeCoursePagePath(op.title, taken);
      if (paths.has(path)) return { ok: false, reason: "no free name for that page; give it another title" };
      // The title goes in the page's header (its one home); the list keeps the order only.
      writes.push({ path, content: coursePageText(op.title, newUid()) });
      next = withCoursePages(m, [...order, { path }]);
      break;
    }
    case "renameCoursePage": {
      // A title lives only in the page's header (owner 2026-12-06): renaming edits the header, read at the head by the
      // caller; the list (paths) doesn't change, except that an old entry's stored title is dropped.
      const order = coursePagesInOrder(m.pages, paths);
      if (!order.some((e) => e.path === op.path)) return { ok: false, reason: "that page is no longer in the course" };
      const text = (ctx.pages ?? []).find((f) => f.path === op.path)?.content;
      if (text === undefined) return { ok: false, reason: "that page can't be read right now; nothing was changed, try again" };
      const was = coursePageTitleOf(text) || coursePagesInOrder(m.pages, [op.path])[0]!.title;
      if (coursePageTitleOf(text) === op.title) return { ok: false, reason: `that page is already called “${oneLine(op.title, 120)}”` };
      const after = withHeaderTitle(text, op.title, { add: true, was });
      if (after === text) return { ok: false, reason: "that page's title can't be changed here; change it in the page's own settings" };
      writes.push({ path: op.path, content: after });
      next = Array.isArray(m.pages) && m.pages.some((e) => typeof e !== "string") ? withCoursePages(m, courseOrderOf(m.pages).map((path) => ({ path }))) : m;
      if (next.pages && next.pages.length > MAX_COURSE_PAGES) next = withCoursePages(next, next.pages.map((path) => ({ path: typeof path === "string" ? path : path.path })));
      summary = `Renamed the course page “${oneLine(was, 80)}” to “${oneLine(op.title, 120)}”`;
      break;
    }
    case "moveCoursePage": {
      const titles = new Map((ctx.pages ?? []).map((f) => [f.path, coursePageTitleOf(f.content)]));
      const order = coursePagesInOrder(m.pages, paths, (p) => titles.get(p));
      const r = moveCoursePageInOrder(order, op.path, op.before !== undefined ? { before: op.before } : { after: op.after! });
      if (!r.ok) return { ok: false, reason: r.reason };
      next = withCoursePages(m, r.order);
      const at = r.order.findIndex((e) => e.path === op.path);
      const from = order.findIndex((e) => e.path === op.path);
      if (at >= MAX_COURSE_PAGES) return { ok: false, reason: `a course keeps at most ${MAX_COURSE_PAGES} of its own pages in order; move it higher up, or remove some pages` };
      summary = `Moved the course page “${oneLine(r.order[at]!.title, 120)}” ${at < from ? "up" : "down"}${pagesPastList(r.order)}`;
      break;
    }
    case "removeCoursePage": {
      const titles = new Map((ctx.pages ?? []).map((f) => [f.path, coursePageTitleOf(f.content)]));
      const order = coursePagesInOrder(m.pages, paths, (p) => titles.get(p));
      const entry = order.find((e) => e.path === op.path);
      if (!entry) return { ok: false, reason: "that page is no longer in the course" };
      // Renamed since the person asked (its header's title, read at the head): not the page they meant to remove.
      if (op.was !== undefined && titles.has(op.path) && entry.title !== op.was) return { ok: false, reason: `that page changed meanwhile (it is now called “${oneLine(entry.title, 120)}”), so nothing was removed; look again` };
      writes.push({ path: op.path, content: null });
      next = withCoursePages(m, order.filter((e) => e.path !== op.path));
      summary = pagesPastList(order.filter((e) => e.path !== op.path));
      // Its status goes with it (a status follows its file); History keeps the page.
      const status = followFiles(m.status, { deletes: [op.path] });
      if (status) {
        next = { ...next, status };
        if (Object.keys(status).length === 0) delete (next as { status?: unknown }).status;
      }
      summary = `Removed the course page “${oneLine(entry.title, 120)}”${summary}`;
      break;
    }
    case "setDetailSource": {
      const d = derivedDetails(type.definition).find((x) => x.detail.id === op.id)!;
      const now = m.detailSources?.[op.id] === "from" ? "from" : "typed";
      if (now === op.source) return { ok: false, reason: op.source === "from" ? `the ${d.detail.label.toLowerCase()} already comes from the ${d.docLabel.toLowerCase()}` : `the ${d.detail.label.toLowerCase()} is already typed in Settings` };
      // The typed value is kept as it is either way (the teacher may copy from it; switching back shows it again).
      next = { ...m, detailSources: { ...(m.detailSources ?? {}), [op.id]: op.source } };
      summary = op.source === "from"
        ? `The ${d.detail.label.toLowerCase()} now comes from the ${d.docLabel.toLowerCase()}’s “${oneLine(d.heading, 80)}” (from the next Publish)`
        : `The ${d.detail.label.toLowerCase()} is typed in Settings again`;
      break;
    }
    case "refreshGeneratedBlock": {
      const doc = ctx.generatedDoc;
      if (!gen || !doc || doc.path !== gen.doc.path) return { ok: false, reason: "the course changed meanwhile; try again" };
      if (doc.content === null) return { ok: false, reason: `the course doesn't have its ${gen.doc.label.toLowerCase()} yet; start it first` };
      const r = adoptGeneratedBlock(doc.content, gen.spec, m.units);
      if (!r.ok) return { ok: false, reason: r.why };
      if (!r.changed) return { ok: false, reason: `the ${gen.doc.label.toLowerCase()}'s chapter list is already up to date` };
      writes.push({ path: doc.path, content: r.text });
      next = m;
      summary = r.how === "add" ? `Added the chapter list to the ${gen.doc.label.toLowerCase()}` : `Brought the ${gen.doc.label.toLowerCase()}'s chapter list up to date`;
      break;
    }
    case "restoreChapter": {
      const snap = ctx.snapshot;
      if (!snap || snap.chapter.slug !== op.slug) return { ok: false, reason: "that chapter can't be found where it was removed" };
      // Its slug may have been reused by a newer chapter meanwhile: then it comes back under a free one (§13.4).
      let slug = op.slug;
      let title = snap.chapter.title;
      if (has(slug)) {
        for (let n = 1; has(slug); n++) slug = n === 1 ? `${op.slug}-restored` : `${op.slug}-restored-${n}`;
        title = `${title} (restored)`;
      }
      // Its old place, by name first (as moves): after the chapter that was before it; else its old index; else the end.
      let at = m.units.length;
      let where: string;
      const pl = snap.place;
      const k = pl?.after ? m.units.findIndex((c) => c.slug === pl.after) : -1;
      if (pl && pl.after === null) at = 0;
      else if (k >= 0) at = k + 1;
      else if (pl && Number.isInteger(pl.index) && pl.index >= 0) at = Math.min(pl.index, m.units.length);
      if (pl) where = `as chapter ${at + 1}`;
      else where = "at the end: its old place is gone";
      next = { ...m, units: [...m.units.slice(0, at), { slug, title }, ...m.units.slice(at)] };
      const restored: Array<{ path: string; status: "completed" | "withdrawn" | undefined }> = [];
      for (const f of snap.files) {
        const hit = profile.unitParts.find((p) => p.path(op.slug) === f.path);
        if (!hit) continue;
        const path = hit.path(slug);
        if (!paths.has(path)) { writes.push({ path, content: f.content }); restored.push({ path, status: snap.status?.[f.path] }); }
      }
      // Each page comes back with the status it had (completed, off the website), as a restored file does.
      const status = followFiles(m.status, { restored });
      if (status) next = { ...next, status };
      summary = `Brought back chapter “${oneLine(title, 120)}” ${where}${restored.length ? ` (with its ${restored.length === 1 ? "page" : `${restored.length} pages`})` : ""}`;
      // A part it never had but the profile now requires is started, as for a new chapter.
      for (const p of profile.unitParts) {
        const path = p.path(slug);
        if (profile.requiredParts.includes(p.id) && !paths.has(path) && !writes.some((w) => w.path === path)) writes.push({ path, content: chapterPartText(p.id, title, newUid(), profile, themes) });
      }
      break;
    }
  }
  // A chapter operation rewrites the course type's generated block in the same saved change (course-map-v3 §4.2): only
  // the region between its markers, and only when the document has exactly one well-formed pair under its heading;
  // otherwise the document is left as it is and the operation still goes through (Needs you says it needs repairing).
  // A document without markers yet is never changed here: the teacher confirms that once (refreshGeneratedBlock).
  if (gen && CHAPTER_OPS.has(op.op) && ctx.generatedDoc?.path === gen.doc.path && ctx.generatedDoc.content != null && !writes.some((w) => w.path === gen.doc.path)) {
    const units = next.units.map((u) => ({ slug: u.slug, title: u.title }));
    const r = regenerate(ctx.generatedDoc.content, gen.spec, units, m.units);
    const at = { doc: gen.doc.id, path: gen.doc.path, label: gen.doc.label };
    if (r.state === "written") {
      if (r.changed) writes.push({ path: gen.doc.path, content: r.text });
      generated = { ...at, outcome: "written", ...(r.replaced && r.changed ? { replaced: true as const } : {}) };
    } else if (r.state === "malformed") generated = { ...at, outcome: "repair", why: r.why };
    else if (r.state === "two-headings") generated = { ...at, outcome: "repair", why: `the heading “${gen.spec.heading}” is there twice` };
  }
  // Validity (the profile's): the schema, the licence list, and every listed chapter has its required parts.
  const parsed = WorkingManifestV3Schema.safeParse(next);
  if (!parsed.success) return { ok: false, reason: "the result isn't a valid course" };
  if (!profile.licences.allowed.includes(parsed.data.license)) return { ok: false, reason: "the course's licence isn't allowed" };
  const after = new Set(paths);
  for (const w of writes) (("content" in w && w.content === null) ? after.delete(w.path) : after.add(w.path));
  // Only problems this operation would introduce: a course that already breaks a rule can still be changed (and mended).
  // Problems are compared under the new titles, so renaming a chapter that already lacks a part isn't a new problem.
  const hadSlug = new Set(m.units.map((c) => c.slug));
  const before = new Set(profile.unitProblems(parsed.data.units.filter((c) => hadSlug.has(c.slug)), paths));
  const introduced = profile.unitProblems(parsed.data.units, after).filter((p) => !before.has(p));
  if (introduced.length) return { ok: false, reason: introduced[0]! };
  // The settings are written unless the operation changes only a page (the generated block's refresh).
  if (op.op !== "refreshGeneratedBlock") writes.unshift({ path: "alembic.json", content: `${JSON.stringify(parsed.data, null, 2)}\n` });
  return { ok: true, manifest: parsed.data, writes, summary, ...(generated ? { generated } : {}) };
}
