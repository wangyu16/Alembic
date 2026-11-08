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
    vi.stubGlobal("fetch", async (url: string) => {
      paths.push(new URL(url).pathname.split("/").pop()!);
      return new Response(JSON.stringify({ error: "machine_cooldown", message: "the free plan is cooling it down; it can wake again at 2026-11-08T07:58:16Z" }), { status: 409 });
    });
    const e = await instaboxSandbox("k", "m_1").exec({ cmd: "true" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SandboxResting);
    expect((e as SandboxResting).until?.toISOString()).toBe("2026-11-08T07:58:16.000Z");
    expect(paths).toEqual(["wake"]);
  });

  it("an ordinary failure stays an ordinary error", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.endsWith("/wake") ? new Response("{}", { status: 200 }) : new Response("boom", { status: 500 })));
    const e = await instaboxSandbox("k", "m_1").exec({ cmd: "true" }).catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(SandboxResting);
    expect(String((e as Error).message)).toMatch(/instabox \/exec: 500/);
  });
});
