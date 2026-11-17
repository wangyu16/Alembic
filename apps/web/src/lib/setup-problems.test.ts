/** G9 critic 3: the template repositories are checked, and a setup problem raised or resolved for the health page. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/github", () => ({ githubConfig: () => ({ appId: "1", appSlug: "a", privateKey: "k", templateOwner: "fishdream25", publicTemplate: "alembic-public-template", privateTemplate: "alembic-private-template" }) }));
const rpcs: Array<[string, Record<string, unknown>]> = [];
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ rpc: async (fn: string, a: Record<string, unknown>) => { rpcs.push([fn, a]); return { data: false, error: null }; } }) }));
let states: Record<string, string | Error> = {};
vi.mock("@alembic/github-bridge", () => ({
  publicTemplateState: async (c: { repo: string }) => { const s = states[c.repo]; if (s instanceof Error) throw s; return s; },
}));
const { checkTemplates, forgetTemplateCheck, TEMPLATE_CHECK_EVERY_MS } = await import("./setup-problems");

beforeEach(() => { rpcs.length = 0; forgetTemplateCheck(); vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); });

describe("checkTemplates", () => {
  it("a private course template (the testing case) raises the setup problem; a good one resolves its own", async () => {
    states = { "alembic-private-template": "not-public", "alembic-public-template": "ok" };
    expect(await checkTemplates()).toEqual([{ kind: "course_template", state: "not-public" }, { kind: "publish_template", state: "ok" }]);
    expect(rpcs).toEqual([
      ["setup_problem_record", { p_kind: "course_template", p_detail: "fishdream25/alembic-private-template isn't public (or doesn't exist): make it public" }],
      ["setup_problem_resolve", { p_kind: "publish_template" }],
    ]);
  });
  it("public but not a template: said so", async () => {
    states = { "alembic-private-template": "ok", "alembic-public-template": "not-template" };
    await checkTemplates();
    expect(rpcs[1]).toEqual(["setup_problem_record", { p_kind: "publish_template", p_detail: expect.stringContaining("not marked as a template") }]);
  });
  it("GitHub not answering changes nothing", async () => {
    states = { "alembic-private-template": new Error("HTTP 503"), "alembic-public-template": new Error("HTTP 503") };
    expect(await checkTemplates()).toEqual([{ kind: "course_template", state: "unknown" }, { kind: "publish_template", state: "unknown" }]);
    expect(rpcs).toEqual([]);
  });
  it("runs at the first call after start, then not again within the gap", async () => {
    states = { "alembic-private-template": "ok", "alembic-public-template": "ok" };
    expect(await checkTemplates({ now: 1_000_000, minGapMs: TEMPLATE_CHECK_EVERY_MS })).not.toBeNull();
    expect(await checkTemplates({ now: 1_000_000 + TEMPLATE_CHECK_EVERY_MS - 1, minGapMs: TEMPLATE_CHECK_EVERY_MS })).toBeNull();
    expect(await checkTemplates({ now: 1_000_000 + 60_000 })).not.toBeNull(); // the operator's page: once a minute
  });
});
