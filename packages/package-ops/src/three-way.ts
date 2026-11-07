/**
 * A three-way combine by lines (adapt-suggest-update-v3 §3, blind round A H2): `base` is the version both sides started
 * from, `ours` the page now, `theirs` the change being brought in. Edits in different places combine; only edits that
 * touch the same lines (or both insert at one place) overlap, and then nothing is combined. Pure.
 */
import { lineHunks, type LineHunk } from "./diff-lines";

export type Combined = { ok: true; text: string } | { ok: false; reason: "overlap" | "too-large"; overlaps: number };

const overlap = (a: LineHunk, b: LineHunk) =>
  a.start === b.start || (a.start < b.end && b.start < a.end) || (a.start === a.end && a.start === b.end) || (b.start === b.end && b.start === a.end);
const same = (a: LineHunk, b: LineHunk) => a.start === b.start && a.end === b.end && a.lines.length === b.lines.length && a.lines.every((l, k) => l === b.lines[k]);

export function combineThreeWay(base: string, ours: string, theirs: string): Combined {
  if (theirs === base || theirs === ours) return { ok: true, text: ours };
  if (ours === base) return { ok: true, text: theirs };
  const o = lineHunks(base, ours);
  const t = lineHunks(base, theirs);
  if (!o || !t) return { ok: false, reason: "too-large", overlaps: 0 };
  let overlaps = 0;
  const taken: LineHunk[] = [...o];
  for (const h of t) {
    const clash = o.filter((x) => overlap(x, h));
    if (clash.length === 0) taken.push(h);
    else if (!(clash.length === 1 && same(clash[0]!, h))) overlaps++; // the very same edit on both sides is one edit
  }
  if (overlaps) return { ok: false, reason: "overlap", overlaps };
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
  | { kind: "overlap" }              // both changed the same passage: both versions are kept, the person chooses
  | { kind: "no-base" };             // the version they started from can't be found: both versions are kept

export function planAccept(i: { base: string | null; current: string | null; theirs: string }): AcceptPlan {
  if (i.current === null) return { kind: "add", text: i.theirs };
  if (i.current === i.theirs) return { kind: "unchanged" };
  if (i.base === null) return { kind: "no-base" };
  const c = combineThreeWay(i.base, i.current, i.theirs);
  if (!c.ok) return { kind: "overlap" };
  return c.text === i.current ? { kind: "unchanged" } : { kind: "clean", text: c.text };
}
