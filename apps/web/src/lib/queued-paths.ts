import "server-only";
import type { SqlClient } from "@alembic/package-ops";
import type { QueuedPathChange } from "./queued-paths-plan";

export { applyQueuedPaths as namesTakenNow, type QueuedPathChange } from "./queued-paths-plan";

/**
 * The course's changes still on their way (queued, being written, or waiting to try again), as what they do to its
 * paths: a file added or written (`path`), a file moved (`movedFrom` freed, `path` taken), a file deleted. For a name
 * check made before they land (an upload's "name (2)"). Read from the queue, never the upload ledger.
 */
export async function queuedPathChanges(sql: SqlClient, packageId: string): Promise<QueuedPathChange[]> {
  const { rows } = await sql.query<{ files: unknown }>(
    `select payload->'files' as files from public.write_queue
      where package_id = $1 and kind in ('sync', 'restore', 'changeset') and status in ('queued', 'processing', 'retry')
      order by seq limit 200`, [packageId]);
  const out: QueuedPathChange[] = [];
  for (const r of rows) {
    if (!Array.isArray(r.files)) continue;
    for (const f of r.files as Array<Record<string, unknown>>) {
      if (!f || typeof f.path !== "string") continue;
      const adds = (f.text !== null && f.text !== undefined) || (f.blob !== null && f.blob !== undefined) || typeof f.movedFrom === "string";
      out.push({ path: f.path, gone: !adds, ...(typeof f.movedFrom === "string" ? { movedFrom: f.movedFrom } : {}) });
    }
  }
  return out;
}
