/** L.26: a try run is "ended normally" only if no model call can still charge (ledger G8 round 2, M-A). */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { callTracker, type FetchLike } from "./calls";

const message = () =>
  new Response(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "YES" }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
/** A fetch that never answers until aborted (the gateway still busy upstream). */
const hang: FetchLike = (_i, init) => new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
const client = (f: FetchLike, timeout = 2_000) => new Anthropic({ apiKey: "agk_x", baseURL: "http://gateway.test", maxRetries: 1, timeout, fetch: f });
const ask = (c: Anthropic) => c.messages.create({ model: "claude-haiku-5-5", max_tokens: 5, messages: [{ role: "user", content: "hi" }] });

describe("L.26 try run: ended normally", () => {
  it("every call answered: clean", async () => {
    const t = callTracker(async () => message());
    const c = client(t.fetch);
    await t.guard(() => ask(c));
    await t.guard(() => ask(c));
    expect(t.clean()).toBe(true);
  });

  it("the SDK's own retry after a timeout succeeds, but the first attempt may still charge: not clean", async () => {
    let n = 0;
    const t = callTracker((i, init) => (++n === 1 ? hang(i, init) : Promise.resolve(message())));
    const m = await t.guard(() => ask(client(t.fetch, 50)));
    expect(m.id).toBe("msg_1"); // the caller saw success
    expect(n).toBe(2);
    expect(t.clean()).toBe(false);
  });

  it("a non-2xx answer (e.g. 429 a call in progress) or a call that throws: not clean", async () => {
    const t = callTracker(async () => new Response('{"type":"error","error":{"type":"gateway_error","message":"busy"}}', { status: 429, headers: { "content-type": "application/json" } }));
    await expect(t.guard(() => client(t.fetch).messages.create({ model: "claude-haiku-5-5", max_tokens: 5, messages: [{ role: "user", content: "hi" }] }, { maxRetries: 0 }))).rejects.toThrow();
    expect(t.clean()).toBe(false);
    const t2 = callTracker(async () => message());
    await expect(t2.guard(async () => { throw new Error("refused"); })).rejects.toThrow();
    expect(t2.clean()).toBe(false);
  });

  it("a call still running: not clean", async () => {
    const t = callTracker(hang);
    void t.guard(() => ask(client(t.fetch, 60_000))).catch(() => {});
    expect(t.clean()).toBe(false);
  });
});
