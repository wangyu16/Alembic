/**
 * A small local journal of usage the gateway couldn't write to the database
 * (ledger G8 round 2, L-B). A line is appended (and synced) before the first
 * retry; a "done" line once the usage is written. At startup the pending
 * entries are read, the file is compacted to them, and they are replayed
 * through the same record + charge path: idempotent, as gateway_usage is
 * unique per (job_id, call_id) and a row already there is never charged again
 * by the replay (the worker's gateway_capture_pending charges it).
 * Numbers only, never prompts. Each line carries `estimated` (G-1); a line
 * written before it existed reads as an estimate only if its call id is the
 * gateway's own fallback (`call_…`: no message id, so no reported usage).
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { UnrecordedUsage, UsageJournal } from "./gateway";

const keyOf = (e: { jobId: string; callId: string }) => `${e.jobId}\u0000${e.callId}`;

export function fileJournal(path: string): UsageJournal & { pending(): UnrecordedUsage[] } {
  mkdirSync(dirname(path), { recursive: true });
  const append = (line: object) => {
    const fd = openSync(path, "a", 0o600);
    try { writeSync(fd, JSON.stringify(line) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
  };
  return {
    add: (e) => append({ op: "add", ...e }),
    done: (e) => append({ op: "done", jobId: e.jobId, callId: e.callId }),
    /** What is still unrecorded; the file is rewritten to just that. */
    pending() {
      if (!existsSync(path)) return [];
      const open = new Map<string, UnrecordedUsage>();
      for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.trim()) continue;
        let o: { op?: string } & UnrecordedUsage;
        try { o = JSON.parse(line) as typeof o; } catch { continue; } // a torn last line (the process died mid-write)
        if (typeof o.jobId !== "string" || typeof o.callId !== "string") continue;
        if (o.op === "done") { open.delete(keyOf(o)); continue; }
        const { op: _op, ...e } = o;
        open.set(keyOf(e), { ...e, estimated: typeof e.estimated === "boolean" ? e.estimated : e.callId.startsWith("call_") });
      }
      const rest = [...open.values()];
      writeFileSync(path + ".tmp", rest.map((e) => JSON.stringify({ op: "add", ...e }) + "\n").join(""), { mode: 0o600 });
      renameSync(path + ".tmp", path);
      return rest;
    },
  };
}
