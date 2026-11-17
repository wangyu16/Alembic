import { describe, expect, it } from "vitest";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  getInstallationAccount,
  lookupGithubUser,
  getInstallationToken,
  mintAppJwt,
} from "./app-auth";
import type { FetchLike } from "./http";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

function b64urlToBuf(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

describe("mintAppJwt", () => {
  it("produces a verifiable RS256 JWT with the right claims", () => {
    const jwt = mintAppJwt("12345", pem, 1_000_000_000_000);
    const [h, p, sig] = jwt.split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${h}.${p}`)
      .verify(publicKey, b64urlToBuf(sig!));
    expect(verified).toBe(true);

    const payload = JSON.parse(b64urlToBuf(p!).toString()) as {
      iss: string;
      iat: number;
      exp: number;
    };
    expect(payload.iss).toBe("12345");
    expect(payload.exp - payload.iat).toBe(600);
  });
});

describe("getInstallationToken", () => {
  it("posts to the installation endpoint with the JWT and returns the token", async () => {
    const calls: Array<{ url: string; init?: { headers?: Record<string, string> } }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 201,
        json: async () => ({ token: "ghs_abc", expires_at: "2026-06-11T13:00:00Z" }),
        text: async () => "",
      };
    };
    const res = await getInstallationToken({
      appId: "12345",
      privateKey: pem,
      installationId: 42,
      fetchImpl,
    });
    expect(res.token).toBe("ghs_abc");
    expect(calls[0]?.url).toContain("/app/installations/42/access_tokens");
    expect(calls[0]?.init?.headers?.["Authorization"]).toMatch(/^Bearer /);
  });

  it("throws GitHubError on a non-ok response", async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
      text: async () => "bad credentials",
    });
    await expect(
      getInstallationToken({ appId: "1", privateKey: pem, installationId: 1, fetchImpl }),
    ).rejects.toThrow(/HTTP 401/);
  });
});

describe("getInstallationAccount", () => {
  it("returns the account login the App was installed on", async () => {
    const calls: Array<{ url: string; init?: { method?: string } }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ account: { login: "prof-ada", type: "User", id: 777 } }),
        text: async () => "",
      };
    };
    const res = await getInstallationAccount({
      appId: "12345",
      privateKey: pem,
      installationId: 42,
      fetchImpl,
    });
    expect(res).toEqual({ login: "prof-ada", type: "User", id: 777 });
    expect(calls[0]?.url).toContain("/app/installations/42");
    expect(calls[0]?.init?.method).toBe("GET");
  });

  it("throws when the installation has no account", async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ account: null }),
      text: async () => "",
    });
    await expect(
      getInstallationAccount({ appId: "1", privateKey: pem, installationId: 1, fetchImpl }),
    ).rejects.toThrow();
  });

  it("throws GitHubError on a non-ok response", async () => {
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
      text: async () => "not found",
    });
    await expect(
      getInstallationAccount({ appId: "1", privateKey: pem, installationId: 9, fetchImpl }),
    ).rejects.toThrow(/HTTP 404/);
  });
});

describe("lookupGithubUser", () => {
  const reply = (status: number, body: unknown): FetchLike => async () => ({
    ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body),
  });
  it("returns the numeric id of a user; null for nobody, an organization, or a bad name", async () => {
    expect(await lookupGithubUser("Octo-cat", reply(200, { id: 583231, login: "octocat", type: "User" }))).toEqual({ id: "583231", login: "octocat" });
    expect(await lookupGithubUser("nobody", reply(404, {}))).toBeNull();
    expect(await lookupGithubUser("github", reply(200, { id: 9919, login: "github", type: "Organization" }))).toBeNull();
    expect(await lookupGithubUser("../etc", reply(200, { id: 1, login: "x", type: "User" }))).toBeNull();
    await expect(lookupGithubUser("rate", reply(403, {}))).rejects.toThrow();
  });
});

describe("findUserInstallation", () => {
  const reply = (status: number, body: unknown): FetchLike => async () => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  it("returns the installation with its account, or null when not installed", async () => {
    const { findUserInstallation } = await import("./app-auth");
    expect(await findUserInstallation({ appId: "1", privateKey: pem, login: "fishdream25", fetchImpl: reply(200, { id: 176234555, account: { login: "fishdream25", type: "User", id: 218741430 } }) }))
      .toEqual({ id: 176234555, account: { login: "fishdream25", type: "User", id: 218741430 } });
    expect(await findUserInstallation({ appId: "1", privateKey: pem, login: "nobody", fetchImpl: reply(404, {}) })).toBeNull();
    expect(await findUserInstallation({ appId: "1", privateKey: pem, login: "../x", fetchImpl: reply(200, {}) })).toBeNull();
  });
});

describe("findInstallationForAccount (installed directly on GitHub)", () => {
  type Route = (url: string) => { status: number; body: unknown } | undefined;
  const fake = (route: Route) => {
    const calls: string[] = [];
    const f: FetchLike = async (url) => {
      calls.push(url);
      const r = route(url) ?? { status: 404, body: { message: "Not Found" } };
      return { ok: r.status < 300, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body) };
    };
    return { f, calls };
  };
  const inst = (id: number, login: string, accountId: number, extra: Record<string, unknown> = {}) => ({ id, account: { login, type: "User", id: accountId }, suspended_at: null, ...extra });

  it("finds the person's installation by their login when its account id is theirs", async () => {
    const { findInstallationForAccount } = await import("./app-auth");
    const { f, calls } = fake((u) => (u.endsWith("/users/manyu26/installation") ? { status: 200, body: inst(9001, "manyu26", 4242) } : undefined));
    const r = await findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 4242, logins: ["manyu26"], fetchImpl: f });
    expect(r).toEqual({ installation: { id: 9001, account: { login: "manyu26", type: "User", id: 4242 }, suspended: false }, refused: 0 });
    expect(calls).toHaveLength(1);
  });

  it("refuses an installation found under the login when its account id is someone else's, and finds the own one by id", async () => {
    const { findInstallationForAccount } = await import("./app-auth");
    const { f } = fake((u) =>
      u.endsWith("/users/oldname/installation") ? { status: 200, body: inst(1, "oldname", 777) }
        : u.includes("/app/installations?") && u.endsWith("page=1") ? { status: 200, body: [inst(1, "oldname", 777), inst(2, "newname", 4242)] }
          : undefined);
    const r = await findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 4242, logins: ["oldname"], fetchImpl: f });
    expect(r.installation?.id).toBe(2);
    expect(r.refused).toBe(1);
  });

  it("never returns another account's or an organization's installation", async () => {
    const { findInstallationForAccount } = await import("./app-auth");
    const { f } = fake((u) =>
      u.endsWith("/users/manyu26/installation") ? { status: 200, body: inst(1, "manyu26", 777) }
        : u.includes("/app/installations?") ? { status: 200, body: [inst(1, "manyu26", 777), { id: 3, account: { login: "dept", type: "Organization", id: 4242 }, suspended_at: null }] }
          : undefined);
    const r = await findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 4242, logins: ["manyu26"], fetchImpl: f });
    expect(r).toEqual({ installation: null, refused: 1 });
  });

  it("not installed: null after the listing; pages stop at a short page; bad logins and ids are never sent", async () => {
    const { findInstallationForAccount } = await import("./app-auth");
    const full = Array.from({ length: 100 }, (_, k) => inst(100 + k, `u${k}`, 10 + k));
    const { f, calls } = fake((u) => (u.endsWith("page=1") ? { status: 200, body: full } : u.endsWith("page=2") ? { status: 200, body: [inst(5, "x", 5)] } : undefined));
    expect(await findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 4242, logins: ["../x", "manyu26", "MANYU26"], fetchImpl: f })).toEqual({ installation: null, refused: 0 });
    expect(calls.filter((c) => c.includes("/users/"))).toEqual(["https://api.github.com/users/manyu26/installation"]);
    expect(calls.filter((c) => c.includes("/app/installations?"))).toHaveLength(2);
    expect(await findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 0, logins: ["manyu26"], fetchImpl: f })).toEqual({ installation: null, refused: 0 });
  });

  it("marks a suspended installation; a GitHub failure throws rather than reading as not installed", async () => {
    const { findInstallationForAccount } = await import("./app-auth");
    const { f } = fake((u) => (u.endsWith("/users/manyu26/installation") ? { status: 200, body: inst(9, "manyu26", 4242, { suspended_at: "2026-11-01T00:00:00Z" }) } : undefined));
    expect((await findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 4242, logins: ["manyu26"], fetchImpl: f })).installation?.suspended).toBe(true);
    const { f: down } = fake(() => ({ status: 502, body: {} }));
    await expect(findInstallationForAccount({ appId: "1", privateKey: pem, accountId: 4242, logins: ["manyu26"], fetchImpl: down })).rejects.toThrow(/HTTP 502/);
  });
});

describe("installationState", () => {
  const reply = (status: number, body: unknown): FetchLike => async () => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  it("active, suspended, gone (404); other failures throw", async () => {
    const { installationState } = await import("./app-auth");
    const acct = { login: "manyu26", type: "User", id: 4242 };
    expect(await installationState({ appId: "1", privateKey: pem, installationId: 9, fetchImpl: reply(200, { id: 9, account: acct, suspended_at: null }) })).toBe("active");
    expect(await installationState({ appId: "1", privateKey: pem, installationId: 9, fetchImpl: reply(200, { id: 9, account: acct, suspended_at: "2026-11-01T00:00:00Z" }) })).toBe("suspended");
    expect(await installationState({ appId: "1", privateKey: pem, installationId: 9, fetchImpl: reply(404, {}) })).toBe("gone");
    await expect(installationState({ appId: "1", privateKey: pem, installationId: 9, fetchImpl: reply(500, {}) })).rejects.toThrow(/HTTP 500/);
  });
});
