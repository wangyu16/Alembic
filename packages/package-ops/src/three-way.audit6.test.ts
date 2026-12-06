/**
 * Audit round 6 (adversarial) of the per-passage resolution after 6139cf6 (blind round 3 P2). Property searches over
 * thousands of cases. Failing `it`s are findings; the rest record what was verified sound.
 */
import { describe, expect, it } from "vitest";
import { combineThreeWay, resolvePassages, type Passage } from "./three-way";

let seed = 66066;
const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const ALPHA = ["", "", "", " ", "x", "x", "y", "z", "Same para."];
const gen = (n: number) => Array.from({ length: n }, () => ALPHA[rnd(ALPHA.length)]!);
function edit(l: string[], tag: string): string[] {
  const b = l.slice();
  for (let e = 0; e < 1 + rnd(3); e++) {
    const at = rnd(b.length + 1);
    const op = rnd(3);
    if (op === 0) b.splice(at, 0, ...[[tag], ["", tag], ["x"], [""], [tag, ""], ["", ""]][rnd(6)]!);
    else if (op === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1);
    else if (b.length) b[Math.min(at, b.length - 1)] = `${tag}${rnd(3)}`;
  }
  return b;
}

/** Every split of `a` (lines) as pre ++ X ++ post, with X one of the line forms a passage text can stand for. */
const forms = (t: string): string[][] => (t === "" ? [[], [""]] : [t.split("\n")]);
const eqL = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, k) => x === b[k]);

describe("audit6 P2 verified sound: per-passage picks, unstructured property search", () => {
  for (const deletionsAsk of [false, true]) {
    it(`all ours = the 'ours' combine; all theirs = the 'theirs' combine; mixed = the passages spliced in page order (deletionsAsk ${deletionsAsk})`, () => {
      let conflicts = 0, multi = 0;
      for (let k = 0; k < 4000; k++) {
        const base = gen(2 + rnd(14));
        const ours = edit(edit(base, "O"), "P").join("\n");
        const theirs = edit(edit(base, "T"), "U").join("\n");
        const b = base.join("\n");
        const passages: Passage[] = [];
        const o = combineThreeWay(b, ours, theirs, "ours", { deletionsAsk, passages });
        const t = combineThreeWay(b, ours, theirs, "theirs", { deletionsAsk });
        if (!o.ok || !t.ok) continue;
        if (!passages.length) continue;
        conflicts++;
        if (passages.length > 1) multi++;
        const n = passages.length;
        expect(resolvePassages(b, ours, theirs, Array(n).fill("ours"), { deletionsAsk })).toBe(o.text);
        expect(resolvePassages(b, ours, theirs, Array(n).fill("theirs"), { deletionsAsk })).toBe(t.text);
        // A missing pick never resolves.
        expect(resolvePassages(b, ours, theirs, [...Array(n - 1).fill("ours"), undefined], { deletionsAsk })).toBeNull();
        // Mixed picks: toggling passage j alone replaces exactly that passage's own text, and nothing else.
        const A = o.text.split("\n");
        for (let j = 0; j < n; j++) {
          const picks = Array.from({ length: n }, (_, q) => (q === j ? "theirs" : "ours")) as Array<"ours" | "theirs">;
          const B = resolvePassages(b, ours, theirs, picks, { deletionsAsk })!.split("\n");
          let found = false;
          for (const Ok of forms(passages[j]!.ours)) for (const Tk of forms(passages[j]!.theirs)) {
            for (let i = 0; i + Ok.length <= A.length && !found; i++) {
              if (!eqL(A.slice(0, i), B.slice(0, i))) break;
              if (eqL(A.slice(i, i + Ok.length), Ok) && eqL(B.slice(i, i + Tk.length), Tk) && eqL(A.slice(i + Ok.length), B.slice(i + Tk.length))) found = true;
            }
          }
          expect(found, JSON.stringify({ base: b, ours, theirs, j, passages })).toBe(true);
        }
        // A random mix is the same as applying each toggle (the passages are independent).
        const mix = Array.from({ length: n }, () => (rnd(2) ? "theirs" : "ours")) as Array<"ours" | "theirs">;
        const R = resolvePassages(b, ours, theirs, mix, { deletionsAsk });
        const P2: Passage[] = [];
        combineThreeWay(b, ours, theirs, (q) => mix[q]!, { deletionsAsk, passages: P2 });
        expect(P2).toEqual(passages); // the passages listed don't depend on the picks
        expect(R).not.toBeNull();
      }
      expect(conflicts).toBeGreaterThan(300);
      expect(multi).toBeGreaterThan(30);
    });
  }
});

describe("audit6 P2 verified sound: block oracle (no line duplicated or lost outside the chosen passages)", () => {
  it("unique anchors between blocks: each block is base / one side / the pick, exactly", () => {
    let runs = 0;
    for (let k = 0; k < 6000; k++) {
      const nb = 2 + rnd(6);
      const blocks = Array.from({ length: nb }, (_, q) => Array.from({ length: rnd(4) }, (_, r) => `b${q}.${r}${rnd(2) ? "" : " text"}`));
      // per block: 0 untouched, 1 ours only, 2 theirs only, 3 both differently, 4 both the same
      const kind = blocks.map(() => rnd(5));
      const fresh = (tag: string, q: number) => Array.from({ length: rnd(3) }, (_, r) => `${tag}${q}.${r}`);
      const oursB = blocks.map((bl, q) => (kind[q] === 1 || kind[q] === 3 ? fresh("o", q) : kind[q] === 4 ? [`same${q}`] : bl));
      const theirsB = blocks.map((bl, q) => (kind[q] === 2 || kind[q] === 3 ? fresh("t", q) : kind[q] === 4 ? [`same${q}`] : bl));
      const join = (bs: string[][]) => bs.flatMap((bl, q) => [`== anchor ${q} ==`, ...bl]).concat("== end ==").join("\n");
      const base = join(blocks), ours = join(oursB), theirs = join(theirsB);
      // Conflict blocks: both sides changed the block and the results differ.
      const conflict = blocks.map((bl, q) => kind[q] === 3 && !eqL(oursB[q]!, theirsB[q]!) && !(eqL(oursB[q]!, bl) || eqL(theirsB[q]!, bl)));
      const n = conflict.filter(Boolean).length;
      const passages: Passage[] = [];
      const r0 = combineThreeWay(base, ours, theirs, "ours", { passages });
      expect(r0.ok).toBe(true);
      expect(passages.length, JSON.stringify({ base, ours, theirs })).toBe(n);
      const picks = Array.from({ length: n }, () => (rnd(2) ? "theirs" : "ours")) as Array<"ours" | "theirs">;
      let c = 0;
      const want = join(blocks.map((bl, q) => {
        if (conflict[q]) return picks[c++] === "theirs" ? theirsB[q]! : oursB[q]!;
        if (!eqL(oursB[q]!, bl)) return oursB[q]!;
        return theirsB[q]!;
      }));
      expect(resolvePassages(base, ours, theirs, picks)).toBe(want);
      if (n) runs++;
    }
    expect(runs).toBeGreaterThan(1500);
  });
});
