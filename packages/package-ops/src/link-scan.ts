/**
 * The addresses a page links to or embeds, one reading for every use (closed-loop round 1 on course map v3, P-M3): the
 * private-link check before Publish (V6), the figures a kept draft still shows, which pictures a page uses, and the
 * links a move rewrites. Path detection only, never a reading of what a page says.
 *
 * Two readings, joined: orz-markdown's own token stream (`linkAddresses` and `includeAddresses` in `@alembic/renderer`,
 * the one parser: links with any title form, `<…>` with spaces, reference-style, images, raw HTML, CSS `url(…)` in a
 * style, file includes `{{md …}}`), and the text as written
 * (`writtenLinks`: where each address stands, so a move can rewrite it in place; it also sees addresses the parser
 * doesn't make links of, such as inside code, because the public copy holds the text as written). A check takes both;
 * the rewrite takes the written ones, which cover every address the parser reads (tested).
 */
import { includeAddresses, linkAddresses } from "@alembic/renderer";

/**
 * Addresses as written: inline links and images (`](addr`, `](<addr with spaces>`, balanced parentheses and backslash
 * escapes in a bare address, an image's size note, a title in "…", '…' or (…)), `src=`/`href=` (double, single or no
 * quotes), and reference definitions (`[x]: addr` or `<addr>`, also inside a quote or a list, and with the address on
 * the next line: closed-loop round 2, L2).
 */
const LINK = String.raw`\]\(\s*(?:<([^>\n]*)>|((?:\\.|[^()\s\\]|\([^()\s]*\))+))(?:\s+=\d*x\d*)?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)|\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + String.raw`]+))|^(?:[ \t]*(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+))*[ \t]*\[[^\]\n]+\]:[ \t]*(?:\r?\n(?:[ \t]*>)*)?[ \t]*(?:<([^>\n]*)>|(\S+))`;
/**
 * File includes (closed-loop round 2, M3): orz-markdown's include directives, the one list it names
 * (`INCLUDE_DIRECTIVES` = markdown, md, md-include; orz-site reads the same through the kit's `includeTargets`). The
 * target is a file path, read literally (never percent-decoded): `{{md part.md}}`, `{{markdown ../shared/x.md}}`.
 */
export const INCLUDE_DIRECTIVES = ["md-include", "markdown", "md"] as const;
const INCLUDE = new RegExp(String.raw`\{\{(?:${INCLUDE_DIRECTIVES.join("|")})(?:\[[^\]\n]*\])?(?:[ \t]+|[ \t]*\r?\n[ \t>]*)([^\s}](?:[^}\n]*[^\s}])?)[ \t]*\}\}`, "g");
/** A `style` value (`{{attrs[style="…"]}}`, raw HTML `style="…"` / `'…'`), and a CSS `url(…)` inside it (round 2, M3). */
const STYLE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;

export type WrittenKind = "inline-angle" | "inline" | "attr-dq" | "attr-sq" | "attr" | "ref-angle" | "ref" | "include" | "css-dq" | "css-sq" | "css";
/** `label`: a reference definition's label as written (`[label]:`), for the rewrite to skip footnotes (`[^1]:`). */
export interface WrittenLink { raw: string; at: number; kind: WrittenKind; label?: string }

/** Every address as written in the text, with where it stands (`at`: its first character). */
export function writtenLinks(text: string): WrittenLink[] {
  const out: WrittenLink[] = [];
  const kinds: WrittenKind[] = ["inline-angle", "inline", "attr-dq", "attr-sq", "attr", "ref-angle", "ref"];
  for (const m of text.matchAll(new RegExp(LINK, "gm"))) {
    const g = m.slice(1).findIndex((x) => x !== undefined);
    if (g < 0) continue;
    const raw = m[g + 1]!;
    // Where the address stands in the match: after "](", "=" (and a quote) or "]:" (and "<").
    const whole = m[0];
    const from = g <= 1 ? whole.indexOf("](") + 2 : g <= 4 ? whole.indexOf("=") + 1 : whole.indexOf("]:") + 2;
    const k = whole.indexOf(raw, from);
    if (k < 0) continue;
    const label = g >= 5 ? /\[([^\]\n]+)\]:/.exec(whole)?.[1] : undefined;
    out.push({ raw, at: m.index! + k, kind: kinds[g]!, ...(label !== undefined ? { label } : {}) });
  }
  for (const m of text.matchAll(INCLUDE)) out.push({ raw: m[1]!, at: m.index! + m[0].lastIndexOf(m[1]!), kind: "include" });
  for (const st of text.matchAll(STYLE)) {
    const value = st[1] ?? st[2] ?? "";
    const base = st.index! + st[0].length - value.length - 1;
    for (const u of value.matchAll(CSS_URL)) {
      const g = u[1] !== undefined ? 1 : u[2] !== undefined ? 2 : 3;
      const raw = u[g]!;
      if (!raw) continue;
      out.push({ raw, at: base + u.index! + u[0].indexOf(raw, 4), kind: g === 1 ? "css-dq" : g === 2 ? "css-sq" : "css" });
    }
  }
  // In text order, never two over one another (a rewrite replaces each in place).
  const sorted = out.sort((a, b) => a.at - b.at);
  return sorted.filter((w, k) => k === 0 || w.at >= sorted[k - 1]!.at + sorted[k - 1]!.raw.length);
}

/**
 * The address a written link stands for, as its reader reads it (round 2, L2): Markdown links and reference
 * definitions with their backslash escapes and character references read (markdown-it decodes both), raw HTML
 * attributes and CSS in them with their character references decoded (a browser does); an include's target as it is.
 */
export function writtenAddress(w: Pick<WrittenLink, "raw" | "kind">): string {
  if (w.kind === "include") return w.raw;
  if (w.kind.startsWith("attr")) return decodeEntities(w.raw);
  // CSS in raw HTML may quote its url with a reference (`url(&quot;x.png&quot;)`): decoded, the quotes are not the address.
  if (w.kind.startsWith("css")) return decodeEntities(w.raw).replace(/^\s*["']|["']\s*$/g, "");
  return decodeEntities(w.raw.replace(/\\([!-\/:-@[-`{-~])/g, "$1"));
}

const NAMED: Readonly<Record<string, string>> = { amp: "&", sol: "/", period: ".", colon: ":", lt: "<", gt: ">", quot: '"', apos: "'", num: "#", quest: "?", percnt: "%", bsol: "\\", lowbar: "_", hyphen: "-", dash: "-" };
/**
 * HTML character references in an attribute value (a browser decodes them before it reads the address). Only references
 * closed by ";" (closed-loop round 3): `?a=1&num=2` and `cats&dash.png` are read as written, as markdown-it reads them
 * and as a browser reads them in an attribute.
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));/g, (whole, dec?: string, hex?: string, name?: string) => {
    const cp = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (cp !== null) return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    return NAMED[name!.toLowerCase()] ?? whole;
  });
}

/**
 * The course path an address points at from `fromPath`, or null for a web address, a permanent link or a bare anchor.
 * Anchors and queries dropped; percent-encoding and backslashes read as a browser reads them. `folders`: an address
 * ending in "/" gives its folder (with the slash) instead of null.
 */
export function resolveLink(fromPath: string, written: string, opts: { folders?: boolean; literal?: boolean } = {}): string | null {
  // `literal`: a file include's target (round 2, M3): a path as it is, never an anchor, a query or percent-encoding.
  let raw = opts.literal ? written.trim() : written.trim().replace(/\\/g, "/").split("#")[0]!.split("?")[0]!;
  if (!opts.literal) try { raw = decodeURIComponent(raw); } catch { /* keep as written */ }
  raw = raw.replace(/\\/g, "/");
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) return null;
  const folder = raw.endsWith("/") || /(?:^|\/)\.\.?$/.test(raw);
  if (folder && !opts.folders) return null;
  // Root-absolute addresses resolve from the course root.
  const dir = raw.startsWith("/") ? [] : fromPath.split("/").slice(0, -1);
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") dir.pop();
    else dir.push(seg);
  }
  const path = dir.join("/");
  if (!path) return null;
  return folder ? `${path}/` : path;
}

/**
 * Every course path a page's text links to or embeds (both readings joined), resolved from `fromPath`. `folders`:
 * folder addresses too (with their trailing slash). Raw HTML attributes are read with their character references
 * decoded. A text the parser can't read is read as written only.
 */
export function linkTargets(fromPath: string, text: string, opts: { folders?: boolean } = {}): string[] {
  const out = new Set<string>();
  const add = (addr: string, html: boolean) => {
    for (const a of html ? [addr, decodeEntities(addr)] : [addr]) {
      const t = resolveLink(fromPath, a, opts);
      if (t !== null) out.add(t);
    }
  };
  for (const w of writtenLinks(text)) {
    if (w.kind === "include") { const t = resolveLink(fromPath, w.raw, { ...opts, literal: true }); if (t !== null) out.add(t); }
    add(w.raw, w.kind.startsWith("attr") || w.kind.startsWith("css"));
    const read = writtenAddress(w);
    if (read !== w.raw) add(read, false);
  }
  let parsed: string[] = [];
  try { parsed = linkAddresses(text); } catch { parsed = []; }
  for (const a of parsed) add(a, true);
  // Includes as orz-markdown's own parser finds them (never in code), read literally.
  let includes: string[] = [];
  try { includes = includeAddresses(text); } catch { includes = []; }
  for (const a of includes) { const t = resolveLink(fromPath, a, { ...opts, literal: true }); if (t !== null) out.add(t); }
  return [...out];
}
