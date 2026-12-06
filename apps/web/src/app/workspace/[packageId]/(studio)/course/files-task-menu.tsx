"use client";

import { useActionState } from "react";
import { SubmitButton } from "../../../submit-button";
import { startFilesTaskAction, type FilesTaskState } from "../assistant/actions";

/** One of the course type's tasks that may run on a private file or folder (scope `files`): its id and title. */
export type FileTask = { id: string; title: string; summary: string };

const TAP = "min-h-11 sm:min-h-9 pointer-coarse:min-h-11";

/**
 * The course type's file tasks for one private file or folder (contract draft 18, owner 2026-12-05), e.g. "Use as a
 * source": each a button named by the task's title, in one form (so a press shows "Starting…" at once and every button
 * waits until it is answered: UI-1). Starting one queues the job as any task does; the outcome shows right under it,
 * with the way to the assistant (UI-3). What the task does is the course type's: Alembic only names the path.
 */
export function FilesTaskMenu({ packageId, path, name, tasks }: { packageId: string; path: string; name: string; tasks: FileTask[] }) {
  const [state, action] = useActionState<FilesTaskState, FormData>(startFilesTaskAction, {});
  if (!tasks.length) return null;
  return (
    <div className="flex basis-full flex-col gap-1" data-testid="files-tasks" data-path={path}>
      <form action={action} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="packageId" value={packageId} />
        <input type="hidden" name="scope" value="files" />
        <input type="hidden" name="path" value={path} />
        {tasks.map((t) => (
          <SubmitButton key={t.id} name="task" value={t.id} pending="Starting…" className={`btn btn-ghost btn-sm ${TAP}`} title={`${t.summary} (${name})`}>
            {t.title}
          </SubmitButton>
        ))}
      </form>
      {state.message ? (
        <p key={state.at} className={`text-xs ${state.ok ? "text-ok" : "text-warn"}`} role="status" data-testid="files-task-outcome">
          {state.message}{state.ok ? <> <a className="underline" href={`/workspace/${encodeURIComponent(packageId)}/assistant`}>Open Assistant</a></> : null}
        </p>
      ) : null}
    </div>
  );
}
