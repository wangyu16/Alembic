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
});
