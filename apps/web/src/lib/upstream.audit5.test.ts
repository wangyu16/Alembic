/** Audit round 5 (adversarial) of the E4 write paths after 46c4bc2. Failing `it`s are findings; the rest verified sound. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Q = { text: string; params: unknown[] };
const queries: Q[] = [];
let answer: (text: string, params: unknown[]) => { rows: unknown[] } = () => ({ rows: [] });
const fakeSql = { query: async (text: string, params: unknown[] = []) => { queries.push({ text, params }); return answer(text, params); } };
vi.mock("@/lib/db", () => ({ directDb: () => fakeSql, v3Enabled: () => true }));

/** Blobs of the original's public repository by id; `failBlob` makes one id unreadable (GitHub busy for a moment). */
const blobs = new Map<string, Uint8Array>();
let failBlob: string | null = null;
const copyClient = {
  getBlob: async (_c: unknown, sha: string) => { if (sha === failBlob) throw new Error("GitHub: secondary rate limit"); const b = blobs.get(sha); if (!b) throw new Error("no blob"); return b; },
  getFileAtRef: async () => JSON.stringify({ license: "CC-BY-4.0" }),
  listTreeEntries: async () => ({ entries: [], truncated: false }),
  getTreeArchive: async () => new Map(),
};
vi.mock("@/lib/github", () => ({ clientForCourse: async () => ({ client: copyClient, owner: "me", repos: ["mine"] }) }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { public_repo: { owner: "orig", name: "orig-pub" } } }) }) }) }) }),
}));
const HEAD = "h".repeat(40);
let copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
/** The course's files at its head, and at older commits (`commit -> path -> text`). */
let pageNow: Record<string, string> = {};
let atCommit: Record<string, Record<string, string>> = {};
let failCommit: string | null = null;
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ client: copyClient, owner: "me", name: "mine", repo: { head: async () => HEAD, readFile: async (ref: string, p: string) => {
    if (p === "alembic.json") return copyManifest;
    if (ref === failCommit) throw new Error("GitHub: secondary rate limit");
    if (ref === HEAD) return pageNow[p] ?? null;
    return atCommit[ref]?.[p] ?? null;
  } } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => null }));

const { acceptSuggestion, takeUpdates, updateDifference } = await import("./upstream");
const { sha256Text } = await import("@alembic/package-ops");
const V = sha256Text;

beforeEach(() => { queries.length = 0; failBlob = null; failCommit = null; atCommit = {}; copyManifest = JSON.stringify({ license: "CC-BY-4.0" }); });

const linkRow = () => ({ upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence: "CC-BY-4.0", archived: false, public_repo: { owner: "orig", name: "orig-pub" } });
const queued = () => { const q = queries.find((x) => x.text.includes("queue_insert")); return q ? (JSON.parse(q.params[3] as string) as { files: Array<{ path: string; text: string; baseVersion: string | null }> }) : null; };
const ID = "11111111-1111-4111-8111-111111111111";
const PATH = "study-guide/t.md";
const KEY = "uid:t";
const BASE_BLOB = "1".repeat(40);

/** One linked page and the original's published text now (`theirs`, at blob `theirsBlob`). */
function original(base: string, theirs: string, theirsBlob: string) {
  blobs.set(BASE_BLOB, new TextEncoder().encode(base));
  blobs.set(theirsBlob, new TextEncoder().encode(theirs));
  answer = (text) => {
    if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
    if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
    if (text.includes("from public.upstream_files")) return { rows: [{ file_key: KEY, upstream_path: PATH, local_path: PATH, upstream_version: V(base), local_version: V(base), is_binary: false, removed_noticed: false, upstream_blob: BASE_BLOB, merge_version: V(base), merge_blob: BASE_BLOB }] };
    if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
    if (text.includes("upstream_pending")) return { rows: [{ file_key: KEY, upstream_path: PATH, local_path: PATH, is_binary: false, change: "changed", upstream_version: V(theirs), taking: false }] };
    if (text.includes("from public.published_files")) return { rows: [{ path: PATH, blob_sha: theirsBlob, version: V(theirs) }] };
    if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
    return { rows: [] };
  };
}

describe("audit5 B1 (MEDIUM): a Take choice is bound to the copy's page version only, not to what was previewed", () => {
  const base = "# T\n\npara one\n\npara two\n\npara three\n";

  it("B1a: the original publishes again between preview and Take: 'take the original's for that passage' replaces a passage never shown", async () => {
    pageNow = { [PATH]: "# T\n\nOWNER ONE\n\nOWNER TWO\n\npara three\n" };
    // Preview: the original changed paragraph one only; the person sees OWNER TWO kept either way, and chooses theirs.
    original(base, "# T\n\nTHEIR ONE\n\npara two\n\npara three\n", "2".repeat(40));
    const seen = await updateDifference("pkg-copy", KEY);
    expect(seen).toMatchObject({ kind: "choose", whole: false });
    expect(seen!.kind === "choose" && seen!.takeTheirs).toContain("OWNER TWO");
    // The original publishes again (paragraph two too) before the person presses Take with the form they saw.
    original(base, "# T\n\nTHEIR ONE\n\nTHEIR TWO\n\npara three\n", "3".repeat(40));
    const d = await takeUpdates("pkg-copy", "me", [KEY], { [KEY]: "theirs" }, { [KEY]: seen!.version! });
    const f = queued()?.files[0];
    // Either nothing written (asked again) or the owner's paragraph two, never shown as at stake, survives.
    expect(f === undefined || f.text.includes("OWNER TWO"), JSON.stringify({ d, text: f?.text })).toBe(true);
  });

  it("B1b: the merge base can't be read for a moment at Take: a passage choice becomes a whole-page replacement", async () => {
    pageNow = { [PATH]: "# T\n\nOWNER ONE\n\npara two\n\nOWNER THREE\n" };
    original(base, "# T\n\nTHEIR ONE\n\npara two\n\npara three\n", "4".repeat(40));
    const seen = await updateDifference("pkg-copy", KEY);
    expect(seen).toMatchObject({ kind: "choose", whole: false });
    expect(seen!.kind === "choose" && seen!.takeTheirs).toContain("OWNER THREE");
    failBlob = BASE_BLOB; // GitHub busy for a moment; the copy's history doesn't hold the original's base text
    const d = await takeUpdates("pkg-copy", "me", [KEY], { [KEY]: "theirs" }, { [KEY]: seen!.version! });
    const f = queued()?.files[0];
    expect(f === undefined || f.text.includes("OWNER THREE"), JSON.stringify({ d, text: f?.text })).toBe(true);
  });
});

describe("audit5 B2 (MEDIUM): Accept's 'Take theirs for that passage' becomes 'their whole page' when the base read fails", () => {
  it("the suggestion's base (proved by the record) can't be read for a moment at Accept: the owner's other edit is lost", async () => {
    const base = "# T\n\npara one\n\npara two\n\npara three\n";
    const now = "# T\n\nOWNER ONE\n\npara two\n\nOWNER THREE\n";
    const theirs = "# T\n\nTHEIR ONE\n\npara two\n\npara three\n";
    pageNow = { [PATH]: now };
    atCommit = { c0: { [PATH]: base } };
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: PATH, baseVersion: V(base), baseProof: "record", text: theirs }] }] }
      : text.includes("from public.doc_versions") ? { rows: [{ commit_sha: "c0" }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    // What the Suggestions page showed: a passage choice, OWNER THREE kept either way.
    const { planSuggestion } = await import("./upstream");
    const shown = await planSuggestion("pkg-A", [{ path: PATH, baseVersion: V(base), baseProof: "record", text: theirs }]);
    expect(shown![0]!.plan).toMatchObject({ kind: "overlap" });
    failCommit = "c0"; // the base's commit can't be read for a moment at Accept
    const d = await acceptSuggestion("pkg-A", "me", ID, { [PATH]: "theirs" }, { [PATH]: V(now) });
    const f = queued()?.files[0];
    expect(f === undefined || f.text.includes("OWNER THREE"), JSON.stringify({ d, text: f?.text })).toBe(true);
  });
});

describe("audit5 B3 (LOW): Accept's message says their version was taken when it was only kept as the other version", () => {
  it("a whole-page 'take theirs' on a page saved since, whose seen version isn't in history, is queued against no version", async () => {
    const seen = "# T\n\nwhat the owner saw\n";
    const now = "# T\n\nsaved since by a co-author\n";
    pageNow = { [PATH]: now };
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: PATH, baseVersion: "0".repeat(64), text: "# T\n\ntheirs\n" }] }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    const d = await acceptSuggestion("pkg-A", "me", ID, { [PATH]: "theirs" }, { [PATH]: V(seen) });
    // Superseded by blind round 3 P1 (2026-11-07): a page changed since it was seen is never queued at all; nothing is
    // written and the person looks again, so nothing can claim their version was taken.
    expect(queued()).toBeNull();
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you looked/) });
    expect(d.message).not.toMatch(/with their version/);
  });
});

describe("audit5 verified sound: a posted page version can't make Accept or Take overwrite newer text", () => {
  const base = "# T\n\npara one\n\npara two\n\npara three\n";
  const theirs = "# T\n\nTHEIR ONE\n\nTHEIR TWO\n\npara three\n";
  const P1 = "# T\n\nOWNER ONE\n\npara two\n\npara three\n";
  const P2 = "# T\n\nOWNER ONE\n\nCO-AUTHOR TWO\n\npara three\n";
  const acceptAnswer = (versions: Record<string, string>) => (text: string, params: unknown[]) =>
    (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: PATH, baseVersion: V(base), baseProof: "record", baseText: base, text: theirs }] }] }
    : text.includes("from public.doc_versions") ? { rows: versions[`${params[1]}@${params[2]}`] ? [{ commit_sha: versions[`${params[1]}@${params[2]}`] }] : [] }
    : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
    : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };

  it("Accept: an older version in history is planned on and queued as the base (the committer's version rule then meets the newer save)", async () => {
    pageNow = { [PATH]: P2 };
    atCommit = { c1: { [PATH]: P1 } };
    answer = acceptAnswer({ [`${PATH}@${V(P1)}`]: "c1" });
    // Superseded by blind round 3 P1: instead of being queued on P1 (and kept beside the newer save), the Accept
    // writes nothing and asks again; the newer save is untouched either way.
    const d = await acceptSuggestion("pkg-A", "me", ID, { [PATH]: "theirs" }, { [PATH]: V(P1) });
    expect(queued()).toBeNull();
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you looked/) });
  });

  it("Accept: a version of another page, or not in history, plans on the page now and never takes theirs for a passage", async () => {
    pageNow = { [PATH]: P2 };
    atCommit = { c9: { "study-guide/other.md": P1 } };
    answer = acceptAnswer({ [`study-guide/other.md@${V(P1)}`]: "c9" });
    // Superseded by blind round 3 P1: a seen version that isn't the page now writes nothing (the newer text stays).
    await acceptSuggestion("pkg-A", "me", ID, { [PATH]: "theirs" }, { [PATH]: V(P1) });
    expect(queued()).toBeNull();
  });

  it("Take: a version not in this page's history leaves the page asking, nothing written", async () => {
    pageNow = { [PATH]: P2 };
    original(base, theirs, "7".repeat(40));
    const d = await takeUpdates("pkg-copy", "me", [KEY], { [KEY]: "theirs" }, { [KEY]: V("forged\n") });
    expect(queued()).toBeNull();
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/needs your choice/) });
  });

  it("Take: a tampered 'theirs' for a page whose plan is clean is ignored (only a passage shown can be chosen)", async () => {
    pageNow = { [PATH]: "# T\n\npara one\n\npara two\n\nOWNER THREE\n" };
    original(base, theirs, "8".repeat(40));
    const d = await takeUpdates("pkg-copy", "me", [KEY], { [KEY]: "theirs" }, {});
    expect(queued()!.files[0]!.text).toBe("# T\n\nTHEIR ONE\n\nTHEIR TWO\n\nOWNER THREE\n");
    expect(d.message).toMatch(/own changes elsewhere in that page are kept/);
    expect(d.message).not.toMatch(/took the original's/);
  });
});
