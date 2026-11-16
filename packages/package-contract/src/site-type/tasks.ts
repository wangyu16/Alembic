/**
 * The type package's named tasks and the update offer (family SITE-TYPE-CONTRACT draft 14; Alembic
 * docs/specs/v3/course-type-upgrades.md, D5/D6). The definition declares the tasks; Alembic records which release
 * last worked on a course (`harness`) and offers the definition's `offer` task when that differs from the pinned
 * release. Alembic writes no task itself and can't order release names: "differs" is the whole rule. Pure.
 */
import { DEFAULT_SITE_TYPE, siteType } from "./index";
import type { AssistantRelease } from "./assistant-releases";
import type { SiteType, TaskDefinition } from "./schema";

export interface Harness { name: string; version: string }

const def0 = () => siteType(DEFAULT_SITE_TYPE).definition;

/** The definition's tasks a person in this role may start (`lead` tasks: the owner and deputy). */
export function tasksFor(role: string, def: SiteType = def0()): TaskDefinition[] {
  const lead = role === "owner" || role === "deputy";
  return (def.tasks ?? []).filter((t) => t.who !== "lead" || lead);
}

/** What a course records after a job of this release changed it: the type's name and the release's. */
export function harnessFor(release: AssistantRelease, def: SiteType = def0()): Harness {
  return { name: def.type, version: release.version };
}

/**
 * The task to offer this course, or null: the pinned release declares an offered task, and the course was last
 * worked on by another release (or by none Alembic recorded).
 */
export function updateOffer(recorded: Harness | undefined, release: AssistantRelease | null, def: SiteType = def0()): TaskDefinition | null {
  if (!release) return null;
  const task = (def.tasks ?? []).find((t) => t.offer);
  if (!task) return null;
  const now = harnessFor(release, def);
  return recorded && recorded.name === now.name && recorded.version === now.version ? null : task;
}

/** The job's request for a task: what the person picked, then the definition's instruction. */
export function taskRequest(task: TaskDefinition): string {
  return `Task from the course type: ${task.title}.\n\n${task.instruction}`;
}

/**
 * Where a ready-made task comes from (agent_jobs.task_source, migration 0099): the course type's definition, or (later)
 * an add-on. A job that isn't a ready-made task has neither a task id nor a source.
 */
export const TASK_SOURCES = ["type", "addon"] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

/**
 * The ready-made task's identity a job records when it is started from one (extension-seams-v3 §2), with its grant:
 * the task's (or add-on's) `tools`, recorded on the job as `grantedAgentTools(tools)` (none: every command).
 */
export interface TaskIdentity { taskId: string; source: TaskSource; tools?: readonly string[] }

/** A course-type task's identity (and its grant, when it names one). */
export function typeTaskIdentity(task: TaskDefinition): TaskIdentity {
  return { taskId: task.id, source: "type", ...(task.tools ? { tools: [...task.tools] } : {}) };
}

/**
 * The ready-made task's title when a job's request is one (as `taskRequest` wrote it), else null: what people see.
 * Only for jobs from before migration 0099, which recorded no task id: use `jobTaskTitle`.
 */
export function readyTaskTitle(request: string): string | null {
  return /^Task from the course type: ([^\n]+)\.\n\n/.exec(request)?.[1] ?? null;
}

/**
 * The title of the ready-made task a job ran, or null when it wasn't one. From the recorded identity (the course
 * type's task by id; an add-on's task is named by its add-on, so here only "a ready-made task"); a job from before
 * the identity was recorded falls back to reading its request.
 */
export function jobTaskTitle(
  job: { task: string; task_id?: string | null; task_source?: string | null },
  def: SiteType = def0(),
): string | null {
  if (job.task_id && job.task_source === "type") return (def.tasks ?? []).find((t) => t.id === job.task_id)?.title ?? readyTaskTitle(job.task) ?? "A ready-made task";
  if (job.task_id) return readyTaskTitle(job.task) ?? "A ready-made task";
  return readyTaskTitle(job.task);
}
