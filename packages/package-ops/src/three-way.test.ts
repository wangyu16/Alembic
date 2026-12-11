/** The three-way combine Accept uses (blind round A H2). */
import { describe, expect, it } from "vitest";
import { combineThreeWay, planAccept, resolvePassages, type Passage } from "./three-way";

const base = "# Introduction\n\nStart writing here.\n\nSome test message. something new.\n";

describe("combining a suggestion with the page now", () => {
  it("edits in different places of one section combine, keeping both (the blind round's case)", () => {
    const ours = "# Introduction\n\nThe owner's new opening sentence.\n\nStart writing here.\n\nSome test message. something new.\n";
    const theirs = "# Introduction\n\nStart writing here.\n\nSome test message. something new.\n\nThe adopter's closing line.\n";
    expect(combineThreeWay(base, ours, theirs)).toEqual({ ok: true, text: "# Introduction\n\nThe owner's new opening sentence.\n\nStart writing here.\n\nSome test message. something new.\n\nThe adopter's closing line.\n" });
    expect(planAccept({ base, current: ours, theirs })).toEqual({ kind: "clean", text: "# Introduction\n\nThe owner's new opening sentence.\n\nStart writing here.\n\nSome test message. something new.\n\nThe adopter's closing line.\n" });
  });

  it("the same lines changed on both sides overlap; nothing is combined", () => {
    const ours = base.replace("Start writing here.", "Owner's words.");
    const theirs = base.replace("Start writing here.", "Adopter's words.");
    expect(combineThreeWay(base, ours, theirs)).toMatchObject({ ok: false, reason: "overlap", overlaps: 1 });
    expect(planAccept({ base, current: ours, theirs })).toMatchObject({ kind: "overlap", overlaps: 1 });
    // Two insertions at one place overlap too (their order can't be known).
    expect(combineThreeWay("a\nb\n", "a\nX\nb\n", "a\nY\nb\n")).toMatchObject({ ok: false, reason: "overlap" });
  });

  it("the very same edit on both sides is one edit; removals and replacements elsewhere combine", () => {
    const ours = base.replace("Start writing here.", "Same edit.");
    expect(combineThreeWay(base, ours, ours)).toEqual({ ok: true, text: ours });
    const t = "a\nb\nc\nd\ne\nf\n";
    expect(combineThreeWay(t, "a\nB\nc\nd\ne\nf\n", "a\nb\nc\nd\nf\n")).toEqual({ ok: true, text: "a\nB\nc\nd\nf\n" });
    expect(combineThreeWay(t, "a\nb\nc\nd\ne\nf\n", "x\n" + t)).toEqual({ ok: true, text: "x\n" + t });
  });

  it("a page not in the course is added; unchanged when it already holds it; no base: both kept", () => {
    expect(planAccept({ base: null, current: null, theirs: "x" })).toEqual({ kind: "add", text: "x" });
    expect(planAccept({ base, current: "x", theirs: "x" })).toEqual({ kind: "unchanged" });
    expect(planAccept({ base: null, current: "a", theirs: "b" })).toEqual({ kind: "no-base" });
  });
});

describe("the blind re-check (R2, adjacency)", () => {
  const page = "# A\n\npara one\n\npara two\n\npara three\n\npara four\n";
  it("[R2] choosing per passage: the owner's unrelated edit and the suggestion's clean parts are kept in both results", () => {
    const ours = page.replace("para one", "OWNER'S OPENING").replace("para three", "owner's three");
    const theirs = page.replace("para three", "their three").replace("para four", "THEIR CLOSING");
    const p = planAccept({ base: page, current: ours, theirs });
    expect(p.kind).toBe("overlap");
    if (p.kind !== "overlap") return;
    expect(p.overlaps).toBe(1);
    expect(p.keepOurs).toBe("# A\n\nOWNER'S OPENING\n\npara two\n\nowner's three\n\nTHEIR CLOSING\n");
    expect(p.takeTheirs).toBe("# A\n\nOWNER'S OPENING\n\npara two\n\ntheir three\n\nTHEIR CLOSING\n");
  });

  it("[LOW] a paragraph changed next to one added touch but don't overlap; only shared lines do", () => {
    const ours = page.replace("para two", "OWNER'S TWO");
    const theirs = page.replace("para two\n", "para two\nan added line\n");
    // A line added right after the line the owner changed: they touch, nothing shared, so both are kept.
    expect(combineThreeWay(page, ours, theirs)).toEqual({ ok: true, text: "# A\n\npara one\n\nOWNER'S TWO\nan added line\n\npara three\n\npara four\n" });
    // The same line changed on both sides is still an overlap.
    expect(combineThreeWay(page, ours, page.replace("para two", "THEIR TWO"))).toMatchObject({ ok: false, reason: "overlap" });
    const added = page.replace("\npara three", "\nnew paragraph\n\npara three");
    expect(combineThreeWay(page, ours, added)).toEqual({ ok: true, text: "# A\n\npara one\n\nOWNER'S TWO\n\nnew paragraph\n\npara three\n\npara four\n" });
  });
});


describe("[audit round 3 F1] properties of the region merge", () => {
  let seed = 12345;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const ALPHA = ["", "", "x", "y", "Same para.", "z"];
  const randomLines = (n: number) => Array.from({ length: n }, () => ALPHA[rnd(ALPHA.length)]!);
  function edit(lines: string[]): string[] {
    const b = lines.slice();
    for (let e = 0; e < 1 + rnd(3); e++) {
      const op = rnd(3), at = rnd(b.length + 1);
      if (op === 0) b.splice(at, 0, ...[["NEW"], ["", "NEW"], ["x"], [""]][rnd(4)]!);
      else if (op === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1);
      else if (b.length) b[Math.min(at, b.length - 1)] = `r${rnd(3)}`;
    }
    return b;
  }

  it("the same edit on both sides is that side, exactly", () => {
    for (let k = 0; k < 400; k++) {
      const base = randomLines(1 + rnd(10));
      const x = edit(base).join("\n");
      expect(combineThreeWay(base.join("\n"), x, x)).toEqual({ ok: true, text: x });
    }
  });

  it("edits in two separate parts: when combined, each appears exactly once and nothing else changes; mostly they combine", () => {
    let combined = 0;
    const N = 400;
    for (let k = 0; k < N; k++) {
      const a = randomLines(1 + rnd(8)), b = randomLines(1 + rnd(8));
      const S = `=== separator ${k} ===`;
      const a2 = edit(a), b2 = edit(b);
      const base = [...a, S, ...b].join("\n");
      const r = combineThreeWay(base, [...a2, S, ...b].join("\n"), [...a, S, ...b2].join("\n"));
      if (r.ok) { combined++; expect(r.text).toBe([...a2, S, ...b2].join("\n")); }
    }
    expect(combined).toBeGreaterThan(N * 0.9);
  });

  it("an edit made on both sides, with one side also editing elsewhere: never written twice", () => {
    for (let k = 0; k < 400; k++) {
      const a = randomLines(1 + rnd(8)), b = randomLines(1 + rnd(8));
      const S = `=== separator ${k} ===`;
      const a2 = edit(a), b2 = edit(b);
      const base = [...a, S, ...b].join("\n");
      const r = combineThreeWay(base, [...a2, S, ...b].join("\n"), [...a2, S, ...b2].join("\n"));
      if (r.ok) expect(r.text).toBe([...a2, S, ...b2].join("\n"));
    }
  });
});

describe("[blind round 3 P2] one choice per conflicting passage", () => {
  const b = "# T\n\nOne.\n\nMiddle.\n\nTwo.\n";
  const ours = "# T\n\nOne, mine.\n\nMiddle.\n\nTwo, mine.\n";
  const theirs = "# T\n\nOne, theirs.\n\nMiddle.\n\nTwo, theirs.\n";
  it("lists each passage on both sides, in page order", () => {
    const passages: Passage[] = [];
    expect(combineThreeWay(b, ours, theirs, undefined, { passages }).ok).toBe(false);
    expect(passages).toEqual([{ ours: "One, mine.", theirs: "One, theirs." }, { ours: "Two, mine.", theirs: "Two, theirs." }]);
  });
  it("mixed picks take each passage from its own side; a missing pick resolves nothing", () => {
    expect(resolvePassages(b, ours, theirs, ["theirs", "ours"])).toBe("# T\n\nOne, theirs.\n\nMiddle.\n\nTwo, mine.\n");
    expect(resolvePassages(b, ours, theirs, ["ours", "theirs"])).toBe("# T\n\nOne, mine.\n\nMiddle.\n\nTwo, theirs.\n");
    expect(resolvePassages(b, ours, theirs, ["ours", undefined])).toBeNull();
  });
});
