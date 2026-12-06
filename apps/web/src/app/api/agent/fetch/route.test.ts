/** GET /api/agent/fetch (C6, agent-runtime-v3 §23): the sandbox's pass-through to the fetch proxy inside the VM. */
import { afterEach, describe, expect, it, vi } from "vitest";

let key: string | null | { notGranted: true } = "afk_" + "k".repeat(43);
vi.mock("@/lib/agent-endpoint", () => ({ sandboxFetchKey: async () => (key === null || typeof key === "object" ? key : { key }) }));
const route = await import("./route");

const sb = { "x-alembic-sandbox": "sbk_x", "x-alembic-job": "aj-000000000001", "x-alembic-job-secret": "s" };
const up = vi.fn(async (_u: URL | string, _i?: RequestInit) => new Response('{"text":"ok"}', { status: 200, headers: { "content-type": "application/json", "set-cookie": "a=b" } }));
vi.stubGlobal("fetch", up);
afterEach(() => { up.mockClear(); key = "afk_" + "k".repeat(43); delete process.env["FETCH_PROXY_URL"]; });

describe("the fetch pass-through (C6)", () => {
  it("[C6.1] only GET is exported (Next answers any other method with 405)", () => {
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k))).toEqual(["GET"]);
  });

  it("[C6.2] without the proxy, a sandbox credential, an address or the job's own key, nothing is passed on", async () => {
    expect((await route.GET(new Request("https://x/api/agent/fetch?url=https://en.wikipedia.org/", { headers: sb }))).status).toBe(503);
    process.env["FETCH_PROXY_URL"] = "http://fetch-proxy:4200";
    expect((await route.GET(new Request("https://x/api/agent/fetch?url=https://en.wikipedia.org/"))).status).toBe(401);
    expect((await route.GET(new Request("https://x/api/agent/fetch", { headers: sb }))).status).toBe(400);
    key = null;
    expect((await route.GET(new Request("https://x/api/agent/fetch?url=https://en.wikipedia.org/", { headers: sb }))).status).toBe(401);
    expect(up).not.toHaveBeenCalled();
  });

  it("[ES-17b] a job whose grant lacks `fetch` is refused (403) before anything is passed on (seams audit M2)", async () => {
    process.env["FETCH_PROXY_URL"] = "http://fetch-proxy:4200";
    key = { notGranted: true };
    const res = await route.GET(new Request("https://x/api/agent/fetch?url=https://en.wikipedia.org/", { headers: sb }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "this task wasn't given web reading" });
    expect(up).not.toHaveBeenCalled();
  });

  it("[C6.2] the job's key goes to the proxy in its own header with only the address (and raw); the sandbox's headers and cookies stay behind", async () => {
    process.env["FETCH_PROXY_URL"] = "http://fetch-proxy:4200/";
    const res = await route.GET(new Request("https://x/api/agent/fetch?url=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FGas%3Fa%3D1&raw=1&evil=1", { headers: { ...sb, cookie: "c=1" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    const [u, init] = up.mock.calls[0]!;
    expect(String(u)).toBe("http://fetch-proxy:4200/fetch?url=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FGas%3Fa%3D1&raw=1");
    expect(init!.method).toBe("GET");
    expect(init!.headers).toEqual({ "x-fetch-key": "afk_" + "k".repeat(43) });
  });

  it("[C6.2] LOW-1 (audit round 1): an address carrying the sandbox's key or the job's secret, encoded any number of times, in any case or in part, is refused before anything", async () => {
    process.env["FETCH_PROXY_URL"] = "http://fetch-proxy:4200";
    const KEY = "sbk_" + "Q7xw9Lm2Zp".repeat(4), SECRET = "Hh3Kd8Rt0Y".repeat(4);
    const real = { ...sb, "x-alembic-sandbox": KEY, "x-alembic-job-secret": SECRET };
    const enc = (s: string, times: number) => { let x = s; for (let i = 0; i < times; i++) x = encodeURIComponent(x); return x; };
    for (const target of [
      `https://en.wikipedia.org/wiki/${KEY}`, `https://en.wikipedia.org/wiki/x?q=${SECRET}`, `https://en.wikipedia.org/wiki/${SECRET.toLowerCase()}`,
      `https://en.wikipedia.org/wiki/${enc(`%${SECRET.slice(0, 1).charCodeAt(0).toString(16)}${SECRET.slice(1)}`, 2)}`,
      `https://en.wikipedia.org/wiki/${SECRET.slice(5, 20)}`,
    ]) {
      const res = await route.GET(new Request(`https://x/api/agent/fetch?url=${enc(target, 1)}`, { headers: real }));
      expect(res.status, target).toBe(400);
    }
    expect(up).not.toHaveBeenCalled();
    expect((await route.GET(new Request(`https://x/api/agent/fetch?url=${enc("https://en.wikipedia.org/wiki/Gas", 1)}`, { headers: real }))).status).toBe(200);
  });
});
