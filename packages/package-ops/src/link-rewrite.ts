/**
 * Links written for a page's new place (owner 2026-12-06; course-map-v3 V6): a moved page's relative addresses
 * rewritten for where it now is, and other pages' links to moved files pointing at their new places. Pure, path
 * detection only (the same addresses `relativeLinks` reads); never a reading of what a page says. Used by a page's move
 * in or out of Private (the web's plan) and by a whole term's move in or out of Private (course-ops).
 */
import { writtenAddress, writtenLinks } from "./link-scan";

/** A relative address from the folder `fromDir` ("" = the course's root) to `target`. */
export function relativeHref(fromDir: string, target: string): string {
  const a = fromDir ? fromDir.split("/") : [];
  const b = target.split("/");
  let k = 0;
  while (k < a.length && k < b.length - 1 && a[k] === b[k]) k++;
  return [...a.slice(k).map(() => ".."), ...b.slice(k)].join("/");
}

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
  // The addresses as written (link-scan: every form the parser reads, with where each stands), rewritten from the end.
  let out = text;
  for (const w of writtenLinks(text).reverse()) {
    const attr = w.kind.startsWith("attr");
    const include = w.kind === "include";
    // The address as its reader reads it (round 2, L2): Markdown escapes and character references read, a raw HTML or
    // CSS value's references decoded, an include's target as it is (a path, never percent-encoded or anchored).
    const raw = writtenAddress(w);
    const cut = include ? -1 : raw.search(/[?#]/);
    const addr = cut < 0 ? raw : raw.slice(0, cut);
    const suffix = cut < 0 ? "" : raw.slice(cut);
    let decoded = addr;
    if (!include) try { decoded = decodeURIComponent(addr); } catch { /* as written */ }
    // A browser reads a backslash in an address as a slash (the check reads it so too).
    if (!include) decoded = decoded.replace(/\\/g, "/");
    if (!decoded || decoded === "/" || decoded.endsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("//")) continue;
    const rooted = decoded.startsWith("/");
    const dir = rooted ? [] : [...fromDir];
    for (const seg of decoded.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") dir.pop();
      else dir.push(seg);
    }
    const target = dir.join("/");
    if (onlyMoved && !moved.has(target)) continue;
    const next = moved.get(target) ?? target;
    let href = rooted ? `/${next}` : relativeHref(toDir, next);
    if (href === decoded) continue;
    // Written as the original was: percent-encoded if it was, else as plain as the place allows (an include: as it is).
    const css = w.kind.startsWith("css");
    const encoded = !include && (addr.includes("%") || ((attr || css) && /\s/.test(href)));
    if (encoded) href = href.split("/").map((seg) => (seg === ".." || seg === "." ? seg : encodeURIComponent(seg))).join("/");
    let written = `${href}${suffix}`;
    if (include && /[}\n]/.test(written)) continue; // a path an include can't hold: left as it was
    // A Markdown address: a backslash or "&" would be read as an escape or a reference.
    if (!attr && !css && !include) written = written.replace(/[\\&]/g, (c) => encodeURIComponent(c));
    if (css) written = written.replace(/[()\s"']/g, (c) => encodeURIComponent(c));
    // A bare address can't hold spaces or brackets: angle brackets then; an unquoted attribute gets quotes.
    if ((w.kind === "inline" || w.kind === "ref") && /[\s()<>]/.test(written)) written = `<${written}>`;
    if (w.kind === "attr" && /[\s"'=<>`]/.test(written)) written = `"${written.replace(/"/g, "%22")}"`;
    if (w.kind === "attr-dq") written = written.replace(/"/g, "%22");
    if (w.kind === "attr-sq") written = written.replace(/'/g, "%27");
    if (w.kind === "inline-angle" || w.kind === "ref-angle") written = written.replace(/[<>\n]/g, encodeURIComponent);
    out = `${out.slice(0, w.at)}${written}${out.slice(w.at + w.raw.length)}`;
  }
  return out;
}
