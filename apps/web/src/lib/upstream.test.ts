/** lib/upstream.ts with the database and GitHub faked: the audit round 1 fixes (adapt-suggest-update-v3 §7). */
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
const copyClient = { getBlob: async () => new TextEncoder().encode(NEW), getFileAtRef: async () => JSON.stringify({ license: "CC-BY-4.0" }) };
vi.mock("@/lib/github", () => ({
  clientForCourse: async (_a: unknown, id: string) => { if (id === "pkg-orig") ownerInstallationUsed++; return { client: copyClient, owner: "me", repos: ["mine"] }; },
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: pkgRow }) }) }) }) }),
}));
let copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ repo: { head: async () => "h".repeat(40), readFile: async (_r: string, p: string) => (p === "alembic.json" ? copyManifest : "my version\n") } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
let jobRefusal: string | null = null;
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => jobRefusal }));

let pkgRow: Record<string, unknown> = {};
const { takeUpdates, combineWithAssistant, readUpstream, acceptSuggestion, refreshUpstream, MAX_ADAPT_BYTES } = await import("./upstream");
const { adaptCourse } = await import("./adapt-course");
const { sha256Text } = await import("@alembic/package-ops");

const NEW = "the original's new text\n";
const linkRow = (licence = "CC-BY-4.0") => ({ upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence, archived: false, public_repo: { owner: "orig", name: "orig-pub" } });
function course(licence = "CC-BY-4.0") {
  answer = (text) => {
    if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
    if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow(licence)] };
    if (text.includes("from public.upstream_files")) return { rows: [] };
    if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
    if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:doc-a-0001", upstream_path: "study-guide/a.md", local_path: "study-guide/a.md", is_binary: false, change: "changed", upstream_version: sha256Text(NEW), taking: false }] };
    if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/a.md", blob_sha: "b".repeat(40), version: sha256Text(NEW) }] };
    if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
    return { rows: [] };
  };
}
const baselineSets = () => queries.filter((q) => q.text.includes("upstream_baseline_set")).map((q) => JSON.parse(q.params[2] as string) as Array<Record<string, unknown>>);

beforeEach(() => {
  queries.length = 0; failOn = null; jobRefusal = null; ownerInstallationUsed = 0;
  copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
  pkgRow = { public_repo: { owner: "orig", name: "orig-pub" } };
});

describe("Take and the assistant's combine (§4)", () => {
  it("[M1] refused when the copy's licence isn't one the original's allows (or can't be read)", async () => {
    course("CC-BY-SA-4.0");
    expect((await takeUpdates("pkg-copy", "me", ["uid:doc-a-0001"])).ok).toBe(false);
    expect((await combineWithAssistant("pkg-copy", "me", ["uid:doc-a-0001"], () => 40)).ok).toBe(false);
    course("ALL-RIGHTS-RESERVED");
    expect((await combineWithAssistant("pkg-copy", "me", ["uid:doc-a-0001"], () => 40)).ok).toBe(false);
    course();
    copyManifest = "not json";
    expect((await takeUpdates("pkg-copy", "me", ["uid:doc-a-0001"])).ok).toBe(false);
    expect(queries.some((q) => q.text.includes("queue_insert"))).toBe(false);
  });

  it("[M6, M3] Take queues the original's text and records the new bases only as 'being taken' (moved once the write lands); read with the copy's installation", async () => {
    course();
    const d = await takeUpdates("pkg-copy", "me", ["uid:doc-a-0001"]);
    expect(d.ok).toBe(true);
    expect(queries.some((q) => q.text.includes("queue_insert"))).toBe(true);
    const sets = baselineSets();
    expect(sets).toHaveLength(1);
    expect(sets[0]).toEqual([{ key: "uid:doc-a-0001", taking: { writeId: "w-1", upstreamVersion: sha256Text(NEW), localVersion: sha256Text(NEW) } }]);
    expect(ownerInstallationUsed).toBe(0);
  });

  it("[M5] after the assistant is asked, the original's versions become the bases (Take isn't offered again); a refused job records nothing", async () => {
    course();
    jobRefusal = "This needs up to 40 credits set aside, and you have 0.";
    expect(await combineWithAssistant("pkg-copy", "me", ["uid:doc-a-0001"], () => 40)).toEqual({ ok: false, message: jobRefusal });
    expect(baselineSets()).toEqual([]);
    jobRefusal = null;
    expect((await combineWithAssistant("pkg-copy", "me", ["uid:doc-a-0001"], () => 40)).ok).toBe(true);
    expect(baselineSets()).toEqual([[{ key: "uid:doc-a-0001", upstreamVersion: sha256Text(NEW) }]]);
  });
});

describe("adapting reads the original (§2)", () => {
  it("[M2] with the person's own installation (from making the course), never the original owner's; and stops at the size limit", async () => {
    let calls = 0;
    const big = new Uint8Array(40 * 1024 * 1024);
    const reader = { getBlob: async () => { calls++; return big; }, getFileAtRef: async () => JSON.stringify({ license: "CC-BY-4.0" }) };
    pkgRow = { id: "pkg-orig", title: "Orig", owner_id: null, archived_at: null, private_repo: { owner: "orig", name: "w" }, public_repo: { owner: "orig", name: "p" }, schema: 3 };
    answer = (text) => {
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("from public.published_files")) return { rows: Array.from({ length: 50 }, (_, k) => ({ path: `assets/a/f${k}.png`, blob_sha: String(k).padStart(40, "0") })) };
      return { rows: [] };
    };
    const r = await readUpstream("pkg-orig", reader);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/too large/) });
    expect(calls * big.length).toBeLessThanOrEqual(MAX_ADAPT_BYTES + 8 * big.length);
    expect(calls).toBeLessThan(50);
    expect(ownerInstallationUsed).toBe(0);
    expect(await readUpstream("pkg-orig", null)).toMatchObject({ ok: false, message: expect.stringMatching(/Connect GitHub/) });
    // The maker's reader is what adaptCourse hands over.
    let given: unknown = null;
    await adaptCourse({ upstreamId: "pkg-orig" }, {
      maker: async () => ({ ok: true, place: { owner: "me", templateOwner: "t", privateTemplate: "p" }, installationId: 1, authorName: null, deps: {} as never, reader }),
      upstream: async (_id, rd) => { given = rd; return { ok: false, message: "x" }; },
      record: async () => true, link: async () => {},
    });
    expect(given).toBe(reader);
  });
});

describe("accepting a suggestion (§3)", () => {
  const decided = { upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: "study-guide/a.md", baseVersion: "1".repeat(64), text: "x" }] };
  const reopened = () => queries.some((q) => q.text.includes("suggestion_decide") && q.text.includes("'open'"));

  it("[L3] decides for this course only (the course is passed to the database)", async () => {
    answer = (text) => (text.includes("'accepted'") ? { rows: [decided] } : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] } : { rows: [] });
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111")).ok).toBe(true);
    expect(queries.find((q) => q.text.includes("'accepted'"))!.params).toContain("pkg-A");
    expect(reopened()).toBe(false);
  });

  it("[L4] reopened only when the change couldn't be queued, not when recording the queue id failed", async () => {
    answer = (text) => (text.includes("'accepted'") ? { rows: [decided] } : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] } : { rows: [] });
    failOn = /suggestion_accepted_queued/;
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111")).ok).toBe(true);
    expect(reopened()).toBe(false);
    queries.length = 0;
    failOn = /queue_insert/;
    const d = await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111");
    expect(d.ok).toBe(false);
    expect(reopened()).toBe(true);
    expect(d.message).not.toMatch(/10\.0\.0\.3|connection reset/); // [L10] plain words, never the raw failure
  });
});

describe("audit round 2", () => {
  it("[r2 LOW 5] a Take of more than 50 files is queued as several writes, each with its own Take record", async () => {
    course();
    const rows = Array.from({ length: 120 }, (_, k) => ({ file_key: `uid:doc-${k}`, upstream_path: `study-guide/p${k}.md`, local_path: `study-guide/p${k}.md`, is_binary: false, change: "changed", upstream_version: sha256Text(NEW), taking: false }));
    const prev = answer;
    let w = 0;
    answer = (text, params) => text.includes("upstream_pending") ? { rows }
      : text.includes("from public.published_files") ? { rows: rows.map((r) => ({ path: r.upstream_path, blob_sha: "b".repeat(40), version: sha256Text(NEW) })) }
      : text.includes("queue_insert") ? { rows: [{ id: `w-${++w}` }] } : prev(text, params);
    const d = await takeUpdates("pkg-copy", "me", rows.map((r) => r.file_key));
    expect(d.ok).toBe(true);
    const inserts = queries.filter((q) => q.text.includes("queue_insert")).map((q) => (JSON.parse(q.params[3] as string) as { files: unknown[] }).files.length);
    expect(inserts).toEqual([50, 50, 20]);
    const sets = baselineSets();
    expect(sets.map((x) => x.length)).toEqual([50, 50, 20]);
    expect(new Set(sets.flatMap((x) => x.map((e) => (e.taking as { writeId: string }).writeId)))).toEqual(new Set(["w-1", "w-2", "w-3"]));
  });

  it("[r2 LOW 3] after the original publishes, an unreadable licence leaves the check to be made again (its head isn't marked as seen)", async () => {
    const prevGet = copyClient.getFileAtRef;
    copyClient.getFileAtRef = async () => JSON.stringify({ title: "no licence here" });
    answer = (text) => text.includes("from public.course_upstreams u left join") ? { rows: [{ upstream_id: "pkg-orig", upstream_title: "Orig", licence: "CC-BY-4.0", checked_public_sha: "0".repeat(40), archived: false }] }
      : text.includes("from public.publish_runs") ? { rows: [{ s: "a".repeat(40) }] } : { rows: [] };
    await refreshUpstream("pkg-copy", "me");
    copyClient.getFileAtRef = prevGet;
    expect(queries.some((q) => q.text.includes("set checked_public_sha"))).toBe(false);
  });
});

