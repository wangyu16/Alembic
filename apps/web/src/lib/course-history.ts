/**
 * The course-wide History (course-map-v3 §2, step 2b): the course's latest saved changes, newest first, each with
 * when, who, what (the change's own line, already written for people) and which pages it touched. Pure: the server
 * reads the commits with their files (github-bridge `listCommitsWithFiles`) and hands them here.
 *
 * Who made a change is read exactly as a page's own History reads it (`historyOf`): Alembic's trailers count only on
 * the commits Alembic recorded making; anything else reads "edited on GitHub".
 *
 * Private (course-map-v3 §1): a person who may not see Private never sees a private page's name, nor a change that
 * touched only private pages (and the course's machinery); a change that touched a private page as well as public
 * ones keeps only the public ones and says only "Saved changes" (its own line may name the private page). A list
 * GitHub cut short may hide a private page, so it is said the same way. When unsure whether a file is private, it is
 * treated as private.
 */
import { isServerOnlyPath } from "@alembic/package-contract";
import { historyOf, namePaths, pageName, type ChapterTitles, type CommitInfo, type HistoryEntry } from "@alembic/package-ops";

export const COURSE_HISTORY_PAGE = 30;
/** At most this many pages are named per change; the rest are counted ("and 3 more"). */
export const PAGES_PER_CHANGE = 8;
/** What a change touching a private page says to a person who may not see Private. */
export const NEUTRAL_SUMMARY = "Saved changes";
/** The course's settings file, said as such (never its file name). */
export const SETTINGS_LABEL = "Course settings";
const SETTINGS_FILE = "alembic.json";

export interface CommitWithFiles extends CommitInfo {
  files: ReadonlyArray<{ path: string; status: "added" | "modified" | "removed" }>;
  /** GitHub's list of the change's files may be cut short. */
  truncated: boolean;
}

export interface CourseHistoryPage {
  /** The file (for the page's own History), or null for the course's settings. */
  path: string | null;
  label: string;
  /** The change removed it (or moved it away). */
  removed: boolean;
  /** The change moved it into Private (only said to people who may see Private; to others it is removed). */
  movedToPrivate?: boolean;
  private: boolean;
}

export interface CourseHistoryEntry {
  sha: string;
  date: string;
  who: HistoryEntry["who"];
  /** The change's line in plain words (file names said as page names); a restore's date is apart, in `restoredAt`. */
  summary: string;
  /** A restore line's restored version's date (shown in the reader's own time), when the line carries one. */
  restoredAt?: string;
  /** A kept version from two changes that met. */
  kept: boolean;
  /** Who made it, by id (Alembic's own changes only), for "your computer". */
  actorId?: string;
  pages: CourseHistoryPage[];
  /** How many more pages it touched than are named. */
  morePages: number;
}

export interface CourseHistoryOptions {
  /** Commits Alembic recorded making (their trailers are trusted). */
  ours: ReadonlySet<string>;
  nameOf: (userId: string) => string | null;
  /** May this person see Private (today: `can(role, "edit.private")`)? */
  mayPrivate: boolean;
  chapters?: ChapterTitles | null;
  /** The course's settings (its `type` names the pages). */
  course?: { type?: unknown } | null;
  /** Pages' titles from their headers (course pages and term items' pages, as the panel names them), by path. */
  titles?: ReadonlyMap<string, string> | null;
  /** The list reaches the course's first change (fewer than a full page came back). */
  complete?: boolean;
}

/** Under Private, by where it is. Any doubt (a different case, a stray leading slash) counts as private. */
export function isPrivatePlace(path: string): boolean {
  return /^\/*private(\/|$)/i.test(path.trim());
}

function serverOnly(path: string): boolean {
  try {
    return isServerOnlyPath(path);
  } catch {
    return false; // an odd name: shown by its file name (privacy was decided before)
  }
}

const fileName = (path: string) => path.split("/").pop() ?? path;

const RESTORED_DATE = / from (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)$/;

/** The course-wide History's entries for one page of commits (newest first, as given). */
export function courseHistory(commits: readonly CommitWithFiles[], opts: CourseHistoryOptions): CourseHistoryEntry[] {
  const base = historyOf(commits, opts.ours, opts.nameOf, undefined, { complete: opts.complete });
  const out: CourseHistoryEntry[] = [];
  base.forEach((h, k) => {
    const c = commits[k]!;
    const touchedPrivate = c.files.some((f) => isPrivatePlace(f.path));
    const pages: CourseHistoryPage[] = [];
    const seen = new Set<string>();
    let settings = false;
    for (const f of c.files) {
      if (isPrivatePlace(f.path) && !opts.mayPrivate) continue;
      if (f.path === SETTINGS_FILE) {
        if (!settings) pages.push({ path: null, label: SETTINGS_LABEL, removed: false, private: false });
        settings = true;
        continue;
      }
      if (serverOnly(f.path)) continue; // the website's and Alembic's own files: not pages anyone edits
      // A move is listed as removed + added: the same path twice only once, its last state winning.
      const removed = f.status === "removed";
      if (seen.has(f.path)) {
        const p = pages.find((x) => x.path === f.path);
        if (p) p.removed = removed;
        continue;
      }
      seen.add(f.path);
      // A page by its name for people; any other file (a drive's: a PDF, a picture, notes.txt) by its own name, exactly
      // as it is (file-drive-v3: never re-cased, never a space for a hyphen).
      const label = /\.md$/i.test(f.path) ? opts.titles?.get(f.path) ?? pageName(f.path, opts.chapters, opts.course) : fileName(f.path);
      pages.push({ path: f.path, label, removed, private: isPrivatePlace(f.path) });
    }
    // A page moved into Private: removed here and added under private/ with the same file name, in the same change.
    if (opts.mayPrivate) {
      const intoPrivate = new Set(c.files.filter((f) => f.status !== "removed" && isPrivatePlace(f.path)).map((f) => fileName(f.path)));
      for (const p of pages) if (p.removed && p.path && !p.private && intoPrivate.has(fileName(p.path))) p.movedToPrivate = true;
    }
    const hidden = !opts.mayPrivate && (touchedPrivate || c.truncated);
    // Only private pages (with the course's machinery at most): nothing of it is shown to them.
    if (!opts.mayPrivate && touchedPrivate && pages.length === 0) return;
    let summary = h.summary;
    let restoredAt: string | undefined;
    if (hidden) summary = NEUTRAL_SUMMARY;
    else if (h.kept) summary = "The other version, kept when two changes met";
    else {
      const r = RESTORED_DATE.exec(summary);
      if (r && summary.startsWith("Restored the version of ")) {
        restoredAt = r[1]!;
        summary = summary.slice(0, r.index);
      }
      summary = namePaths(summary, opts.chapters, opts.course);
    }
    out.push({
      sha: h.sha, date: h.date, who: h.who, summary, kept: h.kept,
      ...(restoredAt ? { restoredAt } : {}),
      ...(h.actorId ? { actorId: h.actorId } : {}),
      pages: pages.slice(0, PAGES_PER_CHANGE), morePages: Math.max(0, pages.length - PAGES_PER_CHANGE),
    });
  });
  return out;
}

/** Who, in words, as a page's own History says it. */
export function whoWords(who: HistoryEntry["who"]): string {
  return who.kind === "member" ? who.name
    : who.kind === "assistant" ? `the assistant, for ${who.forName}`
    : who.kind === "github" ? `edited on GitHub${who.login ? ` (${who.login})` : ""}`
    : "Alembic";
}
