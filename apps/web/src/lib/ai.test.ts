/**
 * Quick asks on the ledger (ledger-v3 §11): L.16, L.30, L.31, L.32 (the web side).
 * The database and the gateway are doubles; the Anthropic SDK and the call tracker run for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { worstInputRate, worstOutputRate } from "../../../gateway/src/pricing";

vi.mock("server-only", () => ({}));

const m = vi.hoisted(() => ({
  queries: [] as Array<{ text: string; params: unknown[] }>,
  start: "ok" as "ok" | "no-credit" | "owed" | "no-price",
  dbOn: true,
  keys: [] as Array<{ job: string; models: string[] }>,
}));

vi.mock("./db", () => ({
  directDb: () =>
    m.dbOn
      ? {
          query: async (text: string, params: unknown[] = []) => {
            m.queries.push({ text, params });
            if (text.includes("quick_ask_start")) {
              if (m.start === "no-credit") throw new Error("Not enough credit");
              if (m.start === "owed") throw new Error("Clear the outstanding balance first");
              if (m.start === "no-price") throw new Error("no credit price set");
              return { rows: [{ job: "11111111-1111-4111-8111-111111111111" }] };
            }
            return { rows: [] };
          },
        }
      : null,
}));
vi.mock("@alembic/package-ops", () => ({
  mintGatewayKey: async (_sql: unknown, job: string, models: string[]) => {
    m.keys.push({ job, models });
    return "agk_" + "x".repeat(40);
  },
}));

import { governedProvider, AICreditError, AINotConfiguredError, AINotApprovedError, NotEnoughCreditError, BalanceOwedError, CREDIT_HREF } from "./ai";

const rpcs: string[] = [];
const supabase = (approved: unknown = true) =>
  ({
    rpc: async (name: string) => { rpcs.push(name); return { data: approved, error: null }; },
    from: () => ({ insert: async () => ({ error: null }) }),
  }) as never;
const message = (text = "done") =>
  new Response(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 50, output_tokens: 7 } }), { status: 200, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
const finish = () => m.queries.find((q) => q.text.includes("quick_ask_finish"));
const startUsd = () => Number(m.queries.find((q) => q.text.includes("quick_ask_start"))!.params[2]);

beforeEach(() => {
  m.queries.length = 0; m.keys.length = 0; rpcs.length = 0; m.start = "ok"; m.dbOn = true;
  process.env["TRY_GATEWAY_URL"] = "http://gateway.test";
  fetchMock = vi.fn(async () => message());
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

const ask = (kind = "editor-ai-edit", prompt = "Revise this.") =>
  governedProvider(supabase(), { userId: "u-1", packageId: "pkg-1", kind }).generateText({ system: "sys", prompt, temperature: 0.2 });

describe("quick asks on the ledger", () => {
  it("L.32 a normal ask: held for the asker, one key for its model, answered, released at once", async () => {
    const r = await ask();
    expect(r.text).toBe("done");
    const start = m.queries.find((q) => q.text.includes("quick_ask_start"))!;
    expect(start.params.slice(0, 2)).toEqual(["u-1", "pkg-1"]);
    expect(m.keys).toEqual([{ job: "11111111-1111-4111-8111-111111111111", models: ["claude-sonnet-5-5"] }]);
    expect(finish()!.params).toEqual(["11111111-1111-4111-8111-111111111111", true]);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(String(url)).toBe("http://gateway.test/v1/messages");
    const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(sent["temperature"]).toBeUndefined(); // the 5-generation models refuse sampling parameters
    const h = init.headers instanceof Headers ? init.headers : new Headers(init.headers as Record<string, string>);
    expect(String(h.get("authorization") ?? h.get("x-api-key"))).toMatch(/agk_/); // the gateway takes either header
  });

  it("L.30 the hold covers the gateway's own worst-case check of the request it receives", async () => {
    for (const [kind, prompt] of [["editor-ai-edit", "é".repeat(30_000)], ["a11y-fix", "short"], ["draft-section", "x".repeat(5000)]] as const) {
      m.queries.length = 0; fetchMock.mockClear();
      await ask(kind, prompt);
      const [, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
      const parsed = JSON.parse(String(init.body)) as { model: string; max_tokens: number };
      // apps/gateway/src/gateway.ts: every byte of the re-serialized body a token, + 1000 hidden, all of max_tokens.
      const gatewayWorst = (Buffer.byteLength(JSON.stringify(parsed), "utf8") + 1000) * worstInputRate(parsed.model) + parsed.max_tokens * worstOutputRate(parsed.model);
      expect(startUsd()).toBeGreaterThanOrEqual(gatewayWorst);
    }
  });

  it("L.31 no credit: no key, no call, the plain message and the Credit page", async () => {
    m.start = "no-credit";
    const e = await ask().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotEnoughCreditError);
    expect((e as AICreditError).message).toBe("You're out of AI credit. Add credit to keep asking.");
    expect((e as AICreditError).creditHref).toBe(CREDIT_HREF);
    expect(m.keys).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("L.31 a balance owed: refused with its own plain words and the Credit page", async () => {
    m.start = "owed";
    const e = await ask().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BalanceOwedError);
    expect((e as AICreditError).creditHref).toBe(CREDIT_HREF);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("L.16 fail closed: no ledger, no gateway or no price → no call; the old rate-limit and budget checks are never consulted", async () => {
    m.dbOn = false;
    await expect(ask()).rejects.toBeInstanceOf(AINotConfiguredError);
    m.dbOn = true; delete process.env["TRY_GATEWAY_URL"];
    await expect(ask()).rejects.toBeInstanceOf(AINotConfiguredError);
    process.env["TRY_GATEWAY_URL"] = "http://gateway.test"; m.start = "no-price";
    await expect(ask()).rejects.toBeInstanceOf(AINotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();
    m.start = "ok";
    await ask();
    expect(rpcs.every((r) => r === "can_use_ai")).toBe(true);
  });

  it("an account not approved for AI: no hold, no call", async () => {
    await expect(governedProvider(supabase(false), { userId: "u-1", packageId: "pkg-1", kind: "a11y-fix" }).generateText({ prompt: "p" })).rejects.toBeInstanceOf(AINotApprovedError);
    expect(m.queries).toHaveLength(0);
  });

  it("L.32 a failed call (gateway error, network failure) keeps the settle delay; the error isn't a credit message", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ type: "error", error: { type: "gateway_error", message: "upstream" } }), { status: 502, headers: { "content-type": "application/json" } }));
    await expect(ask()).rejects.not.toBeInstanceOf(AICreditError);
    expect(finish()!.params[1]).toBe(false);
    m.queries.length = 0;
    fetchMock.mockImplementation(async () => { throw new TypeError("fetch failed"); });
    await expect(ask()).rejects.toBeDefined();
    expect(finish()!.params[1]).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2); // no retries: one key, one call
  });
});
