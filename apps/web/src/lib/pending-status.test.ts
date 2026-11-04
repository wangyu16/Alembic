import { describe, expect, it } from "vitest";
import { pendingStatus, statusTag } from "./pending-status";

const u = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
describe("a status change still on its way", () => {
  it("shows the last waiting change for this page only", () => {
    const keys = [`${statusTag("draft", "study-guide/gases.md")}:${u(1)}`, `${statusTag("completed", "study-guide/other.md")}:${u(2)}`, `${statusTag("withdrawn", "study-guide/gases.md")}:${u(3)}`];
    expect(pendingStatus(keys, "study-guide/gases.md")).toBe("withdrawn");
    expect(pendingStatus(keys, "study-guide/other.md")).toBe("completed");
    expect(pendingStatus(keys, "slides/gases.slides.md")).toBeNull();
  });
  it("reads bringing back as a draft, paths with colons and spaces, and ignores other keys", () => {
    expect(pendingStatus([`${statusTag("public", "a b:c.md")}:${u(4)}`], "a b:c.md")).toBe("draft");
    expect(pendingStatus(["mode:gases:draft:x", `status:draft:${u(5)}`], "gases.md")).toBeNull();
  });
});
