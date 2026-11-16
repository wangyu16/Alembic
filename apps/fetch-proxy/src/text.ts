/**
 * Turning a fetched body into text for the assistant (C6): decoded by its declared charset (UTF-8 when unknown), and a
 * web page reduced to its readable text (scripts, styles and markup dropped, entities decoded). Never executes
 * anything. Pure.
 */
import { TextDecoder, TextEncoder } from "node:util";

export function decodeBody(bytes: Uint8Array, contentType: string | null | undefined): string {
  const label = /charset\s*=\s*"?([A-Za-z0-9._:-]{1,40})"?/i.exec(contentType ?? "")?.[1];
  let dec: TextDecoder;
  try {
    dec = new TextDecoder(label ?? "utf-8", { fatal: false });
  } catch {
    dec = new TextDecoder("utf-8", { fatal: false });
  }
  return dec.decode(bytes);
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", deg: "°", plusmn: "±",
  times: "×", divide: "÷", micro: "µ", middot: "·", larr: "←", rarr: "→", harr: "↔", rlarr: "⇌", minus: "−", le: "≤", ge: "≥",
  ne: "≠", asymp: "≈", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", Delta: "Δ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", Sigma: "Σ", theta: "θ", omega: "ω", Omega: "Ω",
  sup2: "²", sup3: "³", frac12: "½", frac14: "¼", shy: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
    }
    return NAMED[e] ?? NAMED[e.toLowerCase()] ?? m;
  });
}

// The elements the reader knows, as flags: a block (a line break), dropped whole (from its opening tag to its closing
// tag, or the end when never closed), allowed in the head (any other element ends a head never closed, as a browser
// reads it), and the head, body and title themselves.
const BLOCK = 1, DROPPED = 2, IN_HEAD = 4, HEAD = 8, BODY = 16, TITLE = 32;
const KNOWN = new Map<string, number>();
for (const n of "address article aside blockquote br caption dd div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tbody td tfoot th thead tr ul".split(" ")) KNOWN.set(n, BLOCK);
for (const n of ["script", "style", "noscript", "template", "svg", "math", "iframe", "object"]) KNOWN.set(n, DROPPED);
for (const n of ["title", "meta", "link", "base", "style", "script", "noscript", "template"]) KNOWN.set(n, (KNOWN.get(n) ?? 0) | IN_HEAD);
KNOWN.set("head", HEAD).set("body", BODY).set("title", TITLE | IN_HEAD);
const NAME_MAX = 10; // no known name is longer
/** A tag name's hash (lowercase letters and digits), computed as it is read, so a lookup never builds a string. */
const hashStep = (h: number, c: number) => (Math.imul(h, 31) + c) | 0;
const BY_HASH = new Map<number, { name: string; kind: number }>();
for (const [name, kind] of KNOWN) {
  let h = 0;
  for (let k = 0; k < name.length; k++) h = hashStep(h, name.charCodeAt(k));
  if (BY_HASH.has(h)) throw new Error(`tag hash collision: ${name}`);
  BY_HASH.set(h, { name, kind });
}

/**
 * The most characters of a page `htmlToText` reads; the rest is ignored (the proxy marks the answer cut). Above what
 * the proxy lets one read hold, so it only matters when a caller passes more.
 */
export const HTML_INPUT_CAP = 16 * 1024 * 1024;

const isNameStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = (c: number) => isNameStart(c) || (c >= 48 && c <= 57) || c === 45;
/** The next ">" at or after `from`, or -1 (a plain loop: cheaper than indexOf for the many nearby ones). */
function gtFrom(src: string, from: number): number {
  for (let k = from, n = src.length; k < n; k++) if (src.charCodeAt(k) === 62) return k;
  return -1;
}
/** Is `src[from, to)` the (lowercase) name, in any case? */
function sameName(src: string, from: number, to: number, name: string): boolean {
  if (to - from !== name.length) return false;
  for (let k = 0; k < name.length; k++) {
    const c = src.charCodeAt(from + k);
    if ((c >= 65 && c <= 90 ? c + 32 : c) !== name.charCodeAt(k)) return false;
  }
  return true;
}
const closers = new Map<string, RegExp>();
/** The position of the closing tag `</name` (followed by space, `/`, `>` or the end) at or after `from`, or -1. */
function closing(src: string, name: string, from: number): number {
  let re = closers.get(name);
  if (!re) closers.set(name, (re = new RegExp(`</${name}(?=[\\s/>]|$)`, "gi")));
  re.lastIndex = from;
  return re.exec(src)?.index ?? -1;
}

export interface HtmlText {
  text: string;
  /** Not all of the page was read: longer than `HTML_INPUT_CAP`, or its time ran out. */
  cut: boolean;
}

/**
 * A web page's readable text: the title first, then the body's text with one line per block. One pass, left to right:
 * every search starts where the last one ended and what it passes over is consumed, so the work is linear in the
 * input whatever it holds (C6 audit round 1: the earlier regular expressions took quadratic time on unclosed tags).
 * The head's text, comments, scripts, styles and the other dropped elements never reach the text. With `until` (a
 * `performance.now()` time), reading stops there and the text so far comes back, marked cut: the fetch's deadline
 * holds even here, where no timer can fire.
 */
export function readHtml(input: string, until = Infinity): HtmlText {
  const capped = input.length > HTML_INPUT_CAP;
  const src = capped ? input.slice(0, HTML_INPUT_CAP) : input;
  const n = src.length;
  const parts: string[] = [];
  // What separates the next text from the last: 0 nothing, 1 a space, 2 a line break, 3 two.
  let sep = 0;
  let from = 0; // where the pending text starts
  let inHead = false;
  let title: string | null = null;
  let at = 0; // where to look for the next "<"
  let cut = capped;
  let tags = 0;
  const text = (end: number) => {
    if (inHead || end <= from) return;
    if (parts.length && sep) parts.push(SEPARATORS[sep]!);
    parts.push(src.slice(from, end));
    sep = 0;
  };
  while (at < n) {
    if ((++tags & 1023) === 0 && performance.now() > until) { cut = true; from = at = n; break; }
    // The next "<" that starts a tag, a comment or a declaration; a "<" anything else follows is text.
    let lt = -1;
    if (src.charCodeAt(at) === 60) { // the common case, a tag right after a tag: no search
      const c1 = src.charCodeAt(at + 1);
      if (isNameStart(c1) || c1 === 33 || c1 === 63 || (c1 === 47 && isNameStart(src.charCodeAt(at + 2)))) lt = at;
    }
    if (lt < 0) {
      TAG_START.lastIndex = at;
      if (!TAG_START.test(src)) break; // (test, not exec: nothing to allocate)
      lt = TAG_START.lastIndex - 2;
      if (src.charCodeAt(lt) !== 60) lt--; // "</x" is one longer than "<x", "<!", "<?"
    }
    text(lt);
    const c = src.charCodeAt(lt + 1);
    if (c === 33 /* ! */ || c === 63 /* ? */) {
      // A comment, a doctype, a processing instruction or CDATA: up to its end, or the rest of the page.
      const isComment = src.startsWith("<!--", lt);
      const end = isComment ? src.indexOf("-->", lt + 4) : gtFrom(src, lt + 2);
      if (!sep) sep = 1;
      at = from = end < 0 ? n : end + (isComment ? 3 : 1);
      continue;
    }
    const close = c === 47; /* / */
    const ns = lt + (close ? 2 : 1);
    let ne = ns;
    let h = 0;
    for (; ne < n; ne++) {
      let k = src.charCodeAt(ne);
      if (!isNameChar(k)) break;
      if (k >= 65 && k <= 90) k += 32;
      h = hashStep(h, k);
    }
    const gt = gtFrom(src, ne);
    if (gt < 0) { at = from = n; break; } // a tag never closed: the rest of the page is inside it
    at = from = gt + 1;
    const known = ne - ns <= NAME_MAX ? BY_HASH.get(h) : undefined;
    const kind = known && sameName(src, ns, ne, known.name) ? known.kind : 0;
    if (kind & HEAD) { inHead = !close; continue; }
    if (kind & BODY) { inHead = false; continue; }
    if (inHead && !close && !(kind & IN_HEAD)) inHead = false; // the head ends where the page's content starts
    if (close) { if (kind & BLOCK) sep = sep < 2 ? 2 : 3; continue; }
    if (kind & (TITLE | DROPPED)) {
      const end = closing(src, known!.name, at);
      if (kind & TITLE) { if (title === null) title = src.slice(at, end < 0 ? n : end); }
      else if (!sep) sep = 1;
      const gt2 = end < 0 ? -1 : gtFrom(src, end);
      at = from = gt2 < 0 ? n : gt2 + 1;
      continue;
    }
    if (kind & BLOCK) sep = sep < 2 ? 2 : 3;
  }
  text(n);
  const body = collapseSpace(decodeEntities(parts.join("")));
  const t = title ? decodeEntities(title).replace(/\s+/g, " ").trim() : "";
  return { text: t && !body.startsWith(t) ? `${t}\n\n${body}` : body, cut };
}

const SEPARATORS = ["", " ", "\n", "\n\n"];
const TAG_START = /<(?:\/?[A-Za-z]|[!?])/g;

/** `readHtml`'s text alone. */
export function htmlToText(html: string): string {
  return readHtml(html).text;
}

/**
 * Spaces and tabs in a row become one space, a line break takes the spaces around it, more than two line breaks
 * become two, and none at either end: one pass over the characters.
 */
function collapseSpace(s: string): string {
  const out: string[] = [];
  let run = -1; // where the current run of other characters began
  let nl = 0;
  let sp = false;
  const n = s.length;
  for (let k = 0; k <= n; k++) {
    const c = k < n ? s.charCodeAt(k) : 10;
    const isNl = c === 10;
    if (isNl || c === 32 || c === 9 || c === 12 || c === 11 || c === 13) {
      if (run >= 0) { out.push(s.slice(run, k)); run = -1; nl = 0; sp = false; }
      if (isNl) nl++; else sp = true;
    } else if (run < 0) {
      if (out.length) out.push(nl >= 2 ? "\n\n" : nl === 1 ? "\n" : sp ? " " : "");
      run = k;
    }
  }
  return out.join("");
}

/** At most `max` UTF-8 bytes of the text, never cutting a character in half. */
export function cutText(text: string, max: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return { text, truncated: false };
  let end = max;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}
