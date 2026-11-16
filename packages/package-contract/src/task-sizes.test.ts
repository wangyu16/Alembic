/** The one task-size table (extension-seams-v3 §2). */
import { describe, expect, it } from "vitest";
import { parseSiteType, siteType, TASK_SIZE_IDS, TASK_SIZES, taskSize } from ".";

describe("[ES-8] task sizes", () => {
  it("[ES-8a] one table: its ids are the sizes a type package's task may name", () => {
    expect(TASK_SIZES.map((s) => s.id)).toEqual([...TASK_SIZE_IDS]);
    for (const s of TASK_SIZES) expect(s.hold).toBeGreaterThan(0);
  });
  it("[ES-8b] an unknown size is refused, never read as another", () => {
    expect(taskSize("chapter")?.hold).toBe(120);
    for (const x of ["huge", "", null, undefined, 3]) expect(taskSize(x)).toBeNull();
    const def = structuredClone(siteType("oer-course@1").definition) as unknown as Record<string, unknown>;
    def["tasks"] = [{ id: "big", title: "Big", summary: "s", instruction: "i", size: "huge" }];
    expect(parseSiteType(def).ok).toBe(false);
  });
});
