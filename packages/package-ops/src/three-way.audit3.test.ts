/**
 * Audit round 3 (adversarial) of the three-way combine (0436a70, a917d52). The `it` cases assert what a correct
 * combine must do; the failing ones are findings, the passing ones record what was verified sound.
 */
import { describe, expect, it } from "vitest";
import { combineThreeWay, planAccept } from "./three-way";
import { lineHunks } from "./diff-lines";

const count = (text: string, line: string) => text.split("\n").filter((l) => l === line).length;

describe("audit3 findings: an identical edit on both sides must not be duplicated", () => {
  it("F1a: both sides add the same paragraph; one side also edits elsewhere -> the paragraph appears once", () => {
    const base = "P1\n\nP2\n";
    const ours = "P1\n\nNEW\n\nP2\n";            // added NEW
    const theirs = "TOP\nP1\n\nNEW\n\nP2\n";     // added the same NEW, and TOP elsewhere
    const r = combineThreeWay(base, ours, theirs);
    // Correct: "TOP\nP1\n\nNEW\n\nP2\n" (or a refusal). Actual: NEW twice, silently.
    expect(r.ok ? count(r.text, "NEW") : 1).toBe(1);
  });

  it("F1b: the same inserted line, merged on one side into a hunk with an adjacent edit -> no duplicate", () => {
    const base = "a\nb\nc\n";
    const ours = "a\nN\nb\nc\n";        // insert N before b
    const theirs = "a\nN\nB2\nc\n";     // insert the same N, and change b (one hunk [1,2) -> [N, B2])
    const r = combineThreeWay(base, ours, theirs);
    expect(r.ok ? count(r.text, "N") : 1).toBe(1);
    // planAccept calls it a clean combine ("nothing of either side is lost") with N doubled.
    const p = planAccept({ base, current: ours, theirs });
    expect(p.kind === "clean" ? count(p.text, "N") : 1).toBe(1);
  });

  it("F1c: 'Use the other version' (onOverlap theirs) duplicates the same way", () => {
    const base = "a\nb\nc\n";
    const ours = "a\nN\nb\nc\n";
    const theirs = "a\nN\nB2\nc\n";
    const r = combineThreeWay(base, ours, theirs, "theirs");
    expect(r.ok ? count(r.text, "N") : 1).toBe(1);
  });
});

describe("audit3 findings: an identical deletion on both sides must not delete twice", () => {
  it("F1d: both remove an accidental duplicate paragraph; one side also edits elsewhere -> the paragraph survives once", () => {
    const base = "Intro\n\nSame para.\n\nSame para.\n\nEnd\n";
    const ours = "Intro\n\nSame para.\n\nEnd\n";          // removed the duplicate
    const theirs = "Top\nIntro\n\nSame para.\n\nEnd\n";  // removed the same duplicate, and added Top
    const r = combineThreeWay(base, ours, theirs);
    // Correct: "Top\nIntro\n\nSame para.\n\nEnd\n" (or a refusal). Actual: "Same para." is gone entirely.
    expect(r.ok ? count(r.text, "Same para.") : 1).toBe(1);
  });
});

describe("audit3 verified sound", () => {
  it("CRLF texts: an edit on each side combines and keeps CRLF", () => {
    const base = "a\r\nb\r\nc\r\nd\r\n";
    const r = combineThreeWay(base, base.replace("a", "A"), base.replace("d", "D"));
    expect(r).toEqual({ ok: true, text: "A\r\nb\r\nc\r\nD\r\n" });
  });
  it("CRLF vs LF on one side is a whole-page change, never a silent combine", () => {
    const base = "a\r\nb\r\nc\r\n";
    const r = combineThreeWay(base, base.replace(/\r\n/g, "\n"), base.replace("b", "B"));
    expect(r.ok).toBe(false);
  });
  it("missing final newline on either side", () => {
    expect(combineThreeWay("a\nb", "A\nb", "a\nb\nc")).toEqual({ ok: true, text: "A\nb\nc" });
    expect(combineThreeWay("a\nb\n", "a\nb", "A\nb\n")).toEqual({ ok: true, text: "A\nb" });
  });
  it("empty base, empty side", () => {
    expect(combineThreeWay("", "x\n", "y\n").ok).toBe(false);
    expect(combineThreeWay("a\nb\n", "", "a\nB\n").ok).toBe(false); // delete-all vs edit: overlap
    expect(combineThreeWay("", "", "y\n")).toEqual({ ok: true, text: "y\n" });
  });
  it("identical edit on both sides at the same lines is taken once", () => {
    expect(combineThreeWay("a\nb\nc\n", "a\nB\nc\nd\n", "a\nB\nc\n")).toEqual({ ok: true, text: "a\nB\nc\nd\n" });
  });
  it("deletion vs edit of the same line overlaps; deletion next to an edit combines", () => {
    expect(combineThreeWay("a\nb\nc\n", "a\nc\n", "a\nB\nc\n").ok).toBe(false);
    expect(combineThreeWay("a\nb\nc\n", "a\nc\n", "a\nb\nC\n")).toEqual({ ok: true, text: "a\nC\n" });
  });
  it("insertions at one point overlap; adjacent hunks combine in order", () => {
    expect(combineThreeWay("a\nb\n", "a\nX\nb\n", "a\nY\nb\n").ok).toBe(false);
    expect(combineThreeWay("a\nb\nc\n", "A\nb\nc\n", "a\nB\nc\n")).toEqual({ ok: true, text: "A\nB\nc\n" });
    expect(combineThreeWay("a\nb\n", "a\nX\nb\n", "a\nB\n")).toEqual({ ok: true, text: "a\nX\nB\n" });
  });
  it("base equal to one side returns the other side", () => {
    expect(combineThreeWay("a\n", "a\n", "b\n")).toEqual({ ok: true, text: "b\n" });
    expect(combineThreeWay("a\n", "b\n", "a\n")).toEqual({ ok: true, text: "b\n" });
  });
  it("Unicode lines (astral, combining marks) are compared as whole lines", () => {
    const base = "α\n𝔘nicode\né\n";
    expect(combineThreeWay(base, base.replace("α", "β"), base.replace("é", "é"))).toEqual({ ok: true, text: "β\n𝔘nicode\né\n" });
  });
  it("very large pages: refused (too-large), and quickly", () => {
    const big = Array.from({ length: 19_000 }, (_, k) => `line ${k}`).join("\n");
    const t0 = Date.now();
    const r = combineThreeWay(big, big.replace("line 10\n", "L10\n"), big.replace("line 18000\n", "L18000\n"));
    expect(r.ok).toBe(true);
    const shuffled = Array.from({ length: 19_000 }, (_, k) => `other ${k}`).join("\n");
    expect(combineThreeWay(big, shuffled, big.replace("line 5\n", "x\n"))).toMatchObject({ ok: false, reason: "too-large" });
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
  it("lineHunks reproduces b from a for random edits (no line lost or duplicated by the hunks themselves)", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let k = 0; k < 300; k++) {
      const a = Array.from({ length: 1 + rnd(12) }, () => ["", "x", "y", "z", "w"][rnd(5)]!);
      const b = a.slice();
      for (let e = 0; e < 1 + rnd(4); e++) {
        const op = rnd(3), at = rnd(b.length + 1);
        if (op === 0) b.splice(at, 0, ["", "x", "q"][rnd(3)]!); else if (op === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1); else if (b.length) b[Math.min(at, b.length - 1)] = "r";
      }
      const hs = lineHunks(a.join("\n"), b.join("\n"))!;
      const out = a.slice();
      for (const h of [...hs].reverse()) out.splice(h.start, h.end - h.start, ...h.lines);
      expect(out.join("\n")).toBe(b.join("\n"));
    }
  });
});
