/** POST /api/try: the run's hold is given back at once only when the run ended normally (ledger G8 round 2, M-A; L.26). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallTracker } from "@/lib/try/calls";

const query = vi.fn(async (sql: string, _p?: unknown[]) => (sql.includes("try_start") ? { rows: [{ j: "job-1" }] } : { rows: [] }));
let run: (calls: CallTracker) => Promise<void> = async () => {};
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "b".repeat(24) }), set: () => {} }),
  headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.9" }),
}));
vi.mock("@/lib/db", () => ({ directDb: () => ({ query }) }));
vi.mock("@alembic/package-ops", () => ({ mintGatewayKey: async () => "agk_test" }));
vi.mock("@/lib/try/server", () => ({ tryDeps: async (_g: string, _k: string, calls: CallTracker) => ({ calls }) }));
vi.mock("@/lib/try/pipeline", () => ({ runTry: async (_i: unknown, deps: { calls: CallTracker }) => run(deps.calls) }));
process.env["TRY_GATEWAY_URL"] = "http://gateway:4100";
process.env["RATE_LIMIT_SECRET"] = "s";
const { POST } = await import("./route");

async function start() {
  const res = await POST(new Request("https://alembic.test/api/try", {
    method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify({ topic: "Photosynthesis" }),
  }));
  await res.text(); // the stream ends after try_finish
  const finish = query.mock.calls.find(([s]) => s.includes("try_finish"));
  return finish?.[1];
}
const ok = async () => new Response("{}", { status: 200 });

beforeEach(() => { query.mockClear(); });

describe("L.26 POST /api/try settles the hold", () => {
  it("at once when every call came back", async () => {
    run = async (calls) => { await calls.guard(() => calls.fetch("http://gateway/v1/messages")); };
    vi.stubGlobal("fetch", ok);
    expect(await start()).toEqual(["job-1", true]);
  });

  it("after the settle delay when a call failed, even if the pipeline carried on (it falls back to the example)", async () => {
    run = async (calls) => { await calls.guard(async () => { throw new Error("timeout"); }).catch(() => {}); };
    expect(await start()).toEqual(["job-1", false]);
  });

  it("after the settle delay when the run itself failed", async () => {
    run = async () => { throw new Error("boom"); };
    expect(await start()).toEqual(["job-1", false]);
  });
});
