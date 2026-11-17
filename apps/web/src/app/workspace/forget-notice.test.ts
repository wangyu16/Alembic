/** G9 critic 3: a notice is shown once; its words leave the address (reload or bookmark doesn't repeat it). */
import { describe, expect, it } from "vitest";
import { addressWithout } from "./forget-notice";

const ONCE = ["notice", "connected", "adaptm", "t", "v3"];

describe("addressWithout", () => {
  it("drops the notice and keeps the rest, with the #part", () => {
    expect(addressWithout("https://a.edu/workspace?notice=setup", ONCE)).toBe("/workspace");
    expect(addressWithout("https://a.edu/workspace?adapt=pkg-x&t=My%20copy&adaptm=Alembic%20couldn%27t#adapt", ONCE)).toBe("/workspace?adapt=pkg-x#adapt");
    expect(addressWithout("https://a.edu/workspace?connected=1", ONCE)).toBe("/workspace");
  });
  it("nothing to drop: the address is left alone", () => {
    expect(addressWithout("https://a.edu/workspace?find=1#adapt", ONCE)).toBeNull();
    expect(addressWithout("https://a.edu/workspace", ONCE)).toBeNull();
  });
});
