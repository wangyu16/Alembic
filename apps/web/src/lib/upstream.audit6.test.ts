/** Audit round 6 (adversarial) of the E4 write paths after 6139cf6. Failing `it`s are findings (harness from upstream.test.ts). */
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
/** The original's published settings (its chapters and their titles). */
let originalManifest = JSON.stringify({ license: "CC-BY-4.0" });
/** Blobs of the original's public repository by id (older versions included). */
const blobs = new Map<string, Uint8Array>();
let treeCalls = 0;
const copyClient = {
  getBlob: async (_c: unknown, sha: string) => blobs.get(sha) ?? new TextEncoder().encode(NEW),
  getFileAtRef: async () => originalManifest,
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
/** Pages deleted from the copy (read as missing). */
const deleted = new Set<string>();
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ client: copyRepoClient, owner: "me", name: "mine", repo: { head: async () => "h".repeat(40), readFile: async (_r: string, p: string) => (p === "alembic.json" ? copyManifest : deleted.has(p) ? null : pageNow[p] ?? "my version\n") } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
let jobRefusal: string | null = null;
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => jobRefusal }));


let pkgRow: Record<string, unknown> = { public_repo: { owner: "orig", name: "orig-pub" } };
const { takeUpdates, keepMine, acceptSuggestion, updateDifference, addOriginalChapter, newPages } = await import("./upstream");
const { sha256Text, chapterPartPath, chapterPartText, CHAPTER_PARTS, addChapters } = await import("@alembic/package-ops");
const { gitBlobSha } = await import("@alembic/github-bridge");
const { WorkingManifestV3Schema: ManifestSchema } = await import("@alembic/package-contract");

const NEW = "the original's new text\n";
const V = sha256Text;
const linkRow = () => ({ upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence: "CC-BY-4.0", archived: false, public_repo: { owner: "orig", name: "orig-pub" } });
const queued = () => queries.filter((q) => q.text.includes("queue_insert")).map((q) => ({ kind: q.params[1], payload: JSON.parse(q.params[3] as string) as { files: Array<{ path: string; text: string; baseVersion: string | null }>; op?: unknown } }));

beforeEach(() => {
  queries.length = 0; failOn = null;
  copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
  originalManifest = JSON.stringify({ license: "CC-BY-4.0" });
  pkgRow = { public_repo: { owner: "orig", name: "orig-pub" } };
});

const PART = CHAPTER_PARTS[0]!.part;
const manifest = (units: Array<{ slug: string; title: string }>) => JSON.stringify({ schemaVersion: 3, packageId: "pkg-copy", title: "Copy", license: "CC-BY-4.0", createdAt: "2026-10-27T00:00:00Z",
  publicRepo: { owner: "me", name: "copy-pub" }, privateRepo: { owner: "me", name: "mine" }, chapters: units });
/** One page new in the original (`page`, text `text`); the copy's chapters and, optionally, its own page at that place. Linking flips the page off the new list. */
function setUp(page: string, text: string, opts: { copyUnits: Array<{ slug: string; title: string }>; originalUnits: Array<{ slug: string; title: string }>; copyHas?: string }) {
  const blob = gitBlobSha(new TextEncoder().encode(text));
  blobs.set(blob, new TextEncoder().encode(text));
  copyManifest = manifest(opts.copyUnits);
  originalManifest = JSON.stringify({ license: "CC-BY-4.0", chapters: opts.originalUnits });
  copyTree = new Map(opts.copyHas !== undefined ? [[page, new TextEncoder().encode(opts.copyHas)]] : []);
  pageNow = opts.copyHas !== undefined ? { [page]: opts.copyHas } : {};
  let linked = false;
  let n = 0;
  answer = (q) => {
    if (q.includes("upstream_link_add")) { linked = true; return { rows: [{ upstream_link_add: 1 }] }; }
    if (q.includes("course_role_of")) return { rows: [{ r: "owner" }] };
    if (q.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
    if (q.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
    if (q.includes("upstream_new_pages")) return { rows: linked ? [] : [{ upstream_path: page, blob_sha: blob, version: sha256Text(text), is_binary: false }] };
    if (q.includes("from public.published_files")) return { rows: [{ path: page, blob_sha: blob, version: sha256Text(text) }] };
    if (q.includes("queue_insert")) return { rows: [{ id: `w-${++n}` }] };
    return { rows: [] };
  };
}

describe("audit6 A (MEDIUM): Take of an original's new page over this course's own page ignores the version previewed (P1 gap)", () => {
  const page = chapterPartPath(PART, "gases");
  const theirs = "# Gases\n\nThe original's page.\n";
  it("previewed as the empty starter page (ticked), typed into since: Take replaces the newer writing", async () => {
    const starter = chapterPartText(PART, "Gases", "doc-gases-0001");
    setUp(page, theirs, { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [], copyHas: starter });
    const seen = await updateDifference("pkg-copy", `new:${page}`);
    expect(seen).toMatchObject({ kind: "after", replaced: true, version: V(starter) });
    // A co-author writes in the page before the owner presses Take with the form they saw.
    const typed = starter.replace(/\n*$/, "\n\nA co-author's notes, typed since.\n");
    pageNow = { [page]: typed };
    copyTree = new Map([[page, new TextEncoder().encode(typed)]]);
    const d = await takeUpdates("pkg-copy", "me", [`new:${page}`], {}, { [`new:${page}`]: seen!.version! });
    const f = queued()[0]?.payload.files.find((x) => x.path === page);
    expect(f === undefined, JSON.stringify({ d, f })).toBe(true); // a page changed since the preview: nothing written for it
  });
});

describe("audit6 B (MEDIUM): 'Add the chapter' leaves pages behind when its second step fails, and is never offered again", () => {
  it("the chapter's queue row can't be inserted: the person is told to try again, but the pages are already queued and linked", async () => {
    const page = chapterPartPath(PART, "kinetics");
    setUp(page, "# Kinetics\n\nRates.\n", { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [{ slug: "kinetics", title: "Kinetics" }] });
    failOn = /smallint/; // SqlQueueStore.insert (the courseop) fails for a moment; enqueueSync's insert doesn't use it
    const d = await addOriginalChapter("pkg-copy", "me", "kinetics");
    expect(d.ok).toBe(false);
    failOn = null;
    const again = await addOriginalChapter("pkg-copy", "me", "kinetics");
    // Either the first refusal wrote nothing, or trying again finishes the chapter.
    const pagesQueued = queued().some((q) => q.kind !== "courseop" && q.payload.files?.some((f) => f.path === page));
    expect(!pagesQueued || again.ok, JSON.stringify({ d, again, pagesQueued })).toBe(true);
  });
});

describe("audit6 C (LOW): a second click on 'Add the chapter' queues the chapter twice; the op re-derives its place from the title", () => {
  it("two clicks at once: two addChapters rows", async () => {
    const page = chapterPartPath(PART, "kinetics");
    setUp(page, "# Kinetics\n\nRates.\n", { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [{ slug: "kinetics", title: "Kinetics" }] });
    await Promise.all([addOriginalChapter("pkg-copy", "me", "kinetics"), addOriginalChapter("pkg-copy", "me", "kinetics")]);
    const ops = queued().filter((q) => q.kind === "courseop");
    expect(ops.length).toBeLessThanOrEqual(1);
  });
  it("the queued op carries only the title: run after the chapter exists, it adds an empty 'kinetics-2'", () => {
    const m = ManifestSchema.parse(JSON.parse(manifest([{ slug: "gases", title: "Gases" }, { slug: "kinetics", title: "Kinetics" }])));
    // Fixed by giving the op the chapter's place (audit round 6 C): a late or second op adds nothing.
    const r = addChapters(m, ["Kinetics"], { slugs: ["kinetics"] });
    // What a second (or late) addChapters op does: a second chapter, not the one the pages were written for.
    expect(r.added).toEqual([]);
  });
});

describe("audit6 D (LOW): 'add a chapter with that title by hand' is a dead end when the original's place differs", () => {
  it("after following the advice, the chapter's pages are still not offered and Add still refuses", async () => {
    const page = chapterPartPath(PART, "kinetics");
    setUp(page, "# K\n", { copyUnits: [], originalUnits: [{ slug: "kinetics", title: "Chemical Kinetics" }] });
    const d = await addOriginalChapter("pkg-copy", "me", "kinetics");
    // Fixed (audit round 6 D): added at the original's own place under its title, so there is no advice to follow.
    expect(d).toMatchObject({ ok: true });
    expect(queued().find((q) => q.kind === "courseop")!.payload.op).toMatchObject({ titles: ["Chemical Kinetics"], slugs: ["kinetics"] });
    queries.length = 0;
    // The person adds "Chemical Kinetics" by hand: it gets the place its title gives.
    const m = ManifestSchema.parse(JSON.parse(manifest([])));
    const hand = addChapters(m, ["Chemical Kinetics"]).added[0]!;
    setUp(page, "# K\n", { copyUnits: [hand], originalUnits: [{ slug: "kinetics", title: "Chemical Kinetics" }] });
    const r = await newPages("pkg-copy");
    expect(r!.addable.some((p) => p.upstream_path === page) || (await addOriginalChapter("pkg-copy", "me", "kinetics")).ok, JSON.stringify({ hand, missing: r!.missing })).toBe(true);
  });
});

describe("audit6 E (LOW): Accept decides the suggestion before checking that the page is the one previewed", () => {
  const PATH = "study-guide/t.md";
  const ID = "11111111-1111-4111-8111-111111111111";
  it("a stale preview: 'accepted' is recorded (Needs-you item churned, the sender's list says accepted) and then reopened", async () => {
    const base = "# T\n\none\n";
    const seen = "# T\n\nseen\n";
    const now = "# T\n\nsaved since\n";
    pageNow = { [PATH]: now };
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: PATH, baseVersion: V(base), baseText: base, text: "# T\n\ntheirs\n" }] }] }
      : text.includes("course_role_of") ? { rows: [{ r: "owner" }] } : { rows: [] };
    const d = await acceptSuggestion("pkg-A", "me", ID, { [PATH]: "theirs" }, { [PATH]: V(seen) });
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you looked/) });
    expect(queries.some((q) => q.text.includes("'accepted'")), "the suggestion was marked accepted before the check").toBe(false);
  });
});

describe("audit6 F (LOW): Accept writes a page that was deleted since the preview", () => {
  const PATH = "study-guide/t.md";
  const ID = "11111111-1111-4111-8111-111111111112";
  it("previewed at a version (v: posted), deleted since: Accept re-adds it instead of asking again", async () => {
    const base = "# T\n\none\n";
    const seen = "# T\n\nthe owner's page\n";
    pageNow = {}; // deleted since the preview (the harness reads a missing page as "my version\n": make it null)
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: PATH, baseVersion: V(base), baseText: base, text: "# T\n\ntheirs\n" }] }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] } : { rows: [] };
    deleted.add(PATH);
    const d = await acceptSuggestion("pkg-A", "me", ID, "theirs", { [PATH]: V(seen) });
    deleted.delete(PATH);
    expect(queued().length, JSON.stringify(d)).toBe(0);
  });
});

describe("audit6 G (LOW): Take after a 'Keep mine' recorded before 6139cf6 (no blob for the declined version) turns a passage choice into a whole page", () => {
  it("offer baseline V1 with the adaptation's blob (Keep mine kept it), merge base V0: Take asks for the whole page", async () => {
    const PATH = "study-guide/t.md";
    const V0 = "# T\n\nIntro.\n\nMiddle.\n\nBody.\n";
    const V1 = "# T\n\nIntro.\n\nMiddle, the original's.\n\nBody.\n";           // declined with Keep mine (before 6139cf6)
    const V2 = "# T\n\nIntro.\n\nMiddle, the original's.\n\nBody, updated.\n";   // new now: Body only
    const mine = "# T\n\nIntro, my typo fix.\n\nMiddle.\n\nBody.\n";
    blobs.set("0".repeat(40), new TextEncoder().encode(V0));
    blobs.set("2".repeat(40), new TextEncoder().encode(V2));
    pageNow = { [PATH]: mine };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      // Keep mine before 6139cf6 moved upstream_version to V1 and left upstream_blob at the adaptation's blob (coalesce).
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: PATH, local_path: PATH, upstream_version: V(V1), local_version: V(V0), is_binary: false, removed_noticed: false, upstream_blob: "0".repeat(40), merge_version: V(V0), merge_blob: "0".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:t", upstream_path: PATH, local_path: PATH, is_binary: false, change: "changed", upstream_version: V(V2), taking: false }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: PATH, blob_sha: "2".repeat(40), version: V(V2) }] };
      return { rows: [] };
    };
    const d = await updateDifference("pkg-copy", "uid:t");
    // Before 6139cf6 this combined from the proven merge base (V0) with no question; now: "choose which page to keep".
    expect(d!.kind === "choose" && d!.whole, JSON.stringify(d)).toBe(false);
  });
});

describe("audit6 H (LOW): Keep mine declines the version current at the click, not the one shown", () => {
  it("the original publishes again between 'see the difference' and Keep mine: the unseen change is recorded as declined", async () => {
    const PATH = "study-guide/t.md";
    const V0 = "# T\n\nA.\n\nB.\n";
    const V1 = "# T\n\nA, theirs.\n\nB.\n";
    const V2 = "# T\n\nA, theirs.\n\nB, theirs (never shown).\n";
    let pub = { blob: "1".repeat(40), text: V1 };
    blobs.set("0".repeat(40), new TextEncoder().encode(V0));
    blobs.set("1".repeat(40), new TextEncoder().encode(V1));
    blobs.set("2".repeat(40), new TextEncoder().encode(V2));
    pageNow = { [PATH]: "# T\n\nA, mine.\n\nB.\n" };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: PATH, local_path: PATH, upstream_version: V(V0), local_version: V(V0), is_binary: false, removed_noticed: false, upstream_blob: "0".repeat(40), merge_version: V(V0), merge_blob: "0".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:t", upstream_path: PATH, local_path: PATH, is_binary: false, change: "changed", upstream_version: V(pub.text), taking: false }] };
      if (text.includes("published_files")) return { rows: [{ path: PATH, blob_sha: pub.blob, version: V(pub.text) }] };
      return { rows: [] };
    };
    const shown = await updateDifference("pkg-copy", "uid:t");
    expect(shown).toMatchObject({ kind: "choose" });
    pub = { blob: "2".repeat(40), text: V2 }; // published again before the click
    // Fixed (audit round 6 H): the list posts the version it showed; a newer one is never declined unseen, it asks again.
    const d = await keepMine("pkg-copy", "me", ["uid:t"], { "uid:t": V(V1) });
    const set = queries.filter((q) => q.text.includes("upstream_baseline_set")).map((q) => JSON.parse(q.params[2] as string))[0];
    expect(set === undefined || set[0].upstreamVersion === V(V1), "declined a version never shown").toBe(true);
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/again since you looked/) });
  });
});
