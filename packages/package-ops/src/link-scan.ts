/**
 * The addresses a page links to or embeds, one reading for every use (closed-loop round 1 on course map v3, P-M3): the
 * private-link check before Publish (V6), the figures a kept draft still shows, which pictures a page uses, and the
 * links a move rewrites. Path detection only, never a reading of what a page says.
 *
 * Two readings, joined: orz-markdown's own token stream (`linkAddresses` in `@alembic/renderer`, the one parser:
 * links with any title form, `<…>` with spaces, reference-style, images, raw HTML), and the text as written
 * (`writtenLinks`: where each address stands, so a move can rewrite it in place; it also sees addresses the parser
 * doesn't make links of, such as inside code, because the public copy holds the text as written). A check takes both;
 * the rewrite takes the written ones, which cover every address the parser reads (tested).
 */
import { linkAddresses } from "@alembic/renderer";

/**
 * Addresses as written: inline links and images (`](addr`, `](<addr with spaces>`, an image's size note, a title in
 * "…", '…' or (…)), `src=`/`href=` (double, single or no quotes), and reference definitions (`[x]: addr` or `<addr>`).
 */
const LINK = String.raw`\]\(\s*(?:<([^>\n]*)>|([^)\s]+))(?:\s+=\d*x\d*)?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)|\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + String.raw`]+))|^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]*)>|(\S+))`;

export type WrittenKind = "inline-angle" | "inline" | "attr-dq" | "attr-sq" | "attr" | "ref-angle" | "ref";
export interface WrittenLink { raw: string; at: number; kind: WrittenKind }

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
    out.push({ raw, at: m.index! + k, kind: kinds[g]! });
  }
  return out;
}

const NAMED: Readonly<Record<string, string>> = { amp: "&", sol: "/", period: ".", colon: ":", lt: "<", gt: ">", quot: '"', apos: "'", num: "#", quest: "?", percnt: "%", bsol: "\\", lowbar: "_", hyphen: "-", dash: "-" };
/** HTML character references in an attribute value (a browser decodes them before it reads the address). */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]{2,8}));?/g, (whole, dec?: string, hex?: string, name?: string) => {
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
export function resolveLink(fromPath: string, written: string, opts: { folders?: boolean } = {}): string | null {
  let raw = written.trim().replace(/\\/g, "/").split("#")[0]!.split("?")[0]!;
  try { raw = decodeURIComponent(raw); } catch { /* keep as written */ }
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
  for (const w of writtenLinks(text)) add(w.raw, w.kind.startsWith("attr"));
  let parsed: string[] = [];
  try { parsed = linkAddresses(text); } catch { parsed = []; }
  for (const a of parsed) add(a, true);
  return [...out];
}
