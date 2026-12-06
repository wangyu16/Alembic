import "server-only";
/**
 * What the Publish dialog marks on its lists (course-map-v3 V5, V6), read on the server:
 * - pages whose text links to a path under private/ (path detection only, `privateLinkTargets`; never a reading of
 *   what a page says), each version read once (its blob id names its content);
 * - files changed since the last Publish by someone other than the publisher, or by the assistant: from the save
 *   queue's finished rows (each row's per-file outcomes, kept for good; Alembic's own system rows are not counted).
 */
import type { GitHubClient, RepoCoords } from "@alembic/github-bridge";
import { mapLimit, privateLinkTargets } from "@alembic/package-ops";
import { directDb } from "./db";

const linksByBlob = new Map<string, boolean>();

/** Among `paths`, the pages whose text at their blob links under private/ (an unreadable one counts: fail closed). */
export async function pagesLinkingPrivate(client: Pick<GitHubClient, "getBlob">, coords: RepoCoords, blobs: ReadonlyMap<string, string>, paths: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  await mapLimit(paths, 8, async (path) => {
    const sha = blobs.get(path);
    if (!sha) return;
    const key = `${path}:${sha}`;
    let links = linksByBlob.get(key);
    if (links === undefined) {
      try {
        links = privateLinkTargets(path, Buffer.from(await client.getBlob(coords, sha)).toString("utf8")).length > 0;
      } catch {
        return; // unreadable now: the job reads it again and decides (it never publishes a page linking private)
      }
      if (linksByBlob.size >= 20_000) linksByBlob.delete(linksByBlob.keys().next().value!);
      linksByBlob.set(key, links);
    }
    if (links) out.add(path);
  });
  return out;
}

/** Who changed a file since the last Publish, when it wasn't (only) the publisher: the assistant, or another person. */
export type ChangedBy = "assistant" | "someone";

/**
 * Files changed since `since` (the last committed Publish; null: ever) by the assistant (an assistant change set) or
 * by someone other than `me` (a person's save or restore, or a change pushed on GitHub). The assistant wins when both.
 * Empty when the database can't be reached (the marks are a safeguard, never a reason to stop a Publish).
 */
export async function changedSinceBy(packageId: string, since: string | null, me: string): Promise<Map<string, ChangedBy>> {
  const sql = directDb();
  const out = new Map<string, ChangedBy>();
  if (!sql) return out;
  try {
    const { rows } = await sql.query<{ path: string; assistant: boolean }>(
      `select f.path, bool_or(w.kind = 'changeset') as assistant
         from public.write_queue w
         cross join lateral jsonb_array_elements(case when jsonb_typeof(w.result -> 'files') = 'array' then w.result -> 'files' else '[]'::jsonb end) as e(x)
         cross join lateral (select e.x ->> 'path' as path, e.x ->> 'outcome' as outcome) f
        where w.package_id = $1 and w.status = 'done' and ($2::timestamptz is null or w.finished_at > $2::timestamptz)
          and f.path is not null and coalesce(f.outcome, '') <> 'refused'
          and (w.kind in ('changeset', 'outside') or (w.kind in ('sync', 'restore') and w.actor_id is distinct from $3::uuid))
        group by f.path
        limit 5000`,
      [packageId, since, me]);
    for (const r of rows) out.set(r.path, r.assistant ? "assistant" : "someone");
  } catch {
    /* no marks this time */
  }
  return out;
}
