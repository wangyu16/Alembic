/**
 * Links written for a page's new place (owner 2026-12-06; course-map-v3 V6): a moved page's relative addresses
 * rewritten for where it now is, and other pages' links to moved files pointing at their new places. Pure, path
 * detection only (the same addresses `relativeLinks` reads); never a reading of what a page says. Used by a page's move
 * in or out of Private (the web's plan) and by a whole term's move in or out of Private (course-ops).
 */
import { definitionAddresses, includeAddresses, linkAddresses } from "@alembic/renderer";
import { writtenAddress, writtenLinks, type WrittenLink } from "./link-scan";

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

/** An address as the parser hands it back, compared as read (percent-encoding undone; markdown-it normalises it). */
function canonical(a: string): string {
  try { return decodeURIComponent(a); } catch { return a; }
}

/**
 * Which written addresses orz-markdown itself reads as an address, each at its own place (closed-loop round 3): the
 * text as written also matches things that only look like links (a footnote `[^1]: Smith (2020).`, `[Note]: remember
 * this`, `src=` in a code span, `f[a,b](t)` in math, anything in a fenced block), and a move must never touch those.
 * Each candidate's address is swapped for a marker no text holds and the parser asked whether it reads the marker: by
 * address and by place, never by a second reading (a reference definition counts, used or not). Candidates whose address holds a character that can change how the
 * text around it parses (a backtick, `$`, brackets, braces, `<`/`>`, a line break) are asked one by one, and must also
 * be among the addresses the parser reads in the text as it is (as many times as they are written); the others are
 * asked together, in one parse.
 */
function readByParser(text: string, ws: readonly WrittenLink[]): boolean[] {
  let tag = "alembicaddr";
  while (text.includes(tag)) tag += "q";
  const marker = (k: number) => `${tag}${k}z`;
  const reads = (t: string): Set<string> | null => {
    try { return new Set([...linkAddresses(t), ...definitionAddresses(t), ...includeAddresses(t)]); } catch { return null; }
  };
  const swap = (idx: readonly number[]) => {
    let out = text;
    for (const k of [...idx].sort((a, b) => ws[b]!.at - ws[a]!.at)) out = `${out.slice(0, ws[k]!.at)}${marker(k)}${out.slice(ws[k]!.at + ws[k]!.raw.length)}`;
    return out;
  };
  const touchy = (w: WrittenLink) => /[`$[\]{}<>\n]/.test(w.raw);
  const result = ws.map(() => false);
  const plain = ws.map((_, k) => k).filter((k) => !touchy(ws[k]!));
  if (plain.length) {
    const got = reads(swap(plain));
    if (got) for (const k of plain) result[k] = got.has(marker(k));
  }
  const rest = ws.map((_, k) => k).filter((k) => touchy(ws[k]!));
  if (rest.length) {
    let asIs: string[] = [];
    try { asIs = [...linkAddresses(text).map(canonical), ...definitionAddresses(text).map(canonical), ...includeAddresses(text)]; } catch { asIs = []; }
    const left = new Map<string, number>();
    for (const a of asIs) left.set(a, (left.get(a) ?? 0) + 1);
    for (const k of rest) {
      const w = ws[k]!;
      const addr = w.kind === "include" ? w.raw : canonical(writtenAddress(w));
      if (!(left.get(addr) ?? 0)) continue;
      if (!reads(swap([k]))?.has(marker(k))) continue;
      left.set(addr, left.get(addr)! - 1);
      result[k] = true;
    }
  }
  return result;
}

/**
 * Where a written address's query or anchor starts, in the text as written (closed-loop round 3): the first `?` or `#`
 * as its reader reads it (written plainly, as a character reference `&num;`, or escaped `\#`). The rest is copied
 * back exactly as written, never decoded and written again.
 */
function suffixAt(w: WrittenLink): number {
  if (w.kind === "include") return w.raw.length;
  const markdown = !w.kind.startsWith("attr") && !w.kind.startsWith("css");
  // The address unit by unit: a closed character reference, a Markdown backslash escape, or one character.
  const unit = markdown ? /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z]{2,8});|\\[!-\/:-@[-`{-~]|[\s\S]/gu : /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z]{2,8});|[\s\S]/gu;
  for (const m of w.raw.matchAll(unit)) if (/[?#]/.test(writtenAddress({ ...w, raw: m[0] }))) return m.index!;
  return w.raw.length;
}

function rewriteLinks(text: string, from: string, to: string, moved: ReadonlyMap<string, string>, onlyMoved: boolean): string {
  const fromDir = from.split("/").slice(0, -1);
  const toDir = to.split("/").slice(0, -1).join("/");
  // The addresses as written (link-scan, with where each stands), rewritten from the end; only those the parser reads
  // there (round 3: never a footnote, code, math or text that only looks like a link definition).
  const ws = writtenLinks(text);
  const read = readByParser(text, ws);
  let out = text;
  for (let k = ws.length - 1; k >= 0; k--) {
    const w = ws[k]!;
    if (!read[k]) continue;
    if (w.label?.startsWith("^")) continue; // a footnote's text, never an address
    const attr = w.kind.startsWith("attr");
    const include = w.kind === "include";
    // The address as its reader reads it (round 2, L2): Markdown escapes and character references read, a raw HTML or
    // CSS value's references decoded, an include's target as it is (a path, never percent-encoded or anchored). The
    // query or anchor after it is kept exactly as written (round 3).
    const cut = suffixAt(w);
    const addr = writtenAddress({ ...w, raw: w.raw.slice(0, cut) });
    const suffix = w.raw.slice(cut);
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
    let written = href;
    if (include && /[}\n]/.test(written)) continue; // a path an include can't hold: left as it was
    // A Markdown address: a backslash or "&" would be read as an escape or a reference.
    if (!attr && !css && !include) written = written.replace(/[\\&]/g, (c) => encodeURIComponent(c));
    if (css) written = written.replace(/[()\s"']/g, (c) => encodeURIComponent(c));
    if (w.kind === "attr-dq") written = written.replace(/"/g, "%22");
    if (w.kind === "attr-sq") written = written.replace(/'/g, "%27");
    if (w.kind === "inline-angle" || w.kind === "ref-angle") written = written.replace(/[<>\n]/g, encodeURIComponent);
    // The query or anchor as written after it; a bare address can't hold spaces or brackets: angle brackets around the
    // whole then; an unquoted attribute gets quotes.
    written = `${written}${suffix}`;
    if ((w.kind === "inline" || w.kind === "ref") && /[\s()<>]/.test(href)) written = `<${written}>`;
    if (w.kind === "attr" && /[\s"'=<>`]/.test(written)) written = `"${written.replace(/"/g, "%22")}"`;
    out = `${out.slice(0, w.at)}${written}${out.slice(w.at + w.raw.length)}`;
  }
  return out;
}
