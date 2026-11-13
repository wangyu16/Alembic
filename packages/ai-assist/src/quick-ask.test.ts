import { describe, expect, it } from "vitest";
import { QUICK_ASK_ACTION_MS, QUICK_ASK_FAST, QUICK_ASK_STRONG, quickAskBody, quickAskMaxTokens, quickAskModel, quickAskWorstMs, quickAskWorstUsd } from "./quick-ask";

describe("quick asks (ledger-v3 §11)", () => {
  it("strong kinds on Sonnet 5.5, the rest on Haiku 5.5", () => {
    expect(quickAskModel("editor-ai-edit")).toBe(QUICK_ASK_STRONG);
    expect(quickAskModel("draft-section")).toBe(QUICK_ASK_STRONG);
    expect(quickAskModel("a11y-fix")).toBe(QUICK_ASK_FAST);
    expect(quickAskModel("anything-else")).toBe(QUICK_ASK_FAST);
  });

  it("max_tokens: the workflow's own, else per kind, always within the gateway's cap", () => {
    expect(quickAskMaxTokens("a11y-fix")).toBe(4096);
    expect(quickAskMaxTokens("editor-ai-edit")).toBe(8192);
    expect(quickAskMaxTokens("a11y-fix", 300)).toBe(300);
    expect(quickAskMaxTokens("editor-ai-edit", 99_999)).toBe(32_000);
  });

  it("the body carries no sampling parameters; the worst case grows with the prompt and max_tokens", () => {
    const b = quickAskBody(QUICK_ASK_FAST, 100, { system: "s", prompt: "p", temperature: 0.2 });
    expect(b).toEqual({ model: QUICK_ASK_FAST, max_tokens: 100, system: "s", messages: [{ role: "user", content: "p" }] });
    const small = quickAskWorstUsd(b);
    expect(quickAskWorstUsd(quickAskBody(QUICK_ASK_FAST, 100, { prompt: "p".repeat(10_000) }))).toBeGreaterThan(small);
    expect(quickAskWorstUsd(quickAskBody(QUICK_ASK_FAST, 1000, { prompt: "p" }))).toBeGreaterThan(small);
    expect(() => quickAskWorstUsd({ ...b, model: "other" })).toThrow(/no quick-ask rates/);
  });

  it("L.34 an ask's longest time: the first token plus all of max_tokens at the model's slowest speed", () => {
    expect(quickAskWorstMs({ model: QUICK_ASK_STRONG, max_tokens: 5_000 })).toBe(115_000);
    expect(quickAskWorstMs({ model: QUICK_ASK_FAST, max_tokens: 4_096 })).toBeLessThan(QUICK_ASK_ACTION_MS);
    // A whole-file edit of a 20 kB chapter fits one action; a 60 kB one doesn't.
    const edit = (bytes: number) => quickAskWorstMs({ model: QUICK_ASK_STRONG, max_tokens: quickAskMaxTokens("editor-ai-edit", bytes / 2 + 1024) });
    expect(edit(20_000)).toBeLessThan(QUICK_ASK_ACTION_MS);
    expect(edit(60_000)).toBeGreaterThan(QUICK_ASK_ACTION_MS);
    expect(() => quickAskWorstMs({ model: "other", max_tokens: 1 })).toThrow(/no quick-ask speed/);
  });
});
