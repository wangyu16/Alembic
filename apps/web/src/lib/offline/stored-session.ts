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
