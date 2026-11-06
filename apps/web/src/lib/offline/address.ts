/**
 * The offline page's address for a workspace address (Door F stage 2): /workspace → /offline (the kept courses),
 * /workspace/<course>/… → /offline?c=<course>, a page of it (doc/, history/, or a panel's ?from=) → &p=<page>.
 * The helper (public/push-sw.js offlineAddress) does the same; push-sw.test.ts checks they agree. Null: not a
 * workspace address.
 */
export function offlineAddressFor(url: URL): string | null {
  const m = /^\/workspace(?:\/([^/]+)(?:\/(.*))?)?\/?$/.exec(url.pathname);
  if (!m) return null;
  const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const course = m[1] ? dec(m[1]) : null;
  const rest = m[2] ?? "";
  if (course === "offline-access" || course === "settings") return "/offline";
  const q = new URLSearchParams();
  if (course) q.set("c", course);
  const doc = /^(?:doc|history)\/(.+)$/.exec(rest);
  const page = doc ? doc[1]!.split("/").map(dec).join("/") : url.searchParams.get("from");
  if (course && page) q.set("p", page);
  const s = q.toString();
  return s ? `/offline?${s}` : "/offline";
}
