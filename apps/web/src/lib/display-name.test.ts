/** G9 critic 4: a person sets the name courses credit them by; the GitHub handle is only the fallback. */
import { describe, expect, it } from "vitest";
import { cleanDisplayName, creditedByHandle } from "./display-name";

describe("the name courses credit", () => {
  it("one line, trimmed, at most 100 characters; empty is 'use my GitHub name'", () => {
    expect(cleanDisplayName("  Yu   Wang ")).toBe("Yu Wang");
    expect(cleanDisplayName("Yu\nWang\u202e")).toBe("Yu Wang");
    expect(cleanDisplayName("x".repeat(150))).toHaveLength(100);
    expect(cleanDisplayName("   ")).toBeNull();
    expect(cleanDisplayName(null)).toBeNull();
  });
  it("credited by the handle when there is no name, or the name is the handle", () => {
    expect(creditedByHandle({ display_name: "yuwanglouisiana-oss", github_username: "yuwanglouisiana-oss" })).toBe(true);
    expect(creditedByHandle({ display_name: null, github_username: "x" })).toBe(true);
    expect(creditedByHandle({ display_name: "Yu Wang", github_username: "x" })).toBe(false);
  });
});
