/** An open editor never takes in a version of an older commit than the one it shows (Door F stage 2 audit round 1 L1). */
import { describe, expect, it, vi } from "vitest";

const OLD = "a".repeat(40), NEW = "b".repeat(40);
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) }, rpc: async () => ({ data: "owner" }),
}) }));
vi.mock("@/lib/db", () => ({ directDb: () => null }));
vi.mock("@/lib/own-landed", () => ({ ownLandedOf: async () => null, ownSyncRow: async () => null })); // server-only, not used here
vi.mock("@/lib/course-v3", () => ({
  courseRepo: async () => ({ owner: "o", name: "r", repo: { readFile: async (sha: string) => `text at ${sha}` }, client: { isAncestor: async (_c: unknown, commit: string, head: string) => commit === OLD && head === NEW } }),
  textVersion: (t: string) => `v:${t}`,
}));
const { readLiveVersionAction, readVersionAction } = await import("./actions");

describe("readVersionAction", () => {
  it("returns a newer version, never one of an older commit than the editor has", async () => {
    expect(await readVersionAction("gc", "a.md", NEW, `v:text at ${NEW}`, OLD)).toBe(`text at ${NEW}`);
    expect(await readVersionAction("gc", "a.md", OLD, `v:text at ${OLD}`, NEW)).toBeNull();
    expect(await readVersionAction("gc", "a.md", OLD, `v:text at ${OLD}`)).toBe(`text at ${OLD}`);
  });
  it("for the live reader: an older commit or another text is never taken (skip); a read that fails now is tried again (null)", async () => {
    expect(await readLiveVersionAction("gc", "a.md", OLD, `v:text at ${OLD}`, NEW)).toBe("skip");
    expect(await readLiveVersionAction("gc", "a.md", NEW, "v:something else", OLD)).toBe("skip");
    expect(await readLiveVersionAction("gc", "a.md", NEW, `v:text at ${NEW}`, OLD)).toEqual({ text: `text at ${NEW}` });
  });
});
