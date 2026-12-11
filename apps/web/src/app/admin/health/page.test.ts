/** /admin/health passes the admin gate before reading anything (C9.8). */
import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const from = vi.fn();
const requireAdmin = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/admin", () => ({ requireAdmin: () => requireAdmin() }));
const checkTemplates = vi.fn(async () => null);
vi.mock("@/lib/setup-problems", () => ({ checkTemplates: () => checkTemplates() }));
const { default: AdminHealthPage } = await import("./page");

describe("[C9.8] /admin/health", () => {
  it("a non-admin is sent away before any read", async () => {
    requireAdmin.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
    await expect(AdminHealthPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(checkTemplates).not.toHaveBeenCalled();
  });

  it("an admin's page reads the signals and the open episodes", async () => {
    const chain: Record<string, unknown> = {};
    for (const k of ["select", "is", "not", "gt", "order"]) chain[k] = () => chain;
    chain["limit"] = async () => ({ data: [] });
    chain["then"] = (res: (v: unknown) => unknown) => res({ data: [] });
    from.mockReturnValue(chain);
    rpc.mockResolvedValue({ data: { worker_age_s: 5 }, error: null });
    requireAdmin.mockResolvedValueOnce({ userId: "u", service: { rpc, from } });
    expect(await AdminHealthPage()).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("monitor_signals");
    expect(from).toHaveBeenCalledWith("monitor_alerts");
    // The template repositories are checked afresh on the operator's page (G9 critic 3).
    expect(checkTemplates).toHaveBeenCalled();
  });

  it("the uptime-checker note keeps its words apart from the address", async () => {
    const chain: Record<string, unknown> = {};
    for (const k of ["select", "is", "not", "gt", "order"]) chain[k] = () => chain;
    chain["limit"] = async () => ({ data: [] });
    chain["then"] = (res: (v: unknown) => unknown) => res({ data: [] });
    from.mockReturnValue(chain);
    rpc.mockResolvedValue({ data: { worker_age_s: 5 }, error: null });
    requireAdmin.mockResolvedValueOnce({ userId: "u", service: { rpc, from } });
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup((await AdminHealthPage()) as never);
    expect(html).toContain("answer 200: <code>/api/health</code>");
    expect(html).not.toMatch(/health<\/code>\w/);
  });
});
