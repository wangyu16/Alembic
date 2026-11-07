/**
 * A three-way combine by lines (adapt-suggest-update-v3 §3, blind round A H2; diff3-style since audit round 3 F1):
 * `base` is the version both sides started from, `ours` the page now, `theirs` the change being brought in. Pure.
 *
 * 1. Each side's changes are hunks of `base`, each slid to its earliest equivalent place (an insertion or deletion of
 *    repeated lines, e.g. blank lines, can be aligned at several places: two sides making the same edit then meet
 *    at one place and are recognised as the same edit).
 * 2. Hunks that overlap or touch form regions. A region changed on one side only takes that side. A region both
 *    sides turn into the same lines takes them once. Otherwise the region is combined only when the two sides'
 *    edits share no base line, don't both insert at one place, and insert no line in common (so an edit made on
 *    both sides is never written twice); else it is a conflict: `onOverlap` picks that region's version from one
 *    side ("ours" / "theirs"), every other region is combined either way; without it the combine refuses.
 */
import { lineHunks, type LineHunk } from "./diff-lines";

export type Combined = { ok: true; text: string } | { ok: false; reason: "overlap" | "too-large"; overlaps: number };

type Side = "o" | "t" | "both";
interface Tagged extends LineHunk { side: Side }

/** Slide each hunk to its earliest equivalent place, never past the previous hunk of the same side. */
function canonical(base: readonly string[], hunks: readonly LineHunk[]): LineHunk[] {
  const out: LineHunk[] = [];
  let prevEnd = 0;
  for (const h0 of hunks) {
    const h = { start: h0.start, end: h0.end, lines: [...h0.lines] };
    if (h.start === h.end && h.lines.length) {
      while (h.start - 1 >= prevEnd && base[h.start - 1] === h.lines[h.lines.length - 1]) {
        h.lines = [base[h.start - 1]!, ...h.lines.slice(0, -1)];
        h.start--; h.end--;
      }
    } else if (h.lines.length === 0 && h.end > h.start) {
      while (h.start - 1 >= prevEnd && base[h.start - 1] === base[h.end - 1]) { h.start--; h.end--; }
    }
    out.push(h);
    prevEnd = h.end;
  }
  return out;
}

const same = (a: LineHunk, b: LineHunk) => a.start === b.start && a.end === b.end && a.lines.length === b.lines.length && a.lines.every((l, k) => l === b.lines[k]);
const touches = (a: LineHunk, b: LineHunk) => a.start <= b.end && b.start <= a.end;
/** Sharing a base line, or both inserting at one place (their order can't be known). */
const strictOverlap = (a: LineHunk, b: LineHunk) =>
  (a.start < b.end && b.start < a.end) || (a.start === b.start && a.start === a.end && b.start === b.end) ||
  (a.start === a.end && b.start < a.start && a.start < b.end) || (b.start === b.end && a.start < b.start && b.start < a.end);

/** Apply hunks (of one base slice starting at `offset`) to that slice. */
function apply(slice: readonly string[], offset: number, hunks: readonly LineHunk[]): string[] {
  const out = [...slice];
  for (const h of [...hunks].sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start))) out.splice(h.start - offset, h.end - h.start, ...h.lines);
  return out;
}
const eq = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, k) => x === b[k]);

/**
 * `deletionsAsk`: a passage only `theirs` removes counts as a conflict too (audit round 3 F2: a suggestion's removal of
 * text from a page the owner has changed since is confirmed, never taken silently).
 */
export function combineThreeWay(base: string, ours: string, theirs: string, onOverlap?: "ours" | "theirs", opts: { deletionsAsk?: boolean } = {}): Combined {
  if (theirs === base || theirs === ours) return { ok: true, text: ours };
  if (ours === base && !opts.deletionsAsk) return { ok: true, text: theirs };
  const o0 = lineHunks(base, ours);
  const t0 = lineHunks(base, theirs);
  if (!o0 || !t0) return { ok: false, reason: "too-large", overlaps: 0 };
  const lines = base.split("\n");
  const o = canonical(lines, o0);
  const t = canonical(lines, t0);
  // The same edit on both sides is one edit.
  const tagged: Tagged[] = [];
  const matched = new Set<LineHunk>();
  for (const h of o) {
    const twin = t.find((x) => !matched.has(x) && same(x, h));
    if (twin) { matched.add(twin); tagged.push({ ...h, side: "both" }); } else tagged.push({ ...h, side: "o" });
  }
  for (const h of t) if (!matched.has(h)) tagged.push({ ...h, side: "t" });
  tagged.sort((a, b) => a.start - b.start || a.end - b.end);
  // Regions: hunks that overlap or touch, chained.
  const regions: Tagged[][] = [];
  let regionEnd = -1;
  for (const h of tagged) {
    const cur = regions[regions.length - 1];
    if (cur && h.start <= regionEnd && cur.some((x) => touches(x, h) || x.end >= h.start)) { cur.push(h); regionEnd = Math.max(regionEnd, h.end); }
    else { regions.push([h]); regionEnd = h.end; }
  }
  let overlaps = 0;
  const out: string[] = [];
  let at = 0;
  for (const r of regions) {
    const rs = Math.min(...r.map((h) => h.start));
    const re = Math.max(...r.map((h) => h.end));
    out.push(...lines.slice(at, rs));
    const slice = lines.slice(rs, re);
    const mine = r.filter((h) => h.side !== "t");
    const yours = r.filter((h) => h.side !== "o");
    const oursVer = apply(slice, rs, mine);
    const theirsVer = apply(slice, rs, yours);
    const onlyO = r.filter((h) => h.side === "o");
    const onlyT = r.filter((h) => h.side === "t");
    // A passage `theirs` shortens (more non-blank lines removed than written) is a removal of the page's text.
    const nonBlank = (xs: readonly string[]) => xs.filter((l) => l.trim() !== "").length;
    const removes = opts.deletionsAsk === true && onlyT.some((h) => nonBlank(lines.slice(h.start, h.end)) > nonBlank(h.lines));
    if (!removes && (!onlyO.length || !onlyT.length || eq(oursVer, theirsVer))) {
      out.push(...(onlyT.length && !onlyO.length ? theirsVer : oursVer));
    } else {
      const insertedO = new Set(onlyO.flatMap((h) => h.lines));
      const composable = !removes && onlyO.every((a) => onlyT.every((b) => !strictOverlap(a, b))) && !onlyT.some((h) => h.lines.some((l) => insertedO.has(l)));
      if (composable) out.push(...apply(slice, rs, r));
      else {
        overlaps++;
        out.push(...(onOverlap === "theirs" ? theirsVer : oursVer));
      }
    }
    at = re;
  }
  out.push(...lines.slice(at));
  if (overlaps && !onOverlap) return { ok: false, reason: "overlap", overlaps };
  return { ok: true, text: out.join("\n") };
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
  // On a page the owner has changed since, text the suggestion removes is confirmed (audit round 3 F2).
  const opts = { deletionsAsk: i.current !== i.base };
  const c = combineThreeWay(i.base, i.current, i.theirs, undefined, opts);
  if (!c.ok && c.reason === "overlap") {
    const ours = combineThreeWay(i.base, i.current, i.theirs, "ours", opts);
    const theirs = combineThreeWay(i.base, i.current, i.theirs, "theirs", opts);
    if (ours.ok && theirs.ok) return { kind: "overlap", overlaps: c.overlaps, keepOurs: ours.text, takeTheirs: theirs.text };
    return { kind: "no-base" };
  }
  if (!c.ok) return { kind: "no-base" };
  return c.text === i.current ? { kind: "unchanged" } : { kind: "clean", text: c.text };
}
