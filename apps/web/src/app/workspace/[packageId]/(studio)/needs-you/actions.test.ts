/**
 * Cleanup K2, K3: "I checked it" on a late-return review item and "Keep it as it is" on a change made outside Alembic
 * answer the item (before, both kinds fell through and nothing was recorded, so the item came back on reload).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${decodeURIComponent(to)}`); } }));
let kind = "review";
let payload: Record<string, unknown> | null = null;
let rpcError: { message: string } | null = null;
const answered: Array<{ p_id: string; p_answer: unknown }> = [];
const fake = {
  from: () => { const q: Record<string, unknown> = {}; for (const m of ["select", "eq", "in"]) q[m] = () => q; q.maybeSingle = async () => ({ data: { kind, payload } }); return q; },
  rpc: async (name: string, args: { p_id: string; p_answer: unknown }) => { if (name === "needs_you_answer") answered.push(args); return { error: rpcError }; },
  auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fake }));
vi.mock("@/lib/course-op", () => ({ queueCourseOp: async () => true }));
vi.mock("@/lib/db", () => ({ directDb: () => null }));
vi.mock("@/lib/digest-answers", () => ({ recordDigestAnswers: async () => {} }));
const { answerItemAction } = await import("./actions");

const form = () => { const f = new FormData(); f.set("packageId", "pkg-test-course-1-647oivss"); f.set("id", "11111111-1111-4111-8111-111111111111"); return f; };
beforeEach(() => { answered.length = 0; payload = null; rpcError = null; });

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

describe("[ES-6] the generic card (extension-seams-v3 §1)", () => {
  const withChoice = (c: string) => { const f = form(); f.set("choice", c); return f; };
  it("[ES-6a] a kind this build doesn't know is answered with one of the item's own choices", async () => {
    kind = "addon-check"; payload = { title: "Pick one", choices: ["Keep", "Drop"] };
    await answerItemAction(withChoice("Drop"));
    expect(answered).toEqual([{ p_id: "11111111-1111-4111-8111-111111111111", p_answer: { choice: "Drop" } }]);
  });
  it("[ES-6b] a choice the item doesn't offer is refused out loud, never silently", async () => {
    kind = "addon-check"; payload = { choices: ["Keep"] };
    await expect(answerItemAction(withChoice("Other"))).rejects.toThrow(/isn't one of the choices/);
    expect(answered).toEqual([]);
  });
  it("[ES-6c] without choices the item offers OK; a refusal by the database is said", async () => {
    kind = "addon-check"; payload = {};
    await answerItemAction(withChoice("OK"));
    expect(answered.at(-1)!.p_answer).toEqual({ choice: "OK" });
    rpcError = { message: "Only the owner (or deputy) can decide this" };
    await expect(answerItemAction(withChoice("OK"))).rejects.toThrow(/Only the owner \(or deputy\)/);
  });
  it("[ES-6d] a known kind with a newer payload than this build reads goes through the generic card too", async () => {
    kind = "to-confirm"; payload = { v: 2, choices: ["Yes"] };
    await answerItemAction(withChoice("Yes"));
    expect(answered).toEqual([{ p_id: "11111111-1111-4111-8111-111111111111", p_answer: { choice: "Yes" } }]);
  });
});
