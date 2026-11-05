/**
 * Web push for Needs you (C8, second half; docs/specs/v3/web-push-v3.md). Runs every
 * few minutes: reads what is new per person and course (push_pending), lets the pure
 * planner (@alembic/notify planPush) decide what goes now, records each push before it
 * leaves (push_claim: at most one per course per hour, even with two workers), and sends
 * it, encrypted per the Web Push standard, to each of the person's devices. A device the
 * push service no longer knows (404/410) is dropped at once.
 *
 * Off when the VAPID keys aren't set.
 */
import webpush from "web-push";
import { planPush, type NeedsYouKind, type PushCourse, type PushEvent, type PushPayload } from "@alembic/notify";
import type { Rpc } from "./schedules";

export const PUSH_EVERY_MS = 5 * 60_000;
/** How long the push service keeps a notification for a device that is off. */
export const PUSH_TTL_SECONDS = 12 * 3600;

export interface Vapid { publicKey: string; privateKey: string; subject: string }

/** The VAPID keys and contact from the environment, or null (then push is off). */
export function vapidFromEnv(env: Record<string, string | undefined>): Vapid | null {
  const publicKey = env["VAPID_PUBLIC_KEY"]?.trim();
  const privateKey = env["VAPID_PRIVATE_KEY"]?.trim();
  const subject = env["VAPID_SUBJECT"]?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}

export interface Device { endpoint: string; p256dh: string; auth: string }

/** Sends one push; throws an error with `statusCode` when the push service refuses. */
export type PushSender = (device: Device, payload: string) => Promise<void>;

export function webPushSender(vapid: Vapid): PushSender {
  // Checks the keys' shape now, so a bad key is reported when the worker starts.
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  return async (device, payload) => {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      payload,
      { TTL: PUSH_TTL_SECONDS, urgency: "normal", vapidDetails: vapid, timeout: 15_000 },
    );
  };
}

interface Row {
  user_id: string; time_zone: string; package_id: string; course_title: string;
  last_push_at: string | null; since: string | null;
  source: "item" | "job"; kind: string; at: string; addressed_to_me: boolean; can_decide: boolean;
}

/** Rows from push_pending → one planner input per person. */
export function groupPending(rows: Row[]): Map<string, { timeZone: string; courses: PushCourse[] }> {
  const people = new Map<string, { timeZone: string; courses: Map<string, PushCourse> }>();
  for (const r of rows) {
    const person = people.get(r.user_id) ?? { timeZone: r.time_zone, courses: new Map<string, PushCourse>() };
    const course = person.courses.get(r.package_id)
      ?? { packageId: r.package_id, title: r.course_title, lastPushAt: r.last_push_at, since: r.since, events: [] };
    const event: PushEvent = r.source === "job"
      ? { source: "job", status: r.kind === "done" ? "done" : "failed", at: r.at }
      : { source: "item", kind: r.kind as NeedsYouKind, at: r.at, addressedToMe: r.addressed_to_me, canDecide: r.can_decide };
    course.events.push(event);
    person.courses.set(r.package_id, course);
    people.set(r.user_id, person);
  }
  return new Map([...people].map(([id, p]) => [id, { timeZone: p.timeZone, courses: [...p.courses.values()] }]));
}

/** The only fields a device receives. */
export function payloadJson(p: PushPayload): string {
  return JSON.stringify({ title: p.title, body: p.body, url: p.url, tag: p.tag });
}

export async function runPush(
  rpc: Rpc,
  deps: { send: PushSender; now?: Date; log?: (m: string) => void },
): Promise<number> {
  const now = deps.now ?? new Date();
  const log = deps.log ?? ((m: string) => console.log(`[alembic-worker] ${m}`));
  const rows = ((await rpc("push_pending")) ?? []) as Row[];
  let sent = 0;
  for (const [userId, person] of groupPending(rows)) {
    try {
      const plan = planPush({ userId, timeZone: person.timeZone, now, courses: person.courses });
      let devices: Device[] | null = null;
      for (const s of plan.send) {
        // Recorded first: the hourly limit holds even if sending fails half-way or another worker runs too.
        if ((await rpc("push_claim", { p_user: userId, p_package: s.packageId, p_through: s.through })) !== true) continue;
        devices ??= ((await rpc("push_devices", { p_user: userId })) ?? []) as Device[];
        const body = payloadJson(s.payload);
        for (const d of devices) {
          try {
            await deps.send(d, body);
            await rpc("push_device_ok", { p_endpoint: d.endpoint });
            sent++;
          } catch (e) {
            const status = (e as { statusCode?: number }).statusCode;
            if (status === 404 || status === 410) {
              await rpc("push_device_drop", { p_endpoint: d.endpoint });
              devices = devices.filter((x) => x.endpoint !== d.endpoint);
            } else {
              log(`push to one device failed (${status ?? (e as Error).message})`);
            }
          }
        }
      }
    } catch (e) {
      log(`push for one person failed: ${(e as Error).message}`); // the others still go; retried next pass
    }
  }
  return sent;
}

/** The push schedule, or null when the VAPID keys aren't set (then nothing is sent). */
export function pushSchedule(env: Record<string, string | undefined>, send?: PushSender): { name: string; everyMs: number; run: (rpc: Rpc) => Promise<number> } | null {
  const vapid = vapidFromEnv(env);
  if (!vapid) return null;
  let sender = send;
  if (!sender) {
    try { sender = webPushSender(vapid); } catch (e) {
      console.log(`[alembic-worker] needs-you-push off: the VAPID keys are not valid (${(e as Error).message})`);
      return null;
    }
  }
  return { name: "needs-you-push", everyMs: PUSH_EVERY_MS, run: (rpc) => runPush(rpc, { send: sender! }) };
}
