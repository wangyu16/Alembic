/**
 * The hand-back route's gates (hand-out-v3 §6, claim H.1): another site, a missing or too-large size, a signed-out
 * person and anyone but the owner are refused before a byte is read; the owner's folder is answered in stages.
 */
import { zipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const role = vi.fn();
const handBack = vi.fn();
const handBackStatus = vi.fn();
const previewBack = vi.fn();
const stash = new Map<string, Uint8Array>();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser }, rpc: async (fn: string) => (fn === "course_role" ? { data: role(), error: null } : { data: true, error: null }) }),
}));
vi.mock("@/lib/db", () => ({ v3Enabled: () => true }));
vi.mock("@/lib/handout", () => ({
  handBack: (...a: unknown[]) => handBack(...a),
  handBackStatus: (...a: unknown[]) => handBackStatus(...a),
  appendNow: async () => {},
  previewBack: (...a: unknown[]) => previewBack(...a),
  stashBundle: (_p: string, _u: string, z: Uint8Array) => { stash.set("s".repeat(64), z); return "s".repeat(64); },
  stashedBundle: (_p: string, _u: string, sha: string) => stash.get(sha) ?? null,
  dropStash: (_p: string, _u: string, sha: string) => { stash.delete(sha); },
}));
const { POST } = await import("./route");

const params = { params: Promise.resolve({ packageId: "pkg-chem-abc123" }) };
const zip = zipSync({ "chem/study-guide/gases.md": new TextEncoder().encode("# Gases\n") });
function req(headers: Record<string, string>, body: BodyInit | null = zip as Uint8Array<ArrayBuffer>, step = "") {
  return new Request(`https://alembic.example/api/hand-back/pkg-chem-abc123${step}`, { method: "POST", headers, body, duplex: "half" } as RequestInit);
}
const ok = { "sec-fetch-site": "same-origin", "content-length": String(zip.length) };

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: "u1", user_metadata: { full_name: "Ana" } } } });
  role.mockReset().mockReturnValue("owner");
  handBack.mockReset().mockImplementation(async (_p: string, _u: string, _f: unknown, _z: unknown, _n: unknown, stage: (s: string) => void) => {
    stage("records"); stage("saving");
    return { ok: true, handbackId: "hb1", repeat: false, status: "landing", late: false, result: { changed: 1 } };
  });
  previewBack.mockReset().mockResolvedValue({ ok: true, late: false, repeat: false, summary: { changed: 2, removed: 1 } });
  stash.clear();
  handBackStatus.mockReset().mockResolvedValue({ status: "done", message: null, done: 1, total: 1, result: { changed: 1 }, handoutId: "h1", late: false });
});

describe("POST /api/hand-back/:course", () => {
  it("refuses another site, and a missing or too-large size before the session is looked at", async () => {
    expect((await POST(req({ "sec-fetch-site": "cross-site", "content-length": "3" }), params)).status).toBe(403);
    expect((await POST(req({ "sec-fetch-site": "same-origin" }, null), params)).status).toBe(411);
    expect((await POST(req({ "sec-fetch-site": "same-origin", "content-length": String(100 * 1024 * 1024 + 1) }), params)).status).toBe(413);
    expect(getUser).not.toHaveBeenCalled();
  });

  it("a signed-out person, a co-author and the deputy are refused; nothing is read or brought back", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await POST(req(ok), params)).status).toBe(401);
    for (const r of ["co-author", "deputy", null]) {
      role.mockReturnValueOnce(r);
      const res = await POST(req(ok), params);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toBe("Only the course owner can bring it back.");
    }
    expect(handBack).not.toHaveBeenCalled();
  });

  it("the owner's folder: each stage, then the result, as lines", async () => {
    const res = await POST(req(ok), params);
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => l["stage"] ?? (l["done"] ? "result" : "?"))).toEqual(["checking", "records", "saving", "result"]);
    expect(lines.at(-1)).toMatchObject({ done: true, ok: true, status: "done", late: false });
    expect(handBack.mock.calls[0]![0]).toBe("pkg-chem-abc123");
    expect((handBack.mock.calls[0]![2] as Map<string, Uint8Array>).has("study-guide/gases.md")).toBe(true);
  });

  it("a zip that isn't one is refused in plain words, nothing brought back", async () => {
    const bad = new TextEncoder().encode("not a zip at all");
    const res = await POST(req({ "sec-fetch-site": "same-origin", "content-length": String(bad.length) }, bad), params);
    const last = JSON.parse((await res.text()).trim().split("\n").at(-1)!) as { ok: boolean; problems: string[] };
    expect(last.ok).toBe(false);
    expect(last.problems[0]).toMatch(/isn't a zip archive/);
    expect(handBack).not.toHaveBeenCalled();
  });

  it("checking first changes nothing and keeps the zip; the confirming click sends no zip again (and asks for it when the server lost it)", async () => {
    const pre = await POST(req(ok, zip as Uint8Array<ArrayBuffer>, "?step=check"), params);
    const last = JSON.parse((await pre.text()).trim().split("\n").at(-1)!) as Record<string, unknown>;
    expect(last).toMatchObject({ done: true, ok: true, preview: true, sha: "s".repeat(64), summary: { changed: 2, removed: 1 } });
    expect(handBack).not.toHaveBeenCalled();
    const go = await POST(req({ "sec-fetch-site": "same-origin", "content-length": "0", "x-alembic-bundle": "s".repeat(64) }, null, "?step=go"), params);
    expect(go.status).toBe(200);
    await go.text();
    expect(handBack).toHaveBeenCalledTimes(1);
    expect(stash.size).toBe(0);
    const lost = await POST(req({ "sec-fetch-site": "same-origin", "content-length": "0", "x-alembic-bundle": "s".repeat(64) }, null, "?step=go"), params);
    expect(lost.status).toBe(409);
    expect(await lost.json()).toMatchObject({ resend: true });
  });
});
