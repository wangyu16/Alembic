import { describe, expect, it } from "vitest";
import { sha256Hex } from "@alembic/package-contract";
import { ownLandedVersion } from "./sync-entry";

const C1 = "a".repeat(40);
const C2 = "b".repeat(40);
const row = (outcome: string | null, status = "done", extra: { at?: string } = {}) => ({
  status,
  payload: { files: [{ path: "slides/intro.slides.md", text: "one\ntwo\n" }] },
  result: outcome === null ? null : { head: C2, ...extra, files: [{ path: "slides/intro.slides.md", outcome }] },
});

describe("the version a person's own sync left in the course", () => {
  it("is the text sent when it landed, at the row's own commit", async () => {
    const v = await sha256Hex("one\ntwo\n");
    expect(await ownLandedVersion(row("landed"), "slides/intro.slides.md")).toEqual({ version: v, commit: C2 });
    expect(await ownLandedVersion(row("landed", "done", { at: C1 }), "slides/intro.slides.md")).toEqual({ version: v, commit: C1 });
  });

  it("is unknown while the sync waits, for another page, and when the text was combined", async () => {
    expect(await ownLandedVersion(row("landed", "queued"), "slides/intro.slides.md")).toBeNull();
    expect(await ownLandedVersion(row("landed", "processing"), "slides/intro.slides.md")).toBeNull();
    expect(await ownLandedVersion(row("landed"), "slides/other.slides.md")).toBeNull();
    expect(await ownLandedVersion(row("combined"), "slides/intro.slides.md")).toBeNull();
    expect(await ownLandedVersion(row(null), "slides/intro.slides.md")).toBeNull();
  });

  it("after both changed, only when the text sent is the one on top", async () => {
    const v = await sha256Hex("one\ntwo\n");
    expect(await ownLandedVersion(row("both-changed"), "slides/intro.slides.md")).toBeNull();
    expect(await ownLandedVersion(row("both-changed"), "slides/intro.slides.md", async () => false)).toBeNull();
    let asked: [string, string] | null = null;
    expect(await ownLandedVersion(row("both-changed"), "slides/intro.slides.md", async (ver, commit) => { asked = [ver, commit]; return true; }))
      .toEqual({ version: v, commit: C2, both: true });
    expect(asked).toEqual([v, C2]);
  });

  it("never for a removal", async () => {
    const r = { status: "done", payload: { files: [{ path: "a.md", text: null }] }, result: { head: C1, files: [{ path: "a.md", outcome: "landed" }] } };
    expect(await ownLandedVersion(r, "a.md")).toBeNull();
  });
});
