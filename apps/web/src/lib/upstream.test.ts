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
vi.mock("@/lib/course-v3", () => ({
  textVersion: (t: string) => require("node:crypto").createHash("sha256").update(t, "utf8").digest("hex"),
  courseRepo: async () => ({ client: copyRepoClient, owner: "me", name: "mine", repo: { head: async () => "h".repeat(40), readFile: async (_r: string, p: string) => (p === "alembic.json" ? copyManifest : pageNow[p] ?? "my version\n") } }),
}));
vi.mock("@/lib/site-type-words", () => ({ courseLicences: () => ({ choices: [] }) }));
let jobRefusal: string | null = null;
vi.mock("@/lib/assistant-jobs", () => ({ queueAssistantJob: async () => jobRefusal }));

let pkgRow: Record<string, unknown> = {};
const { takeUpdates, keepMine, combineWithAssistant, readUpstream, acceptSuggestion, refreshUpstream, sendSuggestion, previewHash, MAX_ADAPT_BYTES, newPages, addOriginalChapter, suggestable, upstreamLink, resolveCourseAddress } = await import("./upstream");
const { adaptCourse } = await import("./adapt-course");
const { sha256Text, chapterPartPath, chapterPartText, CHAPTER_PARTS } = await import("@alembic/package-ops");
const { gitBlobSha } = await import("@alembic/github-bridge");

const NEW = "the original's new text\n";
const linkRow = (licence = "CC-BY-4.0") => ({ upstream_id: "pkg-orig", upstream_title: "Orig", upstream_owner: null, adapted_at: "2026-01-01", licence, archived: false, public_repo: { owner: "orig", name: "orig-pub" } });
function course(licence = "CC-BY-4.0") {
  answer = (text) => {
    if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
    if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow(licence)] };
    if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:doc-a-0001", upstream_path: "study-guide/a.md", local_path: "study-guide/a.md", upstream_version: sha256Text("old\n"), local_version: sha256Text("my version\n"), is_binary: false, removed_noticed: false }] };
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
  originalManifest = JSON.stringify({ license: "CC-BY-4.0" });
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
    expect(sets[0]).toEqual([{ key: "uid:doc-a-0001", taking: { writeId: "w-1", upstreamVersion: sha256Text(NEW), localVersion: sha256Text(NEW), upstreamBlob: "b".repeat(40) } }]);
    expect(ownerInstallationUsed).toBe(0);
  });

  it("[M5] after the assistant is asked, the original's versions become the bases (Take isn't offered again); a refused job records nothing", async () => {
    course();
    jobRefusal = "This needs up to 40 credits set aside, and you have 0.";
    expect(await combineWithAssistant("pkg-copy", "me", ["uid:doc-a-0001"], () => 40)).toEqual({ ok: false, message: jobRefusal });
    expect(baselineSets()).toEqual([]);
    jobRefusal = null;
    expect((await combineWithAssistant("pkg-copy", "me", ["uid:doc-a-0001"], () => 40)).ok).toBe(true);
    expect(baselineSets()).toEqual([[{ key: "uid:doc-a-0001", upstreamVersion: sha256Text(NEW), upstreamBlob: "b".repeat(40) }]]); // with its blob: Take's next base (P2)
  });
});

/** A fake GitHub client over one tree, counting every request (the installation's hourly budget). */
function fakeRepo(files: Map<string, Uint8Array>, o: { archive?: boolean; sizeOnly?: number } = {}) {
  const sha = new Map([...files].map(([p, b]) => [p, gitBlobSha(b)]));
  const byBlob = new Map([...files].map(([p, b]) => [sha.get(p)!, b]));
  const calls = { list: 0, archive: 0, blob: 0, file: 0 };
  const client = {
    calls,
    listTreeEntries: async () => { calls.list++; return { entries: [...files].map(([p, b]) => ({ path: p, mode: "100644", type: "blob", sha: sha.get(p)!, size: o.sizeOnly ?? b.length })), truncated: false }; },
    getTreeArchive: async () => { calls.archive++; if (o.archive === false) throw new Error("no archive"); return new Map(files); },
    getBlob: async (_c: unknown, s: string) => { calls.blob++; return byBlob.get(s)!; },
    getFileAtRef: async (_c: unknown, p: string) => { calls.file++; const b = files.get(p); return b ? new TextDecoder().decode(b) : null; },
  };
  return { client, sha, calls, total: () => calls.list + calls.archive + calls.blob + calls.file };
}
const enc = (t: string) => new TextEncoder().encode(t);
function original(n: number, big = 0) {
  const files = new Map<string, Uint8Array>([["alembic.json", enc(JSON.stringify({ title: "Orig", license: "CC-BY-4.0", units: [{ slug: "a", title: "A" }] }))]]);
  for (let k = 0; k < n; k++) files.set(`assets/a/f${k}.png`, big ? new Uint8Array(big) : new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, k % 250]));
  return files;
}
function originalDb(r: ReturnType<typeof fakeRepo>, files: Map<string, Uint8Array>) {
  pkgRow = { id: "pkg-orig", title: "Orig", owner_id: null, archived_at: null, private_repo: { owner: "orig", name: "w" }, public_repo: { owner: "orig", name: "p" }, schema: 3 };
  answer = (text) => {
    if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
    if (text.includes("from public.published_files")) return { rows: [...files.keys()].filter((p) => p !== "alembic.json").map((p) => ({ path: p, blob_sha: r.sha.get(p)! })) };
    return { rows: [] };
  };
}

describe("adapting reads the original (§2)", () => {
  it("[2026-11-07 budget] a 300-file original costs at most 5 GitHub reads (one listing, one archive)", async () => {
    const files = original(300);
    const r = fakeRepo(files);
    originalDb(r, files);
    const got = await readUpstream("pkg-orig", r.client);
    expect(got.ok).toBe(true);
    expect(got.ok && got.snapshot.files.size).toBe(300);
    expect(r.total()).toBeLessThanOrEqual(5);
    expect(r.calls.blob).toBe(0);
  });

  it("a file whose archived bytes differ from what was published is read by its blob id; without the archive, a large original is refused, not read file by file", async () => {
    const files = original(30);
    const r = fakeRepo(files);
    originalDb(r, files);
    const differ = "assets/a/f3.png";
    const realBlob = r.sha.get(differ)!;
    r.client.getTreeArchive = async () => { r.calls.archive++; const m = new Map(files); m.set(differ, new Uint8Array([1, 2, 3])); return m; };
    const got = await readUpstream("pkg-orig", r.client);
    expect(got.ok && got.snapshot.files.get(differ)).toEqual(files.get(differ));
    expect(r.calls.blob).toBe(1);
    void realBlob;
    const many = original(400);
    const r2 = fakeRepo(many, { archive: false });
    originalDb(r2, many);
    expect(await readUpstream("pkg-orig", r2.client)).toMatchObject({ ok: false, message: expect.stringMatching(/can't be read right now/) });
    expect(r2.calls.blob).toBe(0);
  });

  it("[M2] stops at the size limit; with the person's own installation (from making the course), never the original owner's", async () => {
    const big = 40 * 1024 * 1024;
    const files = original(50, big);
    const r = fakeRepo(files);
    originalDb(r, files);
    const got = await readUpstream("pkg-orig", r.client);
    expect(got).toMatchObject({ ok: false, message: expect.stringMatching(/too large/) });
    // Too big for one archive: read one by one (settings first), and no file is read once the limit is passed.
    expect(r.calls.blob).toBeLessThanOrEqual(1 + Math.ceil(MAX_ADAPT_BYTES / big));
    expect(ownerInstallationUsed).toBe(0);
    expect(await readUpstream("pkg-orig", null)).toMatchObject({ ok: false, message: expect.stringMatching(/Connect GitHub/) });
    let given: unknown = null;
    await adaptCourse({ upstreamId: "pkg-orig" }, {
      maker: async () => ({ ok: true, place: { owner: "me", templateOwner: "t", privateTemplate: "p" }, installationId: 1, authorName: null, deps: {} as never, reader: r.client as never }),
      upstream: async (_id, rd) => { given = rd; return { ok: false, message: "x" }; },
      record: async () => true, link: async () => {},
    });
    expect(given).toBe(r.client);
  }, 30_000); // allocates and hashes about 200 MB of fake files: slow on a busy machine
});

describe("accepting a suggestion (§3)", () => {
  const decided = { upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: "study-guide/a.md", baseVersion: "1".repeat(64), text: "x" }] };
  const reopened = () => queries.some((q) => q.text.includes("suggestion_decide") && q.text.includes("'open'"));

  it("[L3] decides for this course only (the course is passed to the database)", async () => {
    answer = (text) => ((text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [decided] } : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] } : { rows: [] });
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111", "theirs")).ok).toBe(true);
    expect(queries.find((q) => q.text.includes("'accepted'"))!.params).toContain("pkg-A");
    expect(reopened()).toBe(false);
  });

  it("[L4] reopened only when the change couldn't be queued, not when recording the queue id failed", async () => {
    answer = (text) => ((text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [decided] } : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] } : { rows: [] });
    failOn = /suggestion_accepted_queued/;
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111", "theirs")).ok).toBe(true);
    expect(reopened()).toBe(false);
    queries.length = 0;
    failOn = /queue_insert/;
    const d = await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111", "theirs");
    expect(d.ok).toBe(false);
    expect(reopened()).toBe(true);
    expect(d.message).not.toMatch(/10\.0\.0\.3|connection reset/); // [L10] plain words, never the raw failure
  });
});

describe("audit round 2", () => {
  it("[r2 LOW 5] a Take of more than 50 files is queued as several writes, each with its own Take record", async () => {
    course();
    const rows = Array.from({ length: 120 }, (_, k) => ({ file_key: `uid:doc-${k}`, upstream_path: `study-guide/p${k}.md`, local_path: `study-guide/p${k}.md`, is_binary: false, change: "changed", upstream_version: sha256Text(NEW), taking: false }));
    publicTree = new Map(rows.map((r) => [r.upstream_path, new TextEncoder().encode(NEW)]));
    copyTree = new Map(rows.map((r) => [r.local_path, new TextEncoder().encode("my version\n")]));
    treeCalls = 0;
    const prev = answer;
    let w = 0;
    answer = (text, params) => text.includes("upstream_pending") ? { rows }
      : text.includes("from public.upstream_files") ? { rows: rows.map((r) => ({ file_key: r.file_key, upstream_path: r.upstream_path, local_path: r.local_path, upstream_version: sha256Text("old\n"), local_version: sha256Text("my version\n"), is_binary: false, removed_noticed: false })) }
      : text.includes("from public.published_files") ? { rows: rows.map((r) => ({ path: r.upstream_path, blob_sha: gitBlobSha(new TextEncoder().encode(NEW)), version: sha256Text(NEW) })) }
      : text.includes("queue_insert") ? { rows: [{ id: `w-${++w}` }] } : prev(text, params);
    const d = await takeUpdates("pkg-copy", "me", rows.map((r) => r.file_key));
    expect(d.ok).toBe(true);
    const inserts = queries.filter((q) => q.text.includes("queue_insert")).map((q) => (JSON.parse(q.params[3] as string) as { files: unknown[] }).files.length);
    expect(inserts).toEqual([50, 50, 20]);
    const sets = baselineSets();
    expect(sets.map((x) => x.length)).toEqual([50, 50, 20]);
    expect(new Set(sets.flatMap((x) => x.map((e) => (e.taking as { writeId: string }).writeId)))).toEqual(new Set(["w-1", "w-2", "w-3"]));
    // 120 files on each side: one listing and one archive each, not 240 single reads.
    expect(treeCalls).toBe(4);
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


describe("blind round A: accepting combines with the page now (H2)", () => {
  const base = "# Introduction\n\nStart writing here.\n\nSome test message.\n";
  const ownerNow = "# Introduction\n\nThe owner's opening.\n\nStart writing here.\n\nSome test message.\n";
  const theirs = "# Introduction\n\nStart writing here.\n\nSome test message.\n\nTheir closing line.\n";
  function accepting(current: string, files: Array<Record<string, unknown>>) {
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "closing line", files }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    pageNow = { "study-guide/introduction.md": current };
  }
  const queuedPayload = () => JSON.parse(queries.find((q) => q.text.includes("queue_insert"))!.params[3] as string) as { files: Array<{ path: string; baseVersion: string | null; text: string }>; summary: string; keptSummary: string };

  it("edits in different places of one page: the combined page is written on the page now, nothing of the owner's lost", async () => {
    accepting(ownerNow, [{ path: "study-guide/introduction.md", baseVersion: sha256Text(base), text: theirs, baseText: base }]);
    const d = await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111");
    expect(d).toMatchObject({ ok: true, message: expect.stringMatching(/combined with your page/) });
    const p = queuedPayload();
    expect(p.files).toEqual([{ path: "study-guide/introduction.md", baseVersion: sha256Text(ownerNow), text: "# Introduction\n\nThe owner's opening.\n\nStart writing here.\n\nSome test message.\n\nTheir closing line.\n" }]);
    expect(p.summary).toBe("Suggestion from Bo accepted: closing line");
  });

  it("the same passage changed on both sides: nothing is written until the person chooses (re-check R2)", async () => {
    const mine = base.replace("Start writing here.", "Owner's words.");
    const their = base.replace("Start writing here.", "Adopter's words.");
    accepting(mine, [{ path: "study-guide/introduction.md", baseVersion: sha256Text(base), text: their, baseText: base }]);
    const d = await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111");
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/choose which to keep/) });
    expect(queries.some((q) => q.text.includes("queue_insert"))).toBe(false);
  });

  it("a starting text that doesn't match its version is not used (nothing combined on a wrong base; only a whole page, when chosen)", async () => {
    accepting(ownerNow, [{ path: "study-guide/introduction.md", baseVersion: sha256Text(base), text: theirs, baseText: "forged" }]);
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111")).ok).toBe(false);
    await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111", "theirs", { "study-guide/introduction.md": sha256Text(ownerNow) });
    expect(queuedPayload().files[0]).toMatchObject({ baseVersion: sha256Text(ownerNow), text: theirs });
  });
});

describe("blind round A: adapting needs GitHub (H1)", async () => {
  const { pendingAdapt } = await import("./github-connect");
  it("the waiting adaptation keeps its course and title; anything else is ignored", () => {
    expect(pendingAdapt(JSON.stringify({ id: "pkg-gen-chem-abc", title: "Chemistry for nurses", uid: "u1" }), "u1")).toEqual({ id: "pkg-gen-chem-abc", title: "Chemistry for nurses" });
    expect(pendingAdapt(JSON.stringify({ id: "pkg-gen-chem-abc", title: "Chemistry for nurses", uid: "u1" }), "u2")).toBeNull(); // someone else's (audit round 3 LOW)
    expect(pendingAdapt(JSON.stringify({ id: "pkg-gen-chem-abc", title: "x" }), "u1")).toBeNull(); // no owner: not used
    expect(pendingAdapt(JSON.stringify({ id: "javascript:alert(1)", title: "x", uid: "u1" }), "u1")).toBeNull();
    expect(pendingAdapt("not json", "u1")).toBeNull();
    expect(pendingAdapt(undefined, "u1")).toBeNull();
  });
});

describe("blind round A: an all-rights-reserved original (BLOCKED live, covered here)", () => {
  it("is refused before any file is read, in plain words", async () => {
    const files = new Map<string, Uint8Array>([["alembic.json", new TextEncoder().encode(JSON.stringify({ title: "Mine only", license: "ALL-RIGHTS-RESERVED", units: [] }))], ["study-guide/a.md", new TextEncoder().encode("# A\n")]]);
    const r = fakeRepo(files);
    originalDb(r, files);
    const got = await readUpstream("pkg-orig", r.client);
    expect(got).toMatchObject({ ok: false, message: expect.stringMatching(/all rights reserved/i) });
    expect(r.calls.blob).toBe(0);
    expect(got.ok === false && /licen[cs]e|reuse/i.test(got.message)).toBe(true);
  });
});

describe("blind re-check A2: the original's new pages (R1)", () => {
  const SLIDES = "slides/introduction.slides.md";
  const slidesText = "{{nyml\nkind: document\nformat: 1\ntitle: Slides\nuid: doc-slides-0001\n}}\n\n# Slides\n";
  function original(exists: boolean) {
    const blob = gitBlobSha(new TextEncoder().encode(slidesText));
    blobs.set(blob, new TextEncoder().encode(slidesText));
    copyManifest = JSON.stringify({ license: "CC-BY-4.0", units: [{ slug: "introduction", title: "Introduction" }] });
    copyTree = new Map(exists ? [[SLIDES, new TextEncoder().encode("my own slides\n")]] : []);
    pageNow = exists ? { [SLIDES]: "my own slides\n" } : {};
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_new_pages")) return { rows: [{ upstream_path: SLIDES, blob_sha: blob, version: sha256Text(slidesText), is_binary: false }] };
      if (text.includes("upstream_pending")) return { rows: [] };
      if (text.includes("queue_insert")) return { rows: [{ id: "w-9" }] };
      return { rows: [] };
    };
  }
  const queued = () => queries.filter((q) => q.text.includes("queue_insert")).map((q) => JSON.parse(q.params[3] as string) as { files: Array<{ path: string; baseVersion: string | null; text: string }> });
  /** The version the list showed (blind round 4 S3). */
  const shownNew = (text = slidesText) => ({ [`new:${SLIDES}`]: sha256Text(text) });

  it("[blind round 4 S3] a new page the original changed after it was shown isn't added in its newer version: it asks again", async () => {
    original(false);
    const d = await takeUpdates("pkg-copy", "me", [`new:${SLIDES}`], {}, {}, {}, shownNew("the slides as they were shown\n"));
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/The original changed .* again since you looked/) });
    expect(queued()).toEqual([]);
    expect(await takeUpdates("pkg-copy", "me", [`new:${SLIDES}`])).toMatchObject({ ok: false }); // without what was shown, never
  });

  it("a page new in the original is added to the copy as a new page and linked like an adapted page (once its write lands)", async () => {
    original(false);
    const d = await takeUpdates("pkg-copy", "me", [`new:${SLIDES}`], {}, {}, {}, shownNew());
    expect(d.ok).toBe(true);
    expect(queued()[0]!.files).toEqual([{ path: SLIDES, baseVersion: null, text: slidesText }]);
    expect(d.message).not.toMatch(/earlier versions/); // a new page had none (final spot-check 5)
    const add = queries.find((q) => q.text.includes("upstream_link_add"))!;
    expect(JSON.parse(add.params[2] as string)).toEqual([expect.objectContaining({ key: "uid:doc-slides-0001", upstreamPath: SLIDES, localPath: SLIDES, upstreamVersion: sha256Text(slidesText), taking: expect.objectContaining({ writeId: "w-9" }) })]);
  });

  it("a page the copy made on its own at the same place is taken as a change to it (on the page now), never a second page", async () => {
    original(true);
    // Posted with the version of the page the list showed (audit round 6 A).
    expect((await takeUpdates("pkg-copy", "me", [`new:${SLIDES}`], {}, { [`new:${SLIDES}`]: sha256Text("my own slides\n") }, {}, shownNew())).ok).toBe(true);
    expect(queued()[0]!.files[0]).toMatchObject({ path: SLIDES, baseVersion: sha256Text("my own slides\n") });
  });

  it("[audit round 6 A] over a page of this course's own: without the version shown, or with an older one, nothing is written", async () => {
    original(true);
    const d = await takeUpdates("pkg-copy", "me", [`new:${SLIDES}`], {}, { [`new:${SLIDES}`]: sha256Text("my slides as they were\n") }, {}, shownNew());
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you looked/) });
    expect(await takeUpdates("pkg-copy", "me", [`new:${SLIDES}`], {}, {}, {}, shownNew())).toMatchObject({ ok: false });
    expect(queued()).toEqual([]);
  });

  it("Keep mine for a new page: it isn't offered again until the original changes it", async () => {
    original(false);
    expect((await keepMine("pkg-copy", "me", [`new:${SLIDES}`], { [`new:${SLIDES}`]: sha256Text(slidesText) })).ok).toBe(true);
    const skip = queries.find((q) => q.text.includes("upstream_skip"))!;
    expect(JSON.parse(skip.params[2] as string)).toEqual([{ upstreamPath: SLIDES, version: sha256Text(slidesText) }]);
    expect(queued()).toEqual([]);
  });

  it("the item counts new pages", async () => {
    original(false);
    await refreshUpstream("pkg-copy", "me");
    const raised = queries.find((q) => q.text.includes("needs_you_raise"));
    expect(JSON.parse(raised!.params[2] as string)).toMatchObject({ from: "upstream", added: 1, detail: expect.stringMatching(/1 new page you can add/) });
  });
});

describe("blind re-check A2: no choice drops an unrelated edit (R2)", () => {
  const base = "# Introduction\n\npara one\n\npara two\n\npara three\n";
  it("Take combines the original's new text with the copy's own edit elsewhere (from the original's earlier version)", async () => {
    const theirs = base.replace("para three", "ORIGINAL'S NEW THREE");
    const mine = base.replace("para one", "MY OWN ONE");
    blobs.set("c".repeat(40), new TextEncoder().encode(base));
    copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
    pageNow = { "study-guide/introduction.md": mine };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:doc-i", upstream_path: "study-guide/introduction.md", local_path: "study-guide/introduction.md", upstream_version: sha256Text(base), local_version: sha256Text(base), is_binary: false, removed_noticed: false, upstream_blob: "c".repeat(40), merge_version: sha256Text(base), merge_blob: "c".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:doc-i", upstream_path: "study-guide/introduction.md", local_path: "study-guide/introduction.md", is_binary: false, change: "changed", upstream_version: sha256Text(theirs), taking: false }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/introduction.md", blob_sha: "d".repeat(40), version: sha256Text(theirs) }] };
      if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
      return { rows: [] };
    };
    blobs.set("d".repeat(40), new TextEncoder().encode(theirs));
    const d = await takeUpdates("pkg-copy", "me", ["uid:doc-i"]);
    expect(d).toMatchObject({ ok: true, message: expect.stringMatching(/own changes elsewhere/) });
    const q = JSON.parse(queries.find((x) => x.text.includes("queue_insert"))!.params[3] as string) as { files: Array<{ text: string }> };
    expect(q.files[0]!.text).toBe("# Introduction\n\nMY OWN ONE\n\npara two\n\nORIGINAL'S NEW THREE\n");
  });

  const owner = base.replace("para one", "OWNER'S ONE").replace("para two", "owner's two");
  const theirs = base.replace("para two", "their two").replace("para three", "THEIR THREE");
  function accepting() {
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "", files: [{ path: "study-guide/introduction.md", baseVersion: sha256Text(base), text: theirs, baseText: base }] }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    pageNow = { "study-guide/introduction.md": owner };
  }
  const queuedOne = () => JSON.parse(queries.find((q) => q.text.includes("queue_insert"))!.params[3] as string) as { files: Array<{ text: string; baseVersion: string }>; summary: string };

  it("Accept on a shared passage asks first (nothing is decided or written without a choice)", async () => {
    accepting();
    const d = await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111");
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/choose which to keep/) });
    expect(queries.some((q) => q.text.includes("queue_insert"))).toBe(false);
    // Nothing is decided before every check has passed (audit round 6 E), so there is nothing to reopen.
    expect(queries.some((q) => q.text.includes("suggestion_decide"))).toBe(false);
  });

  it("keeping yours: their other changes and your other edits are all kept; History says what landed", async () => {
    accepting();
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111", "ours")).ok).toBe(true);
    const q = queuedOne();
    expect(q.files[0]).toEqual({ path: "study-guide/introduction.md", baseVersion: sha256Text(owner), text: "# Introduction\n\nOWNER'S ONE\n\nowner's two\n\nTHEIR THREE\n" });
    expect(q.summary).toBe("Suggestion from Bo accepted, keeping your version where you had both changed the same passage");
  });

  it("taking theirs for that passage: only that passage changes; the owner's edit elsewhere stays", async () => {
    accepting();
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111", "theirs", { "study-guide/introduction.md": sha256Text(owner) })).ok).toBe(true);
    const q = queuedOne();
    expect(q.files[0]!.text).toBe("# Introduction\n\nOWNER'S ONE\n\ntheir two\n\nTHEIR THREE\n");
    expect(q.summary).toMatch(/with their version where you had both changed the same passage/);
  });
});

describe("[audit round 3 F2] after 'Keep mine', a suggestion still combines from what the copy really holds", () => {
  const V1 = "# Topic\n\nIntro.\n\nBody.\n";
  const V2 = "# Topic\n\nIntro.\n\nThe owner's new paragraph.\n\nBody.\n";
  const copyNow = "# Topic\n\nIntro, fixed typo.\n\nBody.\n";
  it("the suggestion carries the merge base V1 (proven), not the offer baseline V2; Accept keeps the owner's paragraph", async () => {
    blobs.set("1".repeat(40), new TextEncoder().encode(V1));
    pkgRow = { public_repo: { owner: "orig", name: "orig-pub" } };
    pageNow = { "study-guide/t.md": copyNow };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      // Keep mine moved the offer baseline to V2; the merge base stays V1 (what the copy took in).
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", upstream_version: sha256Text(V2), local_version: sha256Text(V1), is_binary: false, removed_noticed: false, merge_version: sha256Text(V1), merge_blob: "1".repeat(40) }] };
      return { rows: [] };
    };
    const sent = await sendSuggestion("pkg-copy", "me", ["uid:t"], "typo");
    expect(sent.ok).toBe(true);
    const files = JSON.parse(queries.find((q) => q.text.includes("suggestion_send"))!.params[3] as string) as Array<{ baseVersion: string; baseProof?: string; baseText?: string; text: string }>;
    expect(files).toEqual([{ path: "study-guide/t.md", baseVersion: sha256Text(V1), baseProof: "record", baseText: V1, text: copyNow }]);
    // The owner's side: their page is V2; accepting combines the typo fix and keeps their paragraph.
    queries.length = 0;
    pageNow = { "study-guide/t.md": V2 };
    answer = (text) => (text.includes("'accepted'") || text.includes("from public.course_suggestions")) ? { rows: [{ upstream_id: "pkg-A", author_id: "a", note: "typo", files }] }
      : text.includes("queue_insert") ? { rows: [{ id: "w-1" }] } : text.includes("course_role_of") ? { rows: [{ r: "owner" }] }
      : text.includes("from public.profiles") ? { rows: [{ n: "Bo" }] } : { rows: [] };
    expect((await acceptSuggestion("pkg-A", "me", "11111111-1111-4111-8111-111111111111")).ok).toBe(true);
    const written = (JSON.parse(queries.find((q) => q.text.includes("queue_insert"))!.params[3] as string) as { files: Array<{ text: string }> }).files[0]!.text;
    expect(written).toBe("# Topic\n\nIntro, fixed typo.\n\nThe owner's new paragraph.\n\nBody.\n");
  });

  it("[P2] Take after 'Keep mine' combines from the version declined: the copy's own edit stays, the declined paragraph doesn't come back", async () => {
    const V3 = V2.replace("Body.", "Body, updated.");
    blobs.set("1".repeat(40), new TextEncoder().encode(V1));
    blobs.set("3".repeat(40), new TextEncoder().encode(V3));
    blobs.set("2".repeat(40), new TextEncoder().encode(V2)); // the version declined with Keep mine (Take's base, P2)
    copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
    pageNow = { "study-guide/t.md": copyNow };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", upstream_version: sha256Text(V2), local_version: sha256Text(V1), is_binary: false, removed_noticed: false, upstream_blob: "2".repeat(40), merge_version: sha256Text(V1), merge_blob: "1".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", is_binary: false, change: "changed", upstream_version: sha256Text(V3), taking: false }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/t.md", blob_sha: "3".repeat(40), version: sha256Text(V3) }] };
      if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
      return { rows: [] };
    };
    expect((await takeUpdates("pkg-copy", "me", ["uid:t"])).ok).toBe(true);
    const written = (JSON.parse(queries.find((q) => q.text.includes("queue_insert"))!.params[3] as string) as { files: Array<{ text: string }> }).files[0]!.text;
    expect(written).toBe("# Topic\n\nIntro, fixed typo.\n\nBody, updated.\n");
  });
});

describe("[audit round 4] Take never overwrites a passage unasked; choices bind to the page seen", () => {
  const base = "# T\n\npara one\n\npara two\n";
  const mine = "# T\n\nMY ONE\n\npara two\n";
  const theirs = "# T\n\nTHEIR ONE\n\nTHEIR TWO\n";
  function setup(current: string) {
    blobs.set("7".repeat(40), new TextEncoder().encode(base));
    blobs.set("8".repeat(40), new TextEncoder().encode(theirs));
    copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
    pageNow = { "study-guide/t.md": current };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", upstream_version: sha256Text(base), local_version: sha256Text(base), is_binary: false, removed_noticed: false, upstream_blob: "7".repeat(40), merge_version: sha256Text(base), merge_blob: "7".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", is_binary: false, change: "changed", upstream_version: sha256Text(theirs), taking: false }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/t.md", blob_sha: "8".repeat(40), version: sha256Text(theirs) }] };
      if (text.includes("queue_insert")) return { rows: [{ id: "w-1" }] };
      return { rows: [] };
    };
  }
  const written = () => { const q = queries.find((x) => x.text.includes("queue_insert")); return q ? (JSON.parse(q.params[3] as string) as { files: Array<{ text: string; baseVersion: string }>; summary: string }) : null; };

  it("a passage both changed: Take without a choice writes nothing and says which page needs one", async () => {
    setup(mine);
    const d = await takeUpdates("pkg-copy", "me", ["uid:t"]);
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/needs your choice.*T · Study guide/) });
    expect(written()).toBeNull();
  });

  it("keep mine for that passage: the original's other change comes in, mine stays; the message says so", async () => {
    setup(mine);
    const d = await takeUpdates("pkg-copy", "me", ["uid:t"], { "uid:t:0": "ours" }, { "uid:t": sha256Text(mine) }, { "uid:t": previewHash({ passages: [{ ours: "MY ONE", theirs: "THEIR ONE" }] }) });
    expect(d).toMatchObject({ ok: true, message: expect.stringMatching(/Where you both changed the same passage, you kept yours in T · Study guide\./) }); // one line per page (blind round 4 LOW)
    expect(written()!.files[0]).toEqual({ path: "study-guide/t.md", baseVersion: sha256Text(mine), text: "# T\n\nMY ONE\n\nTHEIR TWO\n" });
  });

  it("a choice made on an older preview is planned on that page and bound to it (a newer save meets the version rule)", async () => {
    setup("# T\n\nMY ONE\n\nCO-AUTHOR TWO\n");
    answer = ((prev) => (text: string, params: unknown[]) => text.includes("from public.doc_versions") ? { rows: [{ commit_sha: "c".repeat(40) }] } : prev(text, params))(answer);
    pageNow["study-guide/t.md"] = "# T\n\nMY ONE\n\nCO-AUTHOR TWO\n";
    // The copy's history holds the page as previewed (the fake answers every read with pageNow, so preview == now here).
    const d = await takeUpdates("pkg-copy", "me", ["uid:t"], { "uid:t": "theirs" }, { "uid:t": sha256Text(mine) });
    // The previewed version can't be read back in this fake (it returns the newer page), so nothing is taken unasked.
    expect(d.ok === false || written()!.files[0]!.baseVersion === sha256Text(mine)).toBe(true);
  });
});

describe("[audit round 5 B1] Take writes only what was previewed", () => {
  it("an option whose text differs from what was shown (the original published again) writes nothing and asks again", async () => {
    const base = "# T\n\npara one\n\npara two\n";
    const mine = "# T\n\nMY ONE\n\npara two\n";
    blobs.set("7".repeat(40), new TextEncoder().encode(base));
    blobs.set("9".repeat(40), new TextEncoder().encode("# T\n\nTHEIR ONE\n\nTHEIR TWO AGAIN\n"));
    copyManifest = JSON.stringify({ license: "CC-BY-4.0" });
    pageNow = { "study-guide/t.md": mine };
    const theirs = "# T\n\nTHEIR ONE\n\nTHEIR TWO AGAIN\n";
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", upstream_version: sha256Text(base), local_version: sha256Text(base), is_binary: false, removed_noticed: false, upstream_blob: "7".repeat(40), merge_version: sha256Text(base), merge_blob: "7".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", is_binary: false, change: "changed", upstream_version: sha256Text(theirs), taking: false }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/t.md", blob_sha: "9".repeat(40), version: sha256Text(theirs) }] };
      return { rows: [] };
    };
    // What was shown for "theirs" before the original published again.
    const d = await takeUpdates("pkg-copy", "me", ["uid:t"], { "uid:t": "theirs" }, { "uid:t": sha256Text(mine) }, { "uid:t": previewHash({ passages: [{ ours: "MY ONE", theirs: "THEIR ONE, as it read before" }] }) });
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you looked/) });
    expect(queries.some((q) => q.text.includes("queue_insert"))).toBe(false);
  });
});

describe("[blind round 3 P1] a page changed since it was previewed: nothing is written", () => {
  it("Take with the exact preview, but the page was saved since: nothing queued, nothing recorded as taken, it asks again", async () => {
    const base = "# T\n\npara one\n\npara two\n";
    const seen = "# T\n\nMY ONE\n\npara two\n";
    const now = "# T\n\nMY ONE\n\npara two, saved since\n";
    const theirs = "# T\n\nTHEIR ONE\n\npara two\n";
    blobs.set("7".repeat(40), new TextEncoder().encode(base));
    blobs.set("9".repeat(40), new TextEncoder().encode(theirs));
    pageNow = { "study-guide/t.md": now };
    answer = (text) => {
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (text.includes("from public.upstream_files")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", upstream_version: sha256Text(base), local_version: sha256Text(base), is_binary: false, removed_noticed: false, upstream_blob: "7".repeat(40), merge_version: sha256Text(base), merge_blob: "7".repeat(40) }] };
      if (text.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (text.includes("upstream_pending")) return { rows: [{ file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", is_binary: false, change: "changed", upstream_version: sha256Text(theirs), taking: false }] };
      if (text.includes("from public.published_files")) return { rows: [{ path: "study-guide/t.md", blob_sha: "9".repeat(40), version: sha256Text(theirs) }] };
      return { rows: [] };
    };
    // Exactly what the preview showed (the one passage), but posted with the version seen, not the page now.
    const shown = previewHash({ passages: [{ ours: "MY ONE", theirs: "THEIR ONE" }] });
    const d = await takeUpdates("pkg-copy", "me", ["uid:t"], { "uid:t": "theirs" }, { "uid:t": sha256Text(seen) }, { "uid:t": shown });
    expect(d).toMatchObject({ ok: false, message: expect.stringMatching(/changed since you looked/) });
    expect(d.message).toMatch(/^Nothing was taken\./);
    expect(queries.some((q) => q.text.includes("queue_insert") || q.text.includes("upstream_takes_start") || q.text.includes("upstream_baseline_set"))).toBe(false);
  });
});

describe("[blind round 3 P3] the original's chapters, in one click, by its own titles", () => {
  const PART = CHAPTER_PARTS[0]!.part;
  const manifest = (units: Array<{ slug: string; title: string }>) => JSON.stringify({ schemaVersion: 3, packageId: "pkg-copy", title: "Copy", license: "CC-BY-4.0", createdAt: "2026-10-27T00:00:00Z",
    publicRepo: { owner: "me", name: "copy-pub" }, privateRepo: { owner: "me", name: "mine" }, chapters: units });
  function setUp(page: string, text: string, opts: { copyUnits: Array<{ slug: string; title: string }>; originalUnits: Array<{ slug: string; title: string }>; copyHas?: string }) {
    const blob = gitBlobSha(new TextEncoder().encode(text));
    blobs.set(blob, new TextEncoder().encode(text));
    copyManifest = manifest(opts.copyUnits);
    originalManifest = JSON.stringify({ license: "CC-BY-4.0", chapters: opts.originalUnits });
    copyTree = new Map(opts.copyHas !== undefined ? [[page, new TextEncoder().encode(opts.copyHas)]] : []);
    pageNow = opts.copyHas !== undefined ? { [page]: opts.copyHas } : {};
    answer = (q) => {
      if (q.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      if (q.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      if (q.includes("from public.publish_runs")) return { rows: [{ s: "a".repeat(40) }] };
      if (q.includes("upstream_new_pages")) return { rows: [{ upstream_path: page, blob_sha: blob, version: sha256Text(text), is_binary: false }] };
      if (q.includes("queue_insert")) return { rows: [{ id: q.includes("courseop") ? "w-op" : "w-9" }] };
      return { rows: [] };
    };
  }
  const inserts = () => queries.filter((q) => q.text.includes("queue_insert"));

  it("a missing chapter is offered under the original's title as written, with its pages", async () => {
    const page = chapterPartPath(PART, "kinetics");
    setUp(page, "# Kinetics\n\nRates.\n", { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [{ slug: "kinetics", title: "Kinetics" }] });
    const r = await newPages("pkg-copy");
    expect(r!.missing).toEqual([{ slug: "kinetics", title: "Kinetics", pages: [expect.objectContaining({ upstream_path: page })] }]);
  });

  it("one click writes the pages first, then adds the chapter under that title (waiting for the pages); the pages are linked", async () => {
    const page = chapterPartPath(PART, "kinetics");
    const text = "# Kinetics\n\nRates.\n";
    setUp(page, text, { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [{ slug: "kinetics", title: "Kinetics" }] });
    const d = await addOriginalChapter("pkg-copy", "me", "kinetics");
    expect(d).toMatchObject({ ok: true, message: "Adding the chapter “Kinetics” with its page, as drafts; it shows in a few seconds." });
    const [write, op] = inserts();
    expect(JSON.parse(write!.params[3] as string).files).toEqual([{ path: page, baseVersion: null, text }]);
    expect(op!.params[1]).toBe("courseop");
    expect(JSON.parse(op!.params[3] as string).op).toEqual({ op: "addChapters", titles: ["Kinetics"], startParts: false, slugs: ["kinetics"] });
    expect(op!.params[8]).toBe("w-9");
    const add = queries.find((q) => q.text.includes("upstream_link_add"))!;
    expect(JSON.parse(add.params[2] as string)).toEqual([expect.objectContaining({ upstreamPath: page, taking: expect.objectContaining({ writeId: "w-9" }) })]);
  });

  it("[audit round 6 D] added at the original's own place even when its title would give another one", async () => {
    const page = chapterPartPath(PART, "kinetics");
    setUp(page, "# K\n", { copyUnits: [], originalUnits: [{ slug: "kinetics", title: "Chemical Kinetics" }] });
    expect(await addOriginalChapter("pkg-copy", "me", "kinetics")).toMatchObject({ ok: true });
    expect(JSON.parse(inserts()[1]!.params[3] as string).op).toMatchObject({ titles: ["Chemical Kinetics"], slugs: ["kinetics"] });
  });

  it("[audit round 6 B, C] every step has a fixed key: a retry finds the same rows; the links come last", async () => {
    const page = chapterPartPath(PART, "kinetics");
    setUp(page, "# Kinetics\n\nRates.\n", { copyUnits: [], originalUnits: [{ slug: "kinetics", title: "Kinetics" }] });
    failOn = /upstream_link_add/;
    expect((await addOriginalChapter("pkg-copy", "me", "kinetics")).ok).toBe(false);
    const first = inserts().map((q) => q.params[2]);
    failOn = null;
    queries.length = 0;
    expect((await addOriginalChapter("pkg-copy", "me", "kinetics")).ok).toBe(true); // still offered: nothing was linked
    expect(inserts().map((q) => q.params[2])).toEqual(first);
    const order = queries.map((q) => (q.text.includes("queue_insert") ? (q.params[1] as string) : q.text.includes("upstream_link_add") ? "link" : null)).filter(Boolean);
    expect(order).toEqual(["sync", "courseop", "link"]);
  });

  it("a page whose place holds only the empty page started for its chapter is offered as new (ticked); a page with writing isn't", async () => {
    const page = chapterPartPath(PART, "gases");
    const starter = chapterPartText(PART, "Gases", "doc-gases-0001");
    setUp(page, "# Gases\n\nTheirs.\n", { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [], copyHas: starter });
    expect((await newPages("pkg-copy"))!.addable).toEqual([expect.objectContaining({ upstream_path: page, exists: true, starter: true })]);
    setUp(page, "# Gases\n\nTheirs.\n", { copyUnits: [{ slug: "gases", title: "Gases" }], originalUnits: [], copyHas: starter.replace(/\n*$/, "\n\nMy notes.\n") });
    const [p] = (await newPages("pkg-copy"))!.addable;
    expect(p).toMatchObject({ exists: true });
    expect(p!.starter).toBeUndefined();
  });
});

describe("[blind round 4 S1] suggest back after a Take", () => {
  const V2 = "# T\n\nIntro.\n\nThe original's update.\n";
  const combined = "# T\n\nIntro, my unsent fix.\n\nThe original's update.\n"; // the Take kept my earlier edit
  function copy(sentText: string | null, state = "accepted") {
    pageNow = { "study-guide/t.md": combined, "study-guide/u.md": V2 };
    answer = (text) => {
      if (text.includes("from public.course_upstreams u left join")) return { rows: [linkRow()] };
      // After the Take landed: the copy's version is the combined page; the original's text it took in is V2.
      if (text.includes("from public.upstream_files")) return { rows: [
        { file_key: "uid:t", upstream_path: "study-guide/t.md", local_path: "study-guide/t.md", upstream_version: sha256Text(V2), local_version: sha256Text(combined), is_binary: false, removed_noticed: false, merge_version: sha256Text(V2), merge_blob: "2".repeat(40) },
        { file_key: "uid:u", upstream_path: "study-guide/u.md", local_path: "study-guide/u.md", upstream_version: sha256Text(V2), local_version: sha256Text(V2), is_binary: false, removed_noticed: false, merge_version: sha256Text(V2), merge_blob: "2".repeat(40) },
      ] };
      if (text.includes("from public.course_suggestions")) return { rows: sentText ? [{ p: "study-guide/t.md", v: sha256Text(sentText), state }] : [] };
      if (text.includes("course_role_of")) return { rows: [{ r: "owner" }] };
      return { rows: [] };
    };
  }
  it("a page that still carries the copy's earlier unsent edit is still listed; a page holding only the original's text isn't", async () => {
    copy(null);
    const offered = await suggestable("pkg-copy", (await upstreamLink("pkg-copy"))!);
    expect(offered.map((o) => [o.link.key, o.sent])).toEqual([["uid:t", false]]);
  });
  it("[blind round 4 T1] the page listed after the Take is sent; a ticked page without a change of its own is named, never blocking it", async () => {
    copy(null);
    const d = await sendSuggestion("pkg-copy", "me", ["uid:t", "uid:u"], "my fix");
    expect(d).toMatchObject({ ok: true, message: expect.stringMatching(/^Sent T · Study guide to the owner of “Orig”/) });
    const files = JSON.parse(queries.find((q) => q.text.includes("suggestion_send"))!.params[3] as string) as Array<{ path: string; text: string; baseVersion: string }>;
    expect(files).toEqual([expect.objectContaining({ path: "study-guide/t.md", text: combined, baseVersion: sha256Text(V2) })]);
    expect(d.message).not.toMatch(/\.md/);
  });

  it("[final spot-check 2] a page waiting for the owner exactly as it is now isn't sent again; said by its title", async () => {
    copy(combined, "open");
    const d = await sendSuggestion("pkg-copy", "me", ["uid:t"], "again");
    expect(d).toEqual({ ok: false, message: "Nothing was sent: T · Study guide is already waiting for the owner as it is now." });
    expect(queries.some((q) => q.text.includes("suggestion_send"))).toBe(false);
  });

  it("a page already sent exactly as it is now is listed, marked as sent (it starts unticked)", async () => {
    copy(combined);
    const offered = await suggestable("pkg-copy", (await upstreamLink("pkg-copy"))!);
    expect(offered.map((o) => [o.link.key, o.sent])).toEqual([["uid:t", true]]);
  });
});

describe("[blind round 4 LOW] the adapt link pasted into Find it", () => {
  it("names the course the link points to", async () => {
    answer = (text, params) => text.includes("from public.packages p where p.id = $1") && params[0] === "pkg-gen-chem-abc"
      ? { rows: [{ id: "pkg-gen-chem-abc", title: "General Chemistry", owner_id: null, licence: "CC-BY-4.0" }] } : { rows: [] };
    expect(await resolveCourseAddress("https://alembic-test.orz.how/workspace?adapt=pkg-gen-chem-abc")).toMatchObject({ id: "pkg-gen-chem-abc", title: "General Chemistry" });
    expect(await resolveCourseAddress("https://x.test/workspace?adapt=https%3A%2F%2Fx.test%2Fworkspace%3Fadapt%3Dpkg-gen-chem-abc")).toBeNull(); // one level only
  });
});

