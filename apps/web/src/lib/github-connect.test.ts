/**
 * G9 critic 2: a teacher who installed the Alembic App directly on GitHub (never through Alembic's install round-trip)
 * was treated as not connected and sent to GitHub's install page. Now GitHub is asked, as the App, for the
 * installation on the person's own account (by their GitHub id), and it is recorded here; a recorded installation
 * GitHub no longer has is forgotten and the person is told so in plain words.
 * The real github-bridge runs against a fake GitHub (fetch); only the database and the config are faked.
 */
import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const cfg = { appId: "1", appSlug: "alembic-testing", privateKey: pem, templateOwner: "t", publicTemplate: "p", privateTemplate: "q" };
let tokenFails = false;
let generate: (i: unknown) => Promise<unknown> = async () => ({ owner: "manyu26", repo: "r" });
vi.mock("@/lib/github", () => ({
  githubConfig: () => cfg,
  clientForInstallation: async () => { if (tokenFails) throw new Error("Could not obtain an installation token (HTTP 404)"); return { generateFromTemplate: (i: unknown) => generate(i) }; },
}));
vi.mock("@/lib/db", () => ({ directDb: () => null }));

// The profiles row, and every write to it.
let profile: Record<string, unknown> = {};
const writes: Array<{ set: Record<string, unknown>; where: Array<[string, unknown]> }> = [];
function query() {
  const where: Array<[string, unknown]> = [];
  let set: Record<string, unknown> | null = null;
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = (k: string, v: unknown) => { where.push([k, v]); return q; };
  q.update = (v: Record<string, unknown>) => { set = v; return q; };
  q.maybeSingle = async () => ({ data: profile, error: null });
  q.then = (done: (r: unknown) => void) => {
    if (set) {
      writes.push({ set, where });
      if (where.every(([k, v]) => k === "id" || profile[k] === v)) profile = { ...profile, ...set };
    }
    done({ data: null, error: null });
  };
  return q;
}
const rpcs: Array<[string, Record<string, unknown>]> = [];
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ from: () => query(), rpc: async (fn: string, args: Record<string, unknown>) => { rpcs.push([fn, args]); return { data: true, error: null }; } }) }));

// A fake GitHub: installations by login, and the App's whole list.
type Inst = { id: number; account: { login: string; type: string; id: number }; suspended_at: string | null };
let installs: Inst[] = [];
let byId404 = false;
const asked: string[] = [];
const fakeGitHub = async (url: string) => {
  asked.push(url);
  const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const m = /\/users\/([^/]+)\/installation$/.exec(url);
  if (m) { const i = installs.find((x) => x.account.login.toLowerCase() === m[1]!.toLowerCase()); return i ? json(200, i) : json(404, { message: "Not Found" }); }
  if (url.includes("/app/installations?")) return json(200, /page=1$/.test(url) ? installs : []);
  const one = /\/app\/installations\/(\d+)$/.exec(url);
  if (one) { const i = installs.find((x) => x.id === Number(one[1])); return byId404 || !i ? json(404, {}) : json(200, i); }
  return json(500, {});
};
vi.stubGlobal("fetch", fakeGitHub);

const { checkGithub, connectGithub, githubConnected, forgetConnectLookups } = await import("./github-connect");
const { GitHubError } = await import("@alembic/github-bridge");
const { courseMaker } = await import("./course-create");

/** A signed-in person whose GitHub sign-in says login `login`, GitHub id `id`. */
const person = (login: string, id: number) => ({ id: "u1", identities: [{ provider: "github", identity_data: { user_name: login, sub: String(id) } }] }) as never;
const inst = (id: number, login: string, accountId: number, suspended = false): Inst => ({ id, account: { login, type: "User", id: accountId }, suspended_at: suspended ? "2026-11-01T00:00:00Z" : null });

beforeEach(() => {
  profile = { github_username: "manyu26", github_installation_id: null, display_name: "Manyu" };
  writes.length = 0;
  asked.length = 0;
  installs = [];
  byId404 = false;
  tokenFails = false;
  generate = async () => ({ owner: "manyu26", repo: "r" });
  rpcs.length = 0;
  forgetConnectLookups();
});

describe("an App installed directly on GitHub", () => {
  it("is found as the App and recorded (the callback's record), with no trip to GitHub", async () => {
    installs = [inst(9001, "manyu26", 4242)];
    expect(await connectGithub(person("manyu26", 4242))).toEqual({ kind: "connected" });
    expect(writes).toEqual([{ set: { github_installation_id: 9001, github_username: "manyu26" }, where: [["id", "u1"]] }]);
  });

  it("the workspace page finds and records it too, so no 'connect first' is shown", async () => {
    installs = [inst(9001, "manyu26", 4242)];
    expect(await githubConnected(person("manyu26", 4242), null)).toBe(true);
    expect(profile["github_installation_id"]).toBe(9001);
    // Already recorded: GitHub isn't asked again.
    asked.length = 0;
    expect(await githubConnected(person("manyu26", 4242), 9001)).toBe(true);
    expect(asked).toEqual([]);
  });

  it("a renamed account (stale login) is found by its GitHub id", async () => {
    installs = [inst(9002, "manyu-new", 4242)];
    expect(await connectGithub(person("manyu26", 4242))).toEqual({ kind: "connected" });
    expect(profile).toMatchObject({ github_installation_id: 9002, github_username: "manyu-new" });
  });

  it("an installation under the person's login whose account id is someone else's is refused: nothing recorded", async () => {
    installs = [inst(666, "manyu26", 777)];
    expect(await connectGithub(person("manyu26", 4242))).toEqual({ kind: "install", url: "https://github.com/apps/alembic-testing/installations/new" });
    expect(writes).toEqual([]);
  });

  it("an organization's installation with the person's id is never taken as theirs", async () => {
    installs = [{ id: 5, account: { login: "manyu26", type: "Organization", id: 4242 }, suspended_at: null }];
    expect((await connectGithub(person("manyu26", 4242))).kind).toBe("install");
    expect(writes).toEqual([]);
  });

  it("no GitHub id in the sign-in identity: nothing is asked or recorded", async () => {
    installs = [inst(9001, "manyu26", 4242)];
    const noId = { id: "u1", identities: [{ provider: "github", identity_data: { user_name: "manyu26" } }] } as never;
    expect(await connectGithub(noId)).toEqual({ kind: "failed" });
    expect(asked).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("not installed: install page, and the page says 'connect first'; a page shown again uses the brief 'not installed', a press asks afresh", async () => {
    expect(await githubConnected(person("manyu26", 4242), null)).toBe(false);
    const n = asked.length;
    expect(await githubConnected(person("manyu26", 4242), null)).toBe(false);
    expect(asked.length).toBe(n);
    installs = [inst(9001, "manyu26", 4242)];
    expect(await connectGithub(person("manyu26", 4242))).toEqual({ kind: "connected" });
  });

  it("the brief 'not installed' runs out", async () => {
    await connectGithub(person("manyu26", 4242), { cached: true, now: 1_000 });
    installs = [inst(9001, "manyu26", 4242)];
    expect((await connectGithub(person("manyu26", 4242), { cached: true, now: 2_000 })).kind).toBe("install");
    expect((await connectGithub(person("manyu26", 4242), { cached: true, now: 40_000 })).kind).toBe("connected");
  });

  it("paused on GitHub: said so, nothing recorded", async () => {
    installs = [inst(9001, "manyu26", 4242, true)];
    expect(await connectGithub(person("manyu26", 4242))).toEqual({ kind: "paused" });
    expect(writes).toEqual([]);
  });

  it("GitHub failing is 'failed', never 'not installed'", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 502, json: async () => ({}), text: async () => "" }));
    try {
      expect(await connectGithub(person("manyu26", 4242))).toEqual({ kind: "failed" });
    } finally {
      vi.stubGlobal("fetch", fakeGitHub);
    }
  });
});

describe("a recorded installation GitHub no longer has", () => {
  it("uninstalled: forgotten (only that one), and the course maker says 'gone'", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    tokenFails = true;
    expect(await courseMaker("u1")).toEqual({ ok: false, reason: "gone" });
    expect(writes).toEqual([{ set: { github_installation_id: null }, where: [["id", "u1"], ["github_installation_id", 9001]] }]);
  });

  it("suspended: also 'gone' (forgotten; found again, recorded, once resumed)", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    installs = [inst(9001, "manyu26", 4242, true)];
    tokenFails = true;
    expect(await courseMaker("u1")).toEqual({ ok: false, reason: "gone" });
    expect(profile["github_installation_id"]).toBeNull();
  });

  it("a GitHub hiccup is not read as gone: nothing forgotten", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    installs = [inst(9001, "manyu26", 4242)];
    tokenFails = true;
    expect(await courseMaker("u1")).toEqual({ ok: false, reason: "failed" });
    expect(writes).toEqual([]);
  });
});

describe("the workspace's Check (G9 critic 3)", () => {
  const me = person("manyu26", 4242);
  it("a recorded installation GitHub still has: working", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    installs = [inst(9001, "manyu26", 4242)];
    expect(await checkGithub(me)).toBe("github-ok");
    expect(writes).toEqual([]);
  });
  it("paused on GitHub: said so, kept", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    installs = [inst(9001, "manyu26", 4242, true)];
    expect(await checkGithub(me)).toBe("paused");
    expect(writes).toEqual([]);
  });
  it("gone, none installed since: forgotten and said so", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    expect(await checkGithub(me)).toBe("gone");
    expect(profile["github_installation_id"]).toBeNull();
  });
  it("gone, but installed again since: the new one is recorded", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    installs = [inst(9002, "manyu26", 4242)];
    byId404 = true;
    expect(await checkGithub(me)).toBe("github-ok");
    expect(profile["github_installation_id"]).toBe(9002);
  });
  it("GitHub failing: couldn't check, nothing forgotten", async () => {
    profile = { ...profile, github_installation_id: 9001 };
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 502, json: async () => ({}), text: async () => "" }));
    try {
      expect(await checkGithub(me)).toBe("check-failed");
    } finally {
      vi.stubGlobal("fetch", fakeGitHub);
    }
    expect(writes).toEqual([]);
  });
});

describe("a template the person's installation can't use (G9 critic 3)", () => {
  const made = async () => {
    profile = { ...profile, github_installation_id: 9001 };
    const m = await courseMaker("u1");
    if (!m.ok) throw new Error(m.reason);
    return m.deps.generateFromTemplate({ templateOwner: "t", templateRepo: "q", owner: "manyu26", name: "c", private: true, description: "" });
  };
  it("404 on the template: the operator's setup problem is recorded, and the error goes on to the teacher's words", async () => {
    generate = async () => { throw new GitHubError("GitHub POST /repos/t/q/generate failed", 404, "Not Found"); };
    await expect(made()).rejects.toThrow(/HTTP 404/);
    expect(rpcs).toEqual([["setup_problem_record", { p_kind: "course_template", p_detail: expect.stringContaining("t/q can't be used to make a course in manyu26's account") }]]);
  });
  it("any other failure is not a setup problem", async () => {
    generate = async () => { throw new GitHubError("GitHub POST /repos/t/q/generate failed", 422, "name already exists on this account"); };
    await expect(made()).rejects.toThrow(/HTTP 422/);
    expect(rpcs).toEqual([]);
  });
  it("a course made shows the template fixed", async () => {
    expect(await made()).toEqual({ owner: "manyu26", repo: "r" });
    await new Promise((r) => setTimeout(r, 0));
    expect(rpcs).toEqual([["setup_problem_resolve", { p_kind: "course_template" }]]);
  });
});
