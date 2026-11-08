/** Blind round 4 S2: renaming a v3 course (adapted or not) is a course operation, never the older manifest path. */
import { describe, expect, it } from "vitest";
import { parseManifest } from "@alembic/package-contract";
import type { CourseOp } from "@alembic/package-ops";
import { isV3Manifest, renameV3Course } from "./rename-course-v3";

const v3 = { schemaVersion: 3, packageId: "pkg-copy-abc123", title: "Blind A4", license: "CC-BY-4.0", createdAt: "2026-11-07T00:00:00Z", privateRepo: { owner: "me", name: "mine" }, units: [{ slug: "intro", title: "Introduction" }] };

describe("renaming a v3 course", () => {
  it("the cause: the older path's manifest check refuses every v3 course settings file", () => {
    expect(() => parseManifest(v3)).toThrow();
    expect(isV3Manifest(v3)).toBe(true);
    expect(isV3Manifest({ title: "old", schemaVersion: 2 })).toBe(false);
  });
  it("queues the title change as a course operation and shows the new name at once", async () => {
    const ops: CourseOp[] = [];
    const shown: string[] = [];
    const r = await renameV3Course("  Blind   A4 copy ", { role: "owner", queue: async (op) => { ops.push(op); return true; }, project: async (t) => { shown.push(t); return true; } });
    expect(r).toEqual({ ok: true, title: "Blind A4 copy" });
    expect(ops).toEqual([{ op: "setCourseDetails", title: "Blind A4 copy" }]);
    expect(shown).toEqual(["Blind A4 copy"]);
  });
  it("a co-author can't rename; nothing is queued", async () => {
    const ops: CourseOp[] = [];
    const r = await renameV3Course("New", { role: "co-author", queue: async (op) => { ops.push(op); return true; }, project: async () => true });
    expect(r.ok).toBe(false);
    expect(ops).toEqual([]);
  });
  it("an empty title is refused in plain words before anything is queued", async () => {
    await expect(renameV3Course("   ", { role: "owner", queue: async () => true, project: async () => true })).rejects.toThrow();
  });
});
