/** Audit round 3 (adversarial): the base a suggestion carries after the copy chose "Keep mine" (0436a70, a917d52). */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Q = { text: string; params: unknown[] };
const queries: Q[] = [];
let answer: (text: string, params: unknown[]) => { rows: unknown[] } = () => ({ rows: [] });
let failOn: RegExp | null = null;
const fakeSql = {
  query: async (text: string, params: unknown[] = []) => {
    queries.push({ text, params });
    if (failOn?.test(text)) throw Object.assign(new Error("connection reset by peer at 10.0.0.3"), { code: "08006" });
    return answer(text, params);
  },
};
vi.mock("@/lib/db", () => ({ directDb: () => fakeSql, v3Enabled: () => true }));

let ownerInstallationUsed = 0;
/** The original's public tree as the copy's installation reads it (many files come as one archive). */
let publicTree = new Map<string, Uint8Array>();
/** Blobs of the original's public repository by id (older versions included). */
const blobs = new Map<string, Uint8Array>();
let treeCalls = 0;
const copyClient = {
  getBlob: async (_c: unknown, sha: string) => blobs.get(sha) ?? new TextEncoder().encode(NEW),
  getFileAtRef: async () => JSON.stringify({ license: "CC-BY-4.0" }),
  listTreeEntries: async () => { treeCalls++; const { gitBlobSha } = await import("@alembic/github-bridge"); return { entries: [...publicTree].map(([path, b]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(b), size: b.length })), truncated: false }; },
  getTreeArchive: async () => { treeCalls++; return new Map(publicTree); },
};
/** The copy's own working repo (read the same way when many files are needed). */
let copyTree = new Map<string, Uint8Array>();
const copyRepoClient = {
  getBlob: async () => new Uint8Array(),
  getFileAtRef: async () => null,
  listTreeEntries: async () => { treeCalls++; const { gitBlobSha } = await import("@alembic/github-bridge"); return { entries: [...copyTree].map(([path, b]) => ({ path, mode: "100644", type: "blob", sha: gitBlobSha(b), size: b.length })), truncated: false }; },
  getTreeArchive: async () => { treeCalls++; return new Map(copyTree); },
};
vi.mock("@/lib/github", () => ({
  clientForCourse: async (_a: unknown, id: string) => { if (id === "pkg-orig") ownerInstallationUsed++; return { client: copyClient, owner: "me", repos: ["mine"] }; },
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: pkgRow }) }) }) }) }),
}));
let copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
let pageNow: Record<string, string> = {};
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ client: copyRepoClient, owner: "me", name: "mine", repo: { head: async () => "h".repeat(40), readFile: async (_r: string, p: string) => (p === "alembic.json" ? copyManifest : pageNow[p] ?? "my version\n") } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
let jobRefusal: string | null = null;
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => jobRefusal }));

let pkgRow: Record<string, unknown> = {};
const NEW = "the original's new text\n";
const { acceptSuggestion, keepMine } = await import("./upstream");
const { sha256Text, buildSuggestion } = await import("@alembic/package-ops");

beforeEach(() => { queries.length = 0; failOn = null; jobRefusal = null; ownerInstallationUsed = 0; void copyClient; void copyRepoClient; void publicTree; void blobs; void treeCalls; void copyTree; void copyManifest; void pkgRow; });

describe("audit3 F2: a suggestion sent after 'Keep mine' carries a base the copy never had", () => {
  const V1 = "# Topic\n\nIntro.\n\nBody.\n";                                       // the original when adapted
  const V2 = "# Topic\n\nIntro.\n\nThe owner's new paragraph.\n\nBody.\n";       // the original's later update
  const copyNow = "# Topic\n\nIntro, fixed typo.\n\nBody.\n";                       // the copy kept its own (V1 + a fix)

  it("Keep mine moves the suggestion base (upstream_version) to V2 while the copy's text stays on V1", async () => {
    answer = (text) => text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("upstream_pending") ? { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", is_binary: false, change: "changed", upstream_version: sha256Text(V2), taking: false }] }
      : { rows: [] };
    await keepMine("pkg-copy", "me", ["uid:t"], { "uid:t": sha256Text(V2) }); // the version shown (audit round 6 H)
    const set = queries.find((q) => q.text.includes("upstream_baseline_set"))!;
    expect(JSON.parse(set.params[2] as string)).toEqual([{ key: "uid:t", upstreamVersion: sha256Text(V2) }]); // local_version untouched
    // sendSuggestion then builds the file with baseVersion = link.upstreamVersion = V2 (baseTextOf finds no copy text hashing to V2).
    const built = buildSuggestion([{ link: { key: "uid:t", upstreamPath: "study-guide/t.md", localPath: "study-guide/t.md", upstreamVersion: sha256Text(V2), localVersion: sha256Text(V1), binary: false }, text: copyNow, baseText: null }], "typo");
    expect(built).toMatchObject({ ok: true, files: [{ baseVersion: sha256Text(V2), text: copyNow }] });
  });

  it("the owner's Accept then treats the missing paragraph as the adopter deleting it: a 'clean' combine removes the owner's text", async () => {
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "typo", files: [{ path: "study-guide/t.md", baseVersion: sha256Text(V2), text: copyNow }] }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    pageNow = { "study-guide/t.md": V2 }; // the owner's page is V2
    const d = await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111");
    const q = queries.find((x) => x.text.includes("queue_insert"));
    const written = q ? (JSON.parse(q.params[3] as string) as { files: Array<{ text: string }> }).files[0]!.text : null;
    // Correct: the owner's paragraph stays (the typo fix combined in), or the item is treated as no-base / overlap.
    // Actual: Accept says "combined with your page" and writes the copy's page, deleting "The owner's new paragraph."
    expect(d.ok && written !== null ? written.includes("The owner's new paragraph.") : true).toBe(true);
  });

  it("same, when the owner edited elsewhere since V2 (base V2 resolved from the owner's history): 'keeping your changes', paragraph removed", async () => {
    const ownerNow = V2.replace("Body.", "Body, revised.");
    const { planAccept } = await import("@alembic/package-ops");
    const p = planAccept({ base: V2, current: ownerNow, theirs: copyNow }); // what planSuggestion computes in production
    expect(p.kind === "clean" ? p.text.includes("The owner's new paragraph.") : true).toBe(true);
  });
});
