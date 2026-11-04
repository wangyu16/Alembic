/**
 * A heading's inline math ("Relating $\Delta H$ to $\Delta U$") as plain text for lists and labels ("Relating ΔH to
 * ΔU"): the common symbols become their characters and the marks go. Pure; a best-effort reading, never rendering.
 */
const SYMBOLS: Record<string, string> = {
  Delta: "Δ", delta: "δ", alpha: "α", beta: "β", gamma: "γ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", sigma: "σ", Sigma: "Σ",
  theta: "θ", omega: "ω", Omega: "Ω", circ: "°", times: "×", cdot: "·", rightarrow: "→", to: "→", leftrightarrow: "↔",
  rightleftharpoons: "⇌", pm: "±", le: "≤", ge: "≥", leq: "≤", geq: "≥", approx: "≈", ne: "≠", infty: "∞",
};

export function plainMath(s: string): string {
  return s.replace(/\$([^$]+)\$/g, (_, m: string) => m
    .replace(/\\(?:text|mathrm|ce)\{([^}]*)\}/g, "$1")
    .replace(/\^\\circ/g, "°")
    .replace(/\\([A-Za-z]+)\s*/g, (w, name: string) => SYMBOLS[name] ?? name)
    .replace(/[_^]\{([^}]*)\}/g, "$1").replace(/[_^](\S)/g, "$1")
    .replace(/[{}]/g, "").replace(/\s+/g, " ").trim());
}
