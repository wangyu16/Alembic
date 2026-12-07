import "server-only";
/**
 * The course-wide History on the server (course-map-v3 §2, step 2b): one page of the course's latest changes with the
 * files each touched (github-bridge `listCommitsWithFiles`), read as entries by the pure `courseHistory`. A change's
 * files never change, so they are remembered here by course and commit (bounded): a second look costs one call.
 * A rate limit passes through (the page shows its busy page).
 */
import type { CommitFiles } from "@alembic/github-bridge";
import { chaptersFromManifest } from "./chapter-titles";
import { blobsAt, courseRepo } from "./course-v3";
import { coursePageTitles } from "./course-page-titles";
import { memberNames, ourCommits } from "./history-v3";
import { COURSE_HISTORY_PAGE, courseHistory, type CourseHistoryEntry } from "./course-history";

const MAX_REMEMBERED = 5_000;
const remembered = new Map<string, CommitFiles>();

function cacheFor(owner: string, name: string) {
  const key = (sha: string) => `${owner}/${name}@${sha}`;
  return {
    get: (sha: string) => remembered.get(key(sha)),
    set: (sha: string, files: CommitFiles) => {
      if (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
      remembered.set(key(sha), files);
    },
  };
}

export interface CourseHistoryRead {
  entries: CourseHistoryEntry[];
  /** There may be older changes: the next page lists them. */
  more: boolean;
}

/** One page (1-based) of the course's changes, newest first; null: the course can't be reached. */
export async function readCourseHistory(packageId: string, page: number, opts: { mayPrivate: boolean }): Promise<CourseHistoryRead | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  const head = c.repo.head();
  const coords = { owner: c.owner, repo: c.name };
  const [commits, ours, names, settingsText, titles] = await Promise.all([
    c.client.listCommitsWithFiles({ owner: c.owner, repo: c.name }, { sha: "main", perPage: COURSE_HISTORY_PAGE, page, cache: cacheFor(c.owner, c.name) }),
    ourCommits(packageId),
    memberNames(packageId),
    // The course's chapters and type, so pages are named as everywhere else (unreadable: named by their file names).
    head.then((h) => c.repo.readFile(h, "alembic.json")).catch(() => null),
    // Pages by their header titles, as the panel names them (each version read once and remembered); unreadable: by name.
    head.then((h) => blobsAt(c.client, coords, h)).then((b) => coursePageTitles(c.client, coords, [...b].map(([path, sha]) => ({ path, sha })))).catch(() => null),
  ]);
  let course: { type?: unknown } | null = null;
  try {
    const parsed: unknown = JSON.parse(settingsText ?? "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) course = parsed as { type?: unknown };
  } catch { /* named by file names */ }
  const more = commits.length >= COURSE_HISTORY_PAGE;
  return {
    entries: courseHistory(commits, { ours, nameOf: (id) => names.get(id) ?? null, mayPrivate: opts.mayPrivate, chapters: chaptersFromManifest(settingsText), course, titles, complete: !more }),
    more,
  };
}
