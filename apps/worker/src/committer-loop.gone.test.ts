import { describe, expect, it } from "vitest";
import { goneByChange } from "./committer-loop";

const row = (files: Array<Record<string, unknown>>) => ({ payload: { files } }) as never;

describe("a removed file takes its two-changes items with it", () => {
  it("names files a person's change removed or moved away, only when that landed", () => {
    const r = row([
      { path: "assets/a.png", text: null, baseVersion: null, baseBlob: "x" },
      { path: "assets/b.png", text: null, baseVersion: null, baseBlob: "y" },
      { path: "assets/new.png", text: null, baseVersion: null, movedFrom: "assets/old.png" },
      { path: "study-guide/x.md", text: "# X", baseVersion: null },
    ]);
    const result = { files: [
      { path: "assets/a.png", outcome: "landed" }, { path: "assets/b.png", outcome: "both-changed" },
      { path: "assets/new.png", outcome: "landed" }, { path: "study-guide/x.md", outcome: "landed" },
    ] };
    expect(goneByChange(r, result).sort()).toEqual(["assets/a.png", "assets/old.png"]);
  });
  it("names nothing for a change without outcomes", () => {
    expect(goneByChange(row([{ path: "a.md", text: null, baseVersion: null }]), {})).toEqual([]);
  });
});
