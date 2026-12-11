/**
 * A document's generated block (family SITE-TYPE-CONTRACT draft 21, course-map-v3 §4.2): one region of one site
 * document that Alembic writes from the course's units, marked in the file by
 *
 *     <!-- generated: chapters -->
 *     1. **gases** — Gases
 *     <!-- /generated -->
 *
 * inside the section under the definition's `generated.heading`. Alembic writes only when that section holds exactly
 * one well-formed pair; text outside the markers is never touched (byte for byte, line endings included). Lines are
 * kept by their unit's slug, so a line's block ids (`{{attrs[#blk-…]}}`, CLAUDE.md rule 7) stay with its unit.
 * The definition names the heading and the line; Alembic names no heading or path itself (FD-10). Pure.
 */
import type { DocumentDefinition, SiteType } from "./schema";

/** The one source of a generated block today (the field stays generic). */
export const GENERATED_SOURCE = "chapters";
export const GENERATED_OPEN = `<!-- generated: ${GENERATED_SOURCE} -->`;
export const GENERATED_CLOSE = "<!-- /generated -->";

export interface GeneratedSpec { heading: string; line: string }
export interface GeneratedUnit { slug: string; title: string }

/** The type's document with a generated block, if it declares one (at most one: the schema refuses two). */
export function generatedDocument(def: SiteType | undefined): { doc: DocumentDefinition; spec: GeneratedSpec } | null {
  const doc = def?.documents.find((d) => d.generated && d.scope === "site");
  return doc?.generated ? { doc, spec: doc.generated } : null;
}

/* -------------------------------------------------------------------------- *
 * Reading the file: headings and markers outside code fences
 * -------------------------------------------------------------------------- */

const OPEN_RE = /^ {0,3}<!--[ \t]*generated:[ \t]*([^\s>]*)[ \t]*-->[ \t]*$/;
const CLOSE_RE = /^ {0,3}<!--[ \t]*\/generated[ \t]*-->[ \t]*$/;
/** Anything that looks like a marker, well-formed or not (a broken one is a reason to leave the block alone). */
const MARKER_LIKE = /<!--[ \t]*\/?[ \t]*generated\b/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** A line without its `\r` (a file written with CRLF keeps it; only matching ignores it). */
const bare = (l: string) => (l.endsWith("\r") ? l.slice(0, -1) : l);

/** A heading's text as a definition names it: closing #s, block-id markers and spaces around it removed. */
export function headingText(raw: string): string {
  return raw.replace(/\{\{attrs\[[^\]]*\]\}\}/g, "").replace(/[ \t]+#+[ \t]*$/, "").replace(/^#+[ \t]*$/, "").trim();
}

export interface ScannedLine { text: string; fenced: boolean; heading: { level: number; text: string } | null }

/** Each line, whether it is inside a code fence (the fence lines included), and the ATX heading it is, if any. */
export function scanLines(lines: readonly string[]): ScannedLine[] {
  const out: ScannedLine[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (const raw of lines) {
    const l = bare(raw);
    if (fence) {
      const m = FENCE.exec(l);
      if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len && !m[2]!.trim()) fence = null;
      out.push({ text: raw, fenced: true, heading: null });
      continue;
    }
    const f = FENCE.exec(l);
    // A backtick fence's info string can't hold a backtick (CommonMark); otherwise it opens a fence.
    if (f && !(f[1]![0] === "`" && f[2]!.includes("`"))) {
      fence = { ch: f[1]![0]!, len: f[1]!.length };
      out.push({ text: raw, fenced: true, heading: null });
      continue;
    }
    const h = ATX.exec(l);
    out.push({ text: raw, fenced: false, heading: h ? { level: h[1]!.length, text: headingText(h[2] ?? "") } : null });
  }
  return out;
}

/** Where the section under a level-2 heading runs: [the heading's line, the next heading of level ≤ 2 or the end). */
export type SectionFind = { state: "one"; at: number; end: number } | { state: "none" } | { state: "two" };

export function findSection(scanned: readonly ScannedLine[], heading: string): SectionFind {
  const hits: number[] = [];
  for (const [k, l] of scanned.entries()) if (l.heading?.level === 2 && l.heading.text === heading) hits.push(k);
  if (!hits.length) return { state: "none" };
  if (hits.length > 1) return { state: "two" };
  const at = hits[0]!;
  let end = scanned.length;
  for (let k = at + 1; k < scanned.length; k++) if (scanned[k]!.heading && scanned[k]!.heading!.level <= 2) { end = k; break; }
  return { state: "one", at, end };
}

export type Region =
  /** Exactly one well-formed pair inside the section: `open` and `close` are the markers' line indexes. */
  | { state: "ok"; open: number; close: number; section: { at: number; end: number } }
  /** The heading is there and the file has no marker at all: the block hasn't been added yet. */
  | { state: "no-markers"; section: { at: number; end: number } }
  /** No such heading, and no marker anywhere. */
  | { state: "no-heading" }
  /** The heading twice: Alembic can't tell which section is meant. */
  | { state: "two-headings" }
  /** Markers that aren't exactly one well-formed pair in that section. `why`: plain words for the teacher. */
  | { state: "malformed"; why: string };

/** Find the generated region of a document's text (`heading`: the definition's `generated.heading`). */
export function findGeneratedRegion(text: string, heading: string): Region {
  const lines = text.split("\n");
  const scanned = scanLines(lines);
  const opens: number[] = [];
  const closes: number[] = [];
  let odd = false;
  for (const [k, l] of scanned.entries()) {
    if (l.fenced) continue;
    const t = bare(l.text);
    if (OPEN_RE.test(t)) opens.push(k);
    else if (CLOSE_RE.test(t)) closes.push(k);
    else if (MARKER_LIKE.test(t)) odd = true;
  }
  const sec = findSection(scanned, heading);
  if (sec.state === "two") return { state: "two-headings" };
  const any = opens.length + closes.length > 0 || odd;
  if (sec.state === "none") return any ? { state: "malformed", why: `its list markers aren't under the heading “${heading}”` } : { state: "no-heading" };
  if (!any) return { state: "no-markers", section: { at: sec.at, end: sec.end } };
  if (odd) return { state: "malformed", why: "one of its list markers is written differently from the others" };
  const inside = (k: number) => k > sec.at && k < sec.end;
  if (opens.some((k) => !inside(k)) || closes.some((k) => !inside(k))) return { state: "malformed", why: `a list marker sits outside the section “${heading}”` };
  if (opens.length !== 1 || closes.length !== 1) {
    if (opens.length > 1 && closes.length > 1) return { state: "malformed", why: "the list's markers are there more than once" };
    if (opens.length === 0) return { state: "malformed", why: "the end marker has no start marker" };
    if (closes.length === 0) return { state: "malformed", why: "the start marker has no end marker" };
    return { state: "malformed", why: opens.length > 1 ? "a start marker is there twice (one inside the other)" : "an end marker is there twice" };
  }
  const open = opens[0]!, close = closes[0]!;
  if (close < open) return { state: "malformed", why: "the end marker comes before the start marker" };
  const source = OPEN_RE.exec(bare(scanned[open]!.text))![1];
  if (source !== GENERATED_SOURCE) return { state: "malformed", why: `the start marker names “${source}”, not “${GENERATED_SOURCE}”` };
  // A heading inside the region would cut the section in two: the next heading of level ≤ 2 already ends the section,
  // so only deeper headings can be here; they are part of the region and replaced like any other line.
  return { state: "ok", open, close, section: { at: sec.at, end: sec.end } };
}

/* -------------------------------------------------------------------------- *
 * Writing the lines
 * -------------------------------------------------------------------------- */

// Characters Markdown, orz-markdown and HTML give a meaning to in running text: written with a backslash, so a title
// reads as itself (a title can't open a link, an emphasis, a tag, a directive or a marker).
const ESCAPE = /[\\`*_[\]<>#!|{}~$&^=+]/g;

/** A unit's title as plain text inside a generated line: one line, Markdown and HTML characters escaped. */
export function escapeGeneratedTitle(title: string): string {
  return title.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().replace(ESCAPE, (c) => `\\${c}`);
}

const BLOCK_ID = /\{\{attrs\[[^\]]*\]\}\}/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern that finds a line's slug from the definition's `line` (its literal parts exact, `{title}` anything). */
function lineMatcher(line: string): RegExp {
  let re = "";
  for (const part of line.split(/(\{n\}|\{slug\}|\{title\})/)) {
    if (part === "{n}") re += "\\d+";
    else if (part === "{slug}") re += "([a-z0-9]+(?:-[a-z0-9]+)*)";
    else if (part === "{title}") re += ".*";
    else re += escapeRe(part).replace(/ /g, "[ \\t]*");
  }
  return new RegExp(`^[ \\t]*${re}[ \\t]*$`);
}

/** The block ids on each old line, by its unit's slug (first line wins). */
function idsBySlug(previous: readonly string[], line: string): Map<string, string[]> {
  const re = lineMatcher(line);
  const out = new Map<string, string[]>();
  for (const raw of previous) {
    const l = bare(raw);
    const ids = l.match(BLOCK_ID) ?? [];
    const m = re.exec(l.replace(BLOCK_ID, "").trimEnd());
    if (m && !out.has(m[1]!)) out.set(m[1]!, ids);
  }
  return out;
}

/** The lines for these units (`{n}` 1-based), each keeping the block ids its unit's old line had. */
export function generatedLines(units: readonly GeneratedUnit[], line: string, previous: readonly string[] = []): string[] {
  const ids = idsBySlug(previous, line);
  return units.map((u, k) => {
    const text = line.split(/(\{n\}|\{slug\}|\{title\})/).map((p) => (p === "{n}" ? String(k + 1) : p === "{slug}" ? u.slug : p === "{title}" ? escapeGeneratedTitle(u.title) : p)).join("");
    const kept = ids.get(u.slug) ?? [];
    return kept.length ? `${text} ${kept.join(" ")}` : text;
  });
}

/** What a region holds, compared without block ids, trailing spaces and blank lines (an id added isn't an edit). */
const comparable = (lines: readonly string[]) => lines.map((l) => bare(l).replace(BLOCK_ID, "").trimEnd()).filter((l) => l.trim()).join("\n");

export type Regenerated =
  /** Written (or already as it should be: `changed` false). `replaced`: the region held something other than what
   *  Alembic would have written for the units before (someone edited inside it); its old text is in History. */
  | { state: "written"; text: string; changed: boolean; replaced: boolean }
  | { state: "no-markers" | "no-heading" | "two-headings" }
  | { state: "malformed"; why: string };

/**
 * The document with its generated region written for `units`. `before`: the units the region was last written for
 * (the course's units before this change); when the region differs from what they give, `replaced` says so. Only the
 * region's lines change; every other byte stays.
 */
export function regenerate(text: string, spec: GeneratedSpec, units: readonly GeneratedUnit[], before?: readonly GeneratedUnit[]): Regenerated {
  const r = findGeneratedRegion(text, spec.heading);
  if (r.state !== "ok") return r;
  const lines = text.split("\n");
  const old = lines.slice(r.open + 1, r.close);
  const eol = lines[r.open]!.endsWith("\r") ? "\r" : "";
  const fresh = generatedLines(units, spec.line, old).map((l) => l + eol);
  const next = [...lines.slice(0, r.open + 1), ...fresh, ...lines.slice(r.close)].join("\n");
  const replaced = before !== undefined && comparable(old) !== comparable(generatedLines(before, spec.line));
  return { state: "written", text: next, changed: next !== text, replaced };
}

/* -------------------------------------------------------------------------- *
 * The first time (an existing course, course-map-v3 §4.2): only when the teacher confirms
 * -------------------------------------------------------------------------- */

const LIST_ITEM = /^ {0,3}(?:\d{1,9}[.)]|[-*+])(?:[ \t]|$)/;

export type Adoption =
  | { ok: true; text: string; changed: boolean;
      /** What the section says now and will say (for the before/after the teacher confirms). */
      before: string; after: string;
      /** "update" (markers there), "wrap" (markers put around the section's list), "add" (the heading and the list added). */
      how: "update" | "wrap" | "add" }
  | { ok: false; why: string };

/**
 * Bring the document's generated block up to date, adding it the first time: with markers there, the region is
 * rewritten; with the heading but no markers, the section's first list is replaced by the markers and the generated
 * list (anything else in the section stays where it is; a section without a list gets the block right under its
 * heading); without the heading, the heading and the block are added at the end. The heading twice, or markers that
 * aren't one well-formed pair: refused, in plain words. Only for the teacher's explicit confirmation.
 */
export function adoptGeneratedBlock(text: string, spec: GeneratedSpec, units: readonly GeneratedUnit[]): Adoption {
  const r = findGeneratedRegion(text, spec.heading);
  const lines = text.split("\n");
  const sectionText = (at: number, end: number, ls: readonly string[]) => ls.slice(at + 1, end).join("\n").replace(/^\n+|\s+$/g, "");
  if (r.state === "two-headings") return { ok: false, why: `the course map has the heading “${spec.heading}” twice; keep one, then try again` };
  if (r.state === "malformed") return { ok: false, why: `the chapter list in the course map can't be kept up to date: ${r.why}. Open it and remove the broken marker, then try again` };
  if (r.state === "ok") {
    const g = regenerate(text, spec, units);
    if (g.state !== "written") return { ok: false, why: "the chapter list can't be written" };
    const after = findGeneratedRegion(g.text, spec.heading);
    const end = after.state === "ok" ? after.section.end : r.section.end;
    return { ok: true, text: g.text, changed: g.changed, before: sectionText(r.section.at, r.section.end, lines), after: sectionText(r.section.at, end, g.text.split("\n")), how: "update" };
  }
  const eol = text.includes("\r\n") ? "\r" : "";
  const block = [GENERATED_OPEN, ...generatedLines(units, spec.line), GENERATED_CLOSE].map((l) => l + eol);
  if (r.state === "no-heading") {
    const trimmed = text.replace(/\s+$/, "");
    const add = [`## ${spec.heading}`, "", ...block.map((l) => l.replace(/\r$/, ""))].map((l) => l + eol);
    const next = `${trimmed}${eol}\n${eol}\n${add.join("\n")}\n`;
    return { ok: true, text: next, changed: true, before: "", after: add.map((l) => l.replace(/\r$/, "")).slice(2).join("\n"), how: "add" };
  }
  // The heading, no markers: the section's first list (outside fences) is replaced; else the block goes under the heading.
  const { at, end } = r.section;
  const scanned = scanLines(lines);
  let start = -1;
  for (let k = at + 1; k < end; k++) if (!scanned[k]!.fenced && LIST_ITEM.test(bare(lines[k]!))) { start = k; break; }
  let next: string[];
  if (start < 0) {
    next = [...lines.slice(0, at + 1), eol, ...block, ...(at + 1 < lines.length && bare(lines[at + 1]!).trim() ? [eol] : []), ...lines.slice(at + 1)];
  } else {
    // The list runs over its items, their indented or lazy continuation lines, and blank lines between items.
    let last = start;
    for (let k = start + 1; k < end; k++) {
      const l = bare(lines[k]!);
      if (scanned[k]!.fenced) break;
      if (LIST_ITEM.test(l) || (/^[ \t]+\S/.test(l)) || (l.trim() && bare(lines[k - 1]!).trim() && !scanned[k]!.heading)) { last = k; continue; }
      if (!l.trim()) {
        let n = k + 1;
        while (n < end && !bare(lines[n]!).trim()) n++;
        if (n < end && !scanned[n]!.fenced && (LIST_ITEM.test(bare(lines[n]!)) || /^[ \t]+\S/.test(bare(lines[n]!)))) { k = n - 1; continue; }
      }
      break;
    }
    next = [...lines.slice(0, start), ...block, ...lines.slice(last + 1)];
  }
  const out = next.join("\n");
  const found = findGeneratedRegion(out, spec.heading);
  const newEnd = found.state === "ok" ? found.section.end : end;
  return { ok: true, text: out, changed: out !== text, before: sectionText(at, end, lines), after: sectionText(at, newEnd, next), how: "wrap" };
}

/** Is the document's generated region what Alembic would write for these units now (block ids aside)? */
export function generatedUpToDate(text: string, spec: GeneratedSpec, units: readonly GeneratedUnit[]): boolean | null {
  const r = findGeneratedRegion(text, spec.heading);
  if (r.state !== "ok") return null;
  const lines = text.split("\n");
  return comparable(lines.slice(r.open + 1, r.close)) === comparable(generatedLines(units, spec.line));
}
