/**
 * What the assistant's live panel says while it works (G9 critic 4: for about five minutes the only line was "The
 * assistant started."): how long it has been working, and the latest step the job reported with how long ago, so a
 * quiet stretch reads as work in progress rather than a stall. Pure.
 */
export type LiveEvent = { kind: string; payload: { text?: unknown } | null; at: string };

const mins = (ms: number) => Math.floor(ms / 60_000);
export const minutesWords = (n: number) => (n < 1 ? "less than a minute" : n === 1 ? "1 min" : `${n} min`);

/** "4 min so far · 2 changes saved" (beside "Working…"), and the latest reported step ("Latest step, 3 min ago: …"). */
export function liveProgress(i: { startedAt: string; now: Date; events: readonly LiveEvent[]; landed: number }): { working: string; latest: string | null } {
  const elapsed = mins(i.now.getTime() - new Date(i.startedAt).getTime());
  const working = `${minutesWords(elapsed)} so far${i.landed ? ` · ${i.landed} change${i.landed === 1 ? "" : "s"} saved` : ""}`;
  const newest = [...i.events].sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!newest) return { working, latest: null };
  const text = String(newest.payload?.text ?? "").trim().slice(0, 300) || newest.kind;
  const ago = mins(i.now.getTime() - new Date(newest.at).getTime());
  return { working, latest: ago < 1 ? `Latest step: ${text}` : `Latest step, ${minutesWords(ago)} ago: ${text}` };
}
