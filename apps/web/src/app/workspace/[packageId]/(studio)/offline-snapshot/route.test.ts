/** The texts a device keeps for offline use (Door F stage 2): members only; nothing private unless chosen and allowed. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { user: "u1" as string | null, role: "co-author" as string | null, reads: [] as string[], recorded: [] as unknown[] };
const files: Record<string, string> = {
  "units/gases/study-guide.md": "# Gases",
  "units/gases/figures/a.png": "PNG",
  "private/answer-key.md": "# KEY",
  "private/key.png": "PNG",
  "private/sources/src_aaaaaaaaaaaaaaaaaaaaaaaaaa.json": "{}",
  "private/coursewerk/LOG.jsonl": "{}",
  ".alembic/assets/x.md": "server",
  "alembic.json": "{}",
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({
  auth: { getUser: async () => ({ data: { user: state.user ? { id: state.user } : null } }) },
  rpc: async () => ({ data: state.role }),
}) }));
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({ owner: "o", name: "r", repo: {}, client: {
    listTreeEntries: async () => ({ entries: Object.entries(files).map(([path, t]) => ({ path, type: "blob", sha: `sha-${path}`, size: t.length })), truncated: false }),
    getBlob: async (_c: unknown, sha: string) => { const p = sha.slice(4); state.reads.push(p); return new TextEncoder().encode(files[p]!); },
  } }),
  freshHead: async () => "head1",
  textVersion: (t: string) => `v:${t}`,
}));
vi.mock("@/lib/db", () => ({ directDb: () => ({ query: async (_q: string, params: unknown[]) => { state.recorded.push(params); return { rows: [] }; } }) }));
vi.mock("@/lib/course-assets", async (orig) => ({ ...(await orig<typeof import("@/lib/course-assets")>()), assetSecret: () => "secret" }));
const { POST } = await import("./route");

const call = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) => POST(new Request("https://a.example/workspace/gc/offline-snapshot", { method: "POST", body: JSON.stringify(body), headers }), { params: Promise.resolve({ packageId: "gc" }) });

let n = 0;
beforeEach(() => { state.user = `u${++n}`; state.role = "co-author"; state.reads = []; state.recorded = []; });

describe("offline snapshot route", () => {
  it("[claim] without the switch: the public pages and pictures only; never private, sources, records or the server's files", async () => {
    const r = await call({ have: {}, instructor: false });
    const j = await r.json() as { pages: Array<{ path: string; text?: string }>; pictures: Array<{ path: string; url: string }> };
    expect(j.pages.map((p) => p.path)).toEqual(["units/gases/study-guide.md"]);
    expect(j.pictures.map((p) => p.path)).toEqual(["units/gases/figures/a.png"]);
    expect(state.reads).toEqual(["units/gases/study-guide.md"]);
    expect(JSON.stringify(j)).not.toMatch(/KEY|private\/|sources|coursewerk|\.alembic/);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
  });

  it("with the switch: private pages too, still never sources or records", async () => {
    const j = await (await call({ have: {}, instructor: true })).json() as { pages: Array<{ path: string }>; pictures: Array<{ path: string }> };
    expect(j.pages.map((p) => p.path).sort()).toEqual(["private/answer-key.md", "units/gases/study-guide.md"]);
    expect(j.pictures.map((p) => p.path).sort()).toEqual(["private/key.png", "units/gases/figures/a.png"]);
    expect(JSON.stringify(j)).not.toMatch(/sources|coursewerk|\.alembic/);
  });

  it("a member who may not see private pages never gets them, whatever the device asks", async () => {
    state.role = "operator";
    const j = await (await call({ have: {}, instructor: true })).json() as { mayPrivate: boolean; pages: Array<{ path: string }> };
    expect(j.mayPrivate).toBe(false);
    expect(JSON.stringify(j)).not.toMatch(/KEY|private\//);
  });

  it("reads only what changed, and records each version handed out as a base the version rule can merge from", async () => {
    const j = await (await call({ have: { "units/gases/study-guide.md": "sha-units/gases/study-guide.md" } })).json() as { pages: Array<{ path: string; text?: string }> };
    expect(j.pages).toEqual([{ path: "units/gases/study-guide.md", blob: "sha-units/gases/study-guide.md" }]);
    expect(state.reads).toEqual([]);
    await call({ have: {} });
    expect(state.recorded).toEqual([["gc", "head1", JSON.stringify([{ path: "units/gases/study-guide.md", version: "v:# Gases" }])]]);
  });

  it("signed out: nothing; no longer a member: says so, so the device lets the course go", async () => {
    state.user = null;
    expect((await call({})).status).toBe(401);
    state.user = "u1"; state.role = null;
    const r = await call({});
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ ok: false, gone: true });
  });

  it("[L2] only this site's own pages, JSON only, and a limit per person", async () => {
    expect((await call({}, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call({}, { "content-type": "text/plain" })).status).toBe(415);
    const { allowSnapshot, SNAPSHOT_PER_MINUTE } = await import("@/lib/offline/rate");
    for (let k = 0; k < SNAPSHOT_PER_MINUTE; k++) expect(allowSnapshot("busy", 1000 + k)).toBe(true);
    expect(allowSnapshot("busy", 2000)).toBe(false);
    expect(allowSnapshot("busy", 62_000)).toBe(true);
    expect(allowSnapshot("other", 2000)).toBe(true);
  });
});
