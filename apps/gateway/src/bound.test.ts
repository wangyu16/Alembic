/**
 * The realistic per-call bound (bound.ts; agent-runtime-v3 §24, owner 2026-12-01). [GB-n] claims. The production case
 * that led to it: a "Quick check" job stopped at 39 turns with 16.1356 credits left, refused a call bounded at 17.6358
 * credits (Haiku 5.5, max_tokens 8000, ≈ 155k prompt tokens priced as if all written to the 1-hour cache at the dearer
 * tier) whose real cost was about 1 credit (almost all of it read from the cache).
 */
import { describe, expect, it, vi } from "vitest";
import { boundUsd, CACHE_LOOKBACK_BLOCKS, CACHE_TRUST_MS, extraBytes, inputBound, prefixBound, prevFrom, shapeOf, verifiedCached } from "./bound";
import { handleMessages, keyHash, type GatewayDeps } from "./gateway";
import { costUsd } from "./pricing";

const TOKEN = "agk_" + "b".repeat(40);
const HAIKU = "claude-haiku-5-5";
let seq = 0;

/** A gateway with a job that has `remaining` credits ($0.01 a credit); Anthropic answers with the given usages in turn. */
function gw(remaining: number | (() => number), usages: Array<Record<string, unknown>>, over: Partial<GatewayDeps> = {}) {
  const job = `jobB${++seq}`;
  let n = 0;
  const d = {
    checkKey: vi.fn(async (h: string) => (h === keyHash(TOKEN) ? { jobId: job, models: [HAIKU, "claude-sonnet-5-5"], remaining: typeof remaining === "number" ? remaining : remaining() } : null)),
    recordUsage: vi.fn(async () => true),
    capture: vi.fn(async () => undefined),
    usdPerCredit: vi.fn(async () => 0.01),
    upstream: vi.fn(async () => new Response(JSON.stringify({ id: `msg_${job}_${n}`, usage: usages[Math.min(n++, usages.length - 1)] }))),
    ...over,
  };
  return d as typeof d & GatewayDeps;
}
const call = (d: GatewayDeps, body: unknown) =>
  handleMessages(new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) }), d);

const mark = { type: "ephemeral" };
const SYSTEM = [{ type: "text", text: "You are the course assistant. ".repeat(400), cache_control: mark }];
const TOOLS = [{ name: "read", description: "Read a file", input_schema: { type: "object" } }];
/** A long harness conversation (≈ 600 KB of text): the turns so far, the last block marked for caching. */
const history = (turns: number, markLast = true) => {
  const msgs: Array<{ role: string; content: Array<Record<string, unknown>> }> = [{ role: "user", content: [{ type: "text", text: "Run the quick check. " + "Study guide text. ".repeat(30_000) }] }];
  for (let i = 0; i < turns; i++) {
    msgs.push({ role: "assistant", content: [{ type: "text", text: `Step ${i}` }, { type: "tool_use", id: `t${i}`, name: "read", input: { path: `p${i}.md` } }] });
    msgs.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: `result ${i} `.repeat(20) }] });
  }
  if (markLast) { const last = msgs[msgs.length - 1]!.content; last[last.length - 1] = { ...last[last.length - 1], cache_control: mark }; }
  return msgs;
};
const request = (turns: number, over: Record<string, unknown> = {}) => ({ model: HAIKU, max_tokens: 8000, system: SYSTEM, tools: TOOLS, messages: history(turns), ...over });
/** The same job's requests with a system text of their own (counts are kept per identical request, whatever the job). */
const own = (tag: string) => (turns: number) => request(turns, { system: [{ ...SYSTEM[0], text: `${SYSTEM[0]!.text} ${tag}` }] });
/** Anthropic's usage for a call of the 39-turn job: nearly all of it read from the cache. */
const usageAt = (read: number, written: number, fresh = 300, out = 400) => ({ input_tokens: fresh, cache_read_input_tokens: read, cache_creation_input_tokens: written, output_tokens: out });

describe("[GB] the realistic per-call bound", () => {
  it("[OM.2] [GB-1] the production case: a job with 16.1356 credits left is allowed its next call, bounded at about 3 credits, whose real cost is about 1", async () => {
    const counted = 155_000;
    const d = gw(16.1356, [usageAt(140_000, 4_000), usageAt(144_000, 1_500)], { countTokens: vi.fn(async () => counted) });
    expect((await call(d, request(38))).status).toBe(200); // the previous turn (bounded without a cache: about 11 credits at the 5-minute rate)
    const r = await call(d, request(39));
    expect(r.status).toBe(200);
    // What the old rule set aside for this call: every counted token at the 1-hour cache-write rate of the dearer tier.
    const old = ((counted + 1000) * 1.0 + 8000 * 2.5) / 1e6 / 0.01;
    expect(old).toBeGreaterThan(16.1356);
    // Now: the previous prompt exactly, plus what was added; the verified cached part at the read rate.
    const shape = shapeOf(request(39));
    const prev = prevFrom(shapeOf(request(38)), usageAt(140_000, 4_000), 0)!;
    const n = prefixBound(shape, prev, 5000)!;
    expect(n).toBeLessThan(144_300 + 2_000);
    const bound = boundUsd(HAIKU, shape, n, verifiedCached(shape, prev, 1), 8000) / 0.01;
    expect(bound).toBeGreaterThan(2);
    expect(bound).toBeLessThan(4);
    const real = costUsd(HAIKU, usageAt(144_000, 1_500)) / 0.01;
    expect(real).toBeGreaterThan(0.5);
    expect(real).toBeLessThan(2);
    expect(bound).toBeGreaterThan(real); // never sets aside less than the call can cost
  });

  it("[OM.2] [GB-2] a first call (nothing cached to prove) is priced at the rate its markers allow: 5-minute markers fit 16 credits, a 1-hour marker doesn't", async () => {
    const d5 = gw(16.1356, [usageAt(0, 150_000)], { countTokens: vi.fn(async () => 155_000) });
    expect((await call(d5, request(39))).status).toBe(200);
    const d1 = gw(16.1356, [usageAt(0, 150_000)], { countTokens: vi.fn(async () => 155_000) });
    const sys1h = [{ ...SYSTEM[0], cache_control: { type: "ephemeral", ttl: "1h" } }];
    const r = await call(d1, request(39, { system: sys1h }));
    expect(r.status).toBe(402);
    expect(d1.upstream).not.toHaveBeenCalled();
  });

  it("[OM.2] [GB-3] SECURITY: a crafted request can't claim the previous call's cache: a changed earlier message, model, system or tools gets no discount and no prefix bound", async () => {
    const prev = prevFrom(shapeOf(request(38)), usageAt(140_000, 4_000), 0)!;
    const altered = request(39);
    (altered.messages[0]!.content[0] as { text: string }).text += " (changed)";
    for (const s of [shapeOf(altered), shapeOf(request(39, { model: "claude-sonnet-5-5" })), shapeOf(request(39, { system: "other" })), shapeOf(request(39, { tools: [] })), shapeOf(request(39, { thinking: { type: "enabled", budget_tokens: 2000 } }))]) {
      expect(verifiedCached(s, prev, 1)).toBe(0);
      expect(prefixBound(s, prev, 5000)).toBeNull();
    }
    // Through the gateway, with 1-hour markers (the dearest rate): after a real call, the job has 16 credits left. Its
    // true next step fits; the same step with an earlier message altered is bounded as a first call and refused.
    let left = 100;
    const d = gw(() => left, [usageAt(140_000, 4_000), usageAt(144_000, 1_500)], { countTokens: vi.fn(async () => 155_000) });
    const sys1h = [{ ...SYSTEM[0], cache_control: { type: "ephemeral", ttl: "1h" } }];
    expect((await call(d, request(38, { system: sys1h }))).status).toBe(200);
    left = 16.1356;
    const crafted = request(39, { system: sys1h });
    (crafted.messages[0]!.content[0] as { text: string }).text += " (changed)";
    expect((await call(d, crafted)).status).toBe(402);
    expect((await call(d, request(39, { system: sys1h }))).status).toBe(200);
    expect(d.upstream).toHaveBeenCalledTimes(2);
  });

  it("[OM.2] [GB-4] the cache is trusted only while it lives (4 of its 5 minutes) and only within Anthropic's look-back", () => {
    const prev = prevFrom(shapeOf(request(38)), usageAt(140_000, 4_000), 1_000)!;
    const next = shapeOf(request(39));
    expect(verifiedCached(next, prev, 1_000 + CACHE_TRUST_MS)).toBe(144_000);
    expect(verifiedCached(next, prev, 1_001 + CACHE_TRUST_MS)).toBe(0);
    // Its marker too far past the previous one (more blocks added than the look-back): no discount; the prefix bound stays.
    const far = shapeOf(request(38 + CACHE_LOOKBACK_BLOCKS));
    expect(verifiedCached(far, prev, 1_000)).toBe(0);
    expect(prefixBound(far, prev, 5000)).not.toBeNull();
    // No marker at all: nothing is read from the cache, nothing written; the plain input rate.
    const unmarkedReq = { ...request(39), system: "plain", messages: history(39, false) };
    const s = shapeOf(unmarkedReq);
    expect(s.caches).toBe(false);
    expect(verifiedCached(s, prev, 1_000)).toBe(0);
    expect(boundUsd(HAIKU, s, 50_000, 0, 0)).toBeCloseTo(50_000 * 0.1 / 1e6, 10);
    expect(boundUsd(HAIKU, { caches: true, caches1h: false }, 50_000, 0, 0)).toBeCloseTo(50_000 * 0.125 / 1e6, 10);
    expect(boundUsd(HAIKU, { caches: true, caches1h: true }, 150_000, 0, 0)).toBeCloseTo(150_000 * 1 / 1e6, 10);
  });

  it("[OM.2] [GB-5] moving the cache marker (as the harness does every step) doesn't break the prefix", () => {
    const a = shapeOf(request(10));
    const b = shapeOf(request(11));
    expect(b.chain.slice(0, a.chain.length)).toEqual(a.chain);
    expect(a.lastMarkerBlock).not.toBeNull();
    expect(b.lastMarkerBlock! - a.lastMarkerBlock!).toBe(3);
  });

  it("[OM.2] [GB-6] the input bound is the smallest of the upper bounds; a count never raises it above the bytes", () => {
    expect(inputBound(500_000, 150_000, null, 1000)).toBe(Math.ceil(150_000 * 1.02) + 1000);
    expect(inputBound(500_000, 150_000, 145_000, 1000)).toBe(145_000);
    expect(inputBound(100_000, 10_000_000, null, 1000)).toBe(100_000);
    expect(inputBound(100_000, null, null, 1000)).toBe(100_000);
    // SECURITY: an output format's schema is part of the prompt but neither counted nor in the prefix: its bytes are added.
    expect(inputBound(500_000, 150_000, 145_000, 1000, 40_000)).toBe(185_000);
    expect(extraBytes({ ...request(1), output_config: { format: { type: "json_schema", schema: { description: "x".repeat(40_000) } } } })).toBeGreaterThan(40_000);
    expect(shapeOf({ ...request(1), output_config: { effort: "low" } }).head).not.toBe(shapeOf(request(1)).head);
  });

  it("[OM.2] [GB-7] count_tokens: once per identical request; asked again with the call's betas when refused without them; skipped when the previous call bounds the request closely", async () => {
    const harness = "claude-code-20250219,interleaved-thinking-2025-05-14";
    const r7 = own("gb7");
    const countTokens = vi.fn(async (_b: string, betas?: readonly string[]) => (betas?.length ? 155_000 : null));
    const d = gw(5, [usageAt(140_000, 4_000)], { countTokens });
    const send = (turns: number) => handleMessages(new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN, "anthropic-beta": harness }, body: JSON.stringify(r7(turns)) }), d);
    expect((await send(38)).status).toBe(402); // 5 credits are too few for a first call: refused, its count kept
    expect(countTokens).toHaveBeenCalledTimes(2);
    expect(countTokens.mock.calls[1]![1]).toEqual(harness.split(","));
    expect((await send(38)).status).toBe(402);
    expect(countTokens).toHaveBeenCalledTimes(2); // the same request: counted once
    // A job with enough credit: its next step adds a short tool result, bounded by its previous call without a count.
    const counts2 = vi.fn(async () => 155_000);
    const d2 = gw(20, [usageAt(140_000, 4_000), usageAt(144_000, 1_500)], { countTokens: counts2 });
    const r7b = own("gb7b");
    expect((await call(d2, r7b(38))).status).toBe(200);
    expect((await call(d2, r7b(39))).status).toBe(200);
    expect(counts2).toHaveBeenCalledTimes(1);
  });

  it("[OM.2] [GB-8] without any count, a request extending the previous call is bounded by its exact prompt plus every byte added", async () => {
    const r8 = own("gb8");
    const d = gw(16.1356, [usageAt(140_000, 4_000), usageAt(144_000, 1_500)], { countTokens: vi.fn(async () => null) });
    // A first call without a count: about 600 KB counted as tokens; it needs a larger hold.
    expect((await call(d, r8(38))).status).toBe(402);
    const big = gw(100, [usageAt(140_000, 4_000), usageAt(144_000, 1_500)], { countTokens: vi.fn(async () => null) });
    expect((await call(big, r8(38))).status).toBe(200);
    // The next call of that job is bounded by the previous prompt: it now fits what the small job had left.
    const left = vi.fn(async (h: string) => (h === keyHash(TOKEN) ? { jobId: (await big.checkKey(h))!.jobId, models: [HAIKU], remaining: 16.1356 } : null));
    expect((await call({ ...big, checkKey: left }, r8(39))).status).toBe(200);
  });
});
