/**
 * A title as typed, made safe to write into a page's header, a heading or a generated page (closed-loop round 1 on
 * course map v3, P-L4 and O-L5, 2026-12-07). Pure.
 *
 * - **Braces:** orz-markdown reads `{{…}}` as a directive anywhere in a line (`{{span.red t}}` is a red span), so a title
 *   never keeps two braces side by side, opening or closing: each `{` followed by `{` (and each `}` followed by `}`) is
 *   followed by a space. Breaking only `}}` was not enough: `x{{span.red t}}}` became `x{{span.red t} }}`, still a span.
 * - **Invisible characters:** control and format characters (bidirectional overrides, zero-width spaces …) become
 *   spaces, except the zero-width non-joiner and joiner (U+200C, U+200D) that Persian, Indic scripts and emoji need.
 */

const DROPPED = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** The text with no two braces side by side (`{{` → `{ {`, `}}` → `} }`, runs of any length). */
export function breakBraces(text: string): string {
  return text.replace(/\{(?=\{)/g, "{ ").replace(/\}(?=\})/g, "} ");
}

/** A title as typed: one line, no control or format characters but the joiners, no `{{`/`}}`, spaces collapsed, at most `max` characters. */
export function titleLine(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return breakBraces(raw.replace(DROPPED, " ")).replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** Does this text carry a directive's braces (`{{` or `}}`)? */
export const hasDirectiveBraces = (text: string): boolean => /\{\{|\}\}/.test(text);
