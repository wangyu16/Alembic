import "server-only";
/**
 * Queue an assistant job for a course (C4): a waiting job the orchestrator starts, paid by the person who asks, at
 * most `hold` credits. Shared by the assistant page and Needs you ("Let the assistant combine"). Null, or why not.
 */
import { randomBytes } from "node:crypto";
import { directDb } from "@/lib/db";

const id = (p: string) => `${p}-${randomBytes(12).toString("hex").slice(0, 12)}`;

export async function queueAssistantJob(packageId: string, userId: string, task: string, hold: number): Promise<string | null> {
  const sql = directDb();
  if (!sql) return "The assistant isn't available here.";
  const bal = await sql.query<{ b: string | null }>(
    `select public.ledger_balance(a.id)::text as b from public.ledger_accounts a where a.kind = 'user' and a.user_id = $1`, [userId]);
  if (Number(bal.rows[0]?.b ?? 0) < hold) return `This needs up to ${hold} credits set aside, and you have ${Number(bal.rows[0]?.b ?? 0).toFixed(0)}. Choose a smaller size or add credit.`;
  await sql.query(`insert into public.agent_sessions (id, package_id) values ($1, $2) on conflict (package_id) do nothing`, [id("as"), packageId]);
  const st = await sql.query<{ state: string }>(`select state from public.agent_sessions where package_id = $1`, [packageId]);
  if (st.rows[0]?.state === "paused:handout") return "The course is on its owner's computer; the assistant waits until it comes back. Editing works as usual.";
  if (st.rows[0]?.state?.startsWith("paused")) return "The assistant is paused for this course. The owner can let it go on.";
  try {
    await sql.query(
      `insert into public.agent_jobs (id, session_id, package_id, invoker_id, payer, task, status, budget_credits)
       select $1, s.id, $2, $3, 'invoker', $4, 'starting', $5 from public.agent_sessions s where s.package_id = $2`,
      [id("aj"), packageId, userId, task, hold]);
  } catch {
    return "The assistant is already working on this course. Wait for it to finish, or stop it.";
  }
  return null;
}
