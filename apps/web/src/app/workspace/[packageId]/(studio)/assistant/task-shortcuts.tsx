import type { TaskDefinition } from "@alembic/package-contract";
import type { JobCredit } from "@/lib/job-credit";
import { SubmitButton } from "../../../submit-button";
import { startTaskAction } from "./actions";

/**
 * The course type's ready-made tasks (D6, workspace brief §12): named by the course type, started in one step, the
 * cost said first as for any request: the one line (owner 2026-12-01), the same for every task. Secondary: folded
 * under the request form.
 */
export function TaskShortcuts({ packageId, from, tasks, credit, open = false }: { packageId: string; from: string | null; tasks: TaskDefinition[]; credit: JobCredit; open?: boolean }) {
  if (!tasks.length) return null;
  const short = credit.limit === null;
  return (
    <details className="panel mt-4 p-3 text-sm" open={open} data-testid="assistant-tasks">
      <summary className="summary-tap cursor-pointer font-medium">Ready-made tasks <span className="text-muted">({tasks.length})</span></summary>
      <p className={`mt-2 text-xs ${short ? "text-warn" : "text-muted"}`}>{credit.line}{short ? <> <a className="underline" href="/workspace/credit">Add credit</a> (credit set aside for work in progress comes back when it ends)</> : null}</p>
      <ul className="mt-3 grid gap-3">
        {tasks.map((t) => (
          <li key={t.id} className="flex flex-wrap items-start justify-between gap-2 border-t border-edge pt-3 first:border-t-0 first:pt-0">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t.title}</p>
              <p className="text-muted">{t.summary}</p>
            </div>
            <form action={startTaskAction}>
              <input type="hidden" name="packageId" value={packageId} />
              <input type="hidden" name="task" value={t.id} />
              {from ? <input type="hidden" name="from" value={from} /> : null}
              <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…" disabled={short}>Start</SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </details>
  );
}
