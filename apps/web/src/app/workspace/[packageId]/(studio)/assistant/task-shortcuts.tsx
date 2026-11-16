import type { TaskDefinition } from "@alembic/package-contract";
import { SubmitButton } from "../../../submit-button";
import { startTaskAction } from "./actions";
import { taskSize } from "@alembic/package-contract";

/**
 * The course type's ready-made tasks (D6, workspace brief §12): named by the course type, started in one step at their
 * own size, the cost shown first as for any request. Secondary: folded under the request form.
 */
export function TaskShortcuts({ packageId, from, tasks, balance, open = false }: { packageId: string; from: string | null; tasks: TaskDefinition[]; balance: number; open?: boolean }) {
  if (!tasks.length) return null;
  return (
    <details className="panel mt-4 p-3 text-sm" open={open} data-testid="assistant-tasks">
      <summary className="summary-tap cursor-pointer font-medium">Ready-made tasks <span className="text-muted">({tasks.length})</span></summary>
      <ul className="mt-3 grid gap-3">
        {tasks.map((t) => {
          const size = taskSize(t.size);
          if (!size) return null; // a size this build doesn't know: not offered (never shown at another size's cost)
          const short = balance < size.hold;
          return (
            <li key={t.id} className="flex flex-wrap items-start justify-between gap-2 border-t border-edge pt-3 first:border-t-0 first:pt-0">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{t.title}</p>
                <p className="text-muted">{t.summary}</p>
                <p className="text-xs text-muted">{size.usually}; at most {size.hold}{short ? <span className="text-warn"> · you have {balance.toFixed(0)} free, not enough to start it (credit set aside for work in progress comes back when it ends)</span> : null}</p>
              </div>
              <form action={startTaskAction}>
                <input type="hidden" name="packageId" value={packageId} />
                <input type="hidden" name="task" value={t.id} />
                {from ? <input type="hidden" name="from" value={from} /> : null}
                <SubmitButton className="btn btn-ghost btn-sm" pending="Starting…" disabled={short}>Start</SubmitButton>
              </form>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
