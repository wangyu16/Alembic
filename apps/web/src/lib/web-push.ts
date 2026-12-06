/**
 * Web push for Needs you (C8; docs/specs/v3/web-push-v3.md): the shapes the settings
 * switch saves, checked before they reach the database (which checks them again).
 */

/** Remembers this browser's device address so signing out here turns its notifications off. */
export const PUSH_DEVICE_COOKIE = "alembic_push_device";

export interface PushDevice { endpoint: string; p256dh: string; auth: string; timeZone: string }

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/** A browser's push subscription as the switch sends it, or null when it isn't one. */
export function parsePushDevice(v: unknown): PushDevice | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const endpoint = typeof o["endpoint"] === "string" ? o["endpoint"] : "";
  const p256dh = typeof o["p256dh"] === "string" ? o["p256dh"] : "";
  const auth = typeof o["auth"] === "string" ? o["auth"] : "";
  const tz = typeof o["timeZone"] === "string" ? o["timeZone"] : "";
  if (!isPushEndpoint(endpoint)) return null;
  if (!B64URL.test(p256dh) || p256dh.length < 40 || p256dh.length > 200) return null;
  if (!B64URL.test(auth) || auth.length < 16 || auth.length > 64) return null;
  return { endpoint, p256dh, auth, timeZone: knownTimeZone(tz) ?? "UTC" };
}

export function isPushEndpoint(s: string): boolean {
  if (s.length > 1000 || /\s/.test(s)) return false;
  try { return new URL(s).protocol === "https:"; } catch { return false; }
}

/** The time zone if this runtime knows it (an IANA name), else null. */
export function knownTimeZone(tz: string): string | null {
  if (!tz || tz.length > 64 || !/^[A-Za-z0-9_+/-]+$/.test(tz)) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return null; }
}
