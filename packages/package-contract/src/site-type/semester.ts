/**
 * This semester as a catalogue (course-map-v3 §5, step 4; owner 2026-12-06): the course-website add-on's terms, each a
 * list of items in display order (the website's order). Mechanism only (FD-09/FD-10): Alembic gives each item a place,
 * an order, a title and on/off; what an item says is the teacher's. The common kinds are the add-on's own (as its
 * starters were), never a course type's. Pure.
 *
 * - **Data** (alembic.json `terms[]`, additive): `{ slug, title, items?: [{ id, kind, on }] }`. `slug` is the
 *   term's stable folder name (the spec's `id`; unchanged on rename), `title` its name. An item's page is always
 *   `current/<term>/<id>.md` (no separate path, so nothing can point elsewhere); its uploaded files go under
 *   `current/<term>/files/<id>/`. Each common kind at most once per term (its id is its kind); own pages any number.
 * - **An item's title: one home, its page's header** (owner 2026-12-07, as the course's own pages'). Everything that
 *   lists items (the panel, the catalogue, Go to, the Publish dialog, the public manifest, the website) reads it from
 *   the page (`titleOf`: `coursePageTitleOf`, read once per version by the caller; Publish from the text it publishes).
 *   A stored `title` (written before 2026-12-07, or for an item whose page doesn't exist yet) is only a fallback, then
 *   the common kind's name, then the id's.
 * - **A term in Private** (owner 2026-12-07): `moveTermToPrivate` moves its pages to the private pages' place (a folder
 *   per term, `<place>/semesters/<slug>/`) and its other files to `private/files/semesters/<slug>/`, each file keeping
 *   its kind, and records the move in alembic.json `privateTerms` (never public); `moveTermOutOfPrivate` brings it
 *   back as an earlier term from that record.
 * - **Migration on read:** a term written before step 4 has no `items`. Its items are read from its folder
 *   (`termItemsOf`): each page `<id>.md` directly in it and each folder holding pages is an item (a common kind when its
 *   name is one: the add-on's starters wrote exactly those names), alphabetical as they were listed; an item starts
 *   **on** when one of its pages is already published, or (the current term only) completed: no change on the website,
 *   since only the current term was published before; else off. A file in a
 *   term folder that isn't any item's stays in the course. The first term operation writes every term's items.
 * - **Publishing** (`termPathPublishes`): while the course website is on, an item's page and files are public when the
 *   item is on, for the current term and earlier terms (the public archive, owner 2026-12-06; a term after the current
 *   one is upcoming, never public: closed-loop round 1, P-M1); an item off, a term moved to Private (its folder is under
 *   `private/` then, V1) or the website off: never. Items are switched on or off; their pages keep a status as every
 *   page does (round 1, O-H1): switching an item on marks its pages completed, so on means published at the next
 *   Publish, and a draft inside an on item (an older term's draft, a page set back to draft) keeps its last published
 *   version or stays out until it is marked completed (`termPublishStatus`).
 */
import { TERM_ROOT, TERM_STARTERS, termOfPath } from "./addon-course-website";
import { isPage, statusOf, type StatusMap } from "./status";
import { titleLine } from "./title-text";
import { TERM_FORM_STARTERS } from "./term-forms";

export const TERM_ITEM_KINDS = ["announcements", "syllabus", "schedule", "assignments", "office-hours", "links", "past-exams", "page"] as const;
export type TermItemKind = (typeof TERM_ITEM_KINDS)[number];
export type CommonTermKind = Exclude<TermItemKind, "page">;

/** An item as listed: its title read from its page's header (else the fallbacks above). */
export interface TermItem { id: string; kind: TermItemKind; title: string; on: boolean }
/** An item as stored in alembic.json: no title (it lives in the page), except an older or page-less item's fallback. */
export interface StoredTermItem { id: string; kind: TermItemKind; title?: string | undefined; on: boolean }
export interface TermEntry { slug: string; title: string; items?: StoredTermItem[] | undefined }
/** A page's title from its text, by path (null/undefined/"": not known; the fallbacks apply). */
export type TermTitleOf = (path: string) => string | null | undefined;

/**
 * A term moved to Private (alembic.json `privateTerms`, never public): where its pages and files went (`pages`, `files`:
 * folders with their trailing slash; the same folder when the course type has no private pages' place), its name, its
 * items in order (ids and kinds; titles live in the pages), and its place in the term list (`at`). `place`: the record's
 * id, the folder name used (`<slug>` or `<slug>-2` …).
 */
export interface PrivateTermRecord { place: string; slug: string; title: string; items: StoredTermItem[]; pages: string; files: string; at: number }
/** The folder (under a private place) that holds terms moved to Private. */
export const PRIVATE_TERMS_SUBFOLDER = "semesters";
/** The most terms kept in Private (the manifest's bound). */
export const MAX_PRIVATE_TERMS = 60;

/** An item's id: a lowercase slug (its page's file name), at most 60 characters. */
export const TERM_ITEM_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The most items one term lists. */
export const MAX_TERM_ITEMS = 60;
/** The most characters an item's title has. */
export const TERM_ITEM_TITLE_MAX = 120;
/** The folder of a term's uploaded files (never an item's id). */
export const TERM_FILES = "files";
/** The most bytes one uploaded term file may have (the website build copies it as it is; its limit is 15 MB a file). */
export const TERM_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Where a term moved to Private puts its files that aren't pages (V1: a place, never a flag): Private → Files, a folder per term. */
export const PRIVATE_TERMS_FOLDER = "private/files/semesters";
/** The website's generated archive of earlier terms (the worker writes it; never a course file's place). */
export const TERM_ARCHIVE_PAGE = `${TERM_ROOT}/earlier-semesters.md`;
export const TERM_ARCHIVE_TITLE = "Earlier semesters";

export interface CommonTermItem {
  kind: CommonTermKind;
  /** Its title when switched on (the teacher may rename it). */
  label: string;
  /** What it is, in a line. */
  what: string;
  /** Its form, as the catalogue names it (the structured kinds' shapes and their editors: term-forms.ts). */
  form: string;
  /** Its page's starting body (after the header and title): a plain, documented Markdown form. */
  body: string;
  /** Takes uploaded files (Past exams). */
  files?: true;
}

const starter = (id: string) => TERM_STARTERS.find((s) => s.id === id)?.body ?? "";

/** The common items, in the catalogue's order (the course-website add-on's; Alembic mechanism, no content rule). */
export const COMMON_TERM_ITEMS: readonly CommonTermItem[] = [
  { kind: "announcements", label: "Announcements", what: "A dated list, newest first.", form: "dated list", body: starter("announcements") },
  { kind: "syllabus", label: "Syllabus", what: "The term’s syllabus: description, goals, materials, grading, policies.", form: "page with sections", body: starter("syllabus") },
  { kind: "schedule", label: "Schedule", what: "Week by week: topics, readings, what is due.", form: "table", body: starter("schedule") },
  { kind: "assignments", label: "Assignments", what: "Items with due dates, each with a link or a file.", form: "list with due dates", body: starter("assignments") },
  { kind: "office-hours", label: "Office hours", what: "When and where you meet students this term.", form: "a few fields", body: starter("office-hours") },
  { kind: "links", label: "Links & resources", what: "Useful links for the term.", form: "list of links", body: TERM_FORM_STARTERS.links },
  { kind: "past-exams", label: "Past exams", what: "Exams you release for students to review: files or a page. (Exams you are preparing, and answer keys, stay in Private → Exams.)", form: "collection of files", body: "Past exams released for review. Add the files below this page in This semester; link them here if you like.\n", files: true },
];

export const commonTermItem = (kind: string): CommonTermItem | undefined => COMMON_TERM_ITEMS.find((c) => c.kind === kind);
export const isCommonTermKind = (k: string): k is CommonTermKind => COMMON_TERM_ITEMS.some((c) => c.kind === k);
export const isTermItemId = (id: unknown): id is string => typeof id === "string" && id.length <= 60 && TERM_ITEM_ID.test(id) && id !== TERM_FILES;
const isSlug = (s: unknown): s is string => typeof s === "string" && s.length <= 60 && TERM_ITEM_ID.test(s);

/** An item's title as typed: one line, no control or format characters, at most 120 characters ("" if none). */
export function termItemTitle(raw: unknown): string {
  return titleLine(raw, TERM_ITEM_TITLE_MAX);
}

/** An item's page. */
export function termItemPath(term: string, id: string): string {
  if (!isSlug(term) || !isTermItemId(id)) throw new Error("not a term item");
  return `${TERM_ROOT}/${term}/${id}.md`;
}

/** The folder an item's uploaded files go in (with its trailing slash). */
export function termItemFilesFolder(term: string, id: string): string {
  if (!isSlug(term) || !isTermItemId(id)) throw new Error("not a term item");
  return `${TERM_ROOT}/${term}/${TERM_FILES}/${id}/`;
}

/** A new own page's id from its title: its slug, made free among `taken` (and never a common kind's id) with "-2", "-3" … */
export function freeTermItemId(title: string, taken: ReadonlySet<string>): string {
  const stem = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "page";
  const base = stem === TERM_FILES || isCommonTermKind(stem) ? `${stem}-page` : stem;
  let id = base;
  for (let n = 2; (taken.has(id) || isCommonTermKind(id)) && n < 1000; n++) id = `${base}-${n}`;
  return id;
}

/**
 * Where a path sits in a term folder: an item's page (`<id>.md`), an item's uploaded file (`files/<id>/…`), a file in
 * a folder named like an item (`<id>/…`: older courses kept Past exams' pages in `past-exams/`), or loose (anything
 * else in the term folder). null: not in a term folder. `id` is a candidate: whether such an item exists is the term's.
 */
export function termPlace(path: string): { term: string; id: string | null; how: "page" | "files" | "folder" | "loose" } | null {
  const term = termOfPath(path);
  if (!term || path.includes("\\") || path.split("/").some((s) => s === ".." || s === "." || s === "")) return null;
  const rest = path.slice(TERM_ROOT.length + term.length + 2).split("/");
  if (rest.length === 1) {
    const m = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.exec(rest[0]!);
    return m && isTermItemId(m[1]) ? { term, id: m[1]!, how: "page" } : { term, id: null, how: "loose" };
  }
  if (rest[0] === TERM_FILES) return rest.length >= 3 && isTermItemId(rest[1]) ? { term, id: rest[1]!, how: "files" } : { term, id: null, how: "loose" };
  return isTermItemId(rest[0]) ? { term, id: rest[0]!, how: "folder" } : { term, id: null, how: "loose" };
}

/**
 * Is this an uploaded term file's place (`current/<term>/files/<id>/<name>`, one level, a kind the website may hand
 * out)? The committer takes an uploaded blob there (the upload ledger's "file"), as it does under Private → Files.
 */
export function isTermFilePath(path: string): boolean {
  const p = termPlace(path);
  if (!p || p.how !== "files") return false;
  const rest = path.split("/");
  return rest.length === 5 && termFileKind(rest[4]!) !== null;
}

/**
 * The kinds of file an item may hold for students (owner 2026-12-06: past exams, assignments …): documents, sheets,
 * slides, archives, pictures, sound and video. Never anything a browser runs or the website's check doesn't read (html,
 * js, svg: pictures that are drawings go in Pictures & media). `text`: read as text.
 */
const TERM_FILE_BINARY = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "zip", "png", "jpg", "jpeg", "gif", "webp", "mp3", "m4a", "mp4", "webm"]);
const TERM_FILE_TEXT = new Set(["txt", "csv"]);
export function termFileKind(name: string): "file" | "text" | null {
  const m = /\.([A-Za-z0-9]{1,12})$/.exec(name);
  const e = m ? m[1]!.toLowerCase() : "";
  return TERM_FILE_BINARY.has(e) ? "file" : TERM_FILE_TEXT.has(e) ? "text" : null;
}

/** A safe name for an uploaded term file: its last part only, no folders or traversal, ≤ 100 characters, its ending kept. */
export function termFileName(raw: string): string | null {
  let name = String(raw ?? "").normalize("NFC").split(/[\\/]/).pop() ?? "";
  name = name.replace(/[\p{Cc}\p{Cf}%<>:"|?*#\u2028\u2029]/gu, "").replace(/\s+/g, " ").trim().replace(/^[.\s]+/, "");
  const m = /^(.*?)(\.[A-Za-z0-9]{1,12})$/.exec(name);
  if (!m || !m[1]!.trim() || !termFileKind(name)) return null;
  const stem = m[1]!.slice(0, 100 - m[2]!.length).trim();
  return stem ? `${stem}${m[2]!.toLowerCase()}` : null;
}

/** The working manifest's parts this reads. */
export interface SemesterManifest { terms?: ReadonlyArray<TermEntry> | undefined; currentTerm?: string | undefined; status?: StatusMap | undefined; options?: { termPagesStatus?: unknown } | undefined }

/**
 * Items switched on before term pages kept a status (step 4, before closed-loop round 1) wrote none for their pages, so
 * they read as drafts though on meant published (closed-loop round 2, L5). One-time rule: until a term operation has
 * written them (alembic.json `options.termPagesStatus`), an on item's own page with no status that is in the public copy
 * counts as completed (stored items only: an older term's items aren't stored, their on comes from their statuses); the first term operation writes it so and sets the option. After that, statuses are read as
 * they are (a page set back to draft stays a draft).
 */
export const termPagesStatusWritten = (m: SemesterManifest): boolean => m.options?.termPagesStatus === true;

/** The pages the one-time rule marks completed (none once written; none without the public copy's paths). */
export function legacyOnPages(m: SemesterManifest, paths: Iterable<string>, published?: ReadonlySet<string>): string[] {
  if (termPagesStatusWritten(m) || !published?.size) return [];
  const all = [...paths];
  const has = new Set(all);
  const out: string[] = [];
  // Only items stored on (switched under step 4): an older term's items aren't stored and read their on from their
  // pages' statuses, so a page there that is public with no status was set back to draft and stays one.
  for (const t of m.terms ?? []) {
    if (!Array.isArray(t.items) || !isSlug(t.slug)) continue;
    for (const i of t.items) {
      if (i.on !== true || !isTermItemId(i.id)) continue;
      const page = termItemPath(t.slug, i.id);
      if (has.has(page) && published.has(page) && m.status?.[page] === undefined) out.push(page);
    }
  }
  return out;
}

/** The statuses as the one-time rule reads them (`legacyOnPages` completed); the stored ones once written. */
export function termStatusRead(m: SemesterManifest, paths: Iterable<string>, published?: ReadonlySet<string>): StatusMap | undefined {
  const legacy = legacyOnPages(m, paths, published);
  if (!legacy.length) return m.status;
  return { ...(m.status ?? {}), ...Object.fromEntries(legacy.map((p) => [p, "completed" as const])) };
}

const nameOf = (id: string) => { const s = id.replace(/-+/g, " ").trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Page"; };

/** The items a term's folder holds, by id (a page `<id>.md`, a folder `<id>/` with pages): older courses' terms. */
function itemIdsInFolder(term: string, paths: Iterable<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of paths) {
    const at = termPlace(p);
    if (!at || at.term !== term || !at.id) continue;
    // A folder becomes an item only when it holds pages; a page `<id>.md` always.
    if (at.how === "folder" && !isPage(p)) continue;
    if (at.how === "files") continue; // uploaded files belong to an item, never make one
    out.set(at.id, [...(out.get(at.id) ?? []), p]);
  }
  return out;
}

/**
 * A term's items as they are listed: its stored items (a term of step 4), then any page or folder of pages in its
 * folder the list doesn't name (put there on GitHub, or moved in), off, by name. A term from before (no `items`): its
 * folder read as items (module comment), on when one of its pages is completed or already published.
 */
export function termItemsOf(term: TermEntry, paths: Iterable<string>, status?: StatusMap, published?: ReadonlySet<string>, current = true, titleOf?: TermTitleOf): TermItem[] {
  const all = [...paths];
  const found = itemIdsInFolder(term.slug, all);
  const stored = Array.isArray(term.items) ? term.items.filter((i) => isTermItemId(i.id)) : null;
  const out: TermItem[] = [];
  const seen = new Set<string>();
  for (const i of stored ?? []) {
    if (seen.has(i.id)) continue;
    seen.add(i.id);
    const kind: TermItemKind = (TERM_ITEM_KINDS as readonly string[]).includes(i.kind) ? i.kind : "page";
    out.push({ id: i.id, kind, title: termItemDisplayTitle(term.slug, { id: i.id, kind, title: i.title }, titleOf), on: i.on === true });
  }
  for (const id of [...found.keys()].sort()) {
    if (seen.has(id) || out.length >= MAX_TERM_ITEMS) continue;
    seen.add(id);
    const kind: TermItemKind = isCommonTermKind(id) ? id : "page";
    const pages = found.get(id)!.filter((p) => isPage(p));
    // No change on the website (§7): the current term's completed pages were going out, an earlier term's were not
    // (only the current term was published before step 4), so an earlier term's item starts on only when public now.
    const on = stored === null && pages.some((p) => {
      const s = statusOf(status, p);
      return (current && s === "completed") || (s !== "withdrawn" && (published?.has(p) ?? false));
    });
    out.push({ id, kind, title: termItemDisplayTitle(term.slug, { id, kind }, titleOf), on });
  }
  return out;
}

/**
 * An item's title (one home, its page's header, owner 2026-12-07): read from its page (`titleOf`), else a stored title
 * (an older item's, or one whose page doesn't exist yet), else its common kind's name, else its id's.
 */
export function termItemDisplayTitle(term: string, item: { id: string; kind: string; title?: unknown }, titleOf?: TermTitleOf): string {
  let fromPage = "";
  if (titleOf && isSlug(term) && isTermItemId(item.id)) fromPage = termItemTitle(titleOf(termItemPath(term, item.id)) ?? "");
  return fromPage || termItemTitle(item.title) || commonTermItem(item.kind)?.label || nameOf(item.id);
}

/** An item as alembic.json stores it: id, kind, on, and a stored title only when one is given (a fallback). */
export function storedTermItem(i: { id: string; kind: TermItemKind; on: boolean }, title?: string): StoredTermItem {
  const t = termItemTitle(title);
  return { id: i.id, kind: i.kind, on: i.on, ...(t ? { title: t } : {}) };
}

/**
 * Where a term stands (closed-loop round 1, P-M1): the **current** term; an **earlier** one (before it in the list:
 * terms are added at the end when started, so the list is their order) — the public archive; or an **upcoming** one
 * (after it: prepared ahead, never public until it is current). null: not a listed term. Without a current term in the
 * list, every term is upcoming (nothing of This semester is public).
 */
export type TermStanding = "current" | "earlier" | "upcoming";
export function termStanding(m: { terms?: unknown; currentTerm?: unknown }, slug: string): TermStanding | null {
  const list = Array.isArray(m.terms) ? (m.terms as Array<{ slug?: unknown } | null>) : [];
  const k = list.findIndex((t) => t?.slug === slug);
  if (k < 0) return null;
  const c = typeof m.currentTerm === "string" ? list.findIndex((t) => t?.slug === m.currentTerm) : -1;
  if (c < 0) return "upcoming";
  return k === c ? "current" : k < c ? "earlier" : "upcoming";
}

/** Every term with its items listed (stored ones first; older terms read from their folders), and where it stands. */
export function termsWithItems(m: SemesterManifest, paths: Iterable<string>, published?: ReadonlySet<string>, titleOf?: TermTitleOf): Array<{ slug: string; title: string; items: TermItem[]; standing: TermStanding }> {
  const all = [...paths];
  return (m.terms ?? []).filter((t) => isSlug(t.slug)).map((t) => ({ slug: t.slug, title: t.title, items: termItemsOf(t, all, m.status, published, t.slug === m.currentTerm, titleOf), standing: termStanding(m, t.slug) ?? "upcoming" }));
}

/**
 * The manifest with every listed item's title as its page says (`titleOf`: the text going out, at Publish), for the
 * public manifest (`publicTerms` reads `title`). In memory only; items keep their stored fallbacks when the page says none.
 */
export function withTermTitles<M extends SemesterManifest>(m: M, titleOf: TermTitleOf): M {
  if (!(m.terms ?? []).length) return m;
  return { ...m, terms: (m.terms ?? []).map((t) => (Array.isArray(t.items) && isSlug(t.slug)
    ? { ...t, items: t.items.map((i) => ({ ...i, title: termItemDisplayTitle(t.slug, i, titleOf) })) }
    : t)) } as M;
}

/**
 * The pages and folders of pages in a term's folder that its list can't hold (past MAX_TERM_ITEMS; closed-loop round 1,
 * O-L2): they stay in the course, unlisted and never published, and the operation that writes the items says so.
 */
export function termOverflow(term: TermEntry, paths: Iterable<string>): string[] {
  const all = [...paths];
  const listed = new Set(termItemsOf(term, all).map((i) => i.id));
  return [...itemIdsInFolder(term.slug, all).keys()].filter((id) => !listed.has(id)).sort();
}

/** Has every term its items written (nothing to read from a folder)? */
export const termsWritten = (m: SemesterManifest): boolean => (m.terms ?? []).every((t) => Array.isArray(t.items));

/**
 * Is a term path public at Publish? `on`: the course website is on. Every term-shaped folder (`current/<slug>/`) is the
 * add-on's, declared or not (a term prepared on GitHub stays out); loose files directly under `current/` are ordinary
 * (an older course's own files), and so is every `current/` folder of a course that never had terms. In a declared
 * term: an item's page and files while the item is on; uploaded files under `files/<id>/` of an id that is no item:
 * never (closed-loop round 2, M2); a loose page never (it has no place); any other loose file (an older term's
 * picture, in the term folder or a folder without pages) only when it is a picture an on item's page that goes out
 * shows (`figures`, from `termFigureCandidates`, read by the caller from the pages' texts; without it: never). `paths`:
 * the course's files, to read an older term's items from its folder (without them, the term's stored items, else the
 * page's own status).
 */
export function termPathPublishes(path: string, m: SemesterManifest, on: boolean, paths?: Iterable<string>, published?: ReadonlySet<string>, figures?: ReadonlySet<string>): boolean {
  const term = termOfPath(path);
  if (!term) {
    // V3's closed list (round 1, P-L5): outside current/, not the add-on's to decide; directly under current/, an older
    // course's own files (as before); deeper under current/ but not in a term-shaped folder (`current/Fall_2026/…`,
    // `current/a b/…`): no place, never published.
    // A course that never used the add-on keeps its current/ folders (closed-loop round 3, 3d2379d8).
    if (!path.startsWith(`${TERM_ROOT}/`)) return true;
    if (!on && !(m.terms ?? []).length) return true;
    return !path.slice(TERM_ROOT.length + 1).includes("/");
  }
  if (!on && !(m.terms ?? []).length) return true;
  if (!on) return false;
  const t = (m.terms ?? []).find((x) => x.slug === term);
  if (!t) return false;
  // Only the current term and earlier ones (the archive); a term after the current one is upcoming: never public (P-M1).
  if (termStanding(m, term) === "upcoming") return false;
  const place = termPlace(path);
  if (!place) return false;
  const all = [...(paths ?? [path])];
  const items = termItemsOf(t, all, m.status, published, t.slug === m.currentTerm);
  if (place.id) {
    const item = items.find((i) => i.id === place.id);
    if (item) return item.on;
    // Uploaded files of an id that is no item (round 2, M2): they belong to nothing that is on.
    if (place.how === "files") return false;
    // A page or folder of pages the term can't list (past its MAX_TERM_ITEMS, round 1 O-L2): never published.
    if (itemIdsInFolder(term, all).has(place.id)) return false;
  }
  if (isPage(path)) return false;
  return isTermPicture(path) && (figures?.has(path) ?? false);
}

/** A picture's ending (an older term's figures, kept loose in its folder). */
export const isTermPicture = (path: string): boolean => /\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(path);

/**
 * What decides which loose pictures of a term publish (closed-loop round 2, M2): the loose pictures of every term that
 * publishes (current and earlier, with an item on), and the pages whose links decide (the pages of its on items that
 * go out: `completed` as they are now; `kept`: a draft already public, whose last published version shows only
 * pictures already public). The caller reads those pages' texts and keeps the pictures they show (package-ops
 * `termFigures`). Empty when no term has a loose picture (nothing to read).
 */
export function termFigureCandidates(m: SemesterManifest, paths: Iterable<string>, published?: ReadonlySet<string>): { pictures: string[]; pages: Array<{ path: string; kept: boolean }> } {
  const all = [...paths];
  const pictures: string[] = [];
  const pages: Array<{ path: string; kept: boolean }> = [];
  const status = termPublishStatus(m, all, published);
  for (const t of termsWithItems(m, all, published)) {
    if (t.standing === "upcoming" || !t.items.some((i) => i.on)) continue;
    const ids = new Set(t.items.map((i) => i.id));
    const loose = all.filter((p) => {
      const at = termPlace(p);
      return at?.term === t.slug && !isPage(p) && isTermPicture(p) && at.how !== "files" && (!at.id || !ids.has(at.id));
    });
    if (!loose.length) continue;
    pictures.push(...loose);
    for (const i of t.items) {
      if (!i.on) continue;
      for (const p of itemPublicPaths(t.slug, i.id, all)) {
        if (!isPage(p)) continue;
        const st = termPageState(status, p, published);
        if (st === "completed") pages.push({ path: p, kept: false });
        else if (st === "kept") pages.push({ path: p, kept: true });
      }
    }
  }
  return { pictures, pages };
}

/**
 * The status every publish decision reads for a term path (closed-loop round 1, O-H1): an on item's pages keep their
 * recorded status, as every page does. Switching an item on (or adding an own page) marks its pages completed in the
 * same change (course-ops), so on means published at the next Publish; a page that is a draft inside an on item — an
 * older term's draft never published, a page that went back to draft, a page put in the item's folder later — is
 * never published as it is now: one already public keeps its last published version (V4's draft rule, fate "kept")
 * until it is marked completed, one never published stays out. An off item's paths take no status (they don't go out).
 */
export function termPublishStatus(m: SemesterManifest, paths: Iterable<string>, published?: ReadonlySet<string>): StatusMap {
  const all = [...paths];
  const status: Record<string, "completed" | "withdrawn"> = {};
  for (const [p, s] of Object.entries(m.status ?? {})) if (!termOfPath(p)) status[p] = s;
  const terms = new Map(termsWithItems(m, all, published).map((t) => [t.slug, t]));
  // Pages of items switched on before term pages kept a status (round 2, L5): completed until written.
  const read = termStatusRead(m, all, published);
  for (const p of all) {
    const place = termPlace(p);
    if (!place || !place.id) continue;
    const item = terms.get(place.term)?.items.find((i) => i.id === place.id);
    const s = read?.[p];
    if (item?.on && s) status[p] = s;
  }
  return status;
}

/**
 * A term page's state as This semester and the Publish dialog show it (O-H1): `completed` (goes out with its item),
 * `kept` (a draft already public: the website keeps its last published version), `unpublished` (a draft never
 * published: it stays out until marked completed), `withdrawn`.
 */
export type TermPageState = "completed" | "kept" | "unpublished" | "withdrawn";
export function termPageState(status: StatusMap | undefined, path: string, published?: ReadonlySet<string>): TermPageState {
  const s = statusOf(status, path);
  if (s === "withdrawn") return "withdrawn";
  if (!isPage(path) || s === "completed") return "completed";
  return published?.has(path) ? "kept" : "unpublished";
}

/**
 * The manifest Publish decides with (in memory, never written): every term's items written out (an older term's read
 * from its folder) and term statuses as the items say. The same for the Publish page, the job and the website's facts.
 */
export function forPublish<M extends SemesterManifest>(m: M, paths: Iterable<string>, published?: ReadonlySet<string>, titleOf?: TermTitleOf): M {
  if (!(m.terms ?? []).length) return m;
  const all = [...paths];
  const terms = termsWithItems(m, all, published, titleOf).map((t) => ({ slug: t.slug, title: t.title, items: t.items }));
  const status = termPublishStatus(m, all, published);
  // The one-time rule is applied in `status` (round 2, L5): marked so, it is never applied again to this in-memory copy.
  const out = { ...m, terms, options: { ...(m.options ?? {}), termPagesStatus: true } } as M;
  if (Object.keys(status).length) (out as SemesterManifest).status = status; else delete (out as SemesterManifest).status;
  return out;
}

/**
 * The terms the public manifest names (V2, V3d): only those with an item in the public copy (and the current term),
 * each with only its items that are on and in the public copy, in order. A term moved to Private is no longer in the
 * list, so its name is never published.
 */
export function publicTerms(m: SemesterManifest, publicPaths: ReadonlySet<string>): Array<{ slug: string; title: string; items: TermItem[] }> {
  const out: Array<{ slug: string; title: string; items: TermItem[] }> = [];
  for (const t of m.terms ?? []) {
    if (!isSlug(t.slug)) continue;
    // An upcoming term (after the current one) is never named, even if something of it were public (P-M1).
    if (termStanding(m, t.slug) === "upcoming") continue;
    const items = (t.items ?? []).filter((i) => i.on && isTermItemId(i.id) && itemPublicPaths(t.slug, i.id, publicPaths).length).map((i) => ({ id: i.id, kind: i.kind, title: termItemDisplayTitle(t.slug, i), on: true }));
    if (items.length || t.slug === m.currentTerm) out.push({ slug: t.slug, title: t.title, items });
  }
  return out;
}

/** An item's paths in a set (its page first, then its folder's pages, then its files), sorted within each group. */
export function itemPublicPaths(term: string, id: string, paths: Iterable<string>): string[] {
  const page: string[] = [];
  const folder: string[] = [];
  const files: string[] = [];
  for (const p of paths) {
    const at = termPlace(p);
    if (!at || at.term !== term || at.id !== id) continue;
    (at.how === "page" ? page : at.how === "folder" ? folder : files).push(p);
  }
  return [...page, ...folder.sort(), ...files.sort()];
}

/** Where an item opens on the website: its page if published, else its first published page or file. */
export function itemWebsitePath(term: string, id: string, paths: Iterable<string>): string | null {
  const ps = itemPublicPaths(term, id, paths);
  return ps.find((p) => isPage(p)) ?? ps[0] ?? null;
}

/** The public manifest's terms as the website reads them (anything malformed left out). */
export function websiteTerms(raw: unknown): Array<{ slug: string; title: string; items: Array<{ id: string; title: string }> }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ slug: string; title: string; items: Array<{ id: string; title: string }> }> = [];
  for (const t of raw as Array<{ slug?: unknown; title?: unknown; items?: unknown }>) {
    if (!t || !isSlug(t.slug)) continue;
    const items = Array.isArray(t.items) ? (t.items as Array<{ id?: unknown; title?: unknown; on?: unknown }>).filter((i) => i && isTermItemId(i.id) && i.on !== false).map((i) => ({ id: i.id as string, title: termItemTitle(i.title) || nameOf(i.id as string) })) : null;
    out.push({ slug: t.slug, title: typeof t.title === "string" ? t.title : t.slug, items: items ?? [] });
  }
  return out;
}

/**
 * This term's items on the website, in their order (`pages`: the public tree): each with where it opens. An older
 * public copy (terms without items): its term pages by name, as it was listed.
 */
export function websiteTermItems(m: { terms?: unknown; currentTerm?: unknown }, paths: readonly string[], term = typeof m.currentTerm === "string" ? m.currentTerm : null): Array<{ title: string; path: string }> {
  if (!term) return [];
  const t = websiteTerms(m.terms).find((x) => x.slug === term);
  const hasItems = Array.isArray(m.terms) && (m.terms as Array<{ slug?: unknown; items?: unknown }>).some((x) => x?.slug === term && Array.isArray(x.items));
  if (!hasItems) {
    return paths.filter((p) => p.startsWith(`${TERM_ROOT}/${term}/`) && /\.md$/i.test(p)).sort().map((p) => ({ title: nameOf((p.split("/").pop() ?? p).replace(/\.(slides|paged)?\.?md$/i, "")), path: p }));
  }
  const out: Array<{ title: string; path: string }> = [];
  for (const i of t?.items ?? []) {
    const path = itemWebsitePath(term, i.id, paths);
    if (path) out.push({ title: i.title, path });
  }
  return out;
}

/**
 * The earlier terms on the website (every term before the current one in the list with an item in the public copy),
 * newest listed first. A term after the current one is upcoming, never in the archive (P-M1), even in a public copy
 * written before that rule.
 */
export function websiteEarlierTerms(m: { terms?: unknown; currentTerm?: unknown }, paths: readonly string[]): Array<{ title: string; items: Array<{ title: string; path: string }> }> {
  const out: Array<{ title: string; items: Array<{ title: string; path: string }> }> = [];
  for (const t of websiteTerms(m.terms)) {
    if (termStanding(m, t.slug) !== "earlier") continue;
    const items = websiteTermItems(m, paths, t.slug);
    if (items.length) out.push({ title: t.title, items });
  }
  return out.reverse();
}

/**
 * Does the website link "Earlier semesters" (closed-loop round 1, P-L6)? Only when Alembic generates the archive: there
 * are earlier terms with published items and the public copy (`paths`, before the website adds its own pages) has no
 * course file at that place. A course file there is never linked under the archive's name.
 */
export function termArchiveLinked(m: { terms?: unknown; currentTerm?: unknown }, paths: readonly string[]): boolean {
  return !paths.includes(TERM_ARCHIVE_PAGE) && websiteEarlierTerms(m, paths).length > 0;
}

/* -------------------------------------------------------------------------- *
 * A term in Private (owner 2026-12-07)
 * -------------------------------------------------------------------------- */

/**
 * Where a term moving to Private goes: its pages to `<pagesFolder>/semesters/<place>/` (the course type's place for
 * private pages, so they stay pages people open and edit), its other files (uploaded files, pictures) to
 * `private/files/semesters/<place>/` (Private → Files, by blob): a move keeps each file's kind. `place` is the term's
 * slug, or the next free "-2", "-3" … when either folder holds anything or a record has it.
 */
export function privateTermPlaces(pagesFolder: string, slug: string, taken: Iterable<string>, records: ReadonlyArray<{ place: string }> = []): { place: string; pages: string; files: string } {
  const base = pagesFolder.replace(/\/+$/, "");
  const all = [...taken];
  const at = (place: string) => ({ place, pages: `${base}/${PRIVATE_TERMS_SUBFOLDER}/${place}/`, files: `${PRIVATE_TERMS_FOLDER}/${place}/` });
  let out = at(slug);
  for (let n = 2; n < 1000 && (records.some((r) => r.place === out.place) || all.some((p) => p.startsWith(out.pages) || p.startsWith(out.files))); n++) out = at(`${slug}-${n}`);
  return out;
}

/** Where one file of a term (`rest`: its path inside the term's folder) goes in Private: a page to the pages' folder, anything else to the files'. */
export function privateTermFileTo(places: { pages: string; files: string }, rest: string): string {
  return `${/\.md$/i.test(rest) ? places.pages : places.files}${rest}`;
}

const isPrivateFolder = (f: unknown): f is string => typeof f === "string" && f.length <= 200 && /^private\/(?:[a-z0-9][a-z0-9._-]*\/)+$/.test(f) && !f.split("/").some((s) => s === ".." || s === ".");

/** The terms in Private as recorded (anything malformed left out). */
export function privateTermsOf(raw: unknown): PrivateTermRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: PrivateTermRecord[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    if (!r || typeof r !== "object" || !isSlug(r.place) || !isSlug(r.slug) || typeof r.title !== "string" || !isPrivateFolder(r.pages) || !isPrivateFolder(r.files)) continue;
    if (out.some((x) => x.place === r.place)) continue;
    const items = Array.isArray(r.items) ? (r.items as Array<Record<string, unknown>>).filter((i) => i && isTermItemId(i.id) && (TERM_ITEM_KINDS as readonly string[]).includes(i.kind as string))
      .map((i) => storedTermItem({ id: i.id as string, kind: i.kind as TermItemKind, on: i.on === true }, typeof i.title === "string" ? i.title : undefined)) : [];
    out.push({ place: r.place, slug: r.slug, title: r.title, items, pages: r.pages, files: r.files, at: typeof r.at === "number" && Number.isInteger(r.at) && r.at >= 0 ? r.at : 0 });
  }
  return out;
}

/** The files of a term in Private (its two folders), each with where it goes back to (`current/<slug>/…`). */
export function privateTermFiles(rec: Pick<PrivateTermRecord, "slug" | "pages" | "files">, paths: Iterable<string>): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (const p of paths) {
    const folder = p.startsWith(rec.pages) ? rec.pages : p.startsWith(rec.files) ? rec.files : null;
    if (!folder) continue;
    out.push({ from: p, to: `${TERM_ROOT}/${rec.slug}/${p.slice(folder.length)}` });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}

/**
 * Is a record's place the one Alembic made for it (closed-loop round 1, P-L2)? A record is in alembic.json, which can be
 * edited on GitHub: one whose folders aren't exactly `privateTermPlaces(...)` for its `place` (say `pages:
 * "private/instructor/"`, every private page) is never moved back out of Private.
 */
export function privateTermRecordPlaced(rec: Pick<PrivateTermRecord, "place" | "pages" | "files">, pagesFolder: string): boolean {
  const at = privateTermPlaces(pagesFolder, rec.place, []);
  return rec.pages === at.pages && rec.files === at.files;
}

/**
 * The terms after files move (closed-loop round 1, P-M2), as statuses and the course pages' list follow their files: an
 * item whose page (`current/<term>/<id>.md`) moves into Private is switched off in the same commit (its files leave the
 * public copy at the next Publish), and a page moved out of Private onto an item's page is that item switched off (it
 * becomes public only when the owner or deputy switches it on). Only stored items (an older term's are read from its
 * folder). null when nothing changes.
 */
export function followTermItems(terms: ReadonlyArray<TermEntry> | undefined, moves: ReadonlyArray<{ from: string; to: string }>): TermEntry[] | null {
  if (!terms?.length || !moves.length) return null;
  const off = new Set<string>();
  const priv = (p: string) => p === "private" || p.startsWith("private/");
  for (const { from, to } of moves) {
    for (const [p, other] of [[from, to], [to, from]] as const) {
      const at = termPlace(p);
      if (at?.how === "page" && at.id && priv(other)) off.add(`${at.term}/${at.id}`);
    }
  }
  if (!off.size) return null;
  let changed = false;
  const next = terms.map((t) => {
    if (!Array.isArray(t.items)) return t;
    const items = t.items.map((i) => {
      if (!i.on || !off.has(`${t.slug}/${i.id}`)) return i;
      changed = true;
      return { ...i, on: false };
    });
    return { ...t, items };
  });
  return changed ? next : null;
}
