/** The three-way combine Accept uses (blind round A H2). */
import { describe, expect, it } from "vitest";
import { combineThreeWay, planAccept } from "./three-way";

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
    expect(planAccept({ base, current: ours, theirs })).toEqual({ kind: "overlap" });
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
