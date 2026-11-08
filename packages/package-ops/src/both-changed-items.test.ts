import { describe, expect, it } from "vitest";
import { itemsForLandedChange } from "./both-changed-items";

describe("Needs-you items for a landed change", () => {
  it("[K1.12] each file where two changes met raises one item everyone in the course sees, pointing at the kept version", () => {
    const items = itemsForLandedChange({ rowId: "r1", actorId: "u1", commits: ["kept1", "top1"], deciders: ["o"], removed: new Map(),
      files: [{ path: "assets/a.png", outcome: "both-changed", reason: "both-changed-file" }, { path: "study-guide/x.md", outcome: "landed" }] });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ dedupe: "both:r1:assets/a.png", addressed: [], payload: { keptCommit: "kept1", detail: expect.stringMatching(/replacement met another change/) } });
  });
  it("[K1.16] typing that arrives for a removed chapter: its author is told the text is kept, and the owner and deputy are offered Restore (once per removal)", () => {
    const removed = new Map([["study-guide/gases.md", { slug: "gases", title: "Gases", fromCommit: "b".repeat(40) }]]);
    const items = itemsForLandedChange({ rowId: "r2", actorId: "co", commits: ["k"], deciders: ["owner", "dep"], removed,
      files: [{ path: "study-guide/gases.md", outcome: "both-changed", reason: "edit-vs-delete" }] });
    expect(items.map((i) => i.addressed)).toEqual([["co"], ["owner", "dep"]]);
    expect(items[1]!.payload.action).toEqual({ op: "restoreChapter", slug: "gases", fromCommit: "b".repeat(40) });
    expect(items[1]!.dedupe).toBe(`restore:gases:${"b".repeat(40)}`);
  });
  it("[blind re-check R2] the item carries the version both changes started from, so the other version can be taken passage by passage", () => {
    const items = itemsForLandedChange({ rowId: "r3", actorId: "u1", commits: ["k", "t"], deciders: ["o"], removed: new Map(),
      files: [{ path: "study-guide/x.md", outcome: "both-changed", reason: "same-block" }], bases: new Map([["study-guide/x.md", "a".repeat(64)]]) });
    expect(items[0]!.payload.baseVersion).toBe("a".repeat(64));
  });
  it("[blind round 3 P5] the item names the page by its title, says who changed it and when (several items can be told apart)", () => {
    const items = itemsForLandedChange({ rowId: "r4", actorId: "u1", commits: ["k", "t"], deciders: ["o"], removed: new Map(), who: "Bo", at: "2026-11-07T10:00:00Z",
      files: [{ path: "README.md", outcome: "both-changed", reason: "same-block" }] });
    expect(items[0]!.payload).toMatchObject({ title: "Two versions of “About this course”", who: "Bo", at: "2026-11-07T10:00:00Z", detail: expect.stringMatching(/^Bo's change met another change/) });
    expect(items[0]!.payload.title).not.toMatch(/README|\.md/);
  });
  it("[blind round 4 S5] a chapter's page is named by the chapter's title as written", () => {
    const items = itemsForLandedChange({ rowId: "r5", actorId: "u1", commits: ["k", "t"], deciders: ["o"], removed: new Map(), chapters: [{ slug: "blind-a3-new-chapter", title: "Blind A3 new chapter" }],
      files: [{ path: "study-guide/blind-a3-new-chapter.md", outcome: "both-changed", reason: "same-block" }] });
    expect(items[0]!.payload.title).toBe("Two versions of “Blind A3 new chapter · Study guide”");
  });
});

describe("a course brought back from a computer (Door E, blind round H)", () => {
  it("the two-versions item says the version came from the computer, and which is in the page", () => {
    const items = itemsForLandedChange({ rowId: "r1", actorId: null, files: [{ path: "study-guide/gases.md", outcome: "both-changed", reason: "same-block" }], commits: ["k", "t"], removed: new Map(), deciders: ["o"], fromComputer: "Ana’s computer" });
    expect(items[0]!.payload.detail).toBe("The version from Ana’s computer met a change made here in Alembic. Both are kept: the version from Alembic is in the page now, the one from Ana’s computer is in its history. Choose which to keep.");
  });
});

describe("whose computer, for display time (blind round H2, U3)", () => {
  it("the item carries the phrase and the owner's id", () => {
    const items = itemsForLandedChange({ rowId: "r1", actorId: null, files: [{ path: "study-guide/gases.md", outcome: "both-changed", reason: "same-block" }], commits: ["k", "t"], removed: new Map(), deciders: ["o"], fromComputer: "Ana’s computer", fromComputerOwner: "u-owner" });
    expect(items[0]!.payload).toMatchObject({ computer: "Ana’s computer", computerOwner: "u-owner" });
  });
});
