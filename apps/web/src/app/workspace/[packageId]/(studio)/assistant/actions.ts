"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { can, tasksFor, taskRequest, taskSize, typeTaskIdentity, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseDefinition } from "@/lib/course-type";
import { MAX_TASK } from "./sizes";
import { normalizePath } from "@alembic/package-contract";
import { pageName } from "@/lib/page-name";
import { queueAssistantJob } from "@/lib/assistant-jobs";

const back = (packageId: string, m?: string, from?: string | null) => {
  const q = new URLSearchParams();
  if (m) q.set("m", m);
  if (from) q.set("from", from);
  return redirect(`/workspace/${packageId}/assistant${q.size ? `?${q}` : ""}`);
};

async function editor(packageId: string) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  return { user, role: (role ?? "none") as Role, ok: can((role ?? "none") as Role, "agent.talk"), supabase };
}

/** Ask the assistant (C4): a waiting job the orchestrator starts; paid by the person who asks, at most the size's hold. */
export async function startAssistantAction(formData: FormData): Promise<void> {
  const packageId = String(formData.get("packageId") ?? "");
  const task = String(formData.get("task") ?? "").trim();
  const size = taskSize(formData.get("size"));
  const { user, ok } = await editor(packageId);
  if (!ok) return back(packageId, "Only the course's editors can ask the assistant.");
  // An unknown size is refused, never read as the smallest (extension-seams-v3 §2).
  if (!size) return back(packageId, "Choose a size for the request.");
  if (!task) return back(packageId, "Say what the assistant should do.");
  if (task.length > MAX_TASK) return back(packageId, `Please keep the request under ${MAX_TASK} characters.`);
  // The scope chip (workspace UI v3 §5): the request carries where it may work, in words and with the page's file.
  const scope = String(formData.get("scope") ?? "course");
  let path: string | null = null;
  try { path = scope === "course" ? null : normalizePath(String(formData.get("path") ?? "")); } catch { path = null; }
  const passage = String(formData.get("passage") ?? "").slice(0, 3000).trim();
  const scoped = path && scope === "selection" && passage
    ? `Scope: only this passage of ${pageName(path)} (${path}); change nothing else:\n«${passage}»\n\n${task}`
    : path ? `Scope: only the page ${pageName(path)} (${path}); change no other page.\n\n${task}`
    : task;
  const refused = await queueJob(packageId, user.id, scoped, size.hold);
  if (refused) return back(packageId, refused);
  revalidatePath(`/workspace/${packageId}/assistant`);
  back(packageId, undefined, String(formData.get("from") ?? "") || null);
}

/** Queue a job for the course (the orchestrator starts it): null, or why it can't be. */
const queueJob = queueAssistantJob;

/**
 * Start one of the course type's tasks (D5/D6): the person picks it by name; the job gets the definition's
 * instruction at the task's size. The update task also answers the course's update offer.
 */
export async function startTaskAction(formData: FormData): Promise<void> {
  const packageId = String(formData.get("packageId") ?? "");
  const from = String(formData.get("from") ?? "") || null;
  const { user, role, ok } = await editor(packageId);
  if (!ok) return back(packageId, "Only the course's editors can ask the assistant.");
  // The course's own type's tasks (a type this Alembic doesn't carry has none here).
  const def = await courseDefinition(packageId);
  const task = def ? tasksFor(role, def).find((t) => t.id === formData.get("task")) : undefined;
  if (!task) return back(packageId, "That task isn't available to you in this course.", from);
  const size = taskSize(task.size);
  if (!size) return back(packageId, "That task's size isn't one Alembic knows, so it wasn't started.", from);
  // The job records which task it is (agent_jobs.task_id/task_source), so it is named by the task, not by its text.
  const refused = await queueJob(packageId, user.id, taskRequest(task), size.hold, typeTaskIdentity(task));
  if (refused) return back(packageId, refused, from);
  // The update's offer stays until the course records the release (it then goes by itself); while the job waits or
  // runs, Needs you says so. Stopping it before it runs leaves the offer as it was (round U, 2).
  revalidatePath(`/workspace/${packageId}/assistant`);
  back(packageId, undefined, from);
}

/** Stop the course's current job: a waiting one never starts; a running one is stopped and its credit settled. */
export async function stopAssistantAction(formData: FormData): Promise<void> {
  const packageId = String(formData.get("packageId") ?? "");
  const { ok } = await editor(packageId);
  if (!ok) return back(packageId);
  const sql = directDb();
  if (!sql) return back(packageId);
  const ran = (await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_jobs where package_id = $1 and status = 'running'`, [packageId])).rows[0]!.n > 0;
  // A job that never started has nothing to settle (no credit was set aside for it yet): settled at once (round U, 4).
  await sql.query(`update public.agent_jobs set status = 'cancelled', ended_at = now(), settled_at = now(), spent_credits = 0, summary = 'Stopped before it started.' where package_id = $1 and status = 'starting' and ai_job_id is null`, [packageId]);
  await sql.query(`update public.agent_jobs set status = 'cancelled', ended_at = now(), summary = 'Stopped before it started.' where package_id = $1 and status = 'starting'`, [packageId]);
  // A running job: refused from now on by every endpoint; the orchestrator ends its process and settles its credit.
  await sql.query(`update public.agent_jobs set status = 'cancelled', summary = 'Stopped by a person.' where package_id = $1 and status = 'running'`, [packageId]);
  revalidatePath(`/workspace/${packageId}/assistant`);
  back(packageId, ran ? "Stopped. What it already handed in stays; nothing else will be changed." : "Stopped before it started: nothing was changed and nothing was spent.");
}
