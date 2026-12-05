/**
 * G9 critic 2: Create course's connect step. Found on GitHub → the course is made with no trip to GitHub; not
 * installed → GitHub's install page (the page said so before the press); a recorded installation GitHub no longer has
 * → a plain message with Connect GitHub, never a silent trip.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("@/lib/db", () => ({ v3Enabled: () => true, directDb: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } }) }));
const noRecent: Record<string, unknown> = {};
for (const m of ["select", "eq", "gte", "order"]) noRecent[m] = () => noRecent;
noRecent.limit = async () => ({ data: [] });
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: () => noRecent }) }));
vi.mock("@/lib/github", () => ({ githubConfig: () => null, clientForInstallation: async () => ({}) }));
vi.mock("@/lib/course-v3", () => ({ recordDocVersion: async () => {} }));
let makers: Array<{ ok: false; reason: string } | { ok: true }> = [];
vi.mock("@/lib/course-create", () => ({ courseMaker: async () => makers.shift(), recordNewCourse: async () => true }));
let connect: { kind: string; url?: string } = { kind: "connected" };
let check = "github-ok";
vi.mock("@/lib/github-connect", () => ({ connectGithub: async () => connect, checkGithub: async () => check }));
let makeError: unknown = new Error("made");
vi.mock("@alembic/package-ops", () => ({ createCourseRepoV3: async () => { throw makeError; } }));
const { GitHubError } = await import("@alembic/github-bridge");

const { checkGithubAction, createCourseV3Action } = await import("./v3-actions");
const form = () => { const f = new FormData(); f.set("title", "Intro to Heat"); f.set("license", "CC-BY-4.0"); return f; };
const press = () => createCourseV3Action(form()).then(() => "no redirect", (e: Error) => e.message);

beforeEach(() => { makers = []; connect = { kind: "connected" }; makeError = new Error("made"); check = "github-ok"; });

describe("Create course, GitHub not yet recorded", () => {
  it("installed directly on GitHub: connected in the same press, then the course is made", async () => {
    makers = [{ ok: false, reason: "connect" }, { ok: true, place: {}, deps: {}, installationId: 1 } as never];
    // createCourseRepoV3 is reached (it throws "made" here, which the action reports as failed).
    expect(await press()).toBe("redirect /workspace?notice=failed");
    expect(makers).toEqual([]);
  });
  it("not installed: GitHub's install page", async () => {
    makers = [{ ok: false, reason: "connect" }];
    connect = { kind: "install", url: "https://github.com/apps/alembic-testing/installations/new" };
    expect(await press()).toBe("redirect https://github.com/apps/alembic-testing/installations/new");
  });
  it("the recorded installation is gone and none is found: a plain message, no trip to GitHub", async () => {
    makers = [{ ok: false, reason: "gone" }];
    connect = { kind: "install", url: "https://github.com/apps/alembic-testing/installations/new" };
    expect(await press()).toBe("redirect /workspace?notice=gone");
  });
  it("gone, but installed again since: connected and made", async () => {
    makers = [{ ok: false, reason: "gone" }, { ok: true, place: {}, deps: {}, installationId: 2 } as never];
    expect(await press()).toBe("redirect /workspace?notice=failed");
    expect(makers).toEqual([]);
  });
  it("paused on GitHub: said so", async () => {
    makers = [{ ok: false, reason: "connect" }];
    connect = { kind: "paused" };
    expect(await press()).toBe("redirect /workspace?notice=paused");
  });
});

describe("Create course failing (G9 critic 3)", () => {
  const ready = () => { makers = [{ ok: true, place: {}, deps: {}, installationId: 1 } as never]; };
  it("the template can't be reached (the testing log's 404): our setup problem, in plain words", async () => {
    ready();
    makeError = new GitHubError("GitHub POST /repos/fishdream25/alembic-private-template/generate failed", 404, "Not Found");
    expect(await press()).toBe("redirect /workspace?notice=setup");
  });
  it("other failures keep their own reason", async () => {
    ready();
    makeError = new TypeError("fetch failed");
    expect(await press()).toBe("redirect /workspace?notice=unreachable");
    ready();
    makeError = new GitHubError("GitHub POST /repos/t/q/generate failed", 401);
    expect(await press()).toBe("redirect /workspace?notice=access");
    makers = [{ ok: false, reason: "failed" }];
    expect(await press()).toBe("redirect /workspace?notice=unreachable");
  });
  it("Check says what it found", async () => {
    check = "paused";
    expect(await checkGithubAction().then(() => "no redirect", (e: Error) => e.message)).toBe("redirect /workspace?notice=paused");
  });
});
