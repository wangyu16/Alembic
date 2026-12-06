import { describe, expect, it } from "vitest";
import { plainMath } from "./plain-math";

describe("a heading's math as plain text", () => {
  it("turns symbols into characters and drops the marks", () => {
    expect(plainMath("Relating $\\Delta H$ to $\\Delta U$")).toBe("Relating ΔH to ΔU");
    expect(plainMath("$K_{sp}$ and $\\Delta G^\\circ$")).toBe("Ksp and ΔG°");
    expect(plainMath("No math, $5 and 6")).toBe("No math, $5 and 6");
  });

  it("keeps powers and number subscripts raised and lowered (2026-11-12: E = mc2)", () => {
    expect(plainMath("Energy: $E = mc^2$")).toBe("Energy: E = mc²");
    expect(plainMath("$x^{n+1}$ and $10^{-3}$")).toBe("xⁿ⁺¹ and 10⁻³");
    expect(plainMath("Water, $H_2O$, and $CO_{2}$")).toBe("Water, H₂O, and CO₂");
    expect(plainMath("$\\ce{SO4^{2-}}$")).toBe("SO4²⁻");
  });

  it("writes a power it can't raise as written, once", () => {
    expect(plainMath("$x^{ab}$")).toBe("x^(ab)");
    expect(plainMath("$e^x$")).toBe("e^x");
    expect(plainMath("$K_{a}$")).toBe("Ka");
  });
});
