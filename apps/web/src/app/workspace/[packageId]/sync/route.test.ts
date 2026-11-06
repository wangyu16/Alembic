/** The sync route's "typed now" flag (Door F stage 2 audit round 1 M2). */
import { describe, expect, it, vi } from "vitest";

const queued: Array<{ fromOpenEditor: boolean; actorId: string }> = [];
vi.mock("@alembic/package-ops", () => ({
  SyncRefused: class extends Error { reason = "no"; },
  enqueueSync: async (_sql: unknown, i: { fromOpenEditor: boolean; actorId: string }) => { queued.push({ fromOpenEditor: i.fromOpenEditor, actorId: i.actorId }); },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } }) }));
vi.mock("@/lib/db", () => ({ directDb: () => ({}) }));
const { POST } = await import("./route");

const call = (extra: Record<string, unknown>) => POST(new Request("https://a.example/workspace/gc/sync", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ path: "a.md", text: "t", baseVersion: "v", syncId: "s", ownerId: "u1", ...extra }),
}), { params: Promise.resolve({ packageId: "gc" }) });

describe("sync route: changes typed now vs kept changes sent later", () => {
  it("the open editor (no flag) goes on top as before; a kept change sent later never does; anything else is refused", async () => {
    queued.length = 0;
    expect((await call({})).status).toBe(200);
    expect((await call({ fromOpenEditor: false })).status).toBe(200);
    expect((await call({ fromOpenEditor: true })).status).toBe(200);
    expect(queued.map((q) => q.fromOpenEditor)).toEqual([true, false, true]);
    expect((await call({ fromOpenEditor: "no" })).status).toBe(400);
    expect(queued).toHaveLength(3);
  });
  it("[round 2 H1] text is recorded only as its own person's: another person's, or one that doesn't say whose, is refused and not retried", async () => {
    queued.length = 0;
    const other = await (await call({ ownerId: "A" })).json() as { ok: boolean; retryable: boolean; reason: string };
    expect(other).toMatchObject({ ok: false, retryable: false });
    expect(other.reason).toMatch(/someone else/);
    const old = await (await call({ ownerId: undefined })).json() as { ok: boolean; retryable: boolean };
    expect(old).toMatchObject({ ok: false, retryable: false });
    expect((await (await call({ ownerId: "" })).json() as { ok: boolean }).ok).toBe(false);
    expect(queued).toEqual([]);
    expect((await call({ ownerId: "u1" })).status).toBe(200);
    expect(queued).toEqual([{ fromOpenEditor: true, actorId: "u1" }]);
  });
});
