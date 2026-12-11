import { describe, expect, it } from "vitest";
import { withHarness } from "./course-harness";

const manifest = (extra: object = {}) => JSON.stringify({ schemaVersion: 3, packageId: "pkg-x-abc123", title: "X", license: "CC-BY-4.0", createdAt: "2026-10-29T00:00:00Z", units: [], ...extra });

describe("recording the release on a course (D5/D6)", () => {
  it("sets harness when it is missing or names another release, and keeps everything else", () => {
    const h = { name: "oer-course", version: "coursewerk-1.0.2" };
    const out = withHarness(manifest(), h);
    expect(out).not.toBeNull();
    const m = JSON.parse(out!);
    expect(m.harness).toEqual(h);
    expect(m.title).toBe("X");
    expect(JSON.parse(withHarness(manifest({ harness: { name: "oer-course", version: "coursewerk-1.0.1" } }), h)!).harness).toEqual(h);
  });
  it("writes nothing when the course already says so, or its settings can't be read", () => {
    const h = { name: "oer-course", version: "coursewerk-1.0.2" };
    expect(withHarness(manifest({ harness: h }), h)).toBeNull();
    expect(withHarness(null, h)).toBeNull();
    expect(withHarness("{not json", h)).toBeNull();
    expect(withHarness(JSON.stringify({ nothing: true }), h)).toBeNull();
  });
});
