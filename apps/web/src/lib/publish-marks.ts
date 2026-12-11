import "server-only";
/**
 * What the Publish dialog marks on its lists (course-map-v3 V5, V6), read on the server:
 * - pages whose text links to a path under private/ (path detection only, `privateLinkTargets`; never a reading of
 *   what a page says), each version read once (its blob id names its content);
 * - files changed since the last Publish by someone other than the publisher, or by the assistant: from the save
 *   queue's finished rows (each row's per-file outcomes, kept for good; Alembic's own system rows are not counted).
 */
import type { GitHubClient, RepoCoords } from "@alembic/github-bridge";
import { forPublish, termFigureCandidates, type WorkingManifestV3 } from "@alembic/package-contract";
import { mapLimit, privateLinkTargets, termFigures } from "@alembic/package-ops";
import { directDb } from "./db";
import { tidyApostrophes } from "./semester-view";
import { cameOutOfPrivate } from "./page-move";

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

/**
 * The loose term pictures that would go out (closed-loop round 2, M2), as the job decides: those an on item's page that
 * goes out shows, read from the pages at their blobs (only when a term has a loose picture). An unreadable page shows
 * nothing here (the job reads it again).
 */
export async function termFiguresAt(client: Pick<GitHubClient, "getBlob">, coords: RepoCoords, manifest: WorkingManifestV3, blobs: ReadonlyMap<string, string>, published: ReadonlySet<string>): Promise<Set<string>> {
  const m = forPublish(manifest, blobs.keys(), published);
  const c = termFigureCandidates(m, blobs.keys(), published);
  if (!c.pictures.length) return new Set();
  const texts = new Map<string, string>();
  await mapLimit(c.pages, 8, async (pg) => {
    const sha = blobs.get(pg.path);
    if (!sha) return;
    try { texts.set(pg.path, Buffer.from(await client.getBlob(coords, sha)).toString("utf8")); } catch { /* the job decides */ }
  });
  return termFigures(c, texts, published);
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

/**
 * Files that came out of Private since `since` (the last committed Publish; null: ever), course-map-v3 V5: from the
 * saved moves, in the order they landed (each move's `movedFrom` kept with the row's result; for older rows, its
 * request). Alembic has no copy ("duplicate") operation yet, so moves are the only way out. Empty when the database
 * can't be reached (a mark is a safeguard, never a reason to stop a Publish).
 */
export async function cameOutSince(packageId: string, since: string | null): Promise<Set<string>> {
  const sql = directDb();
  if (!sql) return new Set();
  try {
    const { rows } = await sql.query<{ from: string | null; to: string | null }>(
      `select coalesce(r.x ->> 'movedFrom',
                (select p.y ->> 'movedFrom' from jsonb_array_elements(case when jsonb_typeof(w.payload -> 'files') = 'array' then w.payload -> 'files' else '[]'::jsonb end) p(y)
                  where p.y ->> 'path' = r.x ->> 'path' limit 1)) as from,
              r.x ->> 'path' as to
         from public.write_queue w
         cross join lateral jsonb_array_elements(case when jsonb_typeof(w.result -> 'files') = 'array' then w.result -> 'files' else '[]'::jsonb end) with ordinality as r(x, i)
        where w.package_id = $1 and w.kind in ('sync', 'changeset') and w.status = 'done' and ($2::timestamptz is null or w.finished_at > $2::timestamptz)
          and coalesce(r.x ->> 'outcome', '') = 'landed'
        order by w.finished_at, w.seq, r.i
        limit 5000`,
      [packageId, since]);
    return cameOutOfPrivate(rows.filter((r): r is { from: string; to: string } => typeof r.from === "string" && !!r.from && typeof r.to === "string"));
  } catch {
    return new Set();
  }
}

/**
 * This semester's changes since `since` (the last committed Publish; null: ever), course-map-v3 §5: "their changes
 * since the last Publish are listed in the dialog with who made them": each term operation that landed (switched on or
 * off, added, renamed, moved, removed, a term started or moved to Private), in its own words, with who made it. Empty
 * when the database can't be reached (a safeguard, never a reason to stop a Publish).
 */
export async function termChangesSince(packageId: string, since: string | null): Promise<Array<{ summary: string; who: string | null; at: string }>> {
  const sql = directDb();
  if (!sql) return [];
  try {
    const { rows } = await sql.query<{ summary: string | null; who: string | null; at: string }>(
      `select w.result ->> 'summary' as summary, coalesce(nullif(p.display_name, ''), p.github_username) as who, w.finished_at::text as at
         from public.write_queue w
         left join public.profiles p on p.id = w.actor_id
        where w.package_id = $1 and w.kind = 'courseop' and w.status = 'done' and w.idem_key like 'courseop:term:%'
          and ($2::timestamptz is null or w.finished_at > $2::timestamptz)
        order by w.finished_at asc
        limit 50`,
      [packageId, since]);
    return rows.filter((r) => typeof r.summary === "string" && r.summary).map((r) => ({ summary: tidyApostrophes(r.summary!), who: r.who, at: r.at }));
  } catch {
    return [];
  }
}
