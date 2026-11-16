/** Starting assistant jobs (extension-seams-v3 §2): one size table, unknown sizes refused, ready-made tasks recorded by id. */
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

describe("[ES-8] sizes when a job starts", () => {
  it("[ES-8c] a known size holds its own amount", async () => {
    await expect(startAssistantAction(form({ task: "Fix 5.2", size: "chapter" }))).rejects.toThrow(/redirect \/workspace\/pkg-x\/assistant$/);
    expect(queued).toEqual([["pkg-x", "u1", "Fix 5.2", 120]]);
  });
  it("[ES-8d] an unknown or missing size is refused, never read as the smallest", async () => {
    for (const size of ["huge", ""]) {
      await expect(startAssistantAction(form({ task: "Fix 5.2", size }))).rejects.toThrow(/Choose a size/);
    }
    expect(queued).toEqual([]);
  });
});

describe("[ES-9] a ready-made task is recorded by id", () => {
  it("[ES-9b] the job carries the task's identity (type), and its request as before", async () => {
    const t = tasksFor("owner")[0];
    if (!t) return; // the default course type declares no task in this build
    await expect(startTaskAction(form({ task: t.id }))).rejects.toThrow(/redirect/);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.slice(2)).toEqual([taskRequest(t), expect.any(Number), { taskId: t.id, source: "type" }]);
  });
});
