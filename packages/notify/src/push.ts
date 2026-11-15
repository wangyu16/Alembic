/**
 * Web push for Needs you (C8, second half; docs/specs/v3/web-push-v3.md).
 *
 * A pure planner: given, per person, what is new in each course since that
 * course's last push (Needs-you items, and the person's own assistant
 * requests that ended), the last push time per course, now and the person's
 * time zone, it decides which notifications to send now.
 *
 * - At most one notification per course per hour, bundled ("3 things need you").
 * - None between 21:00 and 07:00 in the person's time zone: held (nothing is
 *   recorded), so the next pass after 07:00 sends them, bundled.
 * - Only items addressed to the person, or addressed to everyone in a kind
 *   the person may decide, count.
 * - The payload carries only kind words, the course title and an in-app
 *   address: never course text, a file name or a path (the lock screen is public).
 */
import type { NeedsYouKind } from "./digest";

export const PUSH_MIN_GAP_MS = 60 * 60_000;
export const QUIET_FROM_HOUR = 21;
export const QUIET_UNTIL_HOUR = 7;
/** The longest course title a notification shows. */
export const PUSH_TITLE_MAX = 80;

/** What one item says on a lock screen when it is the only one: the kind, never its text. */
export const PUSH_KIND_WORDS: Record<NeedsYouKind, string> = {
  approve: "something to approve",
  question: "a question from the assistant",
  "to-confirm": "something to confirm",
  problem: "a problem to fix",
  review: "something ready for your review",
  "edited-elsewhere": "a page changed outside Alembic",
  "both-changed": "two versions to choose between",
  suggestion: "a suggestion",
  update: "an update available",
  ready: "ready to publish",
  credit: "AI credit running low",
  "method-version": "course checks that can be updated",
  reconnect: "please reconnect your GitHub account",
};

export type PushEvent =
  | {
      source: "item";
      kind: NeedsYouKind;
      /** When the item was raised (ISO). */
      at: string;
      /** The item names this person (rather than everyone on the course). */
      addressedToMe: boolean;
      /** The person's role may decide this kind. */
      canDecide: boolean;
    }
  | {
      source: "job";
      /** The person's own assistant request ended. */
      status: "done" | "failed";
      at: string;
    };

export interface PushCourse {
  packageId: string;
  title: string;
  /** The last push for this person and course (ISO), or null: the hourly limit counts from it. */
  lastPushAt: string | null;
  /** The newest event an earlier push covered (ISO), or when the person turned push on; only later events count. */
  since: string | null;
  /** What happened in the course (events at or before `since` are ignored). */
  events: PushEvent[];
}

export interface PushPlanInput {
  userId: string;
  /** IANA time zone, e.g. "America/Chicago"; an unknown one counts as UTC. */
  timeZone: string;
  now: Date;
  courses: PushCourse[];
}

/** What the device receives (encrypted on the way). Nothing else goes in it. */
export interface PushPayload {
  title: string;
  body: string;
  /** An in-app address: /workspace/<id>/course#panel=needs-you or …#panel=assistant. */
  url: string;
  /** One notification per course on the device: a newer one replaces it. */
  tag: string;
}

export interface PushSend {
  userId: string;
  packageId: string;
  /** The newest event this covers; the next pass looks only after it. */
  through: string;
  payload: PushPayload;
}

export interface PushHold {
  packageId: string;
  reason: "quiet-hours" | "hourly-limit";
  /** The earliest it can go (ISO). */
  until: string;
}

export interface PushPlan {
  send: PushSend[];
  held: PushHold[];
}

const hourFormats = new Map<string, Intl.DateTimeFormat | null>();
function hourFormat(tz: string): Intl.DateTimeFormat | null {
  if (!tz || tz.length > 64) return null;
  let f = hourFormats.get(tz);
  if (f === undefined) {
    try { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }); } catch { f = null; }
    if (hourFormats.size < 1000) hourFormats.set(tz, f);
  }
  return f;
}

/** Whether `tz` is a time zone this runtime knows. */
export function isTimeZone(tz: string): boolean {
  return hourFormat(tz) !== null;
}

/** The local hour (0–23) at `at` in `tz` (UTC when unknown). */
export function localHour(at: Date, tz: string): number {
  const parts = (hourFormat(tz) ?? hourFormat("UTC")!).formatToParts(at);
  return Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
}

export function inQuietHours(at: Date, tz: string): boolean {
  const h = localHour(at, tz);
  return h >= QUIET_FROM_HOUR || h < QUIET_UNTIL_HOUR;
}

/** The first moment at or after `at` outside quiet hours (to the minute; follows clock changes). */
export function quietHoursEnd(at: Date, tz: string): Date {
  let t = new Date(at.getTime());
  // Step by quarter hours (time zones are offset by multiples of 15 minutes), at most a day ahead.
  for (let i = 0; i < 4 * 24 && inQuietHours(t, tz); i++) {
    t = new Date(Math.floor(t.getTime() / 900_000) * 900_000 + 900_000);
  }
  return t;
}

/** Whether an event counts for this person (as the spec and the email decide). */
export function counts(e: PushEvent): boolean {
  return e.source === "job" || e.addressedToMe || e.canDecide;
}

/** A course title fit for a lock screen: one line, no control characters, bounded. */
export function cleanTitle(title: string): string {
  // eslint-disable-next-line no-control-regex
  const t = title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return "Your course";
  return t.length > PUSH_TITLE_MAX ? `${t.slice(0, PUSH_TITLE_MAX - 1).trimEnd()}…` : t;
}

/** The words for a bundle: kinds and counts only. */
export function pushWords(events: PushEvent[]): { body: string; panel: "needs-you" | "assistant" } {
  const items = events.filter((e): e is Extract<PushEvent, { source: "item" }> => e.source === "item");
  const jobs = events.filter((e): e is Extract<PushEvent, { source: "job" }> => e.source === "job");
  const parts: string[] = [];
  if (items.length === 1) parts.push(PUSH_KIND_WORDS[items[0]!.kind]);
  else if (items.length > 1) parts.push(`${items.length} things need you`);
  if (jobs.length) parts.push(jobs.some((j) => j.status === "done") ? "the assistant finished" : "the assistant couldn't finish");
  return { body: parts.join(" · "), panel: items.length ? "needs-you" : "assistant" };
}

export function pushUrl(packageId: string, panel: "needs-you" | "assistant"): string {
  return `/workspace/${encodeURIComponent(packageId)}/course#panel=${panel}`;
}

/** Decide what to send to one person now. */
export function planPush(input: PushPlanInput): PushPlan {
  const plan: PushPlan = { send: [], held: [] };
  const now = input.now;
  const quiet = inQuietHours(now, input.timeZone);
  for (const course of input.courses) {
    const since = course.since ? Date.parse(course.since) : -Infinity;
    const events = course.events.filter((e) => counts(e) && Date.parse(e.at) > since && Date.parse(e.at) <= now.getTime());
    if (!events.length) continue;
    const nextAllowed = course.lastPushAt ? Date.parse(course.lastPushAt) + PUSH_MIN_GAP_MS : -Infinity;
    if (now.getTime() < nextAllowed) {
      plan.held.push({ packageId: course.packageId, reason: "hourly-limit", until: new Date(nextAllowed).toISOString() });
      continue;
    }
    if (quiet) {
      plan.held.push({ packageId: course.packageId, reason: "quiet-hours", until: quietHoursEnd(now, input.timeZone).toISOString() });
      continue;
    }
    const { body, panel } = pushWords(events);
    // The newest event's own timestamp, unchanged (the database keeps microseconds; a rounded one would let it count again).
    const through = events.reduce((a, e) => (Date.parse(e.at) > Date.parse(a.at) || (Date.parse(e.at) === Date.parse(a.at) && e.at > a.at) ? e : a)).at;
    plan.send.push({
      userId: input.userId,
      packageId: course.packageId,
      through,
      payload: { title: cleanTitle(course.title), body, url: pushUrl(course.packageId, panel), tag: `course:${course.packageId}` },
    });
  }
  return plan;
}
