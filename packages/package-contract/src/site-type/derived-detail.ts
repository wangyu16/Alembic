/**
 * A derived detail (family SITE-TYPE-CONTRACT draft 21, course-map-v3 §4.1): a detail whose one home is a section of
 * one of the type's site documents (`details[].from: { doc, heading }`). At each Publish, the section under that
 * level-2 heading in the version being published gives the detail's value, as plain text cut at its `max`; the course
 * chooses it once (`detailSources`, "typed" until then). The definition names the document and the heading; Alembic
 * names neither (FD-10). Reads the text as written, never decides anything by its content. Pure.
 */
import type { DetailDefinition, SiteType } from "./schema";
import { findSection, scanLines } from "./generated-block";

export type DetailSource = "typed" | "from";

/** The type's details that come from a document, with the document's path. */
export function derivedDetails(def: SiteType | undefined): Array<{ detail: DetailDefinition; path: string; docLabel: string; heading: string }> {
  const out: Array<{ detail: DetailDefinition; path: string; docLabel: string; heading: string }> = [];
  for (const d of def?.details ?? []) {
    if (!d.from) continue;
    const doc = def!.documents.find((x) => x.id === d.from!.doc && x.scope === "site");
    // The schema refuses a private or unit document; checked again (V2: nothing under private/ ever gives a detail).
    if (!doc || doc.path === "private" || doc.path.startsWith("private/")) continue;
    out.push({ detail: d, path: doc.path, docLabel: doc.label, heading: d.from.heading });
  }
  return out;
}

/** How the course chose to fill this detail: "from" its document once switched, else "typed". */
export function detailSourceOf(m: { detailSources?: Record<string, string> | undefined } | null | undefined, id: string): DetailSource {
  return m?.detailSources?.[id] === "from" ? "from" : "typed";
}

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** Inline markup off: a link's words kept; images, emphasis marks, code ticks, block ids, directives and tags dropped. */
function inlinePlain(s: string): string {
  return s
    .replace(/\{\{attrs\[[^\]]*\]\}\}/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/\{\{[a-z-]+(?:\[[^\]]*\])?\s*([^}]*)\}\}/gi, "$1")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/(\*\*|\*|`+|~~|==)/g, "")
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~=$&^:])/g, "$1");
}

/**
 * The text under a level-2 heading (`## <heading>`, matched exactly, case-sensitive, block ids aside), up to the next
 * heading of level ≤ 2 (headings inside code fences don't count), as plain text: markup and block ids removed,
 * paragraphs kept (a blank line between them), code, math blocks, tables and HTML comments left out. Null when the
 * heading is missing or there twice, or the section has no text.
 */
export function sectionPlainText(text: string, heading: string): string | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const scanned = scanLines(lines);
  const sec = findSection(scanned, heading);
  if (sec.state !== "one") return null;
  const paragraphs: string[] = [];
  let cur: string[] = [];
  const flush = () => { const p = inlinePlain(cur.join(" ")).replace(CONTROL, " ").replace(/\s+/g, " ").trim(); if (p) paragraphs.push(p); cur = []; };
  let math = false;
  let comment = false;
  for (let k = sec.at + 1; k < sec.end; k++) {
    const l = scanned[k]!;
    let t = l.text;
    if (l.fenced) { flush(); continue; }
    // An HTML comment over several lines (a starter's hint) is left out with its lines.
    if (comment) { const e = t.indexOf("-->"); if (e < 0) continue; t = t.slice(e + 3); comment = false; }
    t = t.replace(/<!--[\s\S]*?-->/g, "");
    const c = t.indexOf("<!--");
    if (c >= 0) { t = t.slice(0, c); comment = true; }
    // A math block ($$ … $$) is left out; a one-line one too.
    if (/^\s*\$\$/.test(t)) { flush(); math = math ? false : !/\$\$\s*$/.test(t.trim().slice(2)); continue; }
    if (math) continue;
    if (!t.trim()) { flush(); continue; }
    if (/^\s*\|/.test(t) || /^\s*:::/.test(t) || /^ {0,3}(?:[-*_][ \t]*){3,}$/.test(t)) { flush(); continue; }
    if (l.heading) { flush(); cur.push(l.heading.text); flush(); continue; }
    // A list item or a quote line: its text, each item its own line of the paragraph.
    t = t.replace(/^\s*>+\s?/, "").replace(/^\s*(?:\d{1,9}[.)]|[-*+])\s+(?:\[[ xX]\]\s+)?/, "");
    cur.push(t.trim());
  }
  flush();
  return paragraphs.length ? paragraphs.join("\n\n") : null;
}

/** Cut a text at `max` characters at a word boundary, with "…" (the result is at most `max` long). */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return "…".slice(0, max);
  let cut = text.slice(0, max - 1);
  // Never split a surrogate pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const space = cut.search(/\s\S*$/);
  // Back to the last word's start, unless that throws away more than half (one very long word: cut inside it).
  if (space > max / 2) cut = cut.slice(0, space);
  return `${cut.replace(/[\s,;:–—-]+$/, "")}…`;
}

/** The detail's value from a document's text (null: nothing usable; the stored value then stays). */
export function derivedValue(text: string | null | undefined, heading: string, max: number, type: DetailDefinition["type"] = "text"): string | null {
  if (!text) return null;
  const plain = sectionPlainText(text, heading);
  if (!plain) return null;
  // A one-line detail takes the paragraphs on one line.
  return cutAtWord(type === "line" ? plain.replace(/\s+/g, " ") : plain, max);
}
