"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { can, filesScopePath, tasksFor, taskRequest, taskScopes, typeTaskIdentity, type Role, type TaskScope, type TaskScopeId } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { courseDefinition } from "@/lib/course-type";
import { MAX_TASK } from "./limits";
import { normalizePath } from "@alembic/package-contract";
import { pageName } from "@/lib/page-name";
import { queueAssistantJob } from "@/lib/assistant-jobs";
import { chapterTitles } from "@/lib/chapter-titles";
import { stopwatch } from "@/lib/slow-log";
import { privateFilePathsAtHead } from "@/lib/private-files-head";

/**
 * Done from the studio's side panel (`panel=1` in the form; owner 2026-12-04): refresh what is on screen instead of
 * redirecting. A redirect from the panel went to the assistant page, which redirected again to the page under the panel,
 * and the browser kept the button busy about a minute after the server had answered in 3.5 s. True when it handled it.
 */
function stayInPanel(packageId: string, formData: FormData): boolean {
  if (formData.get("panel") !== "1") return false;
  revalidatePath(`/workspace/${packageId}`, "layout");
  return true;
}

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

/**
 * Ask the assistant (C4): a waiting job the orchestrator starts; paid by the person who asks, at most the one ceiling
 * for a job (or their free credit when lower; owner 2026-12-01). A `size` an older form still sends is ignored.
 */
export async function startAssistantAction(formData: FormData): Promise<void> {
  const packageId = String(formData.get("packageId") ?? "");
  const task = String(formData.get("task") ?? "").trim();
  const { user, ok } = await editor(packageId);
  if (!ok) return back(packageId, "Only the course's editors can ask the assistant.");
  if (!task) return back(packageId, "Say what the assistant should do.");
  if (task.length > MAX_TASK) return back(packageId, `Please keep the request under ${MAX_TASK} characters.`);
  // Context, never a fence (owner 2026-12-05: "the agent should be granted the access to the whole course package all
  // the time"): the assistant works on the whole course; the page the person has open, and the passage they selected
  // in it, tell it what "this" means.
  let path: string | null = null;
  try { path = formData.get("path") ? normalizePath(String(formData.get("path"))) : null; } catch { path = null; }
  const passage = path ? String(formData.get("passage") ?? "").slice(0, 3000).trim() : "";
  const scoped = path
    ? `Context: the teacher has ${pageName(path)} (${path}) open${passage ? ` and selected this passage in it:\n«${passage}»` : "."}\n\n${task}`
    : task;
  const refused = await queueJob(packageId, user.id, scoped);
  if (refused) return back(packageId, refused);
  revalidatePath(`/workspace/${packageId}/assistant`);
  if (stayInPanel(packageId, formData)) return;
  back(packageId, undefined, String(formData.get("from") ?? "") || null);
}

/** Queue a job for the course (the orchestrator starts it): null, or why it can't be. */
const queueJob = queueAssistantJob;

/**
 * Start one of the course type's tasks (D5/D6): the person picks it by name; the job gets the definition's
 * instruction, under the same one ceiling as any request (a task's own `size`, if it names one, is never read). The update task also answers the course's update offer.
 */
export async function startTaskAction(formData: FormData): Promise<void> {
  const packageId = String(formData.get("packageId") ?? "");
  const from = String(formData.get("from") ?? "") || null;
  const out = await startTask(packageId, formData);
  if ("refused" in out) return back(packageId, out.refused, from);
  if (stayInPanel(packageId, formData)) return;
  back(packageId, undefined, from);
}

/** What starting a task from Private → Files said: shown beside the control that started it (UI-3). */
export interface FilesTaskState { ok?: boolean; message?: string; at?: number }

/**
 * Start a task on one private file or folder (contract draft 18: scope `files`), from Private → Files: the same checks
 * and the same queue as any task, answered in place (never a redirect: the page under it only refreshes), so the
 * person sees at once that it started, or why it couldn't.
 */
export async function startFilesTaskAction(_prev: FilesTaskState, formData: FormData): Promise<FilesTaskState> {
  const packageId = String(formData.get("packageId") ?? "");
  formData.set("scope", "files");
  const out = await startTask(packageId, formData);
  if ("refused" in out) return { ok: false, message: out.refused, at: Date.now() };
  revalidatePath(`/workspace/${packageId}/course`);
  return { ok: true, message: `“${out.title}” started. The assistant is working on it and says what it did in Assistant.`, at: Date.now() };
}

/** Start a course-type task as the form asks: its title when it was queued, else why it couldn't be (nothing queued). */
async function startTask(packageId: string, formData: FormData): Promise<{ title: string } | { refused: string }> {
  const sw = stopwatch("start task");
  const { user, role, ok } = await editor(packageId);
  if (!ok) return { refused: "Only the course's editors can ask the assistant." };
  // The course's own type's tasks (a type this Alembic doesn't carry has none here).
  const def = await courseDefinition(packageId);
  sw.mark("definition");
  const task = def ? tasksFor(role, def).find((t) => t.id === formData.get("task")) : undefined;
  if (!task) return { refused: "That task isn't available to you in this course." };
  // Where it runs (owner 2026-12-01): one of the task's scopes; a chapter must be one of the course's own, a file or
  // folder one of its private files now.
  const scope = await taskScopeFrom(packageId, taskScopes(task), formData);
  sw.mark("scope");
  if (typeof scope === "string") return { refused: scope };
  // The job records which task it is (agent_jobs.task_id/task_source), so it is named by the task, not by its text.
  const refused = await queueJob(packageId, user.id, taskRequest(task, scope), typeTaskIdentity(task));
  sw.mark("queued");
  if (refused) return { refused };
  // The update's offer stays until the course records the release (it then goes by itself); while the job waits or
  // runs, Needs you says so. Stopping it before it runs leaves the offer as it was (round U, 2).
  revalidatePath(`/workspace/${packageId}/assistant`);
  sw.done();
  return { title: task.title };
}

/**
 * The scope a task start asks for, checked: one the task allows (none sent: the whole course when it allows that, as
 * before scopes; else its first scope) and, for a chapter, one of the course's chapters by its slug; for files (draft
 * 18), a private file (`private/files/…`) or folder (`private/files/<folder>/`) the course has now. A string: why it
 * can't start.
 */
async function taskScopeFrom(packageId: string, allowed: readonly TaskScopeId[], formData: FormData): Promise<TaskScope | string> {
  const asked = String(formData.get("scope") ?? "") || (allowed.includes("course") ? "course" : allowed[0]!);
  if (asked !== "course" && asked !== "chapter" && asked !== "files") return "That task can't run there.";
  if (!allowed.includes(asked)) {
    if (!allowed.includes("chapter") && !allowed.includes("course")) return "That task runs on a private file or folder: start it from Private → Files.";
    if (allowed.includes("chapter") && asked !== "chapter") return "That task runs on one chapter at a time: pick one.";
    return "That task runs on the whole course.";
  }
  if (asked === "course") return { kind: "course" };
  if (asked === "files") {
    const path = filesScopePath(formData.get("path"));
    if (path === null) return "Pick one of the course's private files or folders for that task.";
    const files = await privateFilePathsAtHead(packageId);
    if (files === null) return "The course's files can't be read right now; nothing was started. Try again in a few minutes.";
    const there = path.endsWith("/") ? files.some((f) => f.startsWith(path)) : files.includes(path);
    return there ? { kind: "files", path } : "That file or folder is no longer in the course (moved or deleted meanwhile); nothing was started.";
  }
  const slug = String(formData.get("chapter") ?? "");
  const chapter = (await chapterTitles(packageId)).find((c) => c.slug === slug);
  return chapter ? { kind: "chapter", slug: chapter.slug, title: chapter.title } : "Pick one of the course's chapters for that task.";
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
  // In the panel the job's own line says it was stopped (its summary), so no message is lost.
  if (stayInPanel(packageId, formData)) return;
  back(packageId, ran ? "Stopped. What it already handed in stays; nothing else will be changed." : "Stopped before it started: nothing was changed and nothing was spent.");
}
