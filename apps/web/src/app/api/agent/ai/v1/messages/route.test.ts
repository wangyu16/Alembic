/**
 * POST /api/agent/ai/v1/messages: the sandbox's way to the AI gateway. Blind check 2026-12-08 (assistant-sessions-v3
 * §22): with the gateway's container off the network, every call came back as a bodiless 500 after seconds, which the
 * harness retried for about 4 minutes and then showed as "API Error: 500 … check your inference gateway (<host>)".
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/agent-endpoint", () => ({ sandboxGatewayKey: async () => "agk_" + "k".repeat(40) }));
const route = await import("./route");
const body = JSON.stringify({ model: "m", max_tokens: 10, messages: [{ role: "user", content: "hi" }] });
afterEach(() => { vi.unstubAllGlobals(); delete process.env["TRY_GATEWAY_URL"]; });

describe("the gateway pass-through when the gateway can't be reached", () => {
  it("[AS.46g] [AS.46] a gateway that refuses the connection: a plain 503 at once, in Anthropic's error shape (never a bodiless 500)", async () => {
    process.env["TRY_GATEWAY_URL"] = "http://127.0.0.1:1";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t0 = Date.now();
    const r = await route.POST(new Request("https://x/api/agent/ai/v1/messages", { method: "POST", headers: { "x-api-key": "agk_x", "content-type": "application/json" }, body }));
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ type: "error", error: { type: "api_error", message: "the AI service can't be reached just now" } });
    expect(warn.mock.calls.flat().join(" ")).toMatch(/AI gateway unreachable/);
    warn.mockRestore();
  });

  it("[AS.46g] [AS.46] EHOSTUNREACH (the outage's own error) likewise; a gateway that answers is passed through unchanged", async () => {
    process.env["TRY_GATEWAY_URL"] = "http://gateway:4100";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect EHOSTUNREACH 172.20.0.3:4100"), { code: "EHOSTUNREACH" }) }); }));
    const sb = { "x-alembic-sandbox": "sbk_x", "x-alembic-job": "aj-000000000001", "x-alembic-job-secret": "s" };
    expect((await route.POST(new Request("https://x/api/agent/ai/v1/messages", { method: "POST", headers: sb, body }))).status).toBe(503);
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', { status: 529, headers: { "content-type": "application/json" } })));
    const r = await route.POST(new Request("https://x/api/agent/ai/v1/messages", { method: "POST", headers: sb, body }));
    expect(r.status).toBe(529);
  });
});
