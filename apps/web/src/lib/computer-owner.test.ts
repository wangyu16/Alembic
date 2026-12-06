/** Final spot-check 1: the owner reads "your computer"; everyone else reads the owner's name. */
import { describe, expect, it } from "vitest";
import { yourComputer } from "./computer-owner";

const owners = [{ name: "fishdream25", userId: "u-owner" }, { name: "Yu Wang", userId: "u-owner" }];
describe("yourComputer", () => {
  it("says 'your computer' to its owner, in History lines and notes, old ones too, with either apostrophe", () => {
    expect(yourComputer("Brought back from fishdream25's computer", owners, "u-owner")).toBe("Brought back from your computer");
    expect(yourComputer("The version from Yu Wang’s computer is kept beside this one: choose in Needs you.", owners, "u-owner")).toBe("The version from your computer is kept beside this one: choose in Needs you.");
  });
  it("leaves the owner's name for everyone else", () => {
    expect(yourComputer("Brought back from fishdream25’s computer", owners, "u-co")).toBe("Brought back from fishdream25’s computer");
  });
});
