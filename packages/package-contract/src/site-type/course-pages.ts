/**
 * The course's own pages (owner 2026-12-06; course-map-v3 §2: Course → ✎ Add a course page). A public place Alembic
 * owns in every course, whatever its type, as the course-website add-on owns its term folders: `pages/<slug>.md`, one
 * plain page each (the teacher's own Markdown page, any title). Nothing about what such a page says is Alembic's: it
 * only gives the page a place, an order and a title (mechanism, FD-09/FD-10). Pure.
 *
 * - **Place:** `pages/` (in `ALEMBIC_PATHS`, so no course type can place anything there). Its pages are course-wide
 *   files: the owner or deputy adds, edits, orders and removes them (`edit.course-files`).
 * - **Order and titles:** alembic.json `pages: [{ path, title }]` in the order the panel and the website list them,
 *   changed only by course operations. A page in the folder the list doesn't name (put there on GitHub, or moved there
 *   out of Private) comes after the listed ones, by name; an entry whose file is gone is skipped and dropped by the next
 *   change of the list.
 * - **Public:** like every page outside Private: a draft stays unpublished, a completed one is published at the next
 *   Publish and listed on the website after the course type's own course pages (the public manifest names only the
 *   published ones: `toPublicManifest`).
 */
import { privatePageSlug, privatePageText } from "./private-pages";

/** The folder of the course's own pages. */
export const COURSE_PAGES_FOLDER = "pages";
/** The most own pages a course lists (the manifest's bound). */
export const MAX_COURSE_PAGES = 200;
/** The most characters a page title has. */
export const COURSE_PAGE_TITLE_MAX = 200;

/** A course page's path: `pages/<slug>.md`, the slug lowercase letters, digits and single hyphens, at most 60 + "-NNN". */
export const COURSE_PAGE_PATH = /^pages\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/** Alembic's own public folders, each its own space (by name), placed in every course beside the type's and the add-ons'. */
export const ALEMBIC_FOLDERS: Readonly<Record<string, string>> = { [COURSE_PAGES_FOLDER]: COURSE_PAGES_FOLDER };

/** Is this path one of the course's own pages (exactly `pages/<slug>.md`)? */
export function isCoursePagePath(path: string): boolean {
  return typeof path === "string" && path.length <= 80 && COURSE_PAGE_PATH.test(path);
}

/** Is this path in the course pages' place at all (any file under `pages/`)? */
export function inCoursePagesPlace(path: string): boolean {
  return typeof path === "string" && path.startsWith(`${COURSE_PAGES_FOLDER}/`);
}

/** A page title as typed: one line, no control or format characters, spaces collapsed, at most 200 characters ("" if none). */
export function coursePageTitle(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/\}\}/g, "} }").replace(/\s+/g, " ").trim().slice(0, COURSE_PAGE_TITLE_MAX).trim();
}

/** The file stem for a title (as private pages': lowercase letters, digits, single hyphens, ≤ 60; "page" if none). */
export const coursePageSlug = privatePageSlug;

/** Where a new page with this title goes: `pages/<slug>.md`, made free among `taken` with "-2", "-3" … */
export function freeCoursePagePath(title: string, taken: ReadonlySet<string>): string {
  const stem = coursePageSlug(title);
  let path = `${COURSE_PAGES_FOLDER}/${stem}.md`;
  for (let n = 2; taken.has(path) && n < 1000; n++) path = `${COURSE_PAGES_FOLDER}/${stem}-${n}.md`;
  return path;
}

/** A new course page's starting text: its header (FC-18) with the title, and the title as its heading. */
export function coursePageText(title: string, uid: string): string {
  return privatePageText("md", title, uid);
}

/** A page's name from its file, for a page the list doesn't name ("lab-safety" → "Lab safety"). */
export function coursePageNameTitle(path: string): string {
  const stem = (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : "Page";
}

export interface CoursePageEntry { path: string; title: string }

/** The manifest's list as it is stored (anything malformed left out). */
export function listedCoursePages(raw: unknown): CoursePageEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CoursePageEntry[] = [];
  const seen = new Set<string>();
  for (const e of raw as Array<{ path?: unknown; title?: unknown }>) {
    if (!e || typeof e !== "object" || typeof e.path !== "string" || !isCoursePagePath(e.path) || seen.has(e.path)) continue;
    const title = coursePageTitle(e.title) || coursePageNameTitle(e.path);
    seen.add(e.path);
    out.push({ path: e.path, title });
  }
  return out;
}

/**
 * The course's own pages as they are listed: the manifest's entries whose file exists, in its order, then every other
 * course page in the folder by path (titled from its file name). `paths`: the files in the course now.
 */
export function coursePagesInOrder(listed: unknown, paths: Iterable<string>): CoursePageEntry[] {
  const present = new Set<string>();
  for (const p of paths) if (isCoursePagePath(p)) present.add(p);
  const out = listedCoursePages(listed).filter((e) => present.has(e.path));
  const named = new Set(out.map((e) => e.path));
  for (const p of [...present].sort()) if (!named.has(p)) out.push({ path: p, title: coursePageNameTitle(p) });
  return out;
}

/**
 * The order after moving `path` next to `beside` (`before` it, or `after` it), decided on the order as it is now, never
 * by a position someone saw: `beside` gone meanwhile refuses it; already there is "no change".
 */
export function moveCoursePageInOrder(order: readonly CoursePageEntry[], path: string, where: { before?: string; after?: string }): { ok: true; order: CoursePageEntry[] } | { ok: false; reason: string; unchanged?: true } {
  const from = order.findIndex((e) => e.path === path);
  if (from < 0) return { ok: false, reason: "that page is no longer in the course" };
  const beside = where.before ?? where.after;
  if (beside === undefined || beside === path || (where.before !== undefined && where.after !== undefined)) return { ok: false, reason: "that move can't be made" };
  const rest = order.filter((e) => e.path !== path);
  const k = rest.findIndex((e) => e.path === beside);
  if (k < 0) return { ok: false, reason: "the page next to it changed meanwhile, so nothing was moved; look again and try once more" };
  const at = where.before !== undefined ? k : k + 1;
  if (at === from) return { ok: false, reason: `“${order[from]!.title}” is already there`, unchanged: true };
  return { ok: true, order: [...rest.slice(0, at), order[from]!, ...rest.slice(at)] };
}
