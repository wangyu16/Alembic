import "server-only";
/**
 * A server render or action that takes long says where its time went (owner 2026-12-04: a Start from the course home's
 * assistant panel stayed "Starting…" about a minute while the job had already been queued). Marks are cheap; only a
 * run at or past SLOW_MS writes one line to the server log, with each mark's time since the start. Nothing about the
 * person or the course's content is logged, only step names and milliseconds.
 */
export const SLOW_MS = 3_000;

export function stopwatch(name: string): { mark(label: string): void; done(): void } {
  const t0 = Date.now();
  const marks: Array<[string, number]> = [];
  return {
    mark(label) { if (marks.length < 40) marks.push([label, Date.now() - t0]); },
    done() {
      const ms = Date.now() - t0;
      if (ms >= SLOW_MS) console.log(`[slow] ${name} ${ms} ms: ${marks.map(([l, t]) => `${l}@${t}`).join(" ")}`);
    },
  };
}
