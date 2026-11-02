import { describe, expect, it } from "vitest";
import { relativePath } from "./relative-path";

describe("relativePath", () => {
  it("makes a course path relative to a document's folder", () => {
    expect(relativePath("a/b/notes.md", "a/b/fig.png")).toBe("fig.png");
    expect(relativePath("README.md", "x/y.png")).toBe("x/y.png");
    expect(relativePath("a/notes.md", "x/y.png")).toBe("../x/y.png");
  });
});
