/**
 * Audit round 5 (adversarial) of the region merge after 46c4bc2 (blank-line moves and yields). Failing `it`s are
 * findings; the rest record what was verified sound. Property searches over an alphabet heavy in blank and repeated
 * lines.
 */
import { describe, expect, it } from "vitest";
import { combineThreeWay } from "./three-way";

let seed = 55555;
const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const ALPHA = ["", "", "", " ", "x", "x", "y", "z"];
const gen = (n: number) => Array.from({ length: n }, () => ALPHA[rnd(ALPHA.length)]!);
function edit(l: string[], tag: string, blankOnly = false): string[] {
  const b = l.slice();
  for (let e = 0; e < 1 + rnd(3); e++) {
    const at = rnd(b.length + 1);
    const op = rnd(3);
    if (blankOnly) {
      // insert or delete a blank line only
      if (op === 0 || !b.some((x) => x.trim() === "")) b.splice(at, 0, ["", " "][rnd(2)]!);
      else { const idx = b.map((x, k) => (x.trim() === "" ? k : -1)).filter((k) => k >= 0); b.splice(idx[rnd(idx.length)]!, 1); }
      continue;
    }
    if (op === 0) b.splice(at, 0, ...[[tag], ["", tag], ["x"], [""], [tag, ""], ["", ""]][rnd(6)]!);
    else if (op === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1);
    else if (b.length) b[Math.min(at, b.length - 1)] = `${tag}${rnd(3)}`;
  }
  return b;
}
const cnt = (xs: readonly string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
const nb = (t: string) => t.split("\n").filter((l) => l.trim() !== "").join("\n");
const N = 20000;

describe("audit5 verified sound: properties of the region merge over blank-heavy text", () => {
  it(`no line count exceeds the sides' maxima, nothing both sides deleted returns (${N} cases, every onOverlap)`, () => {
    seed = 1;
    for (let k = 0; k < N; k++) {
      const Bl = gen(rnd(12));
      const Ol = edit(Bl, "O");
      const Tl = rnd(3) === 0 ? edit(Ol, "T") : edit(Bl, rnd(2) ? "T" : "O");
      const [B, O, T] = [Bl.join("\n"), Ol.join("\n"), Tl.join("\n")];
      for (const how of [undefined, "ours", "theirs"] as const) {
        const r = combineThreeWay(B, O, T, how);
        if (!r.ok) continue;
        const cb = cnt(B.split("\n")), co = cnt(O.split("\n")), ct = cnt(T.split("\n")), cr = cnt(r.text.split("\n"));
        for (const key of new Set([...cb.keys(), ...co.keys(), ...ct.keys(), ...cr.keys()])) {
          const b = cb.get(key) ?? 0, o = co.get(key) ?? 0, t = ct.get(key) ?? 0, g = cr.get(key) ?? 0;
          const ctx = JSON.stringify({ B, O, T, how, r: r.text, key });
          expect(g <= Math.max(o, t, o + t - b), ctx).toBe(true);
          if (o < b && t < b) expect(g <= Math.max(o, t), ctx).toBe(true);
        }
      }
    }
  }, 120_000);

  it(`merge(b, a, b) = a, merge(b, b, a) = a, merge(b, a, a) = a (${N} cases)`, () => {
    seed = 2;
    for (let k = 0; k < N; k++) {
      const B = gen(rnd(12)).join("\n");
      const A = edit(B.split("\n"), "O", rnd(2) === 0).join("\n");
      expect(combineThreeWay(B, A, B)).toEqual({ ok: true, text: A });
      expect(combineThreeWay(B, B, A)).toEqual({ ok: true, text: A });
      expect(combineThreeWay(B, A, A)).toEqual({ ok: true, text: A });
      expect(combineThreeWay(B, A, A, "theirs", { deletionsAsk: true })).toEqual({ ok: true, text: A });
    }
  }, 120_000);

  it(`edits separated by a unique line combine exactly once, in place (${N} cases)`, () => {
    seed = 3;
    for (let k = 0; k < N; k++) {
      const a = gen(rnd(7)), b = gen(rnd(7));
      const a2 = edit(a, "O", rnd(3) === 0), b2 = edit(b, "T", rnd(3) === 0);
      const swap = rnd(2) === 0;
      const B = [...a, "SEP", ...b].join("\n");
      const O = (swap ? [...a, "SEP", ...b2] : [...a2, "SEP", ...b]).join("\n");
      const T = (swap ? [...a2, "SEP", ...b] : [...a, "SEP", ...b2]).join("\n");
      const r = combineThreeWay(B, O, T);
      expect(r, JSON.stringify({ B, O, T })).toEqual({ ok: true, text: [...a2, "SEP", ...b2].join("\n") });
    }
  }, 120_000);

  it(`a side that changes only blank lines never changes, adds, drops or reorders text (${N} cases, both directions)`, () => {
    seed = 4;
    for (let k = 0; k < N; k++) {
      const Bl = gen(rnd(12));
      const W = edit(Bl, "W").join("\n");          // the side that writes
      const Z = edit(Bl, "Z", true).join("\n");    // the side that touches blank lines only
      const B = Bl.join("\n");
      for (const [o, t] of [[W, Z], [Z, W]] as const) {
        const r = combineThreeWay(B, o, t);
        if (!r.ok) continue;
        expect(nb(r.text), JSON.stringify({ B, O: o, T: t, r: r.text })).toBe(nb(W));
      }
    }
  }, 120_000);
});

describe("audit5 B4 (LOW): moveClear treats any two blank lines as equal", () => {
  // three-way.ts:63 slides a blank-line deletion over any blank neighbour (isBlank), not over an equal line: the
  // original removed the empty line and kept the one holding a space; the combine removes the space line instead.
  it("a deletion of an empty line, moved clear of the other side's paragraph, deletes the same line", () => {
    const r = combineThreeWay("a\n\n \nb", "a\nW\n\n \nb", "a\n \nb");
    expect(r).toEqual({ ok: true, text: "a\nW\n \nb" });
  });
});
