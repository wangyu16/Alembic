/** discover-v3 audit r1 L6 (DV.7): the old "List publicly" step refuses a v3 course. */
import { describe, expect, it } from "vitest";
import { isV3Course } from "./v3-listing";

function client(row: unknown, error: unknown = null) {
  return {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error }) }) }) }),
  } as never;
}

describe("DV.7 an old consent row is never written for a v3 course", () => {
  it("a v3 course is refused; an old-model course goes on to the listing gates", async () => {
    expect(await isV3Course(client({ manifest: { schemaVersion: 3, title: "T" } }), "p")).toBe(true);
    expect(await isV3Course(client({ manifest: { schemaVersion: 2, title: "T" } }), "p")).toBe(false);
    expect(await isV3Course(client(null), "p")).toBe(false);
  });
  it("a read error refuses (never lists by mistake)", async () => {
    expect(await isV3Course(client(null, { message: "down" }), "p")).toBe(true);
  });
});
