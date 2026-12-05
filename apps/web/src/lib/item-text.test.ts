/** Final spot-check 1 and 6: older Needs-you items read plainly when shown. */
import { describe, expect, it } from "vitest";
import { itemText } from "./item-text";

describe("Needs-you texts when shown", () => {
  it("names the course settings plainly and never shows an automated account's login", () => {
    expect(itemText("Changed outside Alembic: alembic.json was added on GitHub by alembic-testing[bot]")).toBe("Changed outside Alembic: The course settings were added on GitHub by an automated tool");
    expect(itemText("alembic.json was changed on GitHub by bo")).toBe("The course settings were changed on GitHub by bo");
  });
  it("says file names as page names and the owner's computer as 'your computer'", () => {
    const owners = [{ name: "fishdream25", userId: "u1" }];
    expect(itemText("The version from fishdream25’s computer met a change in study-guide/introduction.md", { owners, viewerId: "u1" })).toBe("The version from your computer met a change in Introduction · Study guide");
    expect(itemText("The version from fishdream25’s computer met a change", { owners, viewerId: "u2" })).toBe("The version from fishdream25’s computer met a change");
  });
});
