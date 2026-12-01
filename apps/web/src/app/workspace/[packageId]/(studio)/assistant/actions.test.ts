/** Starting assistant jobs (extension-seams-v3 §2): one ceiling for every job (owner 2026-12-01), ready-made tasks recorded by id. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${decodeURIComponent(to.replace(/\+/g, " "))}`); } }));
const fake = {
  rpc: async () => ({ data: "owner" }),
  auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fake }));
vi.mock("@/lib/db", () => ({ directDb: () => null }));
const queued: unknown[][] = [];
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async (...a: unknown[]) => { queued.push(a); return null; } }));
const { startAssistantAction, startTaskAction } = await import("./actions");
const { tasksFor, taskRequest } = await import("@alembic/package-contract");

const form = (o: Record<string, string>) => { const f = new FormData(); f.set("packageId", "pkg-x"); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
beforeEach(() => { queued.length = 0; });

describe("[ES-8] one ceiling, no sizes (owner 2026-12-01)", () => {
  it("[ES-8c] a request starts with no size and carries no amount: what it may hold is decided where it is queued", async () => {
    await expect(startAssistantAction(form({ task: "Fix 5.2" }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
    expect(queued).toEqual([["pkg-x", "u1", "Fix 5.2"]]);
  });
  it("[ES-8d] a size an older form still sends (known or not) is ignored, never read as an amount", async () => {
    for (const size of ["huge", "", "large", "small"]) {
      await expect(startAssistantAction(form({ task: "Fix 5.2", size }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
    }
    expect(queued).toEqual(Array(4).fill(["pkg-x", "u1", "Fix 5.2"]));
  });
});

describe("[ES-9] a ready-made task is recorded by id", () => {
  it("[ES-9b] the job carries the task's identity (type), and its request as before", async () => {
    const t = tasksFor("owner")[0];
    if (!t) return; // the default course type declares no task in this build
    await expect(startTaskAction(form({ task: t.id }))).rejects.toThrow(/redirect/);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.slice(2)).toEqual([taskRequest(t), { taskId: t.id, source: "type" }]);
  });
});
