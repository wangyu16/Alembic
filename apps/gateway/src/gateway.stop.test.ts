/**
 * G-1 (assistant-sessions-v3 §14.3; owner 2026-11-30): a client that stops a streamed reply. Fake upstreams only: each
 * test feeds SSE events one by one and reads (or doesn't read) what the gateway passes on.
 */
import { describe, expect, it, vi, type Mock } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMessages, keyHash, type GatewayDeps } from "./gateway";
import { fileJournal } from "./journal";
import { StreamUsage, stoppedOutputTokens, visibleTokens } from "./usage";

const TOKEN = "agk_" + "s".repeat(40);
const MODEL = "claude-haiku-5-5";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let jobSeq = 0;

/** An upstream SSE body the test drives event by event. */
function upstreamSse() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();
  const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; }, cancel(reason) { cancelled(reason); } });
  const enc = new TextEncoder();
  const frame = (e: Record<string, unknown>) => `event: ${String(e["type"])}\ndata: ${JSON.stringify(e)}\n\n`;
  return {
    body, cancelled,
    send: (...events: Record<string, unknown>[]) => ctl.enqueue(enc.encode(events.map(frame).join(""))),
    // The gateway may already have cancelled the body (a Stop): closing it then is a no-op here.
    close: () => { try { ctl.close(); } catch { /* cancelled already */ } },
    fail: (e: Error) => ctl.error(e),
  };
}

const START = { type: "message_start", message: { id: "msg_a", usage: { input_tokens: 2000, cache_read_input_tokens: 500, cache_creation_input_tokens: 100, output_tokens: 1 } } };
const START_USAGE = { input_tokens: 2000, cache_read_input_tokens: 500, cache_creation_input_tokens: 100 };
const text = (t: string, index = 0) => ({ type: "content_block_delta", index, delta: { type: "text_delta", text: t } });
const thinking = (t: string, index = 0) => ({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: t } });
const blockStart = (type: string, index = 0) => ({ type: "content_block_start", index, content_block: { type } });
const blockStop = (index = 0) => ({ type: "content_block_stop", index });
const FINAL = { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 77 } };

/** Deps whose first upstream call is the driven stream; later calls answer at once (not streamed). */
function setup(over: Partial<GatewayDeps> = {}) {
  const job = `stopjob${++jobSeq}`;
  const s = upstreamSse();
  const signals: AbortSignal[] = [];
  let n = 0;
  const d = {
    checkKey: vi.fn(async (h: string) => (h === keyHash(TOKEN) ? { jobId: job, models: [MODEL], remaining: 10 } : null)),
    recordUsage: vi.fn(async (..._a: unknown[]) => true),
    capture: vi.fn(async () => undefined),
    usdPerCredit: vi.fn(async () => 0.01),
    upstream: vi.fn(async (_b: string, _h: Record<string, string>, signal?: AbortSignal) => {
      signals.push(signal!);
      return ++n === 1 ? new Response(s.body) : new Response(JSON.stringify({ id: `msg_next${n}`, usage: { input_tokens: 1, output_tokens: 1 } }));
    }),
    ...over,
  };
  return { d: d as unknown as GatewayDeps & { recordUsage: Mock; capture: Mock; upstream: Mock }, s, signals, job };
}
const req = (body: Record<string, unknown>, signal?: AbortSignal) =>
  new Request("http://g/v1/messages", { method: "POST", headers: { "x-api-key": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
const streamed = (max_tokens = 4000) => ({ model: MODEL, max_tokens, stream: true, messages: [{ role: "user", content: "hi" }] });
const plain = { model: MODEL, max_tokens: 50, messages: [{ role: "user", content: "hi" }] };
/** The recorded calls for one call id: [usage, estimated]. */
const recorded = (d: { recordUsage: Mock }, callId: string) =>
  d.recordUsage.mock.calls.filter((c) => c[1] === callId).map((c) => ({ usage: c[3], usd: c[4], credits: c[5], estimated: c[6] }));
/** margin(n) = ceil(n × 1.2) + 32 */
const margin = (n: number) => Math.ceil((n * 120) / 100) + 32;

describe("G-1: a client that stops a streamed reply", () => {
  it("[AS.10a] [AS.11] (a) Stop, then the next call at once: no 429; the first is charged exact input + estimated output, as an estimate; the lock is free", async () => {
    const { d, s, signals, job } = setup({
      recordUsage: vi.fn(async (_j: unknown, callId: unknown) => { if (callId === "msg_a") await sleep(40); return true; }),
    });
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    for (let i = 0; i < 5; i++) { s.send(text("hello world, ")); await rd.read(); }
    void rd.cancel(); // the Stop
    const next = await handleMessages(req(plain), d); // at once, while the first call's usage is being written
    expect(next.status).toBe(200);
    // 5 × 13 ASCII chars = 65 → 65 tokens (no count to be had here: each ASCII character a token, audit B-M1); + margin.
    expect(recorded(d, "msg_a")).toEqual([{ usage: { ...START_USAGE, output_tokens: margin(65) }, usd: expect.any(Number), credits: expect.any(Number), estimated: true }]);
    expect(d.capture).toHaveBeenCalledWith(job, "msg_a", expect.any(Number));
    expect(s.cancelled).toHaveBeenCalled();
    expect(signals[0]!.aborted).toBe(true);
    expect((await handleMessages(req(plain), d)).status).toBe(200); // free
  });

  it("[AS.10b] [AS.11] (b) a deliberate disconnect pays for everything read, passed on or not, plus the margin; upstream is cancelled and aborted", async () => {
    const { d, s, signals } = setup();
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    for (let i = 0; i < 10; i++) s.send(text("x".repeat(30)));
    await rd.read(); // the client reads one delta, then stops reading
    await sleep(10); // the gateway has read all ten from upstream meanwhile
    await rd.cancel();
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
    // 300 ASCII chars → 300 tokens without a count (audit B-M1); 10 deltas → at least 10.
    const [rec] = recorded(d, "msg_a");
    expect(rec!.usage).toEqual({ ...START_USAGE, output_tokens: margin(300) });
    expect((rec!.usage as { output_tokens: number }).output_tokens).toBeGreaterThanOrEqual(100 * 1.2 + 32);
    expect(rec!.estimated).toBe(true);
    expect(s.cancelled).toHaveBeenCalled();
    expect(signals[0]!.aborted).toBe(true);
    // Nothing more is read after the Stop: more upstream data can't even be enqueued (the reader is cancelled).
    expect(() => s.send(text("late"))).toThrow();
  });

  it("(b2) one token per delta at least: many one-character deltas aren't charged at a third of a token each", async () => {
    const { d, s } = setup();
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    s.send(...Array.from({ length: 60 }, () => text("a")));
    await rd.read();
    await rd.cancel();
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
    expect((recorded(d, "msg_a")[0]!.usage as { output_tokens: number }).output_tokens).toBe(margin(60)); // not margin(20)
  });

  it("[AS.10c] [AS.11] (c) a Stop inside a thinking block is charged by its time (injected clock), capped at max_tokens", async () => {
    for (const [maxTokens, expected] of [[8000, margin(12 + 2996)], [2000, 2000]] as const) {
      let t = 0;
      const { d, s } = setup({ now: () => t });
      const r = await handleMessages(req(streamed(maxTokens)), d);
      const rd = r.body!.getReader();
      s.send(START); await rd.read();
      s.send(blockStart("thinking")); await rd.read();
      s.send(thinking("Let me think")); await rd.read(); // summarised: a few visible tokens for 12 s of thinking
      t = 12_000;
      await rd.cancel();
      await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
      // 12 visible characters (12 without a count) + the thinking time beyond its visible estimate (12 s × 250 = 3000,
      // less the 4 already counted) → margin, then the max_tokens cap.
      expect(recorded(d, "msg_a")[0]).toMatchObject({ usage: { ...START_USAGE, output_tokens: expected }, estimated: true });
    }
  });

  it("(c2) a closed thinking block counts its own time only; text after it counts as text; a redacted block counts the gap before it", () => {
    let t = 0;
    const m = new StreamUsage(() => t);
    const ev = (e: Record<string, unknown>) => m.push(`data: ${JSON.stringify(e)}\n\n`);
    ev(START);
    ev(blockStart("thinking", 0)); t = 4_000; ev(blockStop(0)); // 4 s → 1000
    ev(blockStart("text", 1)); ev(text("y".repeat(90), 1)); ev(blockStop(1)); // 30
    t = 6_000; ev(blockStart("redacted_thinking", 2)); ev(blockStop(2)); // generated in the silent 2 s before it → 500
    t = 10_000; // the Stop
    expect(m.thinkingMsAt(t)).toBe(6_000);
    expect(stoppedOutputTokens(m, t, 32_000)).toBe(margin(90 + 1500)); // no count: 90 ASCII characters, 90 tokens
    expect(stoppedOutputTokens(m, t, 32_000, 25)).toBe(margin(30 + 1500)); // a count below the heuristic never lowers it
  });

  it("[AS.10d] [AS.11] (d) a double Stop, a Stop through the request's signal, a Stop racing the end: one record and one capture with the same numbers", async () => {
    // Two cancels and the request's signal, all at once.
    {
      const ac = new AbortController();
      const { d, s } = setup();
      const r = await handleMessages(req(streamed(), ac.signal), d);
      const rd = r.body!.getReader();
      s.send(START, text("abc")); await rd.read();
      void rd.cancel(); void rd.cancel(); ac.abort();
      await sleep(20);
      expect(d.recordUsage).toHaveBeenCalledTimes(1);
      expect(d.capture).toHaveBeenCalledTimes(1);
      expect(recorded(d, "msg_a")[0]).toMatchObject({ usage: { output_tokens: margin(3) }, estimated: true });
    }
    // A Stop racing the stream's natural end (final usage seen): either way, the exact usage, once.
    for (const stopFirst of [true, false]) {
      const { d, s } = setup();
      const r = await handleMessages(req(streamed()), d);
      const rd = r.body!.getReader();
      s.send(START); await rd.read();
      s.send(text("done"), FINAL, { type: "message_stop" });
      if (stopFirst) { void rd.cancel(); s.close(); } else { s.close(); void rd.cancel(); }
      await sleep(20);
      void rd.cancel();
      expect(d.recordUsage).toHaveBeenCalledTimes(1);
      expect(d.capture).toHaveBeenCalledTimes(1);
      expect(recorded(d, "msg_a")[0]).toMatchObject({ usage: { ...START_USAGE, output_tokens: 77 }, estimated: false });
    }
    // A Stop after the stream finished and was read to its end: nothing more.
    {
      const ac = new AbortController();
      const { d, s } = setup();
      const r = await handleMessages(req(streamed(), ac.signal), d);
      s.send(START, text("hi"), FINAL); s.close();
      await r.text();
      ac.abort();
      await r.body?.cancel().catch(() => {});
      await sleep(10);
      expect(d.recordUsage).toHaveBeenCalledTimes(1);
      expect(recorded(d, "msg_a")[0]).toMatchObject({ usage: { output_tokens: 77 }, estimated: false });
    }
  });

  it("[AS.10e] [AS.11] (e) a Stop after message_delta's final usage is charged exactly, not as an estimate", async () => {
    const { d, s } = setup();
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    s.send(text("x".repeat(3000))); await rd.read();
    s.send(FINAL); await rd.read();
    await rd.cancel(); // before message_stop
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
    expect(recorded(d, "msg_a")).toEqual([expect.objectContaining({ usage: { ...START_USAGE, output_tokens: 77 }, estimated: false })]);
  });

  it("[AS.10f] [AS.11] (f) an upstream reset with the client still there keeps the max_tokens rule, recorded as an estimate", async () => {
    const { d, s } = setup();
    const r = await handleMessages(req(streamed(1500)), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    s.send(text("partial")); await rd.read();
    s.fail(new Error("connection reset"));
    expect((await rd.read()).done).toBe(true); // the client's stream ends after the charge
    expect(recorded(d, "msg_a")).toEqual([expect.objectContaining({ usage: { ...START_USAGE, output_tokens: 1500 }, estimated: true })]);
    expect((await handleMessages(req(plain), d)).status).toBe(200);
  });

  it("[AS.10g] [AS.11] (g) a stopped call whose usage can't be written keeps the job locked: the next call gets 503 until it is written", async () => {
    let dbUp = false;
    const { d, s } = setup({
      recordUsage: vi.fn(async (_j: unknown, callId: unknown) => { if (!dbUp && callId === "msg_a") throw new Error("db down"); return true; }),
      retryDelaysMs: [0], pendingRetryMs: 5,
    });
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START, text("some text")); await rd.read();
    void rd.cancel();
    expect((await handleMessages(req(plain), d)).status).toBe(503); // waited for the settle, which failed
    expect(d.upstream).toHaveBeenCalledTimes(1);
    dbUp = true;
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledWith(expect.any(String), "msg_a", expect.any(Number)));
    await vi.waitFor(async () => expect((await handleMessages(req(plain), d)).status).toBe(200));
    expect(recorded(d, "msg_a").at(-1)).toMatchObject({ usage: { output_tokens: margin(9) }, estimated: true });
  });

  it("[AS.10h] [AS.11] (h) non-ASCII text is counted by its UTF-8 bytes, so CJK isn't undercharged", async () => {
    const { d, s } = setup();
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    for (let i = 0; i < 3; i++) { s.send(text("中文测试".repeat(25))); await rd.read(); } // 300 CJK characters = 900 bytes
    await rd.cancel();
    await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
    expect((recorded(d, "msg_a")[0]!.usage as { output_tokens: number }).output_tokens).toBe(margin(900)); // not 100 (chars / 3)
    const m = new StreamUsage();
    m.push(`data: ${JSON.stringify(text("aé中😀"))}\n\n`);
    expect(visibleTokens(m.other)).toBe(1 + 2 + 3 + 4); // 1 ASCII → 1; é 2, 中 3, 😀 4 bytes
  });

  it("[AS.10k] [AS.11] (l) dense ASCII (base64) stopped before its final usage: counted by Anthropic's own count of the text read when it comes in time, else a token per character; never the third-of-a-token guess (audit B-M1)", async () => {
    const b64 = Buffer.from(Array.from({ length: 600 }, (_, i) => (i * 37) % 256)).toString("base64"); // 800 chars
    for (const count of [550, null, "hang"] as const) {
      const seen: string[] = [];
      const { d, s } = setup({
        countWaitMs: 30,
        countTokens: vi.fn(async (body: string) => {
          seen.push(body);
          if (count === "hang") return new Promise<number>(() => {});
          return count;
        }),
      });
      const r = await handleMessages(req(streamed(4000)), d);
      const rd = r.body!.getReader();
      s.send(START); await rd.read();
      s.send(text(b64.slice(0, 400)), text(b64.slice(400))); await rd.read();
      await sleep(5);
      await rd.cancel();
      await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
      const out = (recorded(d, "msg_a")[0]!.usage as { output_tokens: number }).output_tokens;
      expect(out, String(count)).toBe(count === 550 ? margin(550) : margin(800));
      expect(out).toBeGreaterThan(margin(Math.ceil(800 / 3)));
      expect(JSON.parse(seen[0]!)).toEqual({ model: MODEL, messages: [{ role: "user", content: b64 }] }); // the text read, nothing else
    }
  });

  it("[AS.10i] [AS.11] (i) a genuinely concurrent call (the first still streaming) gets 429 at once", async () => {
    const { d, s } = setup();
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    const t0 = Date.now();
    expect((await handleMessages(req(plain), d)).status).toBe(429);
    expect(Date.now() - t0).toBeLessThan(500); // not after the settle wait
    s.send(FINAL); s.close();
    while (!(await rd.read()).done) { /* drain */ }
    expect((await handleMessages(req(plain), d)).status).toBe(200);
  });

  it("[AS.10j] [AS.11] (j) a Stop before message_start reads on (passing nothing) until it comes, then charges its exact input; with none in time, the max_tokens rule", async () => {
    {
      const { d, s, signals } = setup();
      const r = await handleMessages(req(streamed()), d);
      const rd = r.body!.getReader();
      void rd.cancel(); // stopped at once
      s.send(START, text("abcdef"), text("abcdef")); // arrives after the Stop: read and counted, not passed on
      await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
      expect(recorded(d, "msg_a")[0]).toMatchObject({ usage: { ...START_USAGE, output_tokens: margin(12) }, estimated: true });
      expect(s.cancelled).toHaveBeenCalled();
      expect(signals[0]!.aborted).toBe(true);
    }
    {
      const { d, s } = setup({ messageStartWaitMs: 20 });
      const r = await handleMessages(req(streamed(1200)), d);
      void r.body!.cancel();
      await vi.waitFor(() => expect(d.capture).toHaveBeenCalledTimes(1));
      expect(d.recordUsage.mock.calls[0]![1]).toMatch(/^call_/);
      expect(d.recordUsage.mock.calls[0]![3]).toEqual({ output_tokens: 1200 });
      expect(d.recordUsage.mock.calls[0]![6]).toBe(true);
      expect(s.cancelled).toHaveBeenCalled();
    }
  });

  it("(k) the next call's wait for a settle is bounded: past it, 429", async () => {
    const { d, s } = setup({
      recordUsage: vi.fn(async (_j: unknown, callId: unknown) => { if (callId === "msg_a") await sleep(150); return true; }),
      settleWaitMs: 20,
    });
    const r = await handleMessages(req(streamed()), d);
    const rd = r.body!.getReader();
    s.send(START); await rd.read();
    void rd.cancel();
    expect((await handleMessages(req(plain), d)).status).toBe(429);
    await vi.waitFor(async () => expect((await handleMessages(req(plain), d)).status).toBe(200));
  });

  it("the journal carries `estimated`; a line from before it reads as an estimate only for a fallback call id", () => {
    const path = join(mkdtempSync(join(tmpdir(), "gw-journal-")), "u.jsonl");
    const base = { jobId: "j", model: MODEL, usage: { input_tokens: 1 }, usd: 0.001, credits: 0.1 };
    writeFileSync(path, [
      { op: "add", ...base, callId: "msg_old" },
      { op: "add", ...base, callId: "call_old" },
    ].map((l) => JSON.stringify(l) + "\n").join(""));
    const j = fileJournal(path);
    j.add({ ...base, callId: "msg_new", estimated: true });
    expect(fileJournal(path).pending().map((e) => [e.callId, e.estimated])).toEqual([["msg_old", false], ["call_old", true], ["msg_new", true]]);
  });
});
