/**
 * Reading and writing study-guide blocks in orz-markdown source.
 *
 * Block identity lives in the plain-text source as the native attrs marker
 * `{{attrs[#blk-…]}}` on a heading (confirmed canonical form, see the M0
 * spike). This module is the contract's owner of that surface syntax: it
 * reads source as heading-bounded blocks and serializes them back.
 *
 * The default block unit is the H2-bounded section (per the contract). Content
 * before the first H2 is preserved as a preamble; sub-headings (H3+) stay
 * within their section's body.
 *
 * Where sections start, and their FC-02 ids, come from orz-markdown's
 * `splitBlocks` (`orz-markdown/carrier` 2.8.0; RULES §2.4, Alembic A5): a
 * section starts at a top-level ATX `##` heading the parser reads as one —
 * never inside code, a container, a list or a quote. Still pure (no IO).
 */

import { splitBlocks } from "orz-markdown/carrier";
import { BLOCK_ID_PATTERN } from "./blocks";

export interface StudyGuideBlock {
  /** null for a heading that has no marker yet (new or imported content). */
  id: string | null;
  /** Heading text with the marker stripped, trimmed. */
  title: string;
  /** Markdown content after the heading line, trimmed. */
  body: string;
}

export interface ParsedStudyGuide {
  /** Content before the first H2 block (e.g. an H1 chapter title). May be "". */
  preamble: string;
  blocks: StudyGuideBlock[];
}

/** The canonical (well-formed) block-ID marker; capture the ID. */
export const BLOCK_MARKER_RE = /\{\{attrs\[#(blk-[a-z0-9]+)\]\}\}/;
/**
 * TOLERANT detector: any block-ID marker `{{attrs[#blk-…]}}`, well-formed OR
 * not (e.g. a malformed id containing hyphens like `blk-hazard-fault`, which an
 * offline producer may emit — see docs/specs/upload-contract.md H4). We must
 * still detect + strip it from the heading; if we only matched the strict form,
 * a malformed marker would be left as literal text polluting the title AND its
 * id silently lost. A non-conforming id is treated as anonymous (null) — the
 * save path then re-mints a fresh valid id for it.
 */
const ANY_MARKER_OPEN = "{{attrs[#blk-";

/**
 * The first match of `/\{\{attrs\[#(blk-[^\]]*)\]\}\}/` (the tolerant
 * detector) in linear time (round 5, P5.B.1.ad): the pattern rescanned to the
 * next `]` from every `{{attrs[#blk-`, so a heading of many unclosed openers
 * took seconds. Openers that share the same next `]` share one look-up.
 */
function findAnyBlockMarker(text: string): { index: number; length: number; id: string } | null {
  let close = -1; // the next `]` at or after the current opener's id
  for (let at = text.indexOf(ANY_MARKER_OPEN); at !== -1; at = text.indexOf(ANY_MARKER_OPEN, at + 1)) {
    const idStart = at + ANY_MARKER_OPEN.length - 4; // the id starts at `blk-`
    if (close < idStart) {
      close = text.indexOf("]", idStart);
      if (close === -1) return null;
    }
    if (text.startsWith("]}}", close)) {
      return { index: at, length: close + 3 - at, id: text.slice(idStart, close) };
    }
  }
  return null;
}

/** Render the canonical marker for a block ID. */
export function formatBlockMarker(id: string): string {
  return `{{attrs[#${id}]}}`;
}

function blockFromHeading(headingText: string, bodyText: string, parserId: string | null): StudyGuideBlock {
  const marker = findAnyBlockMarker(headingText);
  const raw = marker?.id;
  let title = marker ? headingText.slice(0, marker.index) + headingText.slice(marker.index + marker.length) : headingText;
  // The parser's id (explicit `{{attrs[#…]}}` or `{{attrs[id="…"]}}`): its marker is not title text either.
  if (parserId) title = title.replace(`{{attrs[#${parserId}]}}`, "").replace(`{{attrs[id="${parserId}"]}}`, "");
  // An id the parser didn't read (a marker it doesn't take as the heading's attrs) is still the block's: ids are
  // never dropped by a re-parse (CLAUDE.md rule 7).
  const id = parserId ?? (raw && BLOCK_ID_PATTERN.test(raw) ? raw : null);
  return { id, title: title.trim(), body: bodyText.trim() };
}

/**
 * A section heading the parser found is an ATX `##` heading (level 2). A
 * level-1 heading (`#`, or setext `===`) and a setext level-2 heading stay in
 * the text around them, as before A5.
 */
const ATX_H2 = /^ {0,3}##(?![^ \t\r\n])/;

/**
 * Parse a study-guide markdown file into its preamble and H2-bounded blocks.
 * Sections and ids come from `splitBlocks` (code fences, containers, lists and
 * quotes are the parser's: a `## ` line inside one is not a heading); the
 * title keeps the tolerant marker stripping (a malformed marker is removed and
 * its block is anonymous).
 */
export function parseStudyGuide(source: string): ParsedStudyGuide {
  let preamble = "";
  const blocks: StudyGuideBlock[] = [];
  let open: { heading: string; parserId: string | null; rest: string } | null = null;
  const flush = () => {
    if (open) blocks.push(blockFromHeading(open.heading, open.rest, open.parserId));
    open = null;
  };
  for (const part of studyGuideParts(source)) {
    if (part.heading !== null) {
      flush();
      open = { heading: part.heading, parserId: part.id, rest: part.rest };
    } else if (open) open.rest += part.text; // a level-1 or setext heading inside a section: its body
    else preamble += part.text;
  }
  flush();
  return { preamble: preamble.trim(), blocks };
}

interface StudyGuidePart {
  text: string;
  /** Offset of the part in the source. */
  start: number;
  /** A section's heading line text after `##` (null: not a section start); its end offset; the text after it. */
  heading: string | null;
  headingEnd: number;
  id: string | null;
  rest: string;
}

/** The last few texts read (a save or a fork reads the same text more than once: one parse each). */
const recent: Array<{ source: string; parts: StudyGuidePart[] }> = [];

function studyGuideParts(source: string): StudyGuidePart[] {
  const hit = recent.find((r) => r.source === source);
  if (hit) return hit.parts;
  const parts = readParts(source);
  recent.unshift({ source, parts });
  if (recent.length > 4) recent.pop();
  return parts;
}

function readParts(source: string): StudyGuidePart[] {
  return splitBlocks(source, { kind: "md", unit: "section", depth: 2 }).map((b) => {
    const text = source.slice(b.start, b.end);
    const nl = text.indexOf("\n");
    const first = (nl === -1 ? text : text.slice(0, nl)).replace(/\r$/, "");
    const isH2 = b.type === "section" && ATX_H2.test(first);
    return {
      text,
      start: b.start,
      heading: isH2 ? first.replace(ATX_H2, "") : null,
      headingEnd: b.start + first.length,
      id: b.id,
      rest: nl === -1 ? "" : text.slice(nl + 1),
    };
  });
}

/**
 * The lines `parseStudyGuide` reads as section headings, as offsets into the
 * source (`[start, end)`, the line without its line ending). A fork re-mints
 * the block id on every one of them (fork-remint rule 1).
 */
export function studyGuideHeadingLines(source: string): Array<{ start: number; end: number }> {
  return studyGuideParts(source)
    .filter((p) => p.heading !== null)
    .map((p) => ({ start: p.start, end: p.headingEnd }));
}

/** Serialize one block to canonical orz-markdown source (heading + body). */
export function formatBlock(block: StudyGuideBlock): string {
  const marker = block.id ? formatBlockMarker(block.id) : "";
  const heading = `## ${block.title}${marker}`;
  return block.body ? `${heading}\n\n${block.body}` : heading;
}

/**
 * Serialize a study guide back to source. Canonical and idempotent: parsing
 * the output and serializing again yields the same string.
 */
export function serializeStudyGuide(
  preamble: string,
  blocks: StudyGuideBlock[],
): string {
  const parts: string[] = [];
  if (preamble.trim()) parts.push(preamble.trim());
  for (const block of blocks) parts.push(formatBlock(block));
  return parts.join("\n\n") + "\n";
}
