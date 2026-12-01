import "server-only";
/**
 * Queue an assistant job for a course (C4): a waiting job the orchestrator starts, paid by the person who asks.
 * Shared by the assistant page, Needs you and course sharing ("Let the assistant combine"). Null, or why not.
 *
 * What it sets aside is Alembic's one rule (owner 2026-12-01, `job-credit.ts` in package-ops): the operator's ceiling
 * for one job, or the person's free credit when that is lower. Nothing about the request or the task changes it.
 */
import { randomBytes } from "node:crypto";
import { grantedAgentTools, type TaskIdentity } from "@alembic/package-contract";
import { freeCredit, jobCeiling, jobLimit, notEnoughCreditLine } from "@alembic/package-ops";
import { directDb } from "@/lib/db";

const id = (p: string) => `${p}-${randomBytes(12).toString("hex").slice(0, 12)}`;

/**
 * `identity`: the ready-made task the job comes from (extension-seams-v3 §2), recorded on the job; none for a typed
 * request. The job records its grant (agent_jobs.tools): the task's `tools` with the core commands, or every command
 * (today's grant, `fetch` included) when the task names none or there is no task.
 */
export async function queueAssistantJob(packageId: string, userId: string, task: string, identity?: TaskIdentity): Promise<string | null> {
  const sql = directDb();
  if (!sql) return "The assistant isn't available here.";
  await sql.query(`insert into public.agent_sessions (id, package_id) values ($1, $2) on conflict (package_id) do nothing`, [id("as"), packageId]);
  const st = await sql.query<{ state: string }>(`select state from public.agent_sessions where package_id = $1`, [packageId]);
  if (st.rows[0]?.state === "paused:handout") return "The course is on its owner's computer; the assistant waits until it comes back. Nothing was started or charged; editing works as usual.";
  if (st.rows[0]?.state?.startsWith("paused")) return "The assistant is paused for this course. The owner can let it go on.";
  const balance = await freeCredit(sql, userId);
  const hold = jobLimit(await jobCeiling(sql), balance);
  if (hold === null) return notEnoughCreditLine(balance);
  try {
    // Only while the session isn't paused, in the same statement: a hand-out starting meanwhile can't leave a job that
    // would run (and be charged) after the course comes back.
    const ins = await sql.query<{ id: string }>(
      `insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits, task_id, task_source, tools)
       select $1, s.id, $2, $3, 'invoker', $4, 'starting', $5, $6, $7, $8::text[] from public.agent_sessions s where s.package_id = $2 and s.state not like 'paused%'
       returning id`,
      [id("aj"), packageId, userId, task, hold, identity?.taskId ?? null, identity?.source ?? null, grantedAgentTools(identity?.tools)]);
    if (!ins.rows.length) return "The assistant is paused for this course, so nothing was started or charged.";
  } catch {
    return "The assistant is already working on this course. Wait for it to finish, or stop it.";
  }
  return null;
}
