/**
 * Queue a course operation (package-contract-v3 §13): one `courseop` row with
 * the operation and its arguments. The worker re-checks the actor's right and
 * applies it at the head; no GitHub call here. `tag` goes into the queue key,
 * which members can read, so pages can show what is still on its way (e.g.
 * `mode:<slug>:<mode>`).
 */
import { randomUUID } from "node:crypto";
import { SqlQueueStore, type CourseOp } from "@alembic/package-ops";
import { directDb } from "./db";

export async function queueCourseOp(packageId: string, actorId: string, op: CourseOp, tag: string = op.op, key?: string): Promise<boolean> {
  const sql = directDb();
  if (!sql) return false;
  // `key`: a stable request key, so the same request twice is one row (e.g. Restore from one Needs-you item).
  await new SqlQueueStore(sql).insert({ packageId, kind: "courseop", idem: `${tag}:${key ?? randomUUID()}`, actorId, payload: { files: [], op } });
  return true;
}

/** Queue keys of chapter status changes, old (system rows) and new (course operations). */
export const MODE_KEY = /^(?:system|courseop):mode:([a-z0-9-]+):(draft|package):/;

/** How a queued course operation went: landed (`result`: its row's), refused (`why`), or still on its way. */
export type CourseOpLanding = { state: "done"; result: Record<string, unknown> } | { state: "refused"; why?: string } | { state: "waiting" };

/**
 * Wait (up to `ms`) for the course operation queued as `tag:key` to land (e.g. a new course page, opened in the editor
 * once it is in the course). The stored queue key carries the row's kind first (`courseop:`).
 */
export async function courseOpLanded(packageId: string, tag: string, key: string, ms: number): Promise<CourseOpLanding> {
  const sql = directDb();
  if (!sql) return { state: "waiting" };
  for (let waited = 0; waited < ms; waited += 700) {
    await new Promise((r) => setTimeout(r, 700));
    const { rows } = await sql.query<{ status: string; result: Record<string, unknown> | null; last_error: string | null }>(
      `select status, result, last_error from public.write_queue where package_id = $1 and idem_key = $2`, [packageId, `courseop:${tag}:${key}`]);
    const r = rows[0];
    if (r?.status === "done") return { state: "done", result: r.result ?? {} };
    if (r && (r.status === "refused" || r.status === "failed" || r.status === "bounced")) {
      const why = typeof r.result?.reason === "string" ? r.result.reason : r.last_error ?? undefined;
      return { state: "refused", ...(why ? { why } : {}) };
    }
  }
  return { state: "waiting" };
}
