import { taskScopes, type TaskDefinition } from "@alembic/package-contract";
import type { JobCredit } from "@/lib/job-credit";
import { TaskStarter, type StarterChapter } from "./task-starter";

/**
 * The course type's ready-made tasks (D6, workspace brief §12): named by the course type, started in one step, the
 * cost said first as for any request: the one line (owner 2026-12-01), the same for every task. Secondary: folded
 * under the request form. A task that may run on one chapter or the whole course lets the person pick (`TaskStarter`).
 */
export function TaskShortcuts({ packageId, from, tasks, credit, chapters = [], here = null, unit = "chapter", open = false, panel = false }: {
  packageId: string; from: string | null; panel?: boolean; tasks: TaskDefinition[]; credit: JobCredit;
  /** The course's chapters (its units), for a task that may run on one. */
  chapters?: readonly StarterChapter[];
  /** The chapter of the page the assistant was opened from, if any (picked already). */
  here?: string | null;
  unit?: string; open?: boolean;
}) {
  // A task that runs only on a private file or folder (scope `files`) starts from Private → Files, not here.
  const here_ = tasks.map((t) => ({ t, scopes: taskScopes(t).filter((s): s is "chapter" | "course" => s !== "files") })).filter((x) => x.scopes.length);
  if (!here_.length) return null;
  const short = credit.limit === null;
  return (
    <details className="panel mt-4 p-3 text-sm" open={open} data-testid="assistant-tasks">
      <summary className="summary-tap cursor-pointer font-medium">Ready-made tasks <span className="text-muted">({here_.length})</span></summary>
      <p className={`mt-2 text-xs ${short ? "text-warn" : "text-muted"}`}>{credit.line}{short ? <> <a className="underline" href="/workspace/credit">Add credit</a> (credit set aside for work in progress comes back when it ends)</> : null}</p>
      <ul className="mt-3 grid gap-3">
        {here_.map(({ t, scopes }) => (
          <li key={t.id} className="border-t border-edge pt-3 first:border-t-0 first:pt-0">
            <TaskStarter packageId={packageId} from={from} panel={panel} short={short} chapters={chapters} here={here} unit={unit}
              task={{ id: t.id, title: t.title, summary: t.summary, scopes }} />
          </li>
        ))}
      </ul>
    </details>
  );
}
