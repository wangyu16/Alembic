import "server-only";
/**
 * The course's own pages' and This semester's items' titles (owner 2026-12-06 and 2026-12-07: "one title, one home"):
 * read from each page's header, as Publish reads them (`coursePageTitleOf`), never from alembic.json. A page's title is
 * read once per version (its blob id) and remembered, as Go to…'s index reads headings; only `pages/<slug>.md` files and
 * term items' pages (`current/<term>/<id>.md`) are read, at most 8 at a time.
 */
import type { GitHubClient, RepoCoords } from "@alembic/github-bridge";
import { coursePageTitleOf, isCoursePagePath, termPlace } from "@alembic/package-contract";
import { mapLimit } from "@alembic/package-ops";

const titleByBlob = new Map<string, string>();

/** A page whose title lives in its header: a course page, or a term item's page. */
// Private pages too (a page moved into Private keeps its title in History and the top bar); Private → Files are not pages.
const titled = (p: string) => isCoursePagePath(p) || termPlace(p)?.how === "page" || (p.startsWith("private/") && !p.startsWith("private/files/") && p.endsWith(".md"));

/** path → title for those pages among `entries` (a page that can't be read is left out: its fallback name is shown). */
export async function coursePageTitles(
  client: Pick<GitHubClient, "getBlob">, coords: RepoCoords, entries: ReadonlyArray<{ path: string; sha: string; type?: string }>,
): Promise<Map<string, string>> {
  const pages = entries.filter((e) => (e.type === undefined || e.type === "blob") && titled(e.path));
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
