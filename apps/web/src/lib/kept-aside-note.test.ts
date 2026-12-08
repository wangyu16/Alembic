/** Blind round 4 T3: a kept-aside version is said plainly, on its own page, "your" only for its owner. */
import { describe, expect, it } from "vitest";
import { keptAsideNote } from "./kept-aside-note";

describe("the kept-aside note", () => {
  it("says whose computer the kept version came from: yours for the one who brought it back, their name for others", () => {
    expect(keptAsideNote("Brought back from fishdream25’s computer", "u-owner", "u-owner")).toBe("The version from your computer is kept beside this one: choose in Needs you.");
    expect(keptAsideNote("Brought back from fishdream25’s computer", "u-owner", "u-co")).toBe("The version from fishdream25’s computer is kept beside this one: choose in Needs you.");
    expect(keptAsideNote("Edited elsewhere: brought back from Ana's computer after it was taken back", "u-ana", "u-ana")).toBe("The version from your computer is kept beside this one: choose in Needs you.");
  });
  it("any other change: plain words, no file name", () => {
    expect(keptAsideNote("Suggestion from Bo accepted", "u1", "u1")).toBe("This change's version of the page is kept beside this one: choose in Needs you.");
  });
  it("once decided, says so instead of pointing at Needs you", () => {
    expect(keptAsideNote("Suggestion from Bo accepted", "u1", "u1", false)).toBe("This change's version of the page was kept beside this one; that has since been decided.");
    expect(keptAsideNote("Brought back from Ana's computer", "u-ana", "u-ana", false)).toBe("The version from your computer was kept beside this one; that has since been decided.");
  });
});

describe("an Undo that met later edits (save-speed check 2026-12-08)", () => {
  it("reads as tried, not done, only when its version was kept beside", async () => {
    const { undoMetLabel } = await import("./kept-aside-note");
    expect(undoMetLabel("Undid the assistant's change to Gases · Study guide", true)).toBe("Tried to undo the assistant’s change to Gases · Study guide: the page kept its later edits");
    expect(undoMetLabel("Undid the assistant's change to Gases · Study guide", false)).toBeNull();
    expect(undoMetLabel("Saved Gases", true)).toBeNull();
  });
});
