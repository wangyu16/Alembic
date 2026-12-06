/**
 * Audit round 4 (adversarial) of the region merge (f11180e). Failing `it`s are findings; the rest record what was
 * verified sound (including a long property search over repeated and blank lines).
 */
import { describe, expect, it } from "vitest";
import { combineThreeWay, planAccept } from "./three-way";

describe("audit4 A1: a blank-line change slid across the other side's insertion", () => {
  // The original only trimmed a trailing blank line; the owner appended a paragraph. Take combines with onOverlap
  // "theirs" (lib/upstream.ts planTake): the owner's paragraph is dropped, and because the owner also edited
  // elsewhere, planTake reports combined:true -> "Your own changes elsewhere in that page are kept."
  const base = "# T\n\nFirst.\n\nLast para.\n\n\n";
  const copy = "# T\n\nFirst, revised by owner.\n\nLast para.\n\nOwner's new para.\n";
  const original = "# T\n\nFirst.\n\nLast para.\n";

  it("A1a (Take): a whitespace-only change by the original never removes the owner's inserted paragraph", () => {
    const r = combineThreeWay(base, copy, original, "theirs");
    expect(r.ok && r.text.includes("Owner's new para.")).toBe(true);
  });

  it("A1b (Take, no other owner edit): the same with the page reported as replaced", () => {
    const r = combineThreeWay("Intro.\n\n\n\nBody.\n", "Intro.\n\nNew.\n\n\nBody.\n", "Intro.\n\nBody.\n", "theirs");
    expect(r.ok && r.text.includes("New.")).toBe(true);
  });

  it("A1c (Accept, 'clean'): the owner's new paragraph is glued onto the one before (a blank line both sides kept is removed)", () => {
    // base: Intro, 2 blank lines, Body. Owner inserts "New." with a blank line on each side; the suggestion collapses
    // the two blank lines to one. planAccept calls the result clean ("nothing of either side is lost").
    const p = planAccept({ base: "Intro.\n\n\nBody.\n", current: "Intro.\n\nNew.\n\nBody.\n", theirs: "Intro.\n\nBody.\n" });
    expect(p.kind === "clean" ? p.text : "Intro.\n\nNew.\n\nBody.\n").toBe("Intro.\n\nNew.\n\nBody.\n");
  });

  it("A1d: the blank line right after 'Last para.' is in base, ours and theirs, yet the combine removes it", () => {
    const r = combineThreeWay("Last para.\n\n\n", "Last para.\n\nOwner's new para.\n\n", "Last para.\n\n");
    expect(r.ok ? r.text.startsWith("Last para.\n\n") : true).toBe(true);
  });
});

describe("audit4 verified sound: properties of the region merge", () => {
  let seed = 4242;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const ALPHA = ["", "", "x", "y", "z"];
  const lines = (n: number) => Array.from({ length: n }, () => ALPHA[rnd(ALPHA.length)]!);
  const edit = (l: string[], tag: string) => {
    const b = l.slice();
    for (let e = 0; e < 1 + rnd(2); e++) {
      const op = rnd(3), at = rnd(b.length + 1);
      if (op === 0) b.splice(at, 0, ...[[tag], ["", tag], ["x"], [""]][rnd(4)]!);
      else if (op === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1);
      else if (b.length) b[Math.min(at, b.length - 1)] = `${tag}${rnd(2)}`;
    }
    return b;
  };
  const cnt = (t: string) => { const m = new Map<string, number>(); for (const x of t.split("\n")) m.set(x, (m.get(x) ?? 0) + 1); return m; };

  it("each line's count is between the sides' (no line written twice, none revived after both deleted it); 6000 cases", () => {
    for (let k = 0; k < 6000; k++) {
      const B = lines(rnd(10)).join("\n");
      const O = edit(B.split("\n"), "O").join("\n");
      const T = (rnd(3) === 0 ? edit(O.split("\n"), "T") : edit(B.split("\n"), rnd(2) ? "T" : "O")).join("\n");
      const r = combineThreeWay(B, O, T);
      if (!r.ok || r.text === "") continue; // "" is one empty line or none: not countable
      const cb = cnt(B), co = cnt(O), ct = cnt(T), cr = cnt(r.text);
      for (const key of new Set([...cb.keys(), ...co.keys(), ...ct.keys(), ...cr.keys()])) {
        const v = [co.get(key) ?? 0, ct.get(key) ?? 0, (co.get(key) ?? 0) + (ct.get(key) ?? 0) - (cb.get(key) ?? 0)];
        const g = cr.get(key) ?? 0;
        expect(g >= Math.min(...v) && g <= Math.max(...v), JSON.stringify({ B, O, T, r: r.text, key })).toBe(true);
      }
    }
  });

  it("edits in two parts separated by a NON-unique line: each appears exactly once (multiset); 6000 cases", () => {
    for (let k = 0; k < 6000; k++) {
      const a = lines(rnd(6)), b = lines(rnd(6)), sep = ALPHA[rnd(ALPHA.length)]!;
      const a2 = edit(a, "O"), b2 = edit(b, "T");
      const B = [...a, sep, ...b].join("\n"), O = [...a2, sep, ...b].join("\n"), T = [...a, sep, ...b2].join("\n");
      if (O === T) continue;
      const r = combineThreeWay(B, O, T);
      if (!r.ok) continue;
      const cb = cnt(B), co = cnt(O), ct = cnt(T), cr = cnt(r.text);
      for (const key of new Set([...cb.keys(), ...co.keys(), ...ct.keys(), ...cr.keys()]))
        expect(cr.get(key) ?? 0, JSON.stringify({ B, O, T, r: r.text, key })).toBe((co.get(key) ?? 0) + (ct.get(key) ?? 0) - (cb.get(key) ?? 0));
    }
  });

  it("merge(base, a, base) == a, merge(base, base, a) == a, merge(base, a, a) == a", () => {
    for (let k = 0; k < 2000; k++) {
      const B = lines(rnd(10)).join("\n");
      const A = edit(B.split("\n"), "O").join("\n");
      expect(combineThreeWay(B, A, B)).toEqual({ ok: true, text: A });
      expect(combineThreeWay(B, B, A)).toEqual({ ok: true, text: A });
      expect(combineThreeWay(B, A, A)).toEqual({ ok: true, text: A });
    }
  });

  it("the same line inserted at two separate places is two edits (diff3 agrees); at one place both inserting it is one", () => {
    expect(combineThreeWay("a\nb\nc\nd\ne", "a\nX\nb\nc\nd\ne", "a\nb\nc\nd\nX\ne")).toEqual({ ok: true, text: "a\nX\nb\nc\nd\nX\ne" });
    expect(combineThreeWay("a\nb\nc\nd\ne", "a\nX\nb\nc\nd\ne", "a\nX\nb\nc\nD\ne")).toEqual({ ok: true, text: "a\nX\nb\nc\nD\ne" });
  });

  it("CRLF: edits on each side combine and keep CRLF; deletion next to an insertion with distinct lines combines", () => {
    expect(combineThreeWay("a\r\nb\r\nc\r\n", "A\r\nb\r\nc\r\n", "a\r\nb\r\nC\r\n")).toEqual({ ok: true, text: "A\r\nb\r\nC\r\n" });
    expect(combineThreeWay("a\nb\nc\nd", "a\nc\nd", "a\nb\nc\nN\nd")).toEqual({ ok: true, text: "a\nc\nN\nd" });
  });
});
