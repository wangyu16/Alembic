/**
 * Adversarial audit probes for lib/upstream.ts and lib/adapt-course.ts (E4), with the database and GitHub faked.
 * Each `it` states the expected safe behaviour; a failure is a finding.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Q = { text: string; params: unknown[] };
const queries: Q[] = [];
let answer: (text: string, params: unknown[]) => { rows: unknown[] } = () => ({ rows: [] });
const fakeSql = { query: async (text: string, params: unknown[] = []) => { queries.push({ text, params }); return answer(text, params); } };
vi.mock("@/lib/db", () => ({ directDb: () => fakeSql, v3Enabled: () => true }));

let blobCalls = 0;
let blob = new Uint8Array(0);
let manifestText = JSON.stringify({ license: "CC-BY-4.0" });
const ghClient = {
  getBlob: async () => { blobCalls++; return blob; },
  getFileAtRef: async () => manifestText,
};
vi.mock("@/lib/github", () => ({ clientForCourse: async () => ({ client: ghClient, owner: "orig", repos: ["orig-pub", "orig-work"] }) }));
let pkgRow: Record<string, unknown> = {};
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: pkgRow }) }) }) }) }),
}));
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ repo: { head: async () => "h".repeat(40), readFile: async () => "my version\n" } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => null }));

const { takeUpdates, readUpstream, acceptSuggestion, MAX_ADAPT_BYTES } = await import("./upstream");
const { adaptCourse } = await import("./adapt-course");
const { sha256Text } = await import("@alembic/package-ops");

const ORIGINAL_TEXT = "the original's new text\n";
beforeEach(() => { queries.length = 0; blobCalls = 0; blob = new TextEncoder().encode(ORIGINAL_TEXT); manifestText = JSON.stringify({ license: "CC-BY-4.0" }); });

describe("audit: Take respects the original's licence now", () => {
  it("doesn't copy the original's new text into the copy after the original became all rights reserved", async () => {
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [{ upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence: "ALL-RIGHTS-RESERVED", archived: false, public_repo: { owner: "orig", name: "orig-pub" } }] };
      if (text.includes("from public.upstream_files")) return { rows: [] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:doc-a-0001", upstream_path: "study-guide/a.md", local_path: "study-guide/a.md", is_binary: false, change: "changed", upstream_version: sha256Text(ORIGINAL_TEXT) }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/a.md", blob_sha: "b".repeat(40), version: sha256Text(ORIGINAL_TEXT) }] };
      if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
      return { rows: [] };
    };
    pkgRow = { public_repo: { owner: "orig", name: "orig-pub" } };
    const d = await takeUpdates("pkg-copy", "adopter", ["uid:doc-a-0001"]);
    expect(queries.some((q) => q.text.includes("queue_insert")), "an all-rights-reserved text was queued into the copy").toBe(false);
    expect(d.ok).toBe(false);
  });
});

describe("audit: adapting reads the original only for someone who can make a course", () => {
  it("doesn't read the original's files (with its owner's GitHub installation) when the person can't make a course", async () => {
    let upstreamRead = false;
    const r = await adaptCourse({ upstreamId: "pkg-orig" }, {
      upstream: async () => { upstreamRead = true; return { ok: false, message: "x" }; },
      maker: async () => ({ ok: false, reason: "connect" }),
      record: async () => true,
      link: async () => {},
    });
    expect(r.ok).toBe(false);
    expect(upstreamRead).toBe(false);
  });

  it("stops reading the original once the size limit is passed (not after reading everything)", async () => {
    blob = new Uint8Array(60 * 1024 * 1024); // one shared buffer: 60 MB per file as counted
    pkgRow = { id: "pkg-orig", title: "Orig", owner_id: null, archived_at: null, private_repo: { owner: "orig", name: "orig-work" }, public_repo: { owner: "orig", name: "orig-pub" }, schema: 3 };
    answer = (text) => {
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("from public.published_files")) return { rows: Array.from({ length: 20 }, (_, k) => ({ path: `assets/a/f${k}.png`, blob_sha: String(k).padStart(40, "0") })) };
      return { rows: [] };
    };
    const r = await readUpstream("pkg-orig");
    expect(r.ok).toBe(false);
    expect(blobCalls * 60 * 1024 * 1024).toBeLessThanOrEqual(MAX_ADAPT_BYTES + 8 * 60 * 1024 * 1024); // at most one batch past the limit
  });
});

describe("audit: Accept for the wrong course", () => {
  it("a suggestion decided under another course's page is reopened, not left accepted with nothing brought in", async () => {
    answer = (text) => {
      // (audit round 6 E: it is read before anything is decided, and the course is checked first.)
      if ((text.includes("suggestion_decide") && text.includes("'accepted'")) || text.includes("from public.course_suggestions")) return { rows: [{ upstream_id: "pkg-B", author_id: "a", note: "", files: [{ path: "study-guide/a.md", baseVersion: "1".repeat(64), text: "x" }] }] };
      return { rows: [] };
    };
    const d = await acceptSuggestion("pkg-A", "owner-of-both", "11111111-1111-4111-8111-111111111111");
    expect(d.ok).toBe(false);
    const accepted = queries.some((q) => q.text.includes("suggestion_decide") && q.text.includes("'accepted'"));
    const reopened = queries.some((q) => q.text.includes("suggestion_decide") && q.text.includes("'open'"));
    expect(!accepted || reopened, "left accepted with no write").toBe(true);
  });
});
