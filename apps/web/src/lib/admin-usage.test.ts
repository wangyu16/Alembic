import { describe, expect, it } from "vitest";
import { groupsFromGatewayRows, groupsFromInvocations, summarizeUsageGroups, usageKindLabel } from "./admin-usage";

describe("admin AI usage", () => {
  it("counts v3 gateway calls (the blind-read bug: 0 calls while the ledger showed uses)", () => {
    const v3 = groupsFromGatewayRows([
      { user_id: "u1", kind: "request", calls: "3", input_tokens: "1200", output_tokens: "300", credits: "1.5" },
      { user_id: null, kind: "try", calls: 2, input_tokens: 100, output_tokens: 50, credits: 0.25 },
    ]);
    const t = summarizeUsageGroups(v3);
    expect(t.totalCalls).toBe(5);
    expect(t.totalTokens).toBe(1650);
    expect(t.totalCredits).toBeCloseTo(1.75, 6);
    expect(t.byUser.map((u) => u.userId)).toEqual(["u1", null]);
  });

  it("adds the old assistant's calls to the v3 ones", () => {
    const old = groupsFromInvocations([
      { user_id: "u1", kind: "rewrite", input_tokens: 10, output_tokens: 5 },
      { user_id: "u2", kind: "rewrite", input_tokens: null, output_tokens: 7 },
    ]);
    const v3 = groupsFromGatewayRows([{ user_id: "u1", kind: "request", calls: 1, input_tokens: 100, output_tokens: 0, credits: 0.1 }]);
    const t = summarizeUsageGroups([...old, ...v3]);
    expect(t).toMatchObject({ totalCalls: 3, totalInputTokens: 110, totalOutputTokens: 12, totalTokens: 122 });
    expect(t.byKind).toEqual([{ kind: "request", calls: 1, tokens: 100, credits: 0.1 }, { kind: "rewrite", calls: 2, tokens: 22, credits: 0 }]);
    expect(t.byUser[0]).toEqual({ userId: "u1", calls: 2, tokens: 115, credits: 0.1 });
  });

  it("is all zero with no rows", () => {
    expect(summarizeUsageGroups([])).toMatchObject({ totalCalls: 0, totalTokens: 0, totalCredits: 0, byKind: [], byUser: [] });
  });

  it("names v3 task kinds plainly", () => {
    expect(usageKindLabel("quick-ask")).toBe("Quick question");
    expect(usageKindLabel("rewrite")).toBe("rewrite");
  });
});
