/**
 * A three-way combine by lines (adapt-suggest-update-v3 §3, blind round A H2): `base` is the version both sides started
 * from, `ours` the page now, `theirs` the change being brought in. Edits in different places combine; only edits that
 * touch the same lines (or both insert at one place) overlap, and then nothing is combined. Pure.
 */
import { lineHunks, type LineHunk } from "./diff-lines";

export type Combined = { ok: true; text: string } | { ok: false; reason: "overlap" | "too-large"; overlaps: number };

/**
 * Two edits overlap when they change some of the same lines, or both insert at one place (their order can't be known).
 * Edits that only touch (a paragraph changed next to one added) don't (blind re-check LOW).
 */
const overlap = (a: LineHunk, b: LineHunk) =>
  (a.start < b.end && b.start < a.end) || (a.start === b.start && (a.start === a.end) === (b.start === b.end));
const same = (a: LineHunk, b: LineHunk) => a.start === b.start && a.end === b.end && a.lines.length === b.lines.length && a.lines.every((l, k) => l === b.lines[k]);

/**
 * `onOverlap` decides the overlapping passages only (blind re-check R2): "ours" keeps the page's own passage, "theirs"
 * takes the incoming one; every edit elsewhere, on either side, is combined either way. Without it an overlap refuses.
 */
export function combineThreeWay(base: string, ours: string, theirs: string, onOverlap?: "ours" | "theirs"): Combined {
  if (theirs === base || theirs === ours) return { ok: true, text: ours };
  if (ours === base) return { ok: true, text: theirs };
  const o = lineHunks(base, ours);
  const t = lineHunks(base, theirs);
  if (!o || !t) return { ok: false, reason: "too-large", overlaps: 0 };
  let overlaps = 0;
  const clashing = new Set<LineHunk>();
  const theirsTaken: LineHunk[] = [];
  for (const h of t) {
    const clash = o.filter((x) => overlap(x, h));
    if (clash.length === 0) { theirsTaken.push(h); continue; }
    if (clash.length === 1 && same(clash[0]!, h)) continue; // the very same edit on both sides is one edit
    overlaps++;
    if (onOverlap === "theirs") { theirsTaken.push(h); for (const c of clash) clashing.add(c); }
  }
  if (overlaps && !onOverlap) return { ok: false, reason: "overlap", overlaps };
  // Taking theirs drops only our hunks that overlap a taken one; a taken hunk of theirs that met none stays.
  const taken: LineHunk[] = [...o.filter((x) => !clashing.has(x)), ...theirsTaken];
  for (let a = 0; a < taken.length; a++) for (let b = a + 1; b < taken.length; b++) {
    if (overlap(taken[a]!, taken[b]!) && !same(taken[a]!, taken[b]!)) return { ok: false, reason: "overlap", overlaps: Math.max(overlaps, 1) };
  }
  const lines = base.split("\n");
  // Applied from the end, so earlier positions stay valid; at one position an insertion goes before a replacement.
  taken.sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start));
  for (const h of taken) lines.splice(h.start, h.end - h.start, ...h.lines);
  return { ok: true, text: lines.join("\n") };
}

/** What accepting a suggested page does to the page now (the preview and the action share it). */
export type AcceptPlan =
  | { kind: "unchanged" }            // the page already holds it
  | { kind: "add"; text: string }    // the page isn't in the course now: accepting adds it
  | { kind: "clean"; text: string }  // combined with the page now; nothing of either side is lost
  /** Both changed the same passage: the person chooses per passage; everything else is combined in both results. */
  | { kind: "overlap"; overlaps: number; keepOurs: string; takeTheirs: string }
  | { kind: "no-base" };             // the version they started from can't be found: both versions are kept

export function planAccept(i: { base: string | null; current: string | null; theirs: string }): AcceptPlan {
  if (i.current === null) return { kind: "add", text: i.theirs };
  if (i.current === i.theirs) return { kind: "unchanged" };
  if (i.base === null) return { kind: "no-base" };
  const c = combineThreeWay(i.base, i.current, i.theirs);
  if (!c.ok && c.reason === "overlap") {
    const ours = combineThreeWay(i.base, i.current, i.theirs, "ours");
    const theirs = combineThreeWay(i.base, i.current, i.theirs, "theirs");
    if (ours.ok && theirs.ok) return { kind: "overlap", overlaps: c.overlaps, keepOurs: ours.text, takeTheirs: theirs.text };
    return { kind: "no-base" };
  }
  if (!c.ok) return { kind: "no-base" };
  return c.text === i.current ? { kind: "unchanged" } : { kind: "clean", text: c.text };
}
