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
 * Reading (`parseStudyGuide`) is in `./block-parse`, exported only as
 * `@alembic/package-contract/block-parse`: it uses orz-markdown's parser
 * (A5), which must not reach client bundles through this package's index.
 * This module stays free of it (types, markers, serializing).
 */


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
/** Render the canonical marker for a block ID. */
export function formatBlockMarker(id: string): string {
  return `{{attrs[#${id}]}}`;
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
