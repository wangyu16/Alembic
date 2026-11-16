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

const NAMED: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", deg: "°", plusmn: "±",
  times: "×", divide: "÷", micro: "µ", middot: "·", larr: "←", rarr: "→", harr: "↔", rlarr: "⇌", minus: "−", le: "≤", ge: "≥",
  ne: "≠", asymp: "≈", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", Delta: "Δ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", Sigma: "Σ", theta: "θ", omega: "ω", Omega: "Ω",
  sup2: "²", sup3: "³", frac12: "½", frac14: "¼", shy: "",
});
const NAMED_MAX = Math.max(...Object.keys(NAMED).map((k) => k.length));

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
export const HTML_INPUT_CAP = 32 * 1024 * 1024;

const isNameStart = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = (c: number) => isNameStart(c) || (c >= 48 && c <= 57) || c === 45;
/** What a search gives back once the time `until` has passed (`scanned`: how far it got). */
const LATE = -2;
let scanned = 0;
const SCAN_WINDOW = 1 << 18;
/**
 * The first place at or after `from` that `find` finds, -1 for none, or `LATE`. `find` runs on one window of the page
 * at a time and returns the window's own index or -1; the time is looked at between windows (C6 audit round 2: one
 * native search over 16 M characters could take half a second). A slice is a view, not a copy; it reaches `reach`
 * characters past its window so a match that starts inside it is seen whole.
 */
function windowed(src: string, from: number, until: number, reach: number, find: (win: string) => number): number {
  for (let w = from, n = src.length; w < n; w += SCAN_WINDOW) {
    if (w > from && performance.now() > until) { scanned = w; return LATE; }
    const i = find(src.slice(w, w + SCAN_WINDOW + reach));
    if (i >= 0 && i < SCAN_WINDOW) return w + i;
  }
  return -1;
}
const TAG_START = /<(?:\/?[A-Za-z]|[!?])/g;
const findTagStart = (win: string) => {
  TAG_START.lastIndex = 0;
  if (!TAG_START.test(win)) return -1; // (test, not exec: nothing to allocate)
  const lt = TAG_START.lastIndex - 2;
  return win.charCodeAt(lt) === 60 ? lt : lt - 1; // "</x" is one longer than "<x", "<!", "<?"
};
const findGt = (win: string) => win.indexOf(">");
const findCommentEnd = (win: string) => win.indexOf("-->");
/** The next "<" at or after `from` that starts a tag, a comment or a declaration (a "<" anything else follows is text). */
const tagStart = (src: string, from: number, until: number) => windowed(src, from, until, 2, findTagStart);
/** The next ">" at or after `from`. */
const gtFrom = (src: string, from: number, until: number) => windowed(src, from, until, 0, findGt);
/** Is `src[from, to)` the (lowercase) name, in any case? */
function sameName(src: string, from: number, to: number, name: string): boolean {
  if (to - from !== name.length) return false;
  for (let k = 0; k < name.length; k++) {
    const c = src.charCodeAt(from + k);
    if ((c >= 65 && c <= 90 ? c + 32 : c) !== name.charCodeAt(k)) return false;
  }
  return true;
}
const closers = new Map<string, (win: string) => number>();
/** The position of the closing tag `</name` (followed by space, `/`, `>` or the end) at or after `from`, -1, or `LATE`. */
function closing(src: string, name: string, from: number, until: number): number {
  let find = closers.get(name);
  if (!find) {
    const re = new RegExp(`</${name}(?=[\\s/>]|$)`, "gi");
    closers.set(name, (find = (win) => { re.lastIndex = 0; return re.test(win) ? re.lastIndex - name.length - 2 : -1; }));
  }
  // `reach` one past the name: the character after it is in the slice, so a slice's end is never taken for the page's.
  return windowed(src, from, until, name.length + 3, find);
}

/** The longest title kept, in UTF-8 bytes. */
const TITLE_MAX = 2048;

/**
 * The text being written (C6 audit round 2): one buffer that grows to at most `cap` UTF-8 bytes, written a character
 * at a time as the page is read, with the entities decoded and the spaces collapsed on the way in: spaces and tabs in a
 * row become one space, a line break takes the spaces around it, more than two line breaks become two, none at either
 * end (`oneLine`: every break is a space). Once the next character would pass `cap`, or the time `until` has passed,
 * it takes nothing more (`full`, `late`). No copy of the page, no array of pieces, no whole-text replace.
 */
class TextOut {
  private buf: Uint16Array;
  private len = 0;
  private bytes = 0;
  private nl = 0;
  private sp = false;
  private lastHigh = false;
  private steps = 0;
  full = false;
  late = false;
  private readonly cap: number;
  private readonly until: number;
  private readonly oneLine: boolean;
  // (No parameter properties: the memory test runs this file with Node's type stripping.)
  constructor(cap: number, until: number, oneLine = false) {
    this.cap = cap;
    this.until = until;
    this.oneLine = oneLine;
    this.buf = new Uint16Array(Math.max(16, Math.min(Number.isFinite(cap) ? cap : 65536, 65536)));
  }
  get done(): boolean { return this.full || this.late; }
  /** A separator from the markup: 1 a space, 2 a line break, 3 two. */
  sep(kind: number): void {
    if (kind === 1 || this.oneLine) this.sp = true;
    else this.nl += kind === 2 ? 1 : 2;
    this.lastHigh = false;
  }
  private unit(c: number): void {
    if (this.full) return; // (a character's second half after its first didn't fit)
    if (c === 10) { if (this.oneLine) this.sp = true; else this.nl++; this.lastHigh = false; return; }
    if (c === 32 || c === 9 || c === 12 || c === 11 || c === 13) { this.sp = true; this.lastHigh = false; return; }
    const lead = this.len === 0 ? 0 : this.nl >= 2 && !this.oneLine ? 2 : this.nl === 1 && !this.oneLine ? 1 : this.nl || this.sp ? -1 : 0;
    const size = c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? 4 : c >= 0xdc00 && c <= 0xdfff && this.lastHigh && lead === 0 ? 0 : 3;
    const need = (lead < 0 ? 1 : lead) + size;
    if (this.bytes + need > this.cap) { this.full = true; return; }
    if (this.len + 3 > this.buf.length) {
      const next = new Uint16Array(this.buf.length * 2);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    if (lead < 0) this.buf[this.len++] = 32;
    else for (let k = 0; k < lead; k++) this.buf[this.len++] = 10;
    this.buf[this.len++] = c;
    this.bytes += need;
    this.nl = 0;
    this.sp = false;
    this.lastHigh = size === 4;
  }
  private codePoint(n: number): void {
    if (n > 0xffff) { n -= 0x10000; this.unit(0xd800 + (n >> 10)); this.unit(0xdc00 + (n & 0x3ff)); } else this.unit(n);
  }
  /** `src[from, to)`, its entities decoded; false once nothing more is taken. */
  feed(src: string, from: number, to: number): boolean {
    for (let k = from; k < to; k++) {
      if ((++this.steps & 0x3fff) === 0 && performance.now() > this.until) { this.late = true; return false; }
      const c = src.charCodeAt(k);
      if (c === 38) {
        const e = entityAt(src, k, to);
        if (e >= 0) {
          k = entityEnd;
          if (typeof entityValue === "number") { if (entityValue > 0) this.codePoint(entityValue); }
          else for (let j = 0; j < entityValue.length; j++) this.unit(entityValue.charCodeAt(j));
          if (this.full) return false;
          continue;
        }
      }
      this.unit(c);
      if (this.full) return false;
    }
    return true;
  }
  toString(): string {
    return new TextDecoder("utf-16le").decode(this.buf.subarray(0, this.len));
  }
}

// The entity `entityAt` found: where its ";" is, and its value (a code point, 0 for none, or the named text).
let entityEnd = 0;
let entityValue: number | string = 0;
const isHex = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const isDigit = (c: number) => c >= 48 && c <= 57;
const isAlnum = (c: number) => isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/**
 * An entity at `at` (`&#x…;` up to 6 hex digits, `&#…;` up to 7 digits, `&name;` up to 32 letters and digits) ending
 * before `to`: 1 with `entityEnd` and `entityValue` set, or -1 (then the "&" is text). Reads at most 34 characters.
 */
function entityAt(src: string, at: number, to: number): number {
  let k = at + 1;
  if (k >= to) return -1;
  if (src.charCodeAt(k) === 35) {
    k++;
    const hex = src.charCodeAt(k) === 120 || src.charCodeAt(k) === 88;
    if (hex) k++;
    const start = k;
    const most = hex ? 6 : 7;
    let n = 0;
    for (; k < to && k - start < most; k++) {
      const c = src.charCodeAt(k);
      if (!(hex ? isHex(c) : isDigit(c))) break;
      n = n * (hex ? 16 : 10) + (c <= 57 ? c - 48 : (c | 32) - 87);
    }
    if (k === start || k >= to || src.charCodeAt(k) !== 59) return -1;
    entityEnd = k;
    entityValue = n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? n : 0;
    return 1;
  }
  if (!isNameStart(src.charCodeAt(k))) return -1;
  const start = k;
  for (k++; k < to && k - start < 32 && isAlnum(src.charCodeAt(k)); k++);
  if (k - start < 2 || k >= to || src.charCodeAt(k) !== 59) return -1;
  // No known name is longer than NAMED_MAX: a longer one stays as it is, and nothing longer is ever copied.
  const v = k - start <= NAMED_MAX ? (NAMED[src.slice(start, k)] ?? NAMED[src.slice(start, k).toLowerCase()]) : undefined;
  if (v === undefined) return -1;
  entityEnd = k;
  entityValue = v;
  return 1;
}

/**
 * The end of a tag whose name ends at `from`: its ">", -1, or `LATE`. A ">" inside a quoted attribute value (a quote right
 * after "=", spaces allowed between) doesn't end it, as a browser reads it.
 */
function tagEnd(src: string, from: number, until: number): number {
  let afterEq = false;
  for (let k = from, n = src.length; k < n; k++) {
    if (((k - from) & 0xffff) === 0xffff && performance.now() > until) return LATE;
    const c = src.charCodeAt(k);
    if (c === 62) return k;
    if (c === 61) afterEq = true;
    else if ((c === 34 || c === 39) && afterEq) {
      const q = src.indexOf(c === 34 ? '"' : "'", k + 1);
      if (q < 0) return -1;
      k = q;
      afterEq = false;
    } else if (!(c === 32 || c === 9 || c === 10 || c === 12 || c === 13)) afterEq = false;
  }
  return -1;
}

export interface HtmlText {
  text: string;
  /** Not all of the page's text is here: longer than `HTML_INPUT_CAP`, more text than `maxBytes`, or its time ran out. */
  cut: boolean;
}

/**
 * A web page's readable text: the title first, then the body's text with one line per block. One pass, left to right:
 * every search starts where the last one ended and what it passes over is consumed, so the work is linear in the
 * input whatever it holds (C6 audit round 1: the earlier regular expressions took quadratic time on unclosed tags).
 * The text is written as it is read into one buffer of at most `maxBytes` UTF-8 bytes (entities decoded, spaces
 * collapsed on the way); reading stops once it is full (C6 audit round 2: a page of `&amp; ` held a copy of itself
 * several times over). The head's text, comments, scripts, styles and the other dropped elements never reach the text.
 * With `until` (a `performance.now()` time), reading stops there and the text so far comes back, marked cut: the
 * fetch's deadline holds even here, where no timer can fire.
 */
export function readHtml(input: string, until = Infinity, maxBytes = Infinity): HtmlText {
  const capped = input.length > HTML_INPUT_CAP;
  const src = capped ? input.slice(0, HTML_INPUT_CAP) : input;
  const n = src.length;
  const out = new TextOut(maxBytes, until);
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
    if (sep) out.sep(sep);
    sep = 0;
    out.feed(src, from, end);
  };
  while (at < n) {
    if ((++tags & 1023) === 0 && performance.now() > until) { cut = true; from = at = n; break; }
    // The next "<" that starts a tag, a comment or a declaration; a "<" anything else follows is text.
    const lt = tagStart(src, at, until);
    if (lt === LATE) { text(scanned); cut = true; from = at = n; break; }
    if (lt < 0) break;
    text(lt);
    if (out.done) break;
    const c = src.charCodeAt(lt + 1);
    if (c === 33 /* ! */ || c === 63 /* ? */) {
      // A comment, a doctype, a processing instruction or CDATA: up to its end, or the rest of the page.
      const isComment = src.startsWith("<!--", lt);
      const end = isComment ? windowed(src, lt + 4, until, 2, findCommentEnd) : gtFrom(src, lt + 2, until);
      if (end === LATE) { cut = true; from = at = n; break; }
      if (!sep) sep = 1;
      at = from = end < 0 ? n : end + (isComment ? 3 : 1);
      continue;
    }
    const close = c === 47; /* / */
    const ns = lt + (close ? 2 : 1);
    let ne = ns;
    let h = 0;
    for (; ne < n; ne++) {
      if (((ne - ns) & 0xffff) === 0xffff && performance.now() > until) break; // (then tagEnd stops too)
      let k = src.charCodeAt(ne);
      if (!isNameChar(k)) break;
      if (k >= 65 && k <= 90) k += 32;
      h = hashStep(h, k);
    }
    const gt = tagEnd(src, ne, until);
    if (gt === LATE) { cut = true; from = at = n; break; }
    if (gt < 0) { at = from = n; break; } // a tag never closed: the rest of the page is inside it
    at = from = gt + 1;
    const known = ne - ns <= NAME_MAX ? BY_HASH.get(h) : undefined;
    const kind = known && sameName(src, ns, ne, known.name) ? known.kind : 0;
    if (kind & HEAD) { inHead = !close; continue; }
    if (kind & BODY) { inHead = false; continue; }
    if (inHead && !close && !(kind & IN_HEAD)) inHead = false; // the head ends where the page's content starts
    if (close) { if (kind & BLOCK) sep = sep < 2 ? 2 : 3; continue; }
    if (kind & (TITLE | DROPPED)) {
      const end = closing(src, known!.name, at, until);
      if (end === LATE) { cut = true; from = at = n; break; }
      if (kind & TITLE) {
        if (title === null) {
          const t = new TextOut(Math.min(maxBytes, TITLE_MAX), until, true);
          t.feed(src, at, end < 0 ? n : end);
          if (t.late) cut = true;
          title = t.toString();
        }
      }
      else if (!sep) sep = 1;
      const gt2 = end < 0 ? -1 : gtFrom(src, end, until);
      if (gt2 === LATE) { cut = true; from = at = n; break; }
      at = from = gt2 < 0 ? n : gt2 + 1;
      continue;
    }
    if (kind & BLOCK) sep = sep < 2 ? 2 : 3;
  }
  if (!out.done) text(n);
  if (out.done) cut = true;
  const body = out.toString();
  const t = title ?? "";
  return { text: t && !body.startsWith(t) ? `${t}\n\n${body}` : body, cut };
}


/** `readHtml`'s text alone. */
export function htmlToText(html: string): string {
  return readHtml(html).text;
}

/** At most `max` UTF-8 bytes of the text, never cutting a character in half. */
export function cutText(text: string, max: number): { text: string; truncated: boolean } {
  // A character is at least one byte: past `max` characters the text is cut, and only that much is ever encoded.
  const long = text.length > max;
  if (long) {
    let end = max;
    if (end > 0 && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
    text = text.slice(0, end);
  }
  const bytes = new TextEncoder().encode(text);
  if (long && bytes.length <= max) return { text, truncated: true };
  if (bytes.length <= max) return { text, truncated: false };
  let end = max;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}
