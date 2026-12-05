/**
 * Audit round 2 probes for lib/upstream.ts (adapt-suggest-update-v3 §7). Each `it` states the SAFE behaviour; a
 * failing `it` is a finding. The database and GitHub are faked as in upstream.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Q = { text: string; params: unknown[] };
const queries: Q[] = [];
let answer: (text: string, params: unknown[]) => { rows: unknown[] } = () => ({ rows: [] });
const fakeSql = { query: async (text: string, params: unknown[] = []) => { queries.push({ text, params }); return answer(text, params); } };
vi.mock("@/lib/db", () => ({ directDb: () => fakeSql, v3Enabled: () => true }));

let publicManifest: string | null = JSON.stringify({ license: "CC-BY-4.0" });
const copyClient = { getBlob: async () => new TextEncoder().encode(NEW), getFileAtRef: async () => publicManifest };
vi.mock("@/lib/github", () => ({ clientForCourse: async () => ({ client: copyClient, owner: "me", repos: ["mine"] }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { public_repo: { owner: "orig", name: "orig-pub" } } }) }) }) }) }),
}));
let copyFiles: Record<string, string | null> = {};
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ repo: { head: async () => "h".repeat(40), readFile: async (_r: string, p: string) => copyFiles[p] ?? null } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => null }));

const { takeUpdates, rebuildLink } = await import("./upstream");
const { sha256Text } = await import("@alembic/package-ops");

const NEW = "the original's new text\n";
const linkRow = { upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence: "CC-BY-4.0", archived: false, public_repo: { owner: "orig", name: "orig-pub" } };
function course() {
  answer = (text) => {
    if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
    if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow] };
    if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
    if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:doc-a-0001", upstream_path: "study-guide/a.md", local_path: "study-guide/a.md", is_binary: false, change: "changed", upstream_version: sha256Text(NEW), taking: false }] };
    if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/a.md", blob_sha: "b".repeat(40), version: sha256Text(NEW) }] };
    if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
    return { rows: [] };
  };
}
const queued = () => queries.filter((q) => q.text.includes("queue_insert")).map((q) => JSON.parse(q.params[3] as string) as { files: Array<{ path: string; baseVersion: string | null }> });

beforeEach(() => {
  queries.length = 0;
  publicManifest = JSON.stringify({ license: "CC-BY-4.0" });
  copyFiles = { "alembic.json": JSON.stringify({ license: "CC-BY-4.0" }), "study-guide/a.md": "my version\n" };
});

describe("audit r2: L9 a link rebuilt from the copy's own .alembic/upstream.json", () => {
  it("does not link a course to an original it wasn't adapted from (a forged record naming any course id)", async () => {
    // The adopter's own working repo: they can push any file to it directly (Door C). This course was never adapted.
    copyFiles[".alembic/upstream.json"] = JSON.stringify({
      upstream: { packageId: "pkg-victim-unpublished-arr", title: "Anything", publicSha: "c".repeat(40), licence: "CC0-1.0" },
      files: [{ key: "path:study-guide/anything.md", path: "study-guide/anything.md", version: "1".repeat(64) }],
    });
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      // The named course exists (any id the person knows), was never published, and is all rights reserved.
      if (text.includes("select owner_id from public.packages")) return { rows: [{ owner_id: "victim-owner" }] };
      return { rows: [] };
    };
    const linked = await rebuildLink("pkg-attacker-own", "attacker");
    const recorded = queries.some((q) => q.text.includes("upstream_link_record"));
    // Safe: nothing in the database corroborates the record (no adaptation of that course by this course; the "original"
    // isn't even published or adaptable), so no link is made. A link lets this course Suggest back to that course.
    expect({ linked, recorded }).toEqual({ linked: false, recorded: false });
  });
});

describe("audit r2: M1 Take and the original's licence now", () => {
  it("is refused when the original's current published licence can't be read (fail-closed, as §4 says 'as recorded AND as published now')", async () => {
    course();
    publicManifest = JSON.stringify({ title: "Orig" }); // its public alembic.json carries no licence id now
    const d = await takeUpdates("pkg-copy", "me", ["uid:doc-a-0001"]);
    expect(d.ok).toBe(false);
    expect(queued()).toEqual([]);
  });
});

describe("audit r2: Take and the copy's own renames/deletions (design §10.1: lineage follows file identity, not path)", () => {
  it("does not write the original's text at a path the adopter moved or deleted the document from", async () => {
    course();
    copyFiles["study-guide/a.md"] = null; // the adopter moved this document (same uid) to study-guide/renamed.md
    copyFiles["study-guide/renamed.md"] = "{{nyml\nuid: doc-a-0001\n}}\nmy version\n";
    const d = await takeUpdates("pkg-copy", "me", ["uid:doc-a-0001"]);
    // Safe: the take follows the uid to renamed.md, or is refused. Today it creates study-guide/a.md again (base null → lands).
    const writes = queued().flatMap((r) => r.files);
    expect(writes.filter((f) => f.path === "study-guide/a.md")).toEqual([]);
    expect(d.ok === false || writes.some((f) => f.path === "study-guide/renamed.md")).toBe(true);
  });
});
