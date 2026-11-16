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

const BLOCK = "address|article|aside|blockquote|br|caption|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul";

/** A web page's readable text: the title first, then the body's text with one line per block. */
export function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|math|head|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(new RegExp(`<\\/?(?:${BLOCK})\\b[^>]*>`, "gi"), "\n")
    .replace(/<[^>]*>/g, "");
  const text = decodeEntities(s)
    .replace(/[\t\f\v\r ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const t = title ? decodeEntities(title).replace(/\s+/g, " ").trim() : "";
  return t && !text.startsWith(t) ? `${t}\n\n${text}` : text;
}

/** At most `max` UTF-8 bytes of the text, never cutting a character in half. */
export function cutText(text: string, max: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return { text, truncated: false };
  let end = max;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}
