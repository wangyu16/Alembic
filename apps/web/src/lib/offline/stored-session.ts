/**
 * Who is signed in in this browser, read from the stored sign-in itself (the `sb-…-auth-token` cookie the sign-in
 * keeps, possibly in parts), never asking the network (blind check F1: offline, a sign-in refresh retried for 25 s
 * while pages said "Opening…"). Returns the person's id, null when nobody is signed in, undefined when it can't tell.
 */
export function storedSessionUser(cookie: string | undefined = typeof document === "undefined" ? undefined : document.cookie): string | null | undefined {
  if (cookie === undefined) return undefined;
  try {
    const parts = new Map<string, Map<number, string>>();
    for (const pair of cookie.split(/;\s*/)) {
      const at = pair.indexOf("=");
      if (at < 0) continue;
      const name = pair.slice(0, at);
      const m = /^(sb-[^=]+-auth-token)(?:\.(\d+))?$/.exec(name);
      if (!m) continue;
      const base = m[1]!;
      if (!parts.has(base)) parts.set(base, new Map());
      parts.get(base)!.set(m[2] === undefined ? -1 : Number(m[2]), decodeURIComponent(pair.slice(at + 1)));
    }
    if (!parts.size) return null;
    for (const chunks of parts.values()) {
      const value = chunks.has(-1) ? chunks.get(-1)! : [...chunks.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v).join("");
      const json = value.startsWith("base64-") ? fromBase64Url(value.slice(7)) : value;
      const s = JSON.parse(json) as { user?: { id?: unknown } } | null;
      if (s && typeof s.user?.id === "string") return s.user.id;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * The stored sign-in's cookies on this device (`sb-…-auth-token`, whole or in parts). Signing out with no connection
 * (the installed app, Door F) removes them here: the server can't be told until later, but this device no longer
 * holds the sign-in, so nobody else can use it here.
 */
export function sessionCookieNames(cookie: string | undefined = typeof document === "undefined" ? undefined : document.cookie): string[] {
  if (!cookie) return [];
  const out: string[] = [];
  for (const pair of cookie.split(/;\s*/)) {
    const name = pair.slice(0, Math.max(0, pair.indexOf("=")));
    if (/^sb-[^=]+-auth-token(?:\.\d+)?$/.test(name)) out.push(name);
  }
  return out;
}

/** Remove the stored sign-in from this device (no network). */
export function forgetStoredSignIn(): void {
  for (const name of sessionCookieNames()) document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax`;
}

/**
 * Signing out has begun on this device (audit round 1 ML2; Door F audit 1 F1). Its value records WHICH sign-in was
 * being ended (`1:<fingerprint>`), so a window still holding that sign-in stops keeping text at once, while a new sign-in
 * (a new stored session, another fingerprint) is never mistaken for it. Every open Alembic window hears it (`storage`).
 */
export const SIGNED_OUT_FLAG = "alembic.offline.signedOut";

/** A short fingerprint of the stored sign-in (its cookies' values), or "" when there is none. Not a secret. */
export function signInFingerprint(cookie: string | undefined = typeof document === "undefined" ? undefined : document.cookie): string {
  if (!cookie) return "";
  const parts: string[] = [];
  for (const pair of cookie.split(/;\s*/)) {
    const at = pair.indexOf("=");
    if (at > 0 && /^sb-[^=]+-auth-token(?:\.\d+)?$/.test(pair.slice(0, at))) parts.push(pair);
  }
  if (!parts.length) return "";
  let h = 0x811c9dc5;
  for (const ch of parts.sort().join(";")) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

export const signedOutMark = (fingerprint: string) => `1:${fingerprint}`;
export const isSignedOutMark = (v: string | null | undefined) => v === "1" || (typeof v === "string" && v.startsWith("1:"));

/**
 * Who may keep text now, for an open editor: the stored sign-in's person, except while that very sign-in is being
 * signed out (or none is left), when it is nobody (null). `undefined` only when the stored sign-in can't be read.
 */
export function sessionForKeeping(stored: string | null | undefined, mark: string | null | undefined, fingerprint: string): string | null | undefined {
  if (!isSignedOutMark(mark)) return stored;
  if (stored === null || stored === undefined) return null;
  // A mark from before it named the sign-in ("1"): which one ended is unknown, so a stored sign-in counts as new.
  if (mark === "1") return stored;
  return mark!.slice(2) === fingerprint ? null : stored;
}

/** The same, read from this browser: the open editors' "who is signed in" (studio and offline page alike). */
export function keepingSessionUser(): string | null | undefined {
  let mark: string | null = null;
  try { mark = localStorage.getItem(SIGNED_OUT_FLAG); } catch { /* storage off */ }
  return sessionForKeeping(storedSessionUser(), mark, signInFingerprint());
}
