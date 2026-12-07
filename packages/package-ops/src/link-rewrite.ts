/**
 * Links written for a page's new place (owner 2026-12-06; course-map-v3 V6): a moved page's relative addresses
 * rewritten for where it now is, and other pages' links to moved files pointing at their new places. Pure, path
 * detection only (the same addresses `relativeLinks` reads); never a reading of what a page says. Used by a page's move
 * in or out of Private (the web's plan) and by a whole term's move in or out of Private (course-ops).
 */

/** A relative address from the folder `fromDir` ("" = the course's root) to `target`. */
export function relativeHref(fromDir: string, target: string): string {
  const a = fromDir ? fromDir.split("/") : [];
  const b = target.split("/");
  let k = 0;
  while (k < a.length && k < b.length - 1 && a[k] === b[k]) k++;
  return [...a.slice(k).map(() => ".."), ...b.slice(k)].join("/");
}

// The same addresses `relativeLinks` reads: inline links and images (also <with spaces>), src/href attributes, and
// reference definitions.
const LINK = /\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+=\d*x\d*)?(?:\s+"[^"]*")?\s*\)|\b(?:src|href)\s*=\s*["']([^"']+)["']|^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm;

/**
 * The page's text with every relative address written for its new place (`to`), and those of moved files (`moved`:
 * old path → new path) pointing at their new places. Addresses from the course's root (`/…`) stay so; other addresses
 * (web links, anchors, permanent links) are left as they are. Nothing else in the text changes.
 */
export function rewriteLinksForMove(text: string, from: string, to: string, moved: ReadonlyMap<string, string>): string {
  return rewriteLinks(text, from, to, moved, false);
}

/**
 * Another page's text with only its relative links to moved files (`moved`: old path → new path) pointing at their new
 * places (owner 2026-12-06: links to a moved page follow it, in the same saved change). Every other address is left
 * exactly as written; an anchor or query after the address stays (`a.md#part` → `../b/a.md#part`).
 */
export function retargetLinks(text: string, pagePath: string, moved: ReadonlyMap<string, string>): string {
  return moved.size ? rewriteLinks(text, pagePath, pagePath, moved, true) : text;
}

function rewriteLinks(text: string, from: string, to: string, moved: ReadonlyMap<string, string>, onlyMoved: boolean): string {
  const fromDir = from.split("/").slice(0, -1);
  const toDir = to.split("/").slice(0, -1).join("/");
  return text.replace(LINK, (whole: string, angle?: string, bare?: string, attr?: string, ref?: string) => {
    const raw = angle ?? bare ?? attr ?? ref ?? "";
    const cut = raw.search(/[?#]/);
    const addr = cut < 0 ? raw : raw.slice(0, cut);
    const suffix = cut < 0 ? "" : raw.slice(cut);
    let decoded = addr;
    try { decoded = decodeURIComponent(addr); } catch { /* as written */ }
    if (!decoded || decoded === "/" || decoded.endsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("//")) return whole;
    const rooted = decoded.startsWith("/");
    const dir = rooted ? [] : [...fromDir];
    for (const seg of decoded.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") dir.pop();
      else dir.push(seg);
    }
    const target = dir.join("/");
    if (onlyMoved && !moved.has(target)) return whole;
    const next = moved.get(target) ?? target;
    let href = rooted ? `/${next}` : relativeHref(toDir, next);
    if (href === decoded) return whole;
    // Written as the original was: percent-encoded if it was, else as plain as the place allows.
    const encoded = addr.includes("%") || (attr !== undefined && /\s/.test(href));
    if (encoded) href = href.split("/").map((s) => (s === ".." || s === "." ? s : encodeURIComponent(s))).join("/");
    let written = `${href}${suffix}`;
    if (bare !== undefined && /[\s()<>]/.test(written)) written = `<${written}>`;
    // Replace the address where it stands in the match (after "](", "=" or "]:").
    const at = whole.indexOf(raw, angle !== undefined || bare !== undefined ? whole.indexOf("](") : attr !== undefined ? whole.indexOf("=") : whole.indexOf("]:"));
    if (at < 0) return whole;
    const keepAngle = angle !== undefined;
    return `${whole.slice(0, at)}${keepAngle ? written.replace(/^<|>$/g, "") : written}${whole.slice(at + raw.length)}`;
  });
}

