import "server-only";
/**
 * What each assistant job has used, from the meter (owner 2026-12-01, one meter): the credits the AI gateway recorded
 * for its calls (`gateway_usage`), the same figure the ledger charges. Read with the service connection (members can't
 * read the meter's rows), only for the given jobs of the given course. Empty when there is no database here.
 */
import { directDb } from "@/lib/db";

export async function meteredCredits(packageId: string, jobIds: readonly string[]): Promise<Map<string, number>> {
  const sql = directDb();
  if (!sql || !jobIds.length) return new Map();
  const { rows } = await sql.query<{ id: string; c: string }>(
    `select j.id, coalesce(sum(u.credits), 0)::text as c
       from public.agent_jobs j left join public.gateway_usage u on u.job_id = j.ai_job_id
      where j.package_id = $1 and j.id = any($2::text[]) group by j.id`, [packageId, [...jobIds]]);
  return new Map(rows.map((r) => [r.id, Number(r.c)]));
}
