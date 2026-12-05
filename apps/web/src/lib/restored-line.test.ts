import { describe, expect, it } from "vitest";
import { readRestored, restoredLine } from "./restored-line";

describe("restore lines in History", () => {
  it("keep the restored version's date and read it back", () => {
    const line = restoredLine("Introduction · Study guide", "2026-11-12T18:45:00Z");
    expect(line).toBe("Restored the version of Introduction · Study guide from 2026-11-12T18:45:00.000Z");
    expect(readRestored(line)).toEqual({ at: "2026-11-12T18:45:00.000Z" });
  });
  it("an older line without a date, a missing date, and other lines", () => {
    expect(readRestored("Restored the version of Introduction · Study guide")).toBe("undated");
    expect(restoredLine("Gases", null)).toBe("Restored the version of Gases");
    expect(readRestored("Saved")).toBeNull();
  });
});
