/**
 * The bring-in route's gates (design §7.5a): another site is refused, a missing or too-large size is refused before
 * the session is looked at or a byte is read, a signed-out request makes nothing; a good one answers in stages.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const bringInCourse = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser }, rpc: async () => ({ data: true, error: null }) }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => null }));
vi.mock("@/lib/db", () => ({ v3Enabled: () => true }));
vi.mock("@/lib/course-create", () => ({ courseMaker: vi.fn(), recordNewCourse: vi.fn() }));
vi.mock("@/lib/bring-in", () => ({ bringInCourse: (...a: unknown[]) => bringInCourse(...a) }));
const runChainCheck = vi.fn();
vi.mock("@/lib/handout", () => ({ coursewerkDir: async () => "/release" }));
vi.mock("@alembic/package-ops/coursewerk-release", () => ({ runChainCheck: (...a: unknown[]) => runChainCheck(...a) }));
const { POST } = await import("./route");

function req(headers: Record<string, string>, body: BodyInit | null = "abc") {
  return new Request("https://alembic.example/api/bring-in", { method: "POST", headers, body, duplex: "half" } as RequestInit);
}

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: { id: "u1" } } });
  bringInCourse.mockReset().mockImplementation(async (_i: unknown, _d: unknown, stage: (s: string) => void) => {
    stage("checking"); stage("creating");
    return { ok: true, packageId: "pkg-x-abc", title: "X", chapters: 1, files: 3, leftOut: [], suggested: 0 };
  });
});

describe("POST /api/bring-in", () => {
  it("refuses another site", async () => {
    expect((await POST(req({ "sec-fetch-site": "cross-site", "content-length": "3" }))).status).toBe(403);
    expect((await POST(req({ origin: "https://evil.example", "content-length": "3" }))).status).toBe(403);
    expect(bringInCourse).not.toHaveBeenCalled();
  });

  it("refuses a missing or too-large size before looking at the session, saying the limit plainly", async () => {
    expect((await POST(req({ "sec-fetch-site": "same-origin" }, null))).status).toBe(411);
    const big = await POST(req({ "sec-fetch-site": "same-origin", "content-length": String(100 * 1024 * 1024 + 1) }));
    expect(big.status).toBe(413);
    expect(((await big.json()) as { message: string }).message).toBe("That zip is larger than 100 MB, the most that can be brought in at once.");
    expect(getUser).not.toHaveBeenCalled();
  });

  it("asks a signed-out person to sign in, making nothing", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(req({ "sec-fetch-site": "same-origin", "content-length": "3" }))).status).toBe(401);
    expect(bringInCourse).not.toHaveBeenCalled();
  });

  it("refuses a body longer than it said", async () => {
    const res = await POST(req({ "sec-fetch-site": "same-origin", "content-length": "2" }, "abcdef"));
    expect(res.status).toBe(400);
    expect(bringInCourse).not.toHaveBeenCalled();
  });

  it("answers with each stage and then the result, as lines", async () => {
    const res = await POST(req({ "sec-fetch-site": "same-origin", "content-length": "3", "x-alembic-title": encodeURIComponent("Bring-in test"), "x-alembic-tz": "America%2FChicago" }));
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines).toEqual([{ stage: "checking" }, { stage: "creating" }, expect.objectContaining({ done: true, ok: true, packageId: "pkg-x-abc" })]);
    expect(bringInCourse.mock.calls[0]![0]).toMatchObject({ title: "Bring-in test", timeZone: "America/Chicago" });
    expect(new TextDecoder().decode((bringInCourse.mock.calls[0]![0] as { zip: Uint8Array }).zip)).toBe("abc");
  });

  it("checks a brought-in review history with Coursewerk's check from the pinned release, on its own (no earlier log; FC-16 O6)", async () => {
    await (await POST(req({ "sec-fetch-site": "same-origin", "content-length": "3" }))).text();
    const deps = bringInCourse.mock.calls[0]![1] as { chainCheck(r: ReadonlyMap<string, string>): Promise<unknown> };
    runChainCheck.mockResolvedValue({ ok: true, problems: [], records: 1, head: "h" });
    const records = new Map([["private/coursewerk/LOG.jsonl", "{}\n"]]);
    await deps.chainCheck(records);
    expect(runChainCheck).toHaveBeenCalledWith("/release", records, null);
  });
});
