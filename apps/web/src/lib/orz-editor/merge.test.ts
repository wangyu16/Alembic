import { describe, expect, it } from "vitest";
import { mergeRemote } from "./merge";

const base = "# Title\n\nFirst paragraph.\n\nMiddle paragraph.\n\nLast paragraph.\n";

describe("mergeRemote", () => {
  it("takes the remote text when nothing changed locally", () => {
    const remote = base.replace("Last", "Final");
    expect(mergeRemote(base, base, remote)).toEqual({ applied: true, text: remote });
  });
  it("applies a remote change after the local one", () => {
    const local = base.replace("First paragraph.", "First paragraph, typed here.");
    const remote = base.replace("Last paragraph.", "Last paragraph, from a co-author.");
    expect(mergeRemote(base, local, remote)).toEqual({ applied: true, text: base.replace("First paragraph.", "First paragraph, typed here.").replace("Last paragraph.", "Last paragraph, from a co-author.") });
  });
  it("applies a remote change before the local one", () => {
    const local = base.replace("Last paragraph.", "Last paragraph, typed here.");
    const remote = base.replace("# Title", "# New title");
    expect(mergeRemote(base, local, remote)).toEqual({ applied: true, text: local.replace("# Title", "# New title") });
  });
  it("leaves the screen alone when both changed the same place", () => {
    const local = base.replace("Middle paragraph.", "Middle, mine.");
    const remote = base.replace("Middle paragraph.", "Middle, theirs.");
    expect(mergeRemote(base, local, remote)).toEqual({ applied: false, reason: "same-place" });
  });
  it("is a no-op when the remote equals the local text (our own sync coming back)", () => {
    const local = base.replace("First", "Opening");
    expect(mergeRemote(base, local, local)).toEqual({ applied: true, text: local });
  });
  it("2026-12-10: a version that holds this person's own change too (the course combined it) is taken in, the change counted once", () => {
    const local = base.replace("Last paragraph.", "Last paragraph, mine.");
    const remote = local.replace("First paragraph.", "First paragraph, theirs.");
    expect(mergeRemote(base, local, remote)).toEqual({ applied: true, text: remote });
  });
  it("2026-12-10: two changes in one region of characters but on different lines combine; the same line stays the same place", () => {
    const fields = "**Who:** A\n\n**When:** Mon\n\n**Where:** Room 1\n";
    const local = fields.replace("Room 1", "Room 2");
    const remote = fields.replace("Mon", "Tue").replace("**Who:** A", "**Who:** B");
    expect(mergeRemote(fields, local, remote)).toEqual({ applied: true, text: "**Who:** B\n\n**When:** Tue\n\n**Where:** Room 2\n" });
    expect(mergeRemote(fields, fields.replace("Mon", "Mon only"), remote)).toEqual({ applied: false, reason: "same-place" });
  });
  it("2026-12-10: two paragraphs added at the same place (the page's end) are the same place, never both kept doubled", () => {
    const t = "# A\n\n## Welcome\n\n*2026-08-20*\n";
    expect(mergeRemote(t, `${t}\nmine\n`, `${t}\ntheirs\n`)).toEqual({ applied: false, reason: "same-place" });
    // The same paragraph added on both sides (ours, combined into theirs) is counted once, wherever the blank line is.
    const ours = t.replace("*2026-08-20*\n", "*2026-08-20*\n\nours\n");
    const theirs = ours.replace("## Welcome", "## Welcome back");
    expect(mergeRemote(t, ours, theirs)).toEqual({ applied: true, text: theirs });
  });
});
