/**
 * Bring another person's synced change into an open editor (A8; design §7.1)
 * without touching what this person changed and hasn't synced yet.
 * Three texts: `base` (the version the editor last knew), `local` (the editor
 * now), `remote` (the new version). The remote change is applied only where
 * it doesn't overlap the local change; otherwise nothing changes on screen
 * (the next sync's version rule keeps both versions).
 *
 * Line by line (2026-12-10 re-check; before, the remote change was one region of characters, which can't tell two
 * changes apart once they are in one region, nor where an added paragraph sits next to another): the changes each side
 * made to the base's lines are compared; the remote's are put in where no local change is on the same lines (or adds at
 * the same place). A change both made the same is counted once: the remote version may hold this person's own change
 * already (the course COMBINED their save with a co-author's, and the version that comes back holds both). Texts too
 * large to compare by lines (rare) keep the one-region rule, when a whole untouched line lies between the two changes.
 */
import { diffEdit } from "./kit";

export type MergeResult =
  | { applied: true; text: string }
  | { applied: false; reason: "same-place" };

export function mergeRemote(base: string, local: string, remote: string): MergeResult {
  if (remote === base || remote === local) return { applied: true, text: local };
  if (local === base) return { applied: true, text: remote };
  const byLines = mergeLines(base, local, remote);
  if (byLines !== TOO_LARGE) return byLines === null ? { applied: false, reason: "same-place" } : { applied: true, text: byLines };
  const r = diffEdit(base, remote)!; // base[r.from, r.to) → r.insert
  const l = diffEdit(base, local)!;
  // Overlapping, touching, or on the same or neighbouring lines: the same place.
  const gap = r.to < l.from ? base.slice(r.to, l.from) : l.to < r.from ? base.slice(l.to, r.from) : null;
  if (gap === null || (gap.match(/\n/g)?.length ?? 0) < 2) return { applied: false, reason: "same-place" };
  // Apply the remote edit to the local text, shifting it past the local edit if it comes later.
  const shift = r.from > l.to ? l.insert.length - (l.to - l.from) : 0;
  const from = r.from + shift;
  const to = r.to + shift;
  return { applied: true, text: local.slice(0, from) + r.insert + local.slice(to) };
}

/** A change of lines: base lines [start, end) replaced by `lines`. */
interface Hunk { start: number; end: number; lines: string[] }

/** Above this many line pairs compared (after the common start and end), the line pass is not tried (same place). */
const MAX_CELLS = 4_000_000;

/** Lines that keep their line break (so joining them gives the text back exactly). */
const linesOf = (t: string): string[] => t.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The changes from `a` to `b` as hunks over `a`'s lines (longest common subsequence), or null when too large to compare. */
function hunks(a: string[], b: string[]): Hunk[] | null {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const n = A.length, m = B.length;
  if (n * m > MAX_CELLS) return null;
  // lcs[i][j]: the longest common subsequence of A[i..] and B[j..].
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    lcs[i * w + j] = A[i] === B[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  }
  const out: Hunk[] = [];
  let i = 0, j = 0;
  let open: Hunk | null = null;
  const close = () => { if (open) { out.push(open); open = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { close(); i++; j++; continue; }
    open ??= { start: pre + i, end: pre + i, lines: [] };
    if (j < m && (i >= n || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) { open.lines.push(B[j]!); j++; }
    else { i++; open.end = pre + i; }
  }
  close();
  return out.map((h) => slideUp(a, h));
}

/**
 * A pure insertion or deletion moved up as far as the same lines allow (a paragraph added after a blank line reads the
 * same as one added before it): the same change found by two diffs is then the same hunk.
 */
function slideUp(a: string[], h: Hunk): Hunk {
  let { start, end, lines } = h;
  if (start === end && lines.length) {
    while (start > 0 && a[start - 1] === lines[lines.length - 1]) { lines = [a[start - 1]!, ...lines.slice(0, -1)]; start--; end--; }
  } else if (!lines.length) {
    while (start > 0 && a[start - 1] === a[end - 1]) { start--; end--; }
  }
  return { start, end, lines };
}

const sameHunk = (x: Hunk, y: Hunk) => x.start === y.start && x.end === y.end && x.lines.length === y.lines.length && x.lines.every((s, k) => s === y.lines[k]);
/** Two changes meet: their base lines overlap, or both insert at the same line, or one inserts where the other starts. */
const meet = (x: Hunk, y: Hunk) => (x.start < y.end && y.start < x.end) || (x.start === y.start && (x.start === x.end || y.start === y.end));

const TOO_LARGE = Symbol("too large");

/**
 * The local text with the remote's line changes put in (its own changes found in the remote counted once), null when
 * they meet, or TOO_LARGE.
 */
function mergeLines(base: string, local: string, remote: string): string | null | typeof TOO_LARGE {
  const b = linesOf(base);
  const hl = hunks(b, linesOf(local));
  const hr = hunks(b, linesOf(remote));
  if (!hl || !hr) return TOO_LARGE;
  const take: Hunk[] = [];
  for (const h of hr) {
    if (hl.some((x) => sameHunk(x, h))) continue; // this person's own change, already on screen
    if (hl.some((x) => meet(x, h))) return null;
    take.push(h);
  }
  const all = [...hl, ...take].sort((x, y) => x.start - y.start || x.end - y.end);
  let out = "";
  let at = 0;
  for (const h of all) {
    if (h.start < at) return null; // never expected after the checks above
    out += b.slice(at, h.start).join("") + h.lines.join("");
    at = h.end;
  }
  out += b.slice(at).join("");
  return out;
}
