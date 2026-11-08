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
interface Tagged extends LineHunk { side: Side; /** A blank-line change with equivalent places, all touching the other side's text. */ stuck?: boolean }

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

/**
 * A blank-line hunk that touches the other side's text, moved to an equivalent place clear of every other hunk (a
 * blank line removed or added among several blank lines may be any of them), or left where it is when none is.
 */
function moveClear(base: readonly string[], h: Tagged, all: readonly Tagged[]): Tagged {
  const blankHunk = base.slice(h.start, h.end).every(isBlank) && h.lines.every(isBlank);
  const others = all.filter((x) => x !== h);
  const clashes = (c: LineHunk) => others.some((o) => c.start <= o.end && o.start <= c.end);
  if (!blankHunk || !clashes(h)) return h;
  // Only pure insertions or deletions slide, and only over a line exactly equal to the one that changes place
  // (audit round 5 B4: "" and " " are different lines).
  const insertion = h.start === h.end && h.lines.length > 0;
  const deletion = h.lines.length === 0 && h.end > h.start;
  if (!insertion && !deletion) return h;
  let moved = false;
  for (const dir of [1, -1]) {
    let c: Tagged = h;
    for (;;) {
      const s0 = c.start + dir, e0 = c.end + dir;
      if (s0 < 0 || e0 > base.length) break;
      let next: Tagged;
      if (deletion) {
        // Deleting [s, e) = deleting [s+1, e+1) when base[e] === base[s]; up: base[s-1] === base[e-1].
        const equal = dir > 0 ? base[c.end] === base[c.start] : base[c.start - 1] === base[c.end - 1];
        if (!equal) break;
        next = { ...c, start: s0, end: e0 };
      } else {
        // Inserting L at p = inserting L rotated at p+1 when base[p] === L[0]; up: base[p-1] === L[last].
        const over = dir > 0 ? base[c.start] : base[c.start - 1];
        const edge = dir > 0 ? c.lines[0] : c.lines[c.lines.length - 1];
        if (over === undefined || over !== edge) break;
        const lines = dir > 0 ? [...c.lines.slice(1), over] : [over, ...c.lines.slice(0, -1)];
        next = { ...c, start: s0, end: e0, lines };
      }
      c = next;
      moved = true;
      if (!clashes(c)) return c;
    }
  }
  // Which blank line it is was a matter of choice and every choice touches the other side's text: it yields there.
  // A change with a single possible place is exact and combines as any other.
  if (moved) return { ...h, stuck: true };
  return h;
}

/** Apply hunks (of one base slice starting at `offset`) to that slice. */
function apply(slice: readonly string[], offset: number, hunks: readonly LineHunk[]): string[] {
  const out = [...slice];
  for (const h of [...hunks].sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start))) out.splice(h.start - offset, h.end - h.start, ...h.lines);
  return out;
}
const isBlank = (l: string) => l.trim() === "";
const eq = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, k) => x === b[k]);

/**
 * `deletionsAsk`: a passage only `theirs` removes counts as a conflict too (audit round 3 F2: a suggestion's removal of
 * text from a page the owner has changed since is confirmed, never taken silently).
 */
/** One conflicting passage (blind round 3 P2: the person chooses each on its own): its text on each side. */
export interface Passage { ours: string; theirs: string }

/**
 * `onOverlap` picks the side of every conflicting passage, or of each one by its index (in page order) when a
 * function is given. `passages`, when given, receives each conflicting passage's text on both sides.
 */
export function combineThreeWay(base: string, ours: string, theirs: string, onOverlap?: "ours" | "theirs" | ((index: number) => "ours" | "theirs"),
  opts: { deletionsAsk?: boolean; passages?: Passage[] } = {}): Combined {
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
  // A blank-line change next to the other side's text moves clear of it where it can (audit round 4 A1).
  for (let k = 0; k < tagged.length; k++) {
    const h = tagged[k]!;
    if (h.side === "both") continue;
    const writer = tagged.some((x) => x.side !== h.side && x.side !== "both" && x.lines.some((l) => !isBlank(l)) && x.start <= h.end && h.start <= x.end);
    if (writer) tagged[k] = moveClear(lines, h, tagged);
  }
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
    // A side that changes only blank lines in this region yields to the other side's version of it (audit round 4 A1:
    // a trimmed or collapsed blank line never removes a paragraph written next to it, nor glues two together).
    // (Only against a side that writes text there: blank-line changes next to a deletion still combine.)
    const writes = (hs: readonly LineHunk[]) => hs.some((h) => h.lines.some((l) => !isBlank(l)));
    const blankOnly = (hs: readonly Tagged[]) => hs.length > 0 && hs.some((h) => h.stuck) && hs.every((h) => lines.slice(h.start, h.end).every(isBlank) && h.lines.every(isBlank));
    if (!removes && (!onlyO.length || !onlyT.length || eq(oursVer, theirsVer))) {
      out.push(...(onlyT.length && !onlyO.length ? theirsVer : oursVer));
    } else if (!removes && blankOnly(onlyT) && writes(onlyO)) {
      out.push(...oursVer); // a blank-line change that couldn't be moved clear of the other side's text yields to it
    } else if (!removes && blankOnly(onlyO) && writes(onlyT)) {
      out.push(...theirsVer);
    } else {
      const insertedO = new Set(onlyO.flatMap((h) => h.lines));
      const composable = !removes && onlyO.every((a) => onlyT.every((b) => !strictOverlap(a, b))) && !onlyT.some((h) => h.lines.some((l) => insertedO.has(l)));
      if (composable) out.push(...apply(slice, rs, r));
      else {
        const side = typeof onOverlap === "function" ? onOverlap(overlaps) : onOverlap;
        opts.passages?.push({ ours: oursVer.join("\n"), theirs: theirsVer.join("\n") });
        overlaps++;
        out.push(...(side === "theirs" ? theirsVer : oursVer));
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
  | { kind: "overlap"; overlaps: number; keepOurs: string; takeTheirs: string; passages: Passage[] }
  | { kind: "no-base" };             // the version they started from can't be found: both versions are kept

export function planAccept(i: { base: string | null; current: string | null; theirs: string }): AcceptPlan {
  if (i.current === null) return { kind: "add", text: i.theirs };
  if (i.current === i.theirs) return { kind: "unchanged" };
  if (i.base === null) return { kind: "no-base" };
  // On a page the owner has changed since, text the suggestion removes is confirmed (audit round 3 F2).
  const opts = { deletionsAsk: i.current !== i.base };
  const c = combineThreeWay(i.base, i.current, i.theirs, undefined, opts);
  if (!c.ok && c.reason === "overlap") {
    const passages: Passage[] = [];
    const ours = combineThreeWay(i.base, i.current, i.theirs, "ours", { ...opts, passages });
    const theirs = combineThreeWay(i.base, i.current, i.theirs, "theirs", opts);
    if (ours.ok && theirs.ok) return { kind: "overlap", overlaps: c.overlaps, keepOurs: ours.text, takeTheirs: theirs.text, passages };
    return { kind: "no-base" };
  }
  if (!c.ok) return { kind: "no-base" };
  return c.text === i.current ? { kind: "unchanged" } : { kind: "clean", text: c.text };
}

/** The page with each conflicting passage resolved as chosen (in page order); null when a choice is missing. */
export function resolvePassages(base: string, ours: string, theirs: string, picks: readonly ("ours" | "theirs" | undefined)[], opts: { deletionsAsk?: boolean } = {}): string | null {
  if (picks.some((p) => p === undefined)) return null;
  const r = combineThreeWay(base, ours, theirs, (k) => picks[k] ?? "ours", opts);
  return r.ok ? r.text : null;
}
