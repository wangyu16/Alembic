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
  /** Saves that ended failed in 24 h (audit round 2 LOW-4). */
  write_queue_failed_24h?: number | string | null;
  /** Assistant requests waiting to start, and the oldest's wait (LOW-4). */
  agent_starting?: number | string | null;
  agent_starting_oldest_s?: number | string | null;
  /** Rows of the ledger's ledger_problems (0091; only from 0092's monitor_signals). */
  ledger_problems?: number | string | null;
  /** Open setup problems on Alembic's side, and their kinds (only from 0100's monitor_signals). */
  setup_problems?: number | string | null;
  setup_problem_kinds?: string[] | null;
  /** The nightly backup (only from 0101's monitor_signals): since the newest good run (null: never), its size, and the
   *  newest run's error when it failed after it. */
  backup_age_s?: number | string | null;
  backup_last_bytes?: number | string | null;
  backup_last_error?: string | null;
}

/** What the evaluation needs to know besides the numbers. */
export interface SignalOptions {
  /** This server is meant to have nightly backups (production: ALEMBIC_BACKUPS_EXPECTED=1); "never backed up" is red. */
  backupsExpected?: boolean;
}

/** ALEMBIC_BACKUPS_EXPECTED=1 in the environment (the web and the worker read it the same way). */
export const backupsExpectedFromEnv = (env: Record<string, string | undefined>): boolean => env["ALEMBIC_BACKUPS_EXPECTED"] === "1";

export type SignalName = "worker" | "save_queue" | "save_failed" | "github_pushes" | "ai_charges" | "publish" | "assistant_jobs"
  | "assistant_waiting" | "credit_holds" | "ledger" | "setup" | "backup";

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
  /** One failed save is one course's problem (amber); several in a day point at Alembic (red). */
  saveFailed24h: { amber: 1, red: 3 },
  githubFailed1h: { amber: 1, red: 5 },
  gatewayOldestS: { amber: 15 * MIN, red: HOUR },
  publishFailed24h: { amber: 1, red: 3 },
  /** Any assistant job past its limit is amber; one still running this long after its start is red. */
  agentOverdueOldestS: { red: 3 * HOUR },
  /**
   * A request waiting to start: amber past one job's whole run (a full sandbox has turned over by then), red past the
   * longest wait for a resting sandbox (the orchestrator's REST_LIMITS.waitMs, 2 h) + 15 min, when it should have ended.
   */
  agentStartingOldestS: { amber: 40 * MIN, red: 2 * HOUR + 15 * MIN },
  /** Any hold the sweep missed is amber; one missed this long is red. */
  orphanHoldOldestS: { red: 6 * HOUR },
  /** The nightly backup (S6): one missed night is amber (26 h: a day and the job's slack), two are red. */
  backupAgeS: { amber: 26 * HOUR, red: 50 * HOUR },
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

/** "850 KB", "12.3 MB". */
function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** What each kind of setup problem (0100's setup_problems) means, for the operator. */
export const SETUP_PROBLEM_WORDS: Record<string, string> = {
  course_template: "new courses can't be made: the course template repository can't be reached (it must be public and a template)",
  publish_template: "courses can't be published for the first time: the publish template repository can't be reached (it must be public and a template)",
};

const level = (v: number | null, t: { amber: number; red: number }): SignalState =>
  v === null ? "green" : v >= t.red ? "red" : v >= t.amber ? "amber" : "green";

/** Evaluate every signal. Pure: same numbers, same colours. */
export function evaluateSignals(raw: RawSignals, opts: SignalOptions = {}): SignalReading[] {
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
  const qFailed = num(raw.write_queue_failed_24h) ?? 0;
  const stN = num(raw.agent_starting) ?? 0;
  const stOldest = num(raw.agent_starting_oldest_s);
  const lp = num(raw.ledger_problems) ?? 0;
  const sp = num(raw.setup_problems) ?? 0;
  const spKinds = Array.isArray(raw.setup_problem_kinds) ? raw.setup_problem_kinds.filter((k): k is string => typeof k === "string") : [];
  const T = THRESHOLDS;
  const bkAge = num(raw.backup_age_s);
  const bkBytes = num(raw.backup_last_bytes);
  const bkError = typeof raw.backup_last_error === "string" && raw.backup_last_error ? raw.backup_last_error.slice(0, 200) : null;
  const backup: SignalReading = {
    signal: "backup",
    label: "Backup age",
    value: bkAge === null
      ? (opts.backupsExpected ? "never backed up" : "not set up on this server") + (bkError ? `; last try failed: ${bkError}` : "")
      : `last good ${age(bkAge)} ago${bkBytes === null ? "" : ` (${size(bkBytes)})`}${bkError ? `; the latest try failed: ${bkError}` : ""}`,
    // A failed try after a good one is worth watching even while the good one is fresh.
    state: bkAge === null
      ? (opts.backupsExpected ? "red" : "green")
      : worst([level(bkAge, T.backupAgeS), bkError ? "amber" : "green"]),
    rule: "amber after 26 h without a good nightly backup (or when the latest try failed), red after 50 h",
  };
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
      signal: "save_failed",
      label: "Changes that couldn't be saved",
      value: qFailed === 0 ? "none in 24 h" : `${qFailed} in 24 h`,
      state: level(qFailed, T.saveFailed24h),
      rule: `amber at ${T.saveFailed24h.amber} in 24 h, red at ${T.saveFailed24h.red}`,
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
      signal: "assistant_waiting",
      label: "Assistant requests waiting to start",
      value: stN === 0 ? "none" : `${stN}${stOldest === null ? "" : `, oldest waiting ${age(stOldest)}`}`,
      state: level(stN === 0 ? null : stOldest, T.agentStartingOldestS),
      rule: `amber when one has waited ${age(T.agentStartingOldestS.amber)}, red at ${age(T.agentStartingOldestS.red)}`,
    },
    {
      signal: "credit_holds",
      label: "AI credit held for ended requests",
      value: hlN === 0 ? "none" : `${hlN}${hlOldest === null ? "" : `, oldest idle ${age(hlOldest)}`}`,
      state: hlN === 0 ? "green" : hlOldest !== null && hlOldest >= T.orphanHoldOldestS.red ? "red" : "amber",
      rule: `amber when the clean-up missed one, red when one is idle ${age(T.orphanHoldOldestS.red)}`,
    },
    {
      signal: "ledger",
      label: "Credit problems to look at",
      // Things the ledger couldn't do on its own (e.g. the month-end run), listed on the credit page.
      value: lp === 0 ? "none" : `${lp} on the credit page`,
      state: lp > 0 ? "red" : "green",
      rule: "red when the credit records note something they couldn't do on their own",
    },
    {
      signal: "setup",
      label: "Setup problems",
      // Found by the template check (at start and every few hours) or by a course that couldn't be made because of it.
      value: sp === 0 ? "none" : spKinds.length ? spKinds.map((k) => SETUP_PROBLEM_WORDS[k] ?? k).join("; ") : `${sp} open`,
      state: sp > 0 ? "red" : "green",
      rule: "red when something Alembic is set up with can't be reached (until it is found fixed)",
    },
    backup,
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
  /** Who was already told of this change (audit round 2 LOW-2: each recipient is emailed once). */
  told?: string[] | null;
  /** Since when this change is owed: the "opened" email's first attempt, or the episode's end. */
  attempted_at?: string | null;
}

const LABELS: Record<string, string> = {
  worker: "Background worker",
  save_queue: "Saving to courses",
  save_failed: "Changes that couldn't be saved",
  github_pushes: "Changes made on GitHub",
  ai_charges: "AI charges waiting to be recorded",
  publish: "Publish",
  assistant_jobs: "Assistant requests past their time limit",
  assistant_waiting: "Assistant requests waiting to start",
  credit_holds: "AI credit held for ended requests",
  ledger: "Credit problems to look at",
  setup: "Setup problems",
  backup: "Backup age",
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
