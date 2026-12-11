/** Audit round 4 (adversarial) of the E4 write paths after f11180e. Failing `it`s are findings. */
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
const { acceptSuggestion, takeUpdates, rebuildLink } = await import("./upstream");
const { sha256Text } = await import("@alembic/package-ops");

beforeEach(() => { queries.length = 0; failOn = null; jobRefusal = null; ownerInstallationUsed = 0; pkgRow = { public_repo: { owner: "orig", name: "orig-pub" } }; void copyClient; void copyRepoClient; void publicTree; void treeCalls; void copyTree; void ownerInstallationUsed; });

const linkRow = () => ({ upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence: "CC-BY-4.0", archived: false, public_repo: { owner: "orig", name: "orig-pub" } });
const queued = () => { const q = queries.find((x) => x.text.includes("queue_insert")); return q ? (JSON.parse(q.params[3] as string) as { files: Array<{ path: string; text: string; baseVersion: string | null }> }) : null; };
const ID = "11111111-1111-4111-8111-111111111111";

/** One linked page and its pending update, as the database answers for a Take. */
function taking(page: { key: string; path: string; base: string; theirs: string; baseBlob: string; theirsBlob: string }) {
  blobs.set(page.baseBlob, new TextEncoder().encode(page.base));
  blobs.set(page.theirsBlob, new TextEncoder().encode(page.theirs));
  copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
  answer = (text) => {
    if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
    if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
    if (text.includes("from public.upstream_files")) return { rows: [{ file_key: page.key, upstream_path: page.path, local_path: page.path, upstream_version: sha256Text(page.base), local_version: sha256Text(page.base), is_binary: false, removed_noticed: false, upstream_blob: page.baseBlob, merge_version: sha256Text(page.base), merge_blob: page.baseBlob }] };
    if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
    if (text.includes("upstream_pending")) return { rows: [{ file_key: page.key, upstream_path: page.path, local_path: page.path, is_binary: false, change: "changed", upstream_version: sha256Text(page.theirs), taking: false }] };
    if (text.includes("from public.published_files")) return { rows: [{ path: page.path, blob_sha: page.theirsBlob, version: sha256Text(page.theirs) }] };
    if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
    return { rows: [] };
  };
}

describe("audit4 A1 (end to end): Take drops the owner's paragraph over a blank-line change, and says their changes are kept", () => {
  it("the original trimmed a trailing blank line; the copy's new paragraph must survive the Take", async () => {
    const base = "# T\n\nFirst.\n\nLast para.\n\n\n";
    const theirs = "# T\n\nFirst.\n\nLast para.\n";
    pageNow = { "study-guide/t.md": "# T\n\nFirst, revised by owner.\n\nLast para.\n\nOwner's new para.\n" };
    taking({ key: "uid:t", path: "study-guide/t.md", base, theirs, baseBlob: "1".repeat(40), theirsBlob: "2".repeat(40) });
    const d = await takeUpdates("pkg-copy", "me", ["uid:t"]);
    expect(d).toMatchObject({ ok: true, message: expect.stringMatching(/own changes elsewhere in that page are kept/) });
    expect(queued()!.files[0]!.text).toContain("Owner's new para.");
  });
});

describe("audit4 A2: Accept applies the per-page choice to the page as it is at Accept, not the page previewed", () => {
  // Preview (Suggestions page) was planned on P1: the owner and the suggestion both changed paragraph one, so the owner
  // chose "take theirs for that passage". A co-author then saved P2, changing paragraph two, which the suggestion also
  // changed. Accept replans on P2 and applies "theirs" to BOTH passages, queued with baseVersion = P2, so it lands:
  // the co-author's paragraph, never shown to the owner, is replaced.
  const base = "# T\n\npara one\n\npara two\n\npara three\n";
  const theirs = "# T\n\nTHEIR ONE\n\nTHEIR TWO\n\npara three\n";
  const P1 = "# T\n\nOWNER ONE\n\npara two\n\npara three\n";
  const P2 = "# T\n\nOWNER ONE\n\nCO-AUTHOR TWO\n\npara three\n";
  it("the co-author's newer passage is kept, or the write is bound to the version previewed (P1)", async () => {
    pageNow = { "study-guide/t.md": P2 };
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: "study-guide/t.md", baseVersion: sha256Text(base), baseProof: "record", baseText: base, text: theirs }] }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    const d = await acceptSuggestion("pkg-A", "me", ID, { "study-guide/t.md": "theirs" });
    expect(d.ok).toBe(true);
    const f = queued()!.files[0]!;
    const { createHash } = await import("node:crypto");
    const v = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
    expect(f.text.includes("CO-AUTHOR TWO") || f.baseVersion === v(P1)).toBe(true);
  });
});

describe("audit4 A3: a copy's own site file linked before F3 is still offered and taken", () => {
  // Copies adapted before 0436a70 linked README.md / LICENSE (testing has two such rows). pendingUpdates/takeUpdates
  // don't apply ownSiteFile, so Take writes the original's About page over the copy's own.
  it("Take never writes the original's README.md over the copy's", async () => {
    pageNow = { "README.md": "# About this course\n\nAdapted from Orig by Ada.\n" };
    taking({ key: "uid:readme", path: "README.md", base: "# About\n\nOrig.\n", theirs: "# About\n\nOrig, by its author.\n", baseBlob: "5".repeat(40), theirsBlob: "6".repeat(40) });
    await takeUpdates("pkg-copy", "me", ["uid:readme"]);
    expect(queued()?.files.some((f) => f.path === "README.md") ?? false).toBe(false);
  });
});

describe("audit4 A4: a rebuilt link whose verification fails keeps unverified merge bases", () => {
  it("when upstream_merge_verify fails, the link just recorded (with the record's hints as merge bases) is not left behind", async () => {
    pageNow = { ".alembic/upstream.json": JSON.stringify({ upstream: { packageId: "pkg-orig", title: "Orig", publicSha: "a".repeat(40), licence: "CC-BY-4.0" }, adaptedAt: "2026-01-01", files: [{ key: "uid:t", path: "study-guide/t.md", version: "e".repeat(64), blob: "f".repeat(40) }] }) };
    answer = (text) => text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.publish_runs") ? { rows: [{ n: 1 }] } : text.includes("from public.packages") ? { rows: [{ owner_id: null }] } : { rows: [] };
    failOn = /upstream_merge_verify/;
    const ok = await rebuildLink("pkg-copy", "me");
    const recorded = queries.some((q) => q.text.includes("upstream_link_record"));
    const atomic = queries.some((q) => q.text.includes("upstream_link_record") && q.text.includes("upstream_merge_verify"));
    const undone = queries.some((q) => /delete from public\.(course_upstreams|upstream_files)|set merge_version = null/.test(q.text));
    expect(ok).toBe(false);
    expect(!recorded || atomic || undone).toBe(true);
  });
});
