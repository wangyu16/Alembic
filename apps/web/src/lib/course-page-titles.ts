import "server-only";
/**
 * The course's own pages' titles (owner 2026-12-06: "one title, one home"): read from each page's header, as Publish
 * reads them (`coursePageTitleOf`), never from alembic.json. A page's title is read once per version (its blob id) and
 * remembered, as Go to…'s index reads headings; only `pages/<slug>.md` files are read, at most 8 at a time.
 */
import type { GitHubClient, RepoCoords } from "@alembic/github-bridge";
import { coursePageTitleOf, isCoursePagePath } from "@alembic/package-contract";
import { mapLimit } from "@alembic/package-ops";

const titleByBlob = new Map<string, string>();

/** path → title for the course pages among `entries` (a page that can't be read is left out: its file name is shown). */
export async function coursePageTitles(
  client: Pick<GitHubClient, "getBlob">, coords: RepoCoords, entries: ReadonlyArray<{ path: string; sha: string; type?: string }>,
): Promise<Map<string, string>> {
  const pages = entries.filter((e) => (e.type === undefined || e.type === "blob") && isCoursePagePath(e.path));
  const out = new Map<string, string>();
  await mapLimit(pages, 8, async (e) => {
    let t = titleByBlob.get(e.sha);
    if (t === undefined) {
      try {
        t = coursePageTitleOf(Buffer.from(await client.getBlob(coords, e.sha)).toString("utf8"));
      } catch {
        return;
      }
      if (titleByBlob.size >= 20_000) titleByBlob.delete(titleByBlob.keys().next().value!);
      titleByBlob.set(e.sha, t);
    }
    if (t) out.set(e.path, t);
  });
  return out;
}
