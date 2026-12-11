import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMessages, inspectContent, keyHash, MAX_TOKENS_CAP, refuseFields, replayUnrecorded, type GatewayDeps } from "./gateway";
import { fileJournal } from "./journal";
import { costUsd } from "./pricing";
import { chargeableUsage, StreamUsage } from "./usage";

const TOKEN = "agk_" + "a".repeat(40);
let jobSeq = 0;
function deps(over: Partial<GatewayDeps> = {}, upstreamBody?: string | ReadableStream, upstreamStatus = 200, remaining = 10) {
  const job = `job${++jobSeq}`;
  const d = {
    checkKey: vi.fn(async (h: string) => (h === keyHash(TOKEN) ? { jobId: job, models: ["claude-haiku-5-5", "claude-opus-5-5"], remaining } : null)),
    recordUsage: vi.fn(async () => true),
    capture: vi.fn(async () => undefined),
    usdPerCredit: vi.fn(async () => 0.01),
    upstream: vi.fn(async () => new Response(upstreamBody ?? JSON.stringify({ id: "msg_1", usage: { input_tokens: 1000, output_tokens: 200 } }), { status: upstreamStatus })),
    ...over,
  };
  return Object.assign(d, { job }) as typeof d & GatewayDeps & { job: string };
}
const req = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const ok = { model: "claude-haiku-5-5", max_tokens: 100, messages: [{ role: "user", content: "hi" }] };

describe("pricing", () => {
  it("prices Haiku 5.5 per tier and caches per kind", () => {
    expect(costUsd("claude-haiku-5-5", { input_tokens: 100_000 })).toBeCloseTo(0.01);
    expect(costUsd("claude-haiku-5-5", { input_tokens: 150_000 })).toBeCloseTo(0.075);
    expect(costUsd("claude-sonnet-5-5", { output_tokens: 1_000_000 })).toBeCloseTo(10);
    expect(costUsd("claude-opus-5-5", { cache_read_input_tokens: 1_000_000, cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 } })).toBeCloseTo(0.2 + 5 + 8);
    expect(() => costUsd("gpt-x", {})).toThrow();
  });
});

describe("StreamUsage", () => {
  it("reads input from message_start and the last cumulative output from message_delta, across chunk splits", () => {
    const s = new StreamUsage();
    const ev = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_9","usage":{"input_tokens":50,"output_tokens":1}}}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}\n\n';
    for (let i = 0; i < ev.length; i += 7) s.push(ev.slice(i, i + 7));
    expect(s.messageId).toBe("msg_9");
    expect(chargeableUsage(s)).toMatchObject({ input_tokens: 50, output_tokens: 12 });
  });
  it("estimates output from streamed text when the stream ends before its final usage (review M4)", () => {
    const s = new StreamUsage();
    s.push('data: {"type":"message_start","message":{"id":"m","usage":{"input_tokens":5,"output_tokens":1}}}\n\n');
    s.push(`data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"${"x".repeat(3000)}"}}\n\n`);
    expect(chargeableUsage(s).output_tokens).toBe(1000);
  });
});

describe("refuseFields (review H2)", () => {
  it("lets ordinary calls and own tools through; refuses billed extras and server tools", () => {
    expect(refuseFields({ ...ok, tools: [{ name: "t", input_schema: {} }], output_config: { effort: "low" } })).toBeNull();
    for (const k of ["speed", "service_tier", "inference_geo", "container", "mcp_servers", "fallbacks", "context_management"]) {
      expect(refuseFields({ ...ok, [k]: "x" })).toMatch(k);
    }
    expect(refuseFields({ ...ok, tools: [{ type: "web_search_20260209", name: "web_search" }] })).toMatch(/server tools/);
    expect(refuseFields({ ...ok, output_config: { task_budget: { type: "tokens", total: 1 } } })).toMatch(/effort and format/);
  });
});

describe("handleMessages", () => {
  it("refuses bad keys, other models, betas, missing or huge max_tokens — without calling Anthropic", async () => {
    const d = deps();
    expect((await handleMessages(req(ok, { "x-api-key": "nope" }), d)).status).toBe(401);
    expect((await handleMessages(req({ ...ok, model: "claude-sonnet-5-5" }), d)).status).toBe(403);
    expect((await handleMessages(req(ok, { "anthropic-beta": "files-api-2025-04-14" }), d)).status).toBe(400);
    expect((await handleMessages(req({ ...ok, max_tokens: undefined }), d)).status).toBe(400);
    expect((await handleMessages(req({ ...ok, max_tokens: MAX_TOKENS_CAP + 1 }), d)).status).toBe(400);
    expect((await handleMessages(req({ ...ok, speed: "fast" }), d)).status).toBe(400);
    expect(d.upstream).not.toHaveBeenCalled();
  });

  it("passes the betas the Claude Code harness sends (they change no billing) and forwards them; any other beta in the list is refused", async () => {
    const d = deps();
    const harness = "claude-code-20250219,interleaved-thinking-2025-05-14,mid-conversation-system-2026-04-07,effort-2025-11-24";
    expect((await handleMessages(req(ok, { "anthropic-beta": harness }), d)).status).toBe(200);
    expect(d.upstream).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ "anthropic-beta": harness }), expect.anything());
    const d2 = deps();
    expect((await handleMessages(req(ok, { "anthropic-beta": `${harness},files-api-2025-04-14` }), d2)).status).toBe(400);
    expect(d2.upstream).not.toHaveBeenCalled();
  });

  it("bounds a large call by Anthropic's count of its input, never above the byte bound; without a count, the byte bound stays", async () => {
    const big = { ...ok, max_tokens: 8000, messages: [{ role: "user", content: "x".repeat(170_000) }] };
    // 170 KB as one token per byte is about $0.35 + 8000 output tokens; the hold (10 credits = $0.10) is too small for that.
    const byBytes = deps({}, undefined, 200, 10);
    expect((await handleMessages(req(big), byBytes)).status).toBe(402);
    const counted = deps({ countTokens: async () => 1000 }, undefined, 200, 10);
    expect((await handleMessages(req(big), counted)).status).toBe(200);
    const lying = deps({ countTokens: async () => 10_000_000 }, undefined, 200, 10_000); // a count above the byte bound never raises it
    expect((await handleMessages(req(big), lying)).status).toBe(200);
    // (A count is kept per identical request, whichever job sent it: a request never counted before.)
    const failing = deps({ countTokens: async () => { throw new Error("down"); } }, undefined, 200, 10);
    expect((await handleMessages(req({ ...big, messages: [{ role: "user", content: "y".repeat(170_000) }] }), failing)).status).toBe(402);
  });

  it("refuses a call whose worst case exceeds what is left of the hold (review H1)", async () => {
    const d = deps({}, undefined, 200, 0.5);
    // Opus 5.5: 32k output tokens could cost 32_000 × $20/M = $0.64 = 64 credits
    const r = await handleMessages(req({ ...ok, model: "claude-opus-5-5", max_tokens: 32_000 }), d);
    expect(r.status).toBe(402);
    expect(d.upstream).not.toHaveBeenCalled();
    expect((await handleMessages(req({ ...ok, max_tokens: 50 }), d)).status).toBe(200); // a small Haiku call fits
  });

  it("runs one call at a time per job (review H1)", async () => {
    let release!: () => void;
    let calls = 0;
    const answer = () => new Response(JSON.stringify({ id: `msg_${calls}`, usage: { input_tokens: 1, output_tokens: 1 } }));
    const d = deps({ upstream: vi.fn(() => (++calls === 1 ? new Promise<Response>((r) => { release = () => r(answer()); }) : Promise.resolve(answer()))) });
    const first = handleMessages(req(ok), d);
    await new Promise((r) => setTimeout(r, 5));
    expect((await handleMessages(req(ok), d)).status).toBe(429);
    release();
    expect((await first).status).toBe(200);
    expect((await handleMessages(req(ok), d)).status).toBe(200); // free again
  });

  it("records usage before charging, charges by message id, and keeps the record if the charge fails (review M3)", async () => {
    const d = deps();
    const r = await handleMessages(req(ok), d);
    expect(r.status).toBe(200);
    expect(d.recordUsage).toHaveBeenCalledWith(d.job, "msg_1", "claude-haiku-5-5", expect.objectContaining({ input_tokens: 1000 }), expect.closeTo(0.0002, 8), expect.closeTo(0.02, 6), false);
    expect(d.capture).toHaveBeenCalledWith(d.job, "msg_1", expect.closeTo(0.02, 6));
    const failing = deps({ capture: vi.fn(async () => { throw new Error("db down"); }) });
    expect((await handleMessages(req(ok), failing)).status).toBe(200);
    expect(failing.recordUsage).toHaveBeenCalled(); // left uncaptured for the worker to retry
  });

  it("streams unchanged and charges the final usage", async () => {
    const sse = 'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_s","usage":{"input_tokens":2000}}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":400}}\n\n';
    const d = deps({}, new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } }));
    const r = await handleMessages(req({ ...ok, stream: true }), d);
    expect(await r.text()).toBe(sse);
    await new Promise((res) => setTimeout(res, 10));
    expect(d.capture).toHaveBeenCalledWith(d.job, "msg_s", expect.closeTo((2000 * 0.1 + 400 * 0.5) / 1e6 / 0.01, 6));
  });

  it("returns Anthropic's error as is and charges nothing; refuses an oversized body", async () => {
    const d = deps({}, JSON.stringify({ type: "error", error: { type: "overloaded_error" } }), 529);
    expect((await handleMessages(req(ok), d)).status).toBe(529);
    expect(d.capture).not.toHaveBeenCalled();
    const big = deps();
    expect((await handleMessages(req({ ...ok, messages: [{ role: "user", content: "x".repeat(9 * 1024 * 1024) }] }), big)).status).toBe(413);
  });
});

describe("review round 2", () => {
  it("refuses url/file images and documents; counts inline images (H2)", () => {
    const img = (source: unknown) => ({ ...ok, messages: [{ role: "user", content: [{ type: "image", source }] }] });
    expect(inspectContent(img({ type: "url", url: "https://x/y.png" }))).toEqual({ refuse: expect.stringMatching(/inline/) });
    expect(inspectContent(img({ type: "file", file_id: "file_1" }))).toEqual({ refuse: expect.stringMatching(/inline/) });
    expect(inspectContent({ ...ok, messages: [{ role: "user", content: [{ type: "document", source: { type: "base64", data: "x" } }] }] })).toEqual({ refuse: expect.stringMatching(/PDF/) });
    expect(inspectContent(img({ type: "base64", media_type: "image/png", data: "AAAA" }))).toEqual({ images: 1, base64Bytes: 4 });
  });

  it("re-checks the credit after the body arrives, under the job's lock (H1)", async () => {
    let remaining = 10;
    const d = deps({ checkKey: vi.fn(async () => ({ jobId: "jobR", models: ["claude-haiku-5-5"], remaining })) });
    // The credit is spent while this request's body is still arriving.
    const slow = new ReadableStream<Uint8Array>({ async start(c) { remaining = 0; c.enqueue(new TextEncoder().encode(JSON.stringify(ok))); c.close(); } });
    const r = await handleMessages(new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN }, body: slow, duplex: "half" } as RequestInit), d);
    expect(r.status).toBe(402);
    expect(d.upstream).not.toHaveBeenCalled();
  });

  it("forwards exactly what it checked: duplicate keys collapse to the checked value (M3)", async () => {
    const d = deps();
    const raw = `{"model":"claude-opus-5-5","model":"claude-haiku-5-5","max_tokens":20,"messages":[{"role":"user","content":"hi"}]}`;
    const r = await handleMessages(new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN }, body: raw }), d);
    expect(r.status).toBe(200);
    const sent = (d.upstream as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as string;
    expect(sent.match(/"model"/g)).toHaveLength(1);
    expect(JSON.parse(sent).model).toBe("claude-haiku-5-5");
  });
});

describe("review round 3", () => {
  it("an image-shaped object inside tool_use input is text, not an image (H)", () => {
    const fake = { type: "image", source: { type: "base64", data: "A".repeat(1000) } };
    const b = { ...ok, messages: [{ role: "assistant", content: [{ type: "tool_use", id: "t", name: "x", input: fake }] }] };
    expect(inspectContent(b)).toEqual({ images: 0, base64Bytes: 0 });
    const real = { ...ok, messages: [{ role: "user", content: [fake, { type: "tool_result", tool_use_id: "t", content: [fake] }] }] };
    expect(inspectContent(real)).toEqual({ images: 2, base64Bytes: 2000 });
    expect(inspectContent({ ...ok, messages: [{ role: "assistant", content: [{ type: "redacted_thinking", data: "x" }] }] })).toEqual({ refuse: expect.stringMatching(/redacted/) });
  });

  it("a failed answer read releases the lock and charges the estimate (M)", async () => {
    let n = 0;
    const broken = () => new Response(new ReadableStream({ start(c) { c.error(new Error("reset")); } }));
    const d = deps({ upstream: vi.fn(async () => (++n === 1 ? broken() : new Response(JSON.stringify({ id: "msg_ok", usage: { input_tokens: 1, output_tokens: 1 } })))) });
    await expect(handleMessages(req(ok), d)).rejects.toThrow();
    expect(d.recordUsage).toHaveBeenCalledWith(d.job, expect.stringMatching(/^call_/), "claude-haiku-5-5", expect.objectContaining({ output_tokens: 100 }), expect.any(Number), expect.any(Number), true);
    expect((await handleMessages(req(ok), d)).status).toBe(200); // not stuck at 429
  });
});

describe("ledger G8 round 1", () => {
  it("L.18 usage that can't be recorded: retried, then the job is held (no further calls) until a background retry records and charges it", async () => {
    let dbUp = false;
    const logs: string[] = [];
    const d = deps({
      recordUsage: vi.fn(async () => { if (!dbUp) throw new Error("db blip"); return true; }),
      retryDelaysMs: [0, 0],
      pendingRetryMs: 5,
      log: (m: string) => { logs.push(m); },
    });
    expect((await handleMessages(req(ok), d)).status).toBe(200); // the answer was already paid for upstream
    expect(d.recordUsage).toHaveBeenCalledTimes(3); // one try + two quick retries
    expect(logs.some((l) => l.startsWith("UNRECORDED_USAGE") && l.includes(d.job) && l.includes("msg_1"))).toBe(true);
    // The job can't spend more on calls nobody recorded.
    expect((await handleMessages(req(ok), d)).status).toBe(503);
    expect(d.upstream).toHaveBeenCalledTimes(1);
    expect(d.capture).not.toHaveBeenCalled();
    dbUp = true;
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledWith(d.job, "msg_1", expect.closeTo(0.02, 6)));
    await vi.waitFor(async () => expect((await handleMessages(req(ok), d)).status).toBe(200)); // recorded: free again
  });

  it("L.22 credits are rounded up to 4 decimals before they are recorded (the retry path stores what the live path charges)", async () => {
    // One input token on Haiku 5.5 is a tenth of a ten-thousandth of a credit: it costs one step, never zero (round-to-nearest gave 0).
    const d = deps({ upstream: vi.fn(async () => new Response(JSON.stringify({ id: "msg_r", usage: { input_tokens: 1, output_tokens: 0 } }))) });
    expect((await handleMessages(req(ok), d)).status).toBe(200);
    const credits = vi.mocked(d.recordUsage).mock.calls[0]![5];
    expect(credits).toBe(0.0001);
    expect(d.capture).toHaveBeenCalledWith(d.job, "msg_r", 0.0001);
  });
});

describe("G8 round 2 (ledger audit)", () => {
  it("L.28 unrecorded usage is logged and journaled before the first retry, and a restart replays it once", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "gw-journal-")), "sub", "unrecorded-usage.jsonl");
    const logs: string[] = [];
    let journaledAtFirstRetry: string | null = null;
    let tries = 0;
    // The process "dies" with the database down: quick tries fail, the background retry never runs.
    const d = deps({
      recordUsage: vi.fn(async () => {
        if (++tries === 2) journaledAtFirstRetry = readFileSync(path, "utf8");
        throw new Error("db down");
      }),
      retryDelaysMs: [0],
      pendingRetryMs: 60_000,
      journal: fileJournal(path),
      log: (m: string) => { logs.push(m); },
    });
    expect((await handleMessages(req(ok), d)).status).toBe(200);
    expect(journaledAtFirstRetry).toContain('"callId":"msg_1"');
    const firstUnrecorded = logs.findIndex((l) => l.startsWith("UNRECORDED_USAGE"));
    expect(firstUnrecorded).toBeGreaterThanOrEqual(0);
    expect(logs.slice(0, firstUnrecorded).some((l) => l.startsWith("usage not recorded"))).toBe(false); // logged before retrying, not after

    // Restart: a fresh journal on the same file; the usage table already has the row once replay wins (unique job_id, call_id).
    const rows = new Set<string>();
    const recordUsage = vi.fn(async (jobId: string, callId: string) => {
      const k = `${jobId}/${callId}`;
      if (rows.has(k)) return false;
      rows.add(k);
      return true;
    });
    const capture = vi.fn(async () => { throw new Error("charge failed"); }); // partial success: recorded, not charged
    const j2 = fileJournal(path);
    const restarted = deps({ recordUsage, capture, journal: j2, retryDelaysMs: [0] });
    const pending = j2.pending();
    expect(pending).toEqual([expect.objectContaining({ jobId: d.job, callId: "msg_1", credits: expect.closeTo(0.02, 6) })]);
    await replayUnrecorded(restarted, pending);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(d.job, "msg_1", expect.closeTo(0.02, 6));
    // Replayed again (say the done line was lost): the row exists, so nothing is charged twice; the worker captures it.
    await replayUnrecorded(restarted, pending);
    expect(capture).toHaveBeenCalledTimes(1);
    // The journal now holds nothing pending.
    expect(fileJournal(path).pending()).toEqual([]);
  });

  it("L.28 while a replayed call is still unrecorded, its job gets no further calls", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "gw-journal-")), "u.jsonl");
    let dbUp = false;
    const d = deps({
      recordUsage: vi.fn(async () => { if (!dbUp) throw new Error("db down"); return true; }),
      retryDelaysMs: [0], pendingRetryMs: 5, journal: fileJournal(path),
    });
    await replayUnrecorded(d, [{ jobId: d.job, callId: "msg_old", model: "claude-haiku-5-5", usage: { input_tokens: 1, output_tokens: 1 }, usd: 0.001, credits: 0.1 }]);
    expect((await handleMessages(req(ok), d)).status).toBe(503);
    dbUp = true;
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledWith(d.job, "msg_old", 0.1));
    await vi.waitFor(async () => expect((await handleMessages(req(ok), d)).status).toBe(200));
  });
});

describe("blind check 2026-12-08 (assistant-sessions-v3 §22): the AI service out of reach", () => {
  it("[AS.46f] [AS.46] a call that can't reach the AI service (no DNS, no connection) is answered at once: 503, Anthropic's error shape, nothing charged, the lock freed", async () => {
    const logs: string[] = [];
    const dnsDown = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo EAI_AGAIN api.anthropic.com"), { code: "EAI_AGAIN" }) });
    let fail = true;
    const d = deps({
      upstream: vi.fn(async () => { if (fail) throw dnsDown; return new Response(JSON.stringify({ id: "msg_ok", usage: { input_tokens: 1, output_tokens: 1 } })); }),
      log: (m: string) => { logs.push(m); },
    });
    const t0 = Date.now();
    const r = await handleMessages(req(ok), d);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("30");
    expect(await r.json()).toEqual({ type: "error", error: { type: "api_error", message: "the AI service can't be reached from Alembic just now" } });
    expect(d.recordUsage).not.toHaveBeenCalled();
    expect(d.capture).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes("upstream unreachable") && l.includes("EAI_AGAIN"))).toBe(true);
    // Not left locked: the next call goes through once the service is back.
    fail = false;
    expect((await handleMessages(req(ok), d)).status).toBe(200);
  });

  it("[AS.46f] [AS.46] a client that went away before the answer is still a Stop (the error is thrown, not answered)", async () => {
    const ac = new AbortController();
    const d = deps({ upstream: vi.fn(async () => { ac.abort(); throw new DOMException("aborted", "AbortError"); }) });
    const r = new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN, "content-type": "application/json" }, body: JSON.stringify(ok), signal: ac.signal });
    await expect(handleMessages(r, d)).rejects.toThrow();
  });
});
