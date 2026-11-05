import "server-only";
/**
 * The course's statuses with the status changes still waiting in the queue applied (oldest first), so a page that
 * lists many pages (the overview) shows a change the moment it was chosen, as the document page does for its own.
 */
import { parseCourseOp } from "@alembic/package-ops";
import type { StatusMap } from "@alembic/package-contract";
import { directDb } from "@/lib/db";
import { applyWaitingStatus } from "@/lib/pending-status";

export async function withWaitingStatus(packageId: string, status: StatusMap | undefined): Promise<StatusMap | undefined> {
  const sql = directDb();
  if (!sql) return status;
  const { rows } = await sql.query<{ op: unknown }>(
    `select payload->'op' as op from public.write_queue where package_id = $1 and kind = 'courseop' and status in ('queued', 'processing', 'retry') order by created_at`, [packageId]);
  const ops = rows.map((r) => parseCourseOp(r.op)).flatMap((op) => (op && op.op === "setStatus" ? [{ paths: op.paths, status: op.status }] : []));
  return applyWaitingStatus(status, ops);
}
