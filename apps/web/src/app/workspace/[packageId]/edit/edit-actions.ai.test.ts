/**
 * L.31 (ledger-v3 §11): the classic editor's AI ask tells a person who is out of credit in plain words and hands
 * the UI their Credit page, so "Add credit" is one click. Other AI errors carry no link.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ fail: null as null | (() => Error) }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) } }),
}));
vi.mock("@/lib/sandbox-store", () => ({ SupabaseSandboxStore: class {} }));
vi.mock("@/lib/committer", () => ({ committerFor: async () => ({ kind: "unavailable", reason: "x" }) }));
vi.mock("@/lib/editor-save", () => ({ prepareEditorSave: async () => ({}), saveFailureMessage: () => ({ message: "x", retryable: false }) }));
vi.mock("@alembic/package-ops", () => ({ writeThrough: async () => ({}) }));
vi.mock("@/lib/ai", async () => {
  class AIPlainError extends Error {}
  class AICreditError extends AIPlainError { readonly creditHref = "/workspace/credit"; }
  return {
    AIPlainError,
    AICreditError,
    NotEnoughCreditError: class extends AICreditError { constructor() { super("You're out of AI credit. Add credit to keep asking."); } },
    AINotApprovedError: class extends AIPlainError { constructor() { super("The AI assistant hasn't been approved for your account yet."); } },
    governedProvider: () => ({ name: "t", generateText: async () => { if (m.fail) throw m.fail(); return { text: "better", model: "t" }; } }),
  };
});

import { proposeEditAction } from "./edit-actions";
import * as ai from "@/lib/ai";

const errors = ai as unknown as { NotEnoughCreditError: new () => Error; AINotApprovedError: new () => Error };

beforeEach(() => { m.fail = null; });

describe("proposeEditAction on the ledger", () => {
  it("out of credit: the plain message and the Credit page", async () => {
    m.fail = () => new errors.NotEnoughCreditError();
    expect(await proposeEditAction("pkg-1", "text", { instruction: "shorter" })).toEqual({
      ok: false, error: "You're out of AI credit. Add credit to keep asking.", creditHref: "/workspace/credit",
    });
  });

  it("another plain AI error: its message, no credit link", async () => {
    m.fail = () => new errors.AINotApprovedError();
    expect(await proposeEditAction("pkg-1", "text", { instruction: "shorter" })).toEqual({ ok: false, error: "The AI assistant hasn't been approved for your account yet." });
  });

  it("an answer comes back as the proposal", async () => {
    expect(await proposeEditAction("pkg-1", "text", { instruction: "shorter" })).toEqual({ ok: true, proposed: "better" });
  });
});
