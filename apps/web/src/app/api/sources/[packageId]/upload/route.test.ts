/**
 * The source upload route's gates (module B4): another site is refused, a missing or too-large size is refused
 * before the session is even looked at or a byte is read, and a signed-out request stores nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const addFileSource = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser }, rpc: async () => ({ data: true, error: null }) }),
}));
vi.mock("@/lib/sources", async () => ({
  SOURCE_MAX_BYTES: 100 * 1024 * 1024,
  SOURCE_MAX_LABEL: "100 MB",
  sourceDeps: () => ({ sql: {}, store: {} }),
  addFileSource: (...a: unknown[]) => addFileSource(...a),
}));
const { POST } = await import("./route");

const params = { params: Promise.resolve({ packageId: "pkg-x" }) };
function req(headers: Record<string, string>, body: BodyInit | null = "abc") {
  return new Request("https://alembic.example/api/sources/pkg-x/upload", { method: "POST", headers, body, duplex: "half" } as RequestInit);
}

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: "u1" } } });
  addFileSource.mockReset().mockResolvedValue({ ok: true, id: "src_aaaaaaaaaaaaaaaaaaaaaaaaaa" });
});

describe("POST /api/sources/[packageId]/upload", () => {
  it("refuses another site", async () => {
    expect((await POST(req({ "sec-fetch-site": "cross-site", "content-length": "3" }), params)).status).toBe(403);
    expect((await POST(req({ origin: "https://evil.example", "content-length": "3" }), params)).status).toBe(403);
    expect(addFileSource).not.toHaveBeenCalled();
  });

  it("refuses a missing or too-large size before looking at the session", async () => {
    expect((await POST(req({ "sec-fetch-site": "same-origin" }, null), params)).status).toBe(411);
    const big = await POST(req({ "sec-fetch-site": "same-origin", "content-length": String(100 * 1024 * 1024 + 1) }), params);
    expect(big.status).toBe(413);
    expect(((await big.json()) as { message: string }).message).toMatch(/larger than 100 MB/);
    expect(getUser).not.toHaveBeenCalled();
    expect(addFileSource).not.toHaveBeenCalled();
  });

  it("asks a signed-out person to sign in, storing nothing", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(req({ "sec-fetch-site": "same-origin", "content-length": "3" }), params)).status).toBe(401);
    expect(addFileSource).not.toHaveBeenCalled();
  });

  it("passes the declared size, decoded title and note, and the signed-in person", async () => {
    const res = await POST(req({ "sec-fetch-site": "same-origin", "content-length": "3", "content-type": "text/plain", "x-alembic-title": encodeURIComponent("Notes — week 1"), "x-alembic-rights-note": encodeURIComponent("CC BY") }), params);
    expect(res.status).toBe(200);
    expect(addFileSource.mock.calls[0]![1]).toMatchObject({ packageId: "pkg-x", actorId: "u1", title: "Notes — week 1", rightsNote: "CC BY", sizeBytes: 3, contentType: "text/plain" });
  });
});
