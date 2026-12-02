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

/**
 * A job's credits as people read them (owner 2026-12-01: the shown figure is the meter's, for every end): settled,
 * "12.3 credits"; ended but not settled yet, "12.3 credits so far (settling)"; running, "12.3 credits used so far".
 * `metered`: the meter's figure (null where it can't be read: the settled figure, else "credit being settled").
 */
export function jobCreditsText(j: { status: string; ended_at: string | null; settled_at: string | null; spent_credits: number | string }, metered: number | null | undefined): string {
  const m = metered === null || metered === undefined || !Number.isFinite(metered) ? null : metered;
  const fmt = (n: number) => `${n.toFixed(1)} credits`;
  if (!j.ended_at) return m === null ? "" : `${fmt(m)} used so far`;
  if (j.settled_at) return fmt(Math.max(m ?? 0, Number(j.spent_credits) || 0));
  return m === null ? "credit being settled (a few minutes)" : `${fmt(m)} so far (settling)`;
}

/** The job's own progress lines (`alembic progress`), oldest first: a growing list ("Chapter 5 Gases: checked", …). */
export function progressLines(events: ReadonlyArray<{ seq: number | string; kind: string; payload: unknown }>): Array<{ seq: number; text: string }> {
  return events
    .filter((e) => e.kind === "progress" && (e.payload as { line?: unknown } | null)?.line === true && typeof (e.payload as { text?: unknown }).text === "string")
    .map((e) => ({ seq: Number(e.seq), text: String((e.payload as { text: string }).text).slice(0, 300) }))
    .sort((a, b) => a.seq - b.seq);
}
