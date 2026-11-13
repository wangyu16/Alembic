/**
 * Monitoring (C9; docs/specs/v3/monitoring-v3.md): the signals' thresholds, their evaluation (pure), and the operator
 * emails. The database computes the raw numbers (`monitor_signals`, migration 0090) and keeps the episodes
 * (`monitor_record`); the worker and the operator page share this file so they always agree on the colour.
 */
import { esc, type Email } from "./mailer";

export type SignalState = "green" | "amber" | "red";

/** What `monitor_signals()` returns (numbers may arrive as strings through PostgREST bigint handling). */
export interface RawSignals {
  worker_age_s: number | string | null;
  write_queue_waiting: number | string | null;
  write_queue_oldest_s: number | string | null;
  github_failed_1h: number | string | null;
  gateway_pending: number | string | null;
  gateway_oldest_s: number | string | null;
  publish_failed_24h: number | string | null;
  agent_overdue: number | string | null;
  agent_overdue_oldest_s: number | string | null;
  orphan_holds: number | string | null;
  orphan_hold_oldest_s: number | string | null;
}

export type SignalName = "worker" | "save_queue" | "github_pushes" | "ai_charges" | "publish" | "assistant_jobs" | "credit_holds";

export interface SignalReading {
  signal: SignalName;
  label: string;
  /** A plain description of the value, e.g. "3 waiting, oldest 12 min". */
  value: string;
  state: SignalState;
  /** What amber and red mean for this signal, in plain words. */
  rule: string;
}

const MIN = 60;
const HOUR = 3600;

/**
 * The thresholds (monitoring-v3 §2). A value at or above `amber` is amber, at or above `red` is red. Ages in seconds.
 * WORKER_RED_S is also the line /api/health answers 503 at.
 */
export const THRESHOLDS = {
  workerAgeS: { amber: 3 * MIN, red: 10 * MIN },
  saveQueueOldestS: { amber: 5 * MIN, red: 30 * MIN },
  githubFailed1h: { amber: 1, red: 5 },
  gatewayOldestS: { amber: 15 * MIN, red: HOUR },
  publishFailed24h: { amber: 1, red: 3 },
  /** Any assistant job past its limit is amber; one still running this long after its start is red. */
  agentOverdueOldestS: { red: 3 * HOUR },
  /** Any hold the sweep missed is amber; one missed this long is red. */
  orphanHoldOldestS: { red: 6 * HOUR },
} as const;

export const WORKER_RED_S = THRESHOLDS.workerAgeS.red;

const num = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** "45 s", "12 min", "3 h 5 min", "2 days". */
export function age(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < MIN) return `${s} s`;
  if (s < HOUR) return `${Math.floor(s / MIN)} min`;
  if (s < 48 * HOUR) {
    const h = Math.floor(s / HOUR);
    const m = Math.floor((s % HOUR) / MIN);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  return `${Math.floor(s / (24 * HOUR))} days`;
}

const level = (v: number | null, t: { amber: number; red: number }): SignalState =>
  v === null ? "green" : v >= t.red ? "red" : v >= t.amber ? "amber" : "green";

/** Evaluate every signal. Pure: same numbers, same colours. */
export function evaluateSignals(raw: RawSignals): SignalReading[] {
  const worker = num(raw.worker_age_s);
  const qWaiting = num(raw.write_queue_waiting) ?? 0;
  const qOldest = num(raw.write_queue_oldest_s);
  const gh = num(raw.github_failed_1h) ?? 0;
  const gwPending = num(raw.gateway_pending) ?? 0;
  const gwOldest = num(raw.gateway_oldest_s);
  const pub = num(raw.publish_failed_24h) ?? 0;
  const agN = num(raw.agent_overdue) ?? 0;
  const agOldest = num(raw.agent_overdue_oldest_s);
  const hlN = num(raw.orphan_holds) ?? 0;
  const hlOldest = num(raw.orphan_hold_oldest_s);
  const T = THRESHOLDS;
  return [
    {
      signal: "worker",
      label: "Background worker",
      // Never seen: as bad as gone (nothing saves, publishes or sends).
      value: worker === null ? "never seen" : `last seen ${age(worker)} ago`,
      state: worker === null ? "red" : level(worker, T.workerAgeS),
      rule: `amber after ${age(T.workerAgeS.amber)} without a sign of life, red after ${age(T.workerAgeS.red)}`,
    },
    {
      signal: "save_queue",
      label: "Saving to courses",
      value: qWaiting === 0 ? "nothing waiting" : `${qWaiting} waiting${qOldest === null ? "" : `, oldest due for ${age(qOldest)}`}`,
      state: level(qOldest, T.saveQueueOldestS),
      rule: `amber when a due change has waited ${age(T.saveQueueOldestS.amber)}, red at ${age(T.saveQueueOldestS.red)}`,
    },
    {
      signal: "github_pushes",
      label: "Changes made on GitHub",
      value: gh === 0 ? "none failing" : `${gh} failing in the last hour`,
      state: level(gh, T.githubFailed1h),
      rule: `amber at ${T.githubFailed1h.amber} failing in an hour, red at ${T.githubFailed1h.red}`,
    },
    {
      signal: "ai_charges",
      label: "AI charges waiting to be recorded",
      value: gwPending === 0 ? "none" : `${gwPending} waiting${gwOldest === null ? "" : `, oldest ${age(gwOldest)}`}`,
      state: level(gwOldest, T.gatewayOldestS),
      rule: `amber when one has waited ${age(T.gatewayOldestS.amber)}, red at ${age(T.gatewayOldestS.red)}`,
    },
    {
      signal: "publish",
      label: "Publish",
      value: pub === 0 ? "no failures in 24 h" : `${pub} failed in 24 h`,
      state: level(pub, T.publishFailed24h),
      rule: `amber at ${T.publishFailed24h.amber} failure in 24 h, red at ${T.publishFailed24h.red}`,
    },
    {
      signal: "assistant_jobs",
      label: "Assistant requests past their time limit",
      value: agN === 0 ? "none" : `${agN}${agOldest === null ? "" : `, oldest started ${age(agOldest)} ago`}`,
      state: agN === 0 ? "green" : agOldest !== null && agOldest >= T.agentOverdueOldestS.red ? "red" : "amber",
      rule: `amber when one runs past its limit, red when one started ${age(T.agentOverdueOldestS.red)} ago`,
    },
    {
      signal: "credit_holds",
      label: "AI credit held for ended requests",
      value: hlN === 0 ? "none" : `${hlN}${hlOldest === null ? "" : `, oldest idle ${age(hlOldest)}`}`,
      state: hlN === 0 ? "green" : hlOldest !== null && hlOldest >= T.orphanHoldOldestS.red ? "red" : "amber",
      rule: `amber when the clean-up missed one, red when one is idle ${age(T.orphanHoldOldestS.red)}`,
    },
  ];
}

/** The worst state of a set (green < amber < red). */
export function worst(states: readonly SignalState[]): SignalState {
  return states.includes("red") ? "red" : states.includes("amber") ? "amber" : "green";
}

/** An episode the database says is owed an email (`monitor_record`). */
export interface EpisodeChange {
  id: number | string;
  signal: string;
  change: "opened" | "closed";
  opened_at: string;
  closed_at: string | null;
  open_value: string | null;
}

const LABELS: Record<string, string> = {
  worker: "Background worker",
  save_queue: "Saving to courses",
  github_pushes: "Changes made on GitHub",
  ai_charges: "AI charges waiting to be recorded",
  publish: "Publish",
  assistant_jobs: "Assistant requests past their time limit",
  credit_holds: "AI credit held for ended requests",
  database: "Database",
  monitor: "The health check itself",
};
export const signalLabel = (s: string): string => LABELS[s] ?? s;

/** The operator email for one episode change: one when it begins, one when it ends. */
export function buildAlertEmail(e: EpisodeChange, to: string, healthUrl: string): Email {
  const label = signalLabel(e.signal);
  const opened = new Date(e.opened_at);
  const subject = e.change === "opened" ? `Alembic: ${label} needs attention` : `Alembic: ${label} is back to normal`;
  const lines = e.change === "opened"
    ? [`${label} turned red at ${opened.toISOString().replace("T", " ").slice(0, 16)} UTC.`, ...(e.open_value ? [`Now: ${e.open_value}.`] : [])]
    : [`${label} is back to normal.`, `The problem began ${opened.toISOString().replace("T", " ").slice(0, 16)} UTC and lasted ${age(((e.closed_at ? new Date(e.closed_at).getTime() : Date.now()) - opened.getTime()) / 1000)}.`];
  lines.push("", `Details: ${healthUrl}`, "", "You get one email when a problem begins and one when it ends.");
  const html = lines.filter((l) => l !== "").map((l) => l.startsWith("Details: ")
    ? `<p><a href="${esc(healthUrl)}">Open the health page</a></p>`
    : `<p>${esc(l)}</p>`);
  return { to, subject, text: lines.join("\n"), html: html.join("\n"), idempotencyKey: `monitor:${e.id}:${e.change}:${to}` };
}
