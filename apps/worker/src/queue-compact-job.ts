/**
 * The write queue's retention (migration 0104; queue-and-jobs-v3 §10): every 10 minutes, finished rows past their days
 * keep a small stub of their payload instead of the whole texts. At most QUEUE_RETENTION.maxCalls short calls per run;
 * a run that cleared something says how much.
 */
import { compactLogLine, compactQueue, QUEUE_RETENTION } from "@alembic/package-ops";
import type { Rpc, Schedule } from "./schedules";

export function queueCompactSchedule(log: (m: string) => void = (m) => console.log(`[alembic-worker] ${m}`)): Schedule {
  return {
    name: "queue-compact",
    everyMs: QUEUE_RETENTION.everyMs,
    run: async (rpc: Rpc) => {
      const r = await compactQueue(rpc);
      const line = compactLogLine(r);
      if (line) log(line);
      return undefined; // logged here, with the sizes (startSchedules logs bare numbers only)
    },
  };
}
