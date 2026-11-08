import { describe, expect, it } from "vitest";
import { editedItems, pusherName } from "./door-c-loop";

describe("Door C items name what changed as a person reads it", () => {
  it("an automated account isn't a name; the course settings aren't a file name", () => {
    expect(pusherName("alembic-testing[bot]")).toBe("an automated tool");
    expect(pusherName("fishdream25")).toBe("fishdream25");
    expect(pusherName(null)).toBe("someone");
    const [item] = editedItems(["alembic.json"], new Map([["alembic.json", "added"]]), "an automated tool", "abc");
    expect(item!.payload.title).toBe("The course settings were added on GitHub by an automated tool");
  });
  it("[blind round 4 T3] a page is named by its name, never its file; many pages likewise", () => {
    const [one] = editedItems(["study-guide/introduction.md"], new Map([["study-guide/introduction.md", "added"]]), "bo", "abc");
    expect(one!.payload).toMatchObject({ title: "Introduction · Study guide was added on GitHub by bo", path: "study-guide/introduction.md" });
    const many = editedItems(Array.from({ length: 30 }, (_, k) => `study-guide/c${k}.md`), new Map(), "bo", "abc");
    expect(String(many[0]!.payload.detail)).not.toMatch(/\.md/);
  });
});

