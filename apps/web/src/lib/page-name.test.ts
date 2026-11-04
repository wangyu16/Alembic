import { describe, expect, it } from "vitest";
import { activeProfile } from "@alembic/package-contract";
import { pageName } from "./page-name";

describe("a page's name from its path", () => {
  it("names the unit and the part, never the file", () => {
    const part = activeProfile.unitParts[0]!;
    expect(pageName(part.path("acid-base-equilibria"))).toBe(`Acid base equilibria · ${part.label}`);
    expect(pageName("private/notes.md")).toBe("Notes");
  });
});
