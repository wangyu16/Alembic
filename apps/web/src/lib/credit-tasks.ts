import "server-only";
/**
 * What the AI credit page needs to know of the person's own tasks still holding credit (blind check 2026-12-08,
 * assistant-sessions-v3 §22): whether each has ended, whether it was a conversation, and whether its cleanup is still
 * pending. Read on the server, because the job's ledger id (`agent_jobs.ai_job_id`) is deliberately not readable by
 * members (0072): the page's earlier read of it through the person's own client was refused, so every finished task
 * read "still running" until its credit came back. Only the person's own account's jobs are read (by the ledger's
 * payer), and only these facts (and the course's name: §22.5, every task row of the page names its course, the finished
 * ones too, with their end time).
 */
import type { SqlClient } from "@alembic/package-ops";
import type { HeldTask } from "./credit-summary";

/** Named for its first use (tasks holding credit); it reads any of the person's own tasks the page lists. */
export async function heldTasks(sql: SqlClient, accountId: string, aiJobIds: readonly string[]): Promise<Map<string, HeldTask>> {
  const ids = aiJobIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 100);
  if (!ids.length || !/^[0-9a-f-]{36}$/i.test(accountId)) return new Map();
  const { rows } = await sql.query<{ ai_job_id: string; ended_at: string | null; status: string; kind: string | null; cleanup_pending: boolean; course: string | null }>(
    `select j.ai_job_id::text as ai_job_id, j.ended_at::text as ended_at, j.status, j.kind, j.cleanup_pending, p.title as course
       from public.agent_jobs j join public.ai_jobs a on a.id = j.ai_job_id left join public.packages p on p.id = j.package_id
      where a.payer_account_id = $1::uuid and j.ai_job_id::text = any($2::text[])`, [accountId, ids]);
  return new Map(rows.map((r) => [r.ai_job_id, {
    // A conversation the person ended is cancelled at once; its job's end is stamped at the worker's next pass.
    endedAt: r.ended_at ?? (r.status === "cancelled" ? new Date().toISOString() : null),
    conversation: r.kind === "conversation",
    cleanupPending: r.cleanup_pending === true,
    course: r.course ?? null,
  }]));
}
