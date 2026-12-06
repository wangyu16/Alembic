/**
 * Where an assistant job's changes are now, for its report (G9 re-check). A hand-in's registry row says `queued` once
 * it is in the course's write queue, and copies the queue's outcome only when the assistant asks about it
 * (`changesetStatus`), which it no longer does after it ended: a change that landed later stayed `queued` there for
 * good, and the report kept saying it was on its way. So a queued change is read through its queue row.
 */

export type ChangeRow = { job_id: string; status: string; queue_row_id?: string | null };
export type ChangeState = "waiting" | "landed" | "not-in" | "other";

/** A report that says some of its changes were waiting when it was written (the assistant's own words, so loosely). */
export const SAYS_WAITING = /\b(queued|pending|typing|isn['’]t saved yet|not saved yet|goes in once|wait(?:s|ing) (?:for|until))\b/i;

/** One change's state now: the registry's, or for one in the queue, the queue row's (`queue`: row id → status). */
export function changeState(c: ChangeRow, queue: ReadonlyMap<string, string>): ChangeState {
  let s = c.status;
  if (s === "queued" && c.queue_row_id) {
    const q = queue.get(c.queue_row_id);
    if (q === "done") s = "done";
    else if (q === "refused" || q === "failed" || q === "bounced") s = "refused";
  }
  if (s === "pending" || s === "queued") return "waiting";
  if (s === "done") return "landed";
  if (s === "refused" || s === "failed") return "not-in";
  return "other";
}

export type JobChanges = { landed: number; waiting: number; notIn: number };

export function jobChanges(job: string, changes: ReadonlyArray<ChangeRow>, queue: ReadonlyMap<string, string>): JobChanges {
  const out: JobChanges = { landed: 0, waiting: 0, notIn: 0 };
  for (const c of changes) {
    if (c.job_id !== job) continue;
    const s = changeState(c, queue);
    if (s === "landed") out.landed++;
    else if (s === "waiting") out.waiting++;
    else if (s === "not-in") out.notIn++;
  }
  return out;
}

/**
 * Alembic's own line under a finished report, from the changes as they are now (the report is the assistant's words,
 * written when it ended): still on the way, some didn't go in, or all saved since (only said when the report spoke of
 * waiting). Null: nothing to add.
 */
export function afterReportLine(c: JobChanges, summary: string | null): { text: string; tone: "muted" | "ok" | "warn" } | null {
  if (c.waiting > 0) {
    return { tone: "muted", text: `${c.waiting === 1 ? "One of its changes is" : `${c.waiting} of its changes are`} still on the way into the course (someone may be typing in those pages; they go in once they pause). This updates by itself.` };
  }
  if (c.notIn > 0) {
    return { tone: "warn", text: `${c.notIn === 1 ? "One of its changes" : `${c.notIn} of its changes`} didn't go into the course${c.landed ? `; the other${c.landed === 1 ? " is" : "s are"} saved` : ""}. History shows what is in each page.` };
  }
  if (c.landed > 0 && summary && SAYS_WAITING.test(summary)) {
    return { tone: "ok", text: "Since this report: all its changes are saved in the course." };
  }
  return null;
}
