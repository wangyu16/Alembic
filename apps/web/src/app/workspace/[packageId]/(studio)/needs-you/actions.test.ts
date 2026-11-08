/**
 * Cleanup K2, K3: "I checked it" on a late-return review item and "Keep it as it is" on a change made outside Alembic
 * answer the item (before, both kinds fell through and nothing was recorded, so the item came back on reload).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
let kind = "review";
const answered: Array<{ p_id: string; p_answer: unknown }> = [];
const fake = {
  from: () => { const q: Record<string, unknown> = {}; for (const m of ["select", "eq", "in"]) q[m] = () => q; q.maybeSingle = async () => ({ data: { kind } }); return q; },
  rpc: async (name: string, args: { p_id: string; p_answer: unknown }) => { if (name === "needs_you_answer") answered.push(args); return { error: null }; },
  auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fake }));
vi.mock("@/lib/course-op", () => ({ queueCourseOp: async () => true }));
vi.mock("@/lib/db", () => ({ directDb: () => null }));
vi.mock("@/lib/digest-answers", () => ({ recordDigestAnswers: async () => {} }));
const { answerItemAction } = await import("./actions");

const form = () => { const f = new FormData(); f.set("packageId", "pkg-test-course-1-647oivss"); f.set("id", "11111111-1111-4111-8111-111111111111"); return f; };
beforeEach(() => { answered.length = 0; });

describe("answering items where they sit", () => {
  it("[K2] 'I checked it' answers a late-return review item, so it doesn't come back", async () => {
    kind = "review";
    await answerItemAction(form());
    expect(answered).toEqual([{ p_id: "11111111-1111-4111-8111-111111111111", p_answer: { decision: "checked" } }]);
  });
  it("[K3] 'Keep it as it is' answers a change made outside Alembic", async () => {
    kind = "edited-elsewhere";
    await answerItemAction(form());
    expect(answered).toEqual([{ p_id: "11111111-1111-4111-8111-111111111111", p_answer: { decision: "kept" } }]);
  });
  it("kinds decided elsewhere are still not answered here", async () => {
    kind = "approve";
    await answerItemAction(form());
    expect(answered).toEqual([]);
  });
});
