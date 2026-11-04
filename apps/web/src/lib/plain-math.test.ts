import { describe, expect, it } from "vitest";
import { plainMath } from "./plain-math";

describe("a heading's math as plain text", () => {
  it("turns symbols into characters and drops the marks", () => {
    expect(plainMath("Relating $\\Delta H$ to $\\Delta U$")).toBe("Relating ΔH to ΔU");
    expect(plainMath("$K_{sp}$ and $\\Delta G^\\circ$")).toBe("Ksp and ΔG°");
    expect(plainMath("No math, $5 and 6")).toBe("No math, $5 and 6");
  });
});
