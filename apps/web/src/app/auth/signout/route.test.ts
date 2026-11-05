import { afterEach, describe, expect, it, vi } from "vitest";
const deleted: string[] = [];
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({
  auth: { signOut: async () => ({}) },
  from: () => ({ delete: () => ({ eq: async (_c: string, v: string) => { deleted.push(v); return {}; } }) }),
}) }));
const { POST } = await import("./route");

afterEach(() => { delete process.env["NEXT_PUBLIC_APP_URL"]; });

describe("sign out", () => {
  it("lands on the public home page, also behind a self-hosted server", async () => {
    process.env["NEXT_PUBLIC_APP_URL"] = "https://alembic-test.orz.how";
    const r = await POST(new Request("http://0.0.0.0:3000/auth/signout", { method: "POST", headers: { host: "0.0.0.0:3000" } }));
    expect(r.headers.get("location")).toBe("https://alembic-test.orz.how/");
  });
  it("keeps the real host on a normal deployment", async () => {
    const r = await POST(new Request("https://alembic.orz.how/auth/signout", { method: "POST", headers: { host: "alembic.orz.how", "x-forwarded-proto": "https" } }));
    expect(r.headers.get("location")).toBe("https://alembic.orz.how/");
  });
  it("turns this device's notifications off", async () => {
    const ep = "https://fcm.googleapis.com/fcm/send/abc:def";
    const r = await POST(new Request("https://alembic.orz.how/auth/signout", { method: "POST", headers: { host: "alembic.orz.how", cookie: `x=1; alembic_push_device=${encodeURIComponent(ep)}` } }));
    expect(deleted).toEqual([ep]);
    expect(r.headers.get("set-cookie")).toMatch(/alembic_push_device=;/);
    deleted.length = 0;
    await POST(new Request("https://alembic.orz.how/auth/signout", { method: "POST", headers: { host: "alembic.orz.how", cookie: "alembic_push_device=javascript%3Aalert(1)" } }));
    expect(deleted).toEqual([]);
  });
});
