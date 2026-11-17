/** GET /api/health, for an outside uptime checker (C9.7; monitoring-v3 §3). */
import { beforeEach, describe, expect, it, vi } from "vitest";

let answer: () => Promise<{ data: unknown; error: unknown }>;
let configured = true;
const rpc = vi.fn((_fn: string) => ({ abortSignal: (_s: AbortSignal) => answer() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => (configured ? { rpc } : null) }));
let webDb: (() => Promise<unknown>) | null = null;
const query = vi.fn((_text: string) => webDb!());
vi.mock("@/lib/db", () => ({ directDb: () => (webDb ? { query } : null) }));
const checkTemplates = vi.fn(async (_o: { minGapMs?: number }) => null);
vi.mock("@/lib/setup-problems", () => ({ checkTemplates: (o: { minGapMs?: number }) => checkTemplates(o), TEMPLATE_CHECK_EVERY_MS: 21_600_000 }));
const { GET } = await import("./route");

async function call() {
  const res = await GET();
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => { configured = true; webDb = null; rpc.mockClear(); query.mockClear(); });

describe("[C9.7] GET /api/health", () => {
  it("200 when the database answers and the worker was seen recently; only four fields; never cached", async () => {
    answer = async () => ({ data: 42, error: null });
    const r = await call();
    expect(r).toEqual({ status: 200, cache: "no-store", body: { ok: true, db: true, web_db: null, worker_age_s: 42 } });
    expect(rpc).toHaveBeenCalledWith("monitor_liveness");
    // The template check (G9 critic 3) rides on it, every few hours, never part of the answer.
    expect(checkTemplates).toHaveBeenCalledWith({ minGapMs: 21_600_000 });
  });

  it("a template check that throws never changes the answer", async () => {
    checkTemplates.mockImplementationOnce(async () => { throw new Error("boom"); });
    answer = async () => ({ data: 1, error: null });
    expect(await call()).toMatchObject({ status: 200, body: { ok: true } });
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
    expect(e).toEqual({ status: 503, cache: "no-store", body: { ok: false, db: false, web_db: null, worker_age_s: null } });
    answer = async () => { throw new TypeError("fetch failed: getaddrinfo EAI_AGAIN"); };
    expect(await call()).toMatchObject({ status: 503, body: { ok: false, db: false } });
    configured = false;
    expect(await call()).toMatchObject({ status: 503, body: { ok: false, db: false } });
  });

  it("checks the web's own direct database connection where DATABASE_URL is set: select 1, no detail leaked", async () => {
    answer = async () => ({ data: 42, error: null });
    webDb = async () => [{ "?column?": 1 }];
    expect(await call()).toEqual({ status: 200, cache: "no-store", body: { ok: true, db: true, web_db: true, worker_age_s: 42 } });
    expect(query).toHaveBeenCalledWith("select 1");
    webDb = async () => { throw new Error("too many authentication failures for user postgres.secretproject"); };
    const r = await call();
    expect(r).toEqual({ status: 503, cache: "no-store", body: { ok: false, db: true, web_db: false, worker_age_s: 42 } });
    expect(JSON.stringify(r.body)).not.toMatch(/authentication|postgres/);
  });

  it("counts a direct connection that hangs as failed after the short timeout", async () => {
    vi.useFakeTimers();
    try {
      answer = async () => ({ data: 42, error: null });
      webDb = () => new Promise(() => {});
      const p = call();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await p).toMatchObject({ status: 503, body: { ok: false, db: true, web_db: false } });
    } finally {
      vi.useRealTimers();
    }
  });
});
