/**
 * The version rule (docs/specs/v3/write-path-v3.md §4–§5, §4.1 blocks): what
 * happens when a change arrives for one file. Pure — the course committer
 * supplies the three texts (base, current at the working-repo head, incoming)
 * and acts on the decision.
 *
 * How a file combines comes from the site type definition (`edits`, contract
 * §5); since A5 the blocks are orz-markdown's (`splitBlocks`,
 * `orz-markdown/carrier` 2.8.0, FC-02 "Stability limits"; RULES §2.4: Alembic
 * scans no Markdown itself): `sections` combines by `##` section; `blocks`
 * combines by the block orz-markdown sees for the file's kind (slides per
 * slide, other Markdown per `##` section); `whole` is one block, so a
 * concurrent change keeps both versions; `keep-both` never combines; `binary`
 * (figures) never combines; `constructs` (This semester's form pages, `termFormPathKind`) combines by top-level
 * construct: each paragraph, list, table and heading its own block, so the forms' fields and entries combine one by one.
 */

import { blockFingerprint, canonicalize, kindFromFilename, readHeader, splitBlocks as orzSplitBlocks, withoutHeader, type Kind } from "orz-markdown/carrier";
import { isRecordsPath, sha256Hex } from "@alembic/package-contract";

/* -------------------------------------------------------------------------- *
 * Blocks
 * -------------------------------------------------------------------------- */

/**
 * How a file combines: the definition's `edits`, `binary` for a figure, or `constructs` for a page of This semester's
 * forms (one block per top-level construct: 2026-12-10 re-check F2, two people's changes to different fields combine).
 */
export type FileKind = "sections" | "blocks" | "whole" | "keep-both" | "binary" | "constructs";

/**
 * The orz kind a file's text is split as (A5), or null when it combines as one
 * block: `sections` always as `md` (`##` sections); `blocks` by the kind its
 * Markdown file name gives (FC-18), one block for a file that is not Markdown;
 * `whole`, `keep-both` and `binary` never split.
 */
export function blockKind(path: string, kind: FileKind): Kind | null {
  if (kind === "sections" || kind === "constructs") return "md";
  if (kind === "blocks" && /\.md$/i.test(path)) return kindFromFilename(path) ?? "md";
  return null;
}

/** One block of a text: its own bytes, its merge key and its FC-02 id. */
export interface TextPart {
  text: string;
  /** The fingerprint of the block's canonical form: whitespace-only differences give the same key. */
  key: string;
  id: string | null;
  duplicate: boolean;
}

/** How a text is cut: `##` sections (md, paged; a preamble before the first) or one block per slide; `block`: one per top-level construct. */
export type BlockUnit = "section" | "block";
const splitOptions = (kind: Kind, unit: BlockUnit = "section") => (unit === "block" ? { kind, unit } : { kind, unit, depth: 2 });
/** The unit a file kind is cut by (`constructs`: one block per top-level construct). */
export const blockUnit = (kind: FileKind): BlockUnit => (kind === "constructs" ? "block" : "section");

/** The canonical fingerprint of a block's text (cached: most blocks are the same in all three versions). */
function keyOf(text: string, kind: Kind, cache: Map<string, string>): string {
  const k = `${kind}\u0000${text}`;
  let key = cache.get(k);
  if (key === undefined) {
    try {
      key = blockFingerprint(canonicalize(text, kind));
    } catch {
      key = blockFingerprint(text); // never stop a save on the canonical form: compare the bytes
    }
    cache.set(k, key);
  }
  return key;
}

/** The blocks of a text as orz-markdown splits it; one block (or none) when it has no orz kind. */
export function textParts(text: string, kind: Kind | null, cache = new Map<string, string>(), unit: BlockUnit = "section"): TextPart[] {
  if (text === "") return [];
  if (kind === null) return [{ text, key: `raw:${text}`, id: null, duplicate: false }];
  return orzSplitBlocks(text, splitOptions(kind, unit)).map((b) => {
    const t = text.slice(b.start, b.end);
    return { text: t, key: keyOf(t, kind, cache), id: b.id, duplicate: b.duplicate === true };
  });
}

/** Split into segments that concatenate back to the exact input (`path` names the kind; see `blockKind`). */
export function splitBlocks(text: string, kind: FileKind, path = "document.md"): string[] {
  return textParts(text, blockKind(path, kind), undefined, blockUnit(kind)).map((p) => p.text);
}

/* -------------------------------------------------------------------------- *
 * Three-way merge over block sequences (diff3 with atomic blocks)
 * -------------------------------------------------------------------------- */

interface Hunk {
  /** Base range [start, end) replaced by `with` (indices into the other side). start === end is an insertion at `start`. */
  start: number;
  end: number;
  with: number[];
}

/** Hunks turning `base` into `other`, and which base block each unchanged one of `other` is, from an LCS alignment. */
function align(base: readonly string[], other: readonly string[]): { hunks: Hunk[]; match: Map<number, number> } {
  const n = base.length;
  const m = other.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = base[i] === other[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: Hunk[] = [];
  const match = new Map<number, number>();
  let i = 0;
  let j = 0;
  let open: Hunk | null = null;
  const flush = () => {
    if (open) out.push(open);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === other[j]) {
      flush();
      match.set(i, j);
      i++;
      j++;
    } else if (i < n && j < m && lcs[i + 1]![j + 1]! === lcs[i]![j]!) {
      // A replacement that loses no match is preferred to an insertion here and a deletion further on: with
      // repeated blocks (blank slides, identical sections) the latter would place the change at another copy
      // and a deletion both sides seem to make would be deduped, bringing a copy back (A5 audit round 2 M2).
      open ??= { start: i, end: i, with: [] };
      open.with.push(j);
      open.end = i + 1;
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      open ??= { start: i, end: i, with: [] };
      open.with.push(j);
      j++;
    } else {
      open ??= { start: i, end: i, with: [] };
      open.end = i + 1;
      i++;
    }
  }
  flush();
  // A one-for-one replacement of k blocks is k independent block edits:
  // split it, so an identical edit resent alongside a new one is recognised
  // block by block (G2 finding 2).
  const hunks = out.flatMap((hk) =>
    hk.end - hk.start === hk.with.length && hk.with.length > 1
      ? hk.with.map((w, k) => ({ start: hk.start + k, end: hk.start + k + 1, with: [w] }))
      : [hk],
  );
  return { hunks, match };
}

/**
 * Two hunks conflict if their base ranges overlap, or if both insert at the
 * same base position, or one inserts at a position the other replaces or
 * borders (an insertion next to an edit is ambiguous: refuse to guess).
 */
function conflicts(a: Hunk, b: Hunk): boolean {
  const aIns = a.start === a.end;
  const bIns = b.start === b.end;
  if (aIns && bIns) return a.start === b.start;
  if (aIns) return a.start >= b.start && a.start <= b.end;
  if (bIns) return b.start >= a.start && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

/** Where a merged block comes from: a block of the current or the incoming version. */
export type MergedRef =
  | { side: "current" | "incoming"; index: number }
  /** A block both sides changed, combined inside (`inner`): its text, and the block it stands for on each side. */
  | { side: "merged"; text: string; current: number; incoming: number };

/**
 * Combine two edits of `base` over block keys; null if they touch the same
 * block. A block unchanged on both sides is written from the current version,
 * or from the incoming one when only that side changed its bytes (a
 * whitespace-only edit, same key).
 */
export function mergeKeys(base: readonly string[], current: readonly string[], incoming: readonly string[], raw?: {
  base: readonly string[];
  current: readonly string[];
  incoming: readonly string[];
}, inner?: (base: number, current: number, incoming: number) => string | null): MergedRef[] | null {
  const ac = align(base, current);
  const ai = align(base, incoming);
  const keysOf = (h: Hunk, side: readonly string[]) => h.with.map((w) => side[w]);
  const same = (x: Hunk, y: Hunk) => {
    if (x.start !== y.start || x.end !== y.end || x.with.length !== y.with.length) return false;
    const xs = keysOf(x, current);
    const ys = keysOf(y, incoming);
    return xs.every((w, k) => w === ys[k]);
  };
  const hc = ac.hunks;
  // Moves (§4 rule 5: "reorders count as changes to every moved block"). The alignment shows a move as a
  // deletion plus an insertion of the same key elsewhere; a base block a side deletes and re-inserts is moved
  // by that side. A deletion of it on the other side is then not "the same change" (A5 audit M1: a move must
  // not undo the other side's deletion), nor is a different move of it (M2: written twice).
  const movedBy = (hunks: readonly Hunk[], side: readonly string[]) => {
    const inserted = new Set(hunks.flatMap((h) => keysOf(h, side)));
    const moved = new Set<number>();
    for (const h of hunks) for (let p = h.start; p < h.end; p++) if (inserted.has(base[p]!)) moved.add(p);
    return moved;
  };
  const movedC = movedBy(hc, current);
  const movedI = movedBy(ai.hunks, incoming);
  const carrying = (hunks: readonly Hunk[], side: readonly string[], key: string) => hunks.filter((h) => keysOf(h, side).includes(key));
  /** Both sides moved base block `p` the same way (a resent move): deleted on both, re-inserted by the same hunks. */
  const sameMove = (p: number) => {
    if (!movedC.has(p) || !movedI.has(p)) return false;
    const xs = carrying(hc, current, base[p]!);
    const ys = carrying(ai.hunks, incoming, base[p]!);
    return xs.length === ys.length && xs.every((x, k) => same(x, ys[k]!));
  };
  /** The moved base blocks a hunk touches: one it deletes or replaces, or one whose key it inserts. */
  const movesIn = (h: Hunk, side: readonly string[]) => {
    const keys = new Set(keysOf(h, side));
    return [...new Set([...movedC, ...movedI])].filter((p) => (p >= h.start && p < h.end) || keys.has(base[p]!));
  };
  // The same change made on both sides (a resent edit) is not a conflict (G2 finding 2), unless it is part of
  // a move that the other side did not make the same way.
  let hi = ai.hunks.filter((y) => !(hc.some((x) => same(x, y)) && movesIn(y, incoming).every(sameMove)));
  // One block (a `##` section) changed in place by both sides, moved by neither: combined inside, construct by construct,
  // when the caller can (`inner`; 2026-12-10, BV12 D1: two people's edits of neighbouring paragraphs of one section).
  const combinedInside = new Map<Hunk, MergedRef>();
  if (inner) {
    const single = (h: Hunk) => h.end === h.start + 1 && h.with.length === 1;
    for (const a of hc) {
      if (!single(a) || movedC.has(a.start) || movedI.has(a.start)) continue;
      const b = hi.find((y) => single(y) && y.start === a.start);
      if (!b || hc.some((x) => x !== a && conflicts(x, b)) || hi.some((y) => y !== b && conflicts(a, y))) continue;
      const text = inner(a.start, a.with[0]!, b.with[0]!);
      if (text === null) continue;
      combinedInside.set(a, { side: "merged", text, current: a.with[0]!, incoming: b.with[0]! });
      hi = hi.filter((y) => y !== b);
    }
  }
  for (const a of hc) for (const b of hi) if (conflicts(a, b)) return null;
  // An edited block moved to two places (A5 audit M2): both sides delete or replace the same base block and
  // insert the same new block in different places; it would be written twice, so it is a conflict. Plain
  // insertions of the same block in different places (a blank slide, an "Answer:" stub) combine: two copies
  // (A5 audit round 2 M1).
  const removed = (hunks: readonly Hunk[]) => new Set(hunks.flatMap((h) => Array.from({ length: h.end - h.start }, (_, k) => h.start + k)));
  const removedC = removed(hc);
  const removedBoth = [...removed(ai.hunks)].some((p) => removedC.has(p));
  if (removedBoth) {
    const insertedC = new Set(hc.flatMap((h) => keysOf(h, current)));
    if (hi.some((y) => keysOf(y, incoming).some((k) => insertedC.has(k)))) return null;
  }
  const all = [...hc.map((h) => ({ ...h, side: "current" as const, src: h })), ...hi.map((h) => ({ ...h, side: "incoming" as const, src: h }))].sort(
    (x, y) => x.start - y.start || x.end - y.end || (x.side === y.side ? 0 : x.side === "current" ? -1 : 1),
  );
  const out: MergedRef[] = [];
  const unchanged = (pos: number) => {
    const c = ac.match.get(pos)!;
    const i = ai.match.get(pos);
    // Only the incoming side touched its bytes (same key): keep that side's bytes.
    if (raw && i !== undefined && raw.current[c] === raw.base[pos] && raw.incoming[i] !== raw.base[pos]) out.push({ side: "incoming", index: i });
    else out.push({ side: "current", index: c });
  };
  let pos = 0;
  for (const h of all) {
    while (pos < h.start) unchanged(pos++);
    const both = combinedInside.get(h.src);
    if (both) out.push(both);
    else for (const w of h.with) out.push({ side: h.side, index: w });
    pos = Math.max(pos, h.end);
  }
  while (pos < base.length) unchanged(pos++);
  return out;
}

/** Combine two edits of `base` (blocks compared by their text); null if they touch the same block. */
export function mergeBlocks(base: string[], current: string[], incoming: string[]): string[] | null {
  const refs = mergeKeys(base, current, incoming);
  return refs === null ? null : refs.map((r) => (r.side === "merged" ? r.text : (r.side === "current" ? current : incoming)[r.index]!));
}

/** A block followed by one it was not followed by in its own version ends with a blank line (else they would join). */
function withBlankLineAfter(text: string): string {
  if (/\n[ \t]*\r?\n$/.test(text) || /^[ \t\r\n]*$/.test(text)) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return text.endsWith("\n") ? text + eol : text + eol + eol;
}

export type MergeResult = { ok: true; text: string } | { ok: false; reason: "same-block" | "block-boundaries" };

/**
 * Combine two concurrent edits of one text block by block (A5, write-path-v3
 * §4.1). Blocks are compared by the fingerprint of their canonical form, so
 * whitespace-only differences never conflict; each side's own bytes are
 * written. The result is split again: blocks that would join, or an id carried
 * twice that neither side carries twice, is a conflict (FC-02 stability limits,
 * CLAIMS B.3), never a silent merge.
 */
export function mergeText(baseText: string, currentText: string, incomingText: string, kind: Kind | null, unit: BlockUnit = "section"): MergeResult {
  const cache = new Map<string, string>();
  const b = textParts(baseText, kind, cache, unit);
  const c = textParts(currentText, kind, cache, unit);
  const i = textParts(incomingText, kind, cache, unit);
  const keys = (ps: TextPart[]) => ps.map((p) => p.key);
  const texts = (ps: TextPart[]) => ps.map((p) => p.text);
  // A `##` section both changed is combined inside, construct by construct (each paragraph, list, table, heading its
  // own block), so two people's edits of neighbouring paragraphs combine (2026-12-10, BV12 D1). Not slides: a slide
  // both changed keeps both versions (A5.2).
  const inner = kind !== null && kind !== "slides" && unit === "section"
    ? (p: number, ci: number, ii: number) => { const r = mergeText(b[p]!.text, c[ci]!.text, i[ii]!.text, kind, "block"); return r.ok ? r.text : null; }
    : undefined;
  const refs = mergeKeys(keys(b), keys(c), keys(i), { base: texts(b), current: texts(c), incoming: texts(i) }, inner);
  if (refs === null) return { ok: false, reason: "same-block" };
  const textOf = (r: MergedRef) => (r.side === "merged" ? r.text : (r.side === "current" ? c : i)[r.index]!.text);
  /** The block's index in one side's version (a combined block stands for one block of each side). */
  const at = (r: MergedRef, side: "current" | "incoming") => (r.side === "merged" ? r[side] : r.side === side ? r.index : undefined);
  const follows = (r: MergedRef, next: MergedRef) =>
    (["current", "incoming"] as const).some((side) => { const x = at(r, side); const y = at(next, side); return x !== undefined && y === x + 1; });
  const written = refs.map((r, k) => {
    const next = refs[k + 1];
    const t = textOf(r);
    return next === undefined || follows(r, next) ? t : withBlankLineAfter(t);
  });
  const text = written.join("");
  if (kind === null) return { ok: true, text };
  // Re-split: the merged text must have exactly the blocks written, else boundaries moved (B.3).
  const again = orzSplitBlocks(text, splitOptions(kind, unit));
  if (again.length !== written.length || again.some((blk, k) => blk.fingerprint !== blockFingerprint(written[k]!))) {
    return { ok: false, reason: "block-boundaries" };
  }
  const carriedTwice = new Set([...c, ...i].filter((p) => p.duplicate).map((p) => p.id));
  if (again.some((blk) => blk.duplicate === true && !carriedTwice.has(blk.id))) return { ok: false, reason: "same-block" };
  return { ok: true, text };
}

/* -------------------------------------------------------------------------- *
 * The decision
 * -------------------------------------------------------------------------- */

export interface FileChangeInput {
  path: string;
  kind: FileKind;
  /** sha256 of the version the change started from; null = new file. */
  baseVersion: string | null;
  /** Text of that version, if Alembic still has it; undefined = unavailable. */
  baseText?: string | null;
  /** Text at the working-repo head; null = the file does not exist there. */
  currentText: string | null;
  /** The incoming text; null = delete. */
  incomingText: string | null;
  /** A sync from an open editor (Door A). */
  fromOpenEditor: boolean;
  /** The document already has an open Both-changed item involving another person. */
  openItemWithOther?: boolean;
  /** Optional format validation for a combined text (e.g. FC-18 header parse). */
  validate?: (text: string) => boolean;
  /** Coursewerk records may be written (harness changesets and system rows only). */
  allowRecords?: boolean;
}

export type FileDecision =
  | { outcome: "landed"; write: string | null; noop: boolean }
  | { outcome: "combined"; write: string }
  /** Both kept: `top` is written as the head version, `kept` is committed before it. */
  | { outcome: "both-changed"; top: string | null; kept: string | null; reason: BothReason }
  | { outcome: "refused"; reason: "records-not-editable" | "records-stale" | "manifest-not-editable" };

export type BothReason =
  | "same-block"
  | "base-unavailable"
  | "plan-file"
  | "binary"
  | "delete-vs-edit"
  | "restore-vs-edit"
  | "edit-vs-delete"
  | "create-exists"
  | "invalid-combination"
  /** The combined text would split differently than its blocks (blocks joining: FC-02 stability limits). */
  | "block-boundaries";

const NEVER_COMBINED: readonly FileKind[] = ["keep-both"];

const v = async (t: string | null): Promise<string | null> => (t === null ? null : sha256Hex(t));

/** A text's header part (its settings, FC-18 §5: the leading `{{nyml}}` blocks) and its body, as the kit reads them. */
function splitSettings(text: string): { settings: string; body: string } {
  const { body } = withoutHeader(text);
  return { settings: text.slice(0, text.length - body.length), body };
}

/**
 * Rule 3b: `current` differs from `base` only in its settings, and `incoming` has `base`'s settings: the incoming body
 * under the current settings. Null when the rule doesn't apply (no base text, a body changed on both sides, the
 * incoming change touched the settings too, no settings at all).
 */
async function settingsOnlyMeanwhile(c: FileChangeInput): Promise<string | null> {
  if (c.baseText === undefined || c.baseText === null || c.currentText === null || c.incomingText === null) return null;
  if ((await sha256Hex(c.baseText)) !== c.baseVersion) return null;
  try {
    if (!readHeader(c.baseText) || !readHeader(c.currentText)) return null;
    const base = splitSettings(c.baseText);
    const current = splitSettings(c.currentText);
    const incoming = splitSettings(c.incomingText);
    if (current.body !== base.body || incoming.settings !== base.settings || current.settings === base.settings) return null;
    const text = current.settings + incoming.body;
    // It must read back as those settings over that body (a body starting like a header would be read into it).
    const again = splitSettings(text);
    return again.settings === current.settings && again.body === incoming.body && (!c.validate || c.validate(text)) ? text : null;
  } catch {
    return null;
  }
}

/** Apply the version rule to one file. */
export async function decideFile(c: FileChangeInput): Promise<FileDecision> {
  const records = isRecordsPath(c.path);
  if (records && !c.allowRecords) return { outcome: "refused", reason: "records-not-editable" };
  if (c.path === "alembic.json") return { outcome: "refused", reason: "manifest-not-editable" };

  const current = await v(c.currentText);
  const incoming = await v(c.incomingText);

  // The type package's records are never combined (agent-runtime §15): a record lands only on the version it was
  // made from; a stale one refuses the whole changeset, and the tool reads it again.
  if (records) {
    if (incoming === current) return { outcome: "landed", write: c.incomingText, noop: true };
    if (c.baseVersion === current) return { outcome: "landed", write: c.incomingText, noop: false };
    return { outcome: "refused", reason: "records-stale" };
  }

  // Rule 0: the head already holds exactly the incoming content (a replay).
  if (incoming === current) return { outcome: "landed", write: c.incomingText, noop: true };
  // Rule 1: started from the current version.
  if (c.baseVersion === current) return { outcome: "landed", write: c.incomingText, noop: false };

  // From here on, someone else changed the file since `base`.
  const typistOnTop = c.fromOpenEditor && !c.openItemWithOther;
  const both = (reason: BothReason, allowTypist = true): FileDecision =>
    allowTypist && typistOnTop
      ? { outcome: "both-changed", top: c.incomingText, kept: c.currentText, reason }
      : { outcome: "both-changed", top: c.currentText, kept: c.incomingText, reason };

  // Rule 3: deletes and creates.
  if (c.incomingText === null) return both("delete-vs-edit", false); // a delete never wins over an edit
  if (c.currentText === null) return both("edit-vs-delete", false); // the edit is kept; restoring it is offered
  if (c.baseVersion === null) return both("create-exists");

  // Rule 3b: only the page's settings (its header) changed meanwhile, and the incoming change left them as they were
  // (a course theme applied while the page was open, owner 2026-11-26): the incoming text under the current settings.
  // The body is the incoming one byte for byte, so nothing is combined (any kind, plan files too).
  if (c.kind !== "binary" && /\.md$/i.test(c.path)) {
    const settingsOnly = await settingsOnlyMeanwhile(c);
    if (settingsOnly !== null) return { outcome: "combined", write: settingsOnly };
  }
  // Rule 4: course-plan files never combine, and current always stays on top.
  if (NEVER_COMBINED.includes(c.kind)) return both("plan-file", false);
  // Rule 6: binary files never combine.
  if (c.kind === "binary") return both("binary");
  // Rule 2: no base text, no combination.
  if (c.baseText === undefined || c.baseText === null || (await sha256Hex(c.baseText)) !== c.baseVersion) return both("base-unavailable");

  // Rule 5: combine at block level (§4.1).
  const merged = mergeText(c.baseText, c.currentText, c.incomingText, blockKind(c.path, c.kind), blockUnit(c.kind));
  if (!merged.ok) return both(merged.reason);
  const text = merged.text;
  if (c.validate && !c.validate(text)) return both("invalid-combination");
  return { outcome: "combined", write: text };
}
