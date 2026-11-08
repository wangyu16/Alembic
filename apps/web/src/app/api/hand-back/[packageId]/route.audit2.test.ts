/**
 * Closed-loop round 2 audit probe (ca8539b). Mocks as route.test.ts. The hand-back route's gates (hand-out-v3 §6, claim H.1): another site, a missing or too-large size, a signed-out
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
  handBack.mockReset().mockResolvedValue({ ok: true, handbackId: "hb1", repeat: false, status: "landing", late: false, result: {} });
  previewBack.mockReset().mockResolvedValue({ ok: true, late: false, repeat: false, summary: { changed: 2 } });
  stash.clear();
  handBackStatus.mockReset().mockResolvedValue({ status: "done", message: null, done: 1, total: 1, result: {}, handoutId: "h1", late: false });
});

describe("audit2: the confirming click brings back the zip that was summarised", () => {
  it("[LOW] step=go with a zip whose sha-256 isn't the confirmed one (x-alembic-bundle) is refused, nothing brought back", async () => {
    const other = zipSync({ "chem/study-guide/gases.md": new TextEncoder().encode("# Something else\n") });
    const res = await POST(req({ "sec-fetch-site": "same-origin", "content-length": String(other.length), "x-alembic-bundle": "a".repeat(64) }, other as Uint8Array<ArrayBuffer>, "?step=go"), params);
    await res.text();
    expect(handBack).not.toHaveBeenCalled();
  });
});
