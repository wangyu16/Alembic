/** The sync route's "typed now" flag (Door F stage 2 audit round 1 M2). */
import { describe, expect, it, vi } from "vitest";

const queued: Array<{ fromOpenEditor: boolean; actorId: string }> = [];
vi.mock("@alembic/package-ops", () => ({
  SyncRefused: class extends Error { reason = "no"; },
  enqueueSync: async (_sql: unknown, i: { fromOpenEditor: boolean; actorId: string }) => { queued.push({ fromOpenEditor: i.fromOpenEditor, actorId: i.actorId }); },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } }) }));
vi.mock("@/lib/db", () => ({ directDb: () => ({}) }));
const waits: Array<{ userId: string; syncId: string; path: string; haveCommit?: string }> = [];
vi.mock("@/lib/own-landed", () => ({
  WAIT_MAX_MS: 10_000,
  waitForOwnSync: async (_sql: unknown, i: { userId: string; syncId: string; path: string; haveCommit?: string }) => { waits.push(i); return { status: "done", own: { version: "v".repeat(64), commit: "c".repeat(40) } }; },
}));
const { POST, GET } = await import("./route");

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

describe("the editor's wait for its save (save speed, 2026-12-08)", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const get = (q: string, headers: Record<string, string> = {}) => GET(new Request(`https://a.example/workspace/gc/sync?${q}`, { headers }), { params: Promise.resolve({ packageId: "gc" }) });
  it("[SP.4] one request answers where the save is and its version, for the signed-in person's own save only", async () => {
    waits.length = 0;
    const r = await get(`id=${id}&path=study-guide%2Fa.md&have=${"d".repeat(40)}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: "done", own: { version: "v".repeat(64), commit: "c".repeat(40) } });
    expect(waits).toEqual([{ packageId: "gc", userId: "u1", syncId: id, path: "study-guide/a.md", haveCommit: "d".repeat(40) }]);
  });
  it("[SP.4] another site, a bad id or no path is refused before anything is read", async () => {
    waits.length = 0;
    expect((await get(`id=${id}&path=a.md`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(`id=nope&path=a.md`)).status).toBe(400);
    expect((await get(`id=${id}`)).status).toBe(400);
    expect(waits).toEqual([]);
  });
});
