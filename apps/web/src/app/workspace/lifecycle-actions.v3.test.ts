/**
 * Cleanup K1: every workspace card action works for a v3 course (schemaVersion 3). Before, archive and delete read
 * the course through the older store, whose schema refuses every v3 course settings file: a server error.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));

const V3 = { schemaVersion: 3, packageId: "pkg-copy-abc123", title: "Blind A4 copy", license: "CC-BY-4.0", createdAt: "2026-11-07T00:00:00Z", privateRepo: { owner: "me", name: "mine" }, units: [{ slug: "intro", title: "Introduction" }] };
let row: Record<string, unknown> | null = { id: "pkg-copy-abc123", owner_id: "u1", title: "Blind A4 copy", manifest: V3, storage: "github", public_repo: null, private_repo: { owner: "me", name: "mine" } };
const calls: string[] = [];

/** A chainable fake of the Supabase query builder: every read of `packages` answers with `row`. */
function query(table: string) {
  const q: Record<string, unknown> = {};
  let op = "select";
  for (const m of ["select", "eq", "is", "not", "order", "neq"]) q[m] = () => q;
  q.update = (v: unknown) => { op = "update"; calls.push(`update ${table} ${JSON.stringify(v)}`); return q; };
  q.delete = () => { op = "delete"; calls.push(`delete ${table}`); return q; };
  q.maybeSingle = async () => ({ data: table === "packages" ? row : null, error: null });
  q.then = (done: (r: unknown) => void) => done(op === "delete" && table === "portal_registrations" ? { data: [], error: null } : { data: table === "packages" && op === "select" ? [row] : null, error: null });
  return q;
}
const fakeSupabase = {
  auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
  from: (t: string) => query(t),
  rpc: async (name: string) => { calls.push(`rpc ${name}`); return { data: name === "course_role" ? "owner" : null, error: null }; },
};
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fakeSupabase }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({}) }));
vi.mock("@/lib/package-trust-writes", () => ({ packageTrustWriter: () => ({ setArchived: async (_id: string, _u: string, at: string | null) => { calls.push(`archived ${at === null ? "off" : "on"}`); return { ok: true }; } }) }));
vi.mock("@/lib/events", () => ({ supabaseEventLogger: () => ({ log: async () => {} }) }));
vi.mock("@/lib/discovery-cache", () => ({ discoveryChanged: () => {} }));
vi.mock("@/lib/record-discovery-event", () => ({ recordDiscoveryEvent: () => {} }));
vi.mock("@/lib/discovery-flush", () => ({ flushDiscovery: async () => {} }));
vi.mock("@/lib/github", () => ({ clientForUser: async () => null }));
vi.mock("@/lib/committer", () => ({ committerFor: async () => { throw new Error("the older path must not be used for a v3 course"); } }));
const ops: unknown[] = [];
vi.mock("@/lib/course-op", () => ({ queueCourseOp: async (_p: string, _a: string, op: unknown) => { ops.push(op); return true; } }));

const { archivePackageAction, deletePackageAction, renamePackageAction, restorePackageAction } = await import("./lifecycle-actions");
const { SupabaseSandboxStore } = await import("@/lib/sandbox-store");

beforeEach(() => { calls.length = 0; ops.length = 0; row = { ...row!, manifest: V3, storage: "github" }; });

describe("workspace card actions on a v3 course", () => {
  it("Archive (hide from the workspace, take off Discover) works", async () => {
    expect(await archivePackageAction("pkg-copy-abc123")).toEqual({ ok: true });
    expect(calls).toContain("archived on");
  });
  it("Restore works", async () => {
    expect(await restorePackageAction("pkg-copy-abc123")).toEqual({ ok: true });
    expect(calls).toContain("archived off");
  });
  it("Delete answers in plain words (a course kept on GitHub is archived, not deleted), never a server error", async () => {
    expect(await deletePackageAction("pkg-copy-abc123")).toEqual({ ok: false, error: "Published packages are archived, not deleted. Archive it instead." });
    expect(calls.some((c) => c.startsWith("delete packages"))).toBe(false);
  });
  it("Rename works (a course operation)", async () => {
    expect(await renamePackageAction("pkg-copy-abc123", "New name")).toEqual({ ok: true });
    expect(ops).toEqual([{ op: "setCourseDetails", title: "New name" }]);
  });
  it("the older store sees a v3 course as not found instead of failing (every older-model path refuses plainly)", async () => {
    expect(await new SupabaseSandboxStore(fakeSupabase as never).getPackage("pkg-copy-abc123")).toBeNull();
  });
});
