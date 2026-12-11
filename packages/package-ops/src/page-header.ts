/**
 * A page keeps its header (FC-18 §5: the leading `{{nyml … }}` block with its `kind`, `title`, `uid`, `theme`…)
 * whatever text arrives for it (2026-12-11, a screenshot run: select-all and type in the page editor replaced the
 * folded "Document settings" line with the rest, and six pages were saved without their header, so without their
 * `uid`: the identity their published copy, permalinks and shared elements go by).
 *
 * The header is part of the editor's text (folded to one line, but select-all covers it, by design of the editor), so
 * the save path is where it is kept: the course committer passes every person's and the assistant's text through
 * `keepPageHeader` against the version the course holds before the version rule decides.
 *
 * - Incoming text with no header: the page's own header is put back at its top, the incoming text after it.
 * - Incoming text with another page's header (its uid differs): the page keeps its whole own header over the body.
 * - Incoming text with a header: kept as written (a changed title or theme is an edit like any other), except its
 *   `uid`, which is always the page's own: a header pasted from another page never brings that page's identity, and a
 *   uid edited by hand is put back. A page without a uid gets none from incoming text.
 * - A page the course holds without a header (or not at all, or not a Markdown page): the text as it came.
 *
 * Only the header changes; the body is byte for byte the incoming one, so block ids (CLAUDE.md rule 7) are untouched.
 * Pure; never throws.
 */

import { editHeader, readHeader } from "orz-markdown/carrier";

function headerOf(text: string) {
  try {
    return readHeader(text);
  } catch {
    return null;
  }
}

/** The page's uid as its header holds it, or null (no header, or no uid line). */
export function pageUid(text: string): string | null {
  const u = headerOf(text)?.fields["uid"]?.trim();
  return u ? u : null;
}

/** `incoming` with the header of the page the course holds as `current` kept (see above); `incoming` when nothing to keep. */
export function keepPageHeader(path: string, current: string | null, incoming: string | null): string | null {
  if (incoming === null || current === null || !/\.md$/i.test(path)) return incoming;
  const own = headerOf(current);
  if (!own) return incoming;
  const uid = own.fields["uid"]?.trim() || null;
  const theirs = headerOf(incoming);
  const reattached = (): string => {
    // The page's own header as it is written (with any BOM before it), a blank line, then the incoming text.
    const body = incoming.replace(/^\uFEFF/, "").replace(/^(?:[ \t]*(?:\r\n|\r|\n))+/, "");
    const eol = own.lineEnding;
    return current.slice(0, own.end) + eol + (body ? eol + body : "");
  };
  if (!theirs) return reattached();
  const theirUid = theirs.fields["uid"]?.trim() || null;
  if (theirUid === uid) return incoming;
  // Another page's header (pasted with its text, live check 2026-12-11): none of it is this page's, so the page keeps
  // its whole own header (title, kind, theme) over the pasted body. Only a header with no uid (removed by hand) is
  // taken as an edit, with the page's uid put back.
  if (theirUid !== null) return current.slice(0, own.end) + incoming.slice(theirs.end);
  try {
    const out = editHeader(incoming, { uid });
    if (pageUid(out) === uid) return out;
  } catch {
    /* a header the edit can't take: the page's own header over the incoming body, below */
  }
  const body = incoming.slice(theirs.end);
  return current.slice(0, own.end) + body;
}
