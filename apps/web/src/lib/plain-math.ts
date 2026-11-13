/**
 * A heading's inline math ("Relating $\Delta H$ to $\Delta U$") as plain text for lists and labels ("Relating ΔH to
 * ΔU"): the common symbols become their characters and the marks go. Pure; a best-effort reading, never rendering.
 *
 * Powers and number subscripts keep their meaning (2026-11-12 hands-on check: "$E = mc^2$" read "E = mc2"): they
 * become raised or lowered characters ("E = mc²", "H₂O") when every character has one; a power that can't be raised
 * stays as written ("x^(ab)"); a subscript of letters stays on the line ("Ksp"), as it is usually written.
 */
const SYMBOLS: Record<string, string> = {
  Delta: "Δ", delta: "δ", alpha: "α", beta: "β", gamma: "γ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", sigma: "σ", Sigma: "Σ",
  theta: "θ", omega: "ω", Omega: "Ω", circ: "°", times: "×", cdot: "·", rightarrow: "→", to: "→", leftrightarrow: "↔",
  rightleftharpoons: "⇌", pm: "±", le: "≤", ge: "≥", leq: "≤", geq: "≥", approx: "≈", ne: "≠", infty: "∞",
};

const SUP: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ",
};
const SUB: Record<string, string> = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎",
};

const shift = (s: string, map: Record<string, string>): string | null => {
  const t = s.replace(/\s+/g, "");
  if (!t) return null;
  let out = "";
  for (const ch of t) { const m = map[ch]; if (!m) return null; out += m; }
  return out;
};

const raise = (s: string) => shift(s, SUP) ?? (s.length > 1 ? `^(${s})` : `^${s}`);
const lower = (s: string) => shift(s, SUB) ?? s;

export function plainMath(s: string): string {
  return s.replace(/\$([^$]+)\$/g, (_, m: string) => m
    .replace(/\\(?:text|mathrm|ce)\{([^}]*)\}/g, "$1")
    .replace(/\^\\circ/g, "°")
    .replace(/\\([A-Za-z]+)\s*/g, (w, name: string) => SYMBOLS[name] ?? name)
    // One pass each, so what a power becomes is never read again as math.
    .replace(/\^(?:\{([^}]*)\}|(\S))/g, (_w, braced: string | undefined, one: string | undefined) => raise(braced ?? one ?? ""))
    .replace(/_(?:\{([^}]*)\}|(\S))/g, (_w, braced: string | undefined, one: string | undefined) => lower(braced ?? one ?? ""))
    .replace(/[{}]/g, "").replace(/\s+/g, " ").trim());
}
