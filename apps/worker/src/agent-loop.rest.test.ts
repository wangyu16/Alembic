/**
 * instabox's "cooling down" answer (found live 2026-11-08): read as a resting sandbox with its wake time, and nothing
 * more is sent once /wake says so.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxResting } from "@alembic/package-ops";
import { instaboxSandbox } from "./agent-loop";

afterEach(() => vi.unstubAllGlobals());

describe("instabox while it cools down", () => {
  it("a 409 machine_cooldown is a SandboxResting with its wake time; /exec isn't tried after /wake says so", async () => {
    const paths: string[] = [];
    const wake = new Date(Math.floor(Date.now() / 1000) * 1000 + 74 * 60_000);
    vi.stubGlobal("fetch", async (url: string) => {
      paths.push(new URL(url).pathname.split("/").pop()!);
      return new Response(JSON.stringify({ error: "machine_cooldown", message: `the free plan is cooling it down; it can wake again at ${wake.toISOString().replace(/\.\d+Z$/, "Z")}` }), { status: 409 });
    });
    const e = await instaboxSandbox("k", "m_1").exec({ cmd: "true" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SandboxResting);
    expect((e as SandboxResting).until?.toISOString()).toBe(wake.toISOString());
    expect(paths).toEqual(["wake"]);
  });

  it("an ordinary failure stays an ordinary error", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/wake") ? new Response("{}", { status: 200 }) : new Response("boom", { status: 500 })));
    const e = await instaboxSandbox("k", "m_1").exec({ cmd: "true" }).catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(SandboxResting);
    expect(String((e as Error).message)).toMatch(/instabox \/exec: 500/);
  });

  it("a bare 429 from /wake (no cooldown word) pauses nothing: the command is still tried", async () => {
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const p = new URL(url).pathname.split("/").pop()!;
      paths.push(p);
      return p === "wake" ? new Response("slow down", { status: 429, headers: { "retry-after": "60" } }) : new Response(JSON.stringify({ exitCode: 0, stdout: "ok", stderr: "" }), { status: 200 });
    });
    expect(await instaboxSandbox("k", "m_1").exec({ cmd: "true" })).toMatchObject({ exitCode: 0 });
    expect(paths).toEqual(["wake", "exec"]);
  });
});

describe("the quick pass lets in what waited for a typist (save speed, 2026-12-08)", () => {
  it("[AS.54] promotes waiting hand-ins and Keeps every 2 s, even when no conversation waits for the box", async () => {
    const { agentQuickPass } = await import("./agent-loop");
    const asked: string[] = [];
    const sql = { async query(text: string) { asked.push(text.replace(/\s+/g, " ").trim()); return { rows: text.includes("as go") ? [{ go: false }] : [] }; } };
    await agentQuickPass({ sql: sql as never, sandbox: { ref: "instabox:m_1", exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }, keys: [], host: "h", holder: "w", log: () => {} });
    expect(asked[0]).toMatch(/from public\.agent_changesets c left join public\.agent_changesets d .* where c\.status = 'pending'/);
    expect(asked.some((q) => q.includes("as go"))).toBe(true);
  });
});
