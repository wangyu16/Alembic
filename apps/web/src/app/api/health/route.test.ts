/** GET /api/health, for an outside uptime checker (C9.7; monitoring-v3 §3). */
import { beforeEach, describe, expect, it, vi } from "vitest";

let answer: () => Promise<{ data: unknown; error: unknown }>;
let configured = true;
const rpc = vi.fn((_fn: string) => ({ abortSignal: (_s: AbortSignal) => answer() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => (configured ? { rpc } : null) }));
const { GET } = await import("./route");

async function call() {
  const res = await GET();
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => { configured = true; rpc.mockClear(); });

describe("[C9.7] GET /api/health", () => {
  it("200 when the database answers and the worker was seen recently; only three fields; never cached", async () => {
    answer = async () => ({ data: 42, error: null });
    const r = await call();
    expect(r).toEqual({ status: 200, cache: "no-store", body: { ok: true, db: true, worker_age_s: 42 } });
    expect(rpc).toHaveBeenCalledWith("monitor_liveness");
  });

  it("503 when the worker is stale or was never seen", async () => {
    answer = async () => ({ data: "601", error: null });
    expect(await call()).toMatchObject({ status: 503, body: { ok: false, db: true, worker_age_s: 601 } });
    answer = async () => ({ data: null, error: null });
    expect(await call()).toMatchObject({ status: 503, body: { ok: false, db: true, worker_age_s: null } });
  });

  it("503 when the database errors, can't be reached, or the site has no database key", async () => {
    answer = async () => ({ data: null, error: { message: "permission denied for function monitor_liveness" } });
    const e = await call();
    expect(e).toEqual({ status: 503, cache: "no-store", body: { ok: false, db: false, worker_age_s: null } });
    answer = async () => { throw new TypeError("fetch failed: getaddrinfo EAI_AGAIN"); };
    expect(await call()).toMatchObject({ status: 503, body: { ok: false, db: false } });
    configured = false;
    expect(await call()).toMatchObject({ status: 503, body: { ok: false, db: false } });
  });
});
