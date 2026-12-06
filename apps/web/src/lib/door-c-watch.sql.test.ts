/**
 * Door C, the rest (door-c-v3; migration 0094): force-push restore, the public-repo watcher and the catch-up sweep,
 * run against the real schema (PGlite) and a fake GitHub holding real commit graphs.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { CompareIncompleteError, GitHubError, HeadMovedError, MoveOverturnedError } from "@alembic/github-bridge";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";
import { drainCourse, HeadMoved, SqlQueueStore, type QueueStore, type WorkingRepo } from "@alembic/package-ops";
import { doorCPass, doorCSweep, LEAK_PUBLISH_REASON, MAX_RESTORE_FILES, openLeak, SWEEP_BATCH, SWEEP_BATCH_MAX, SWEEP_PER_INSTALLATION, sweepBatch, type DoorCClient, type DoorCConfig } from "../../../worker/src/door-c-loop";
import { publishPass } from "../../../worker/src/publish-loop";
import { siteBuildPass } from "../../../worker/src/site-build-loop";

const BOT = "alembic-testing[bot]";
const NOW = new Date("2026-11-13T18:00:00Z");
const GIT_WORDS = /\b(git|commits?|push(ed|es)?|branch(es)?|force|merge|rebase|repo(sitory)?|sha|history was rewritten)\b/i;

type Content = string | Uint8Array;
interface Commit { parent: string | null; files: Map<string, { sha: string; mode: string }> }

let shaN = 0;
const newSha = () => createHash("sha1").update(`c${++shaN}`).digest("hex");
const blobSha = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");
const bytes = (c: Content) => (typeof c === "string" ? new TextEncoder().encode(c) : c);

/** One repository: commits with whole trees, `main`, tags, and what the activity record says. */
class FakeRepo {
  commits = new Map<string, Commit>();
  blobs = new Map<string, Uint8Array>();
  tags = new Map<string, string>();
  /** Branches other than main. */
  branches = new Map<string, string>();
  main: string | null = null;
  activity: Array<{ before: string; after: string; type: string; login: string | null }> = [];
  /** GitHub refuses new tags (a 403: the App may not make them). */
  tagsRefused = false;
  /** Branch moves by Alembic (O-DC1 removals): GitHub fails them with these errors, one each, first to last. */
  chainFails: Error[] = [];
  /** The next guarded move lands, then its answer fails with this (a time limit reached after GitHub moved it). */
  landThenFail: Error | null = null;
  /** Runs once before the next guarded move (a person's push at that moment). */
  race: (() => void) | null = null;
  /** Commits made through commitChain (Alembic's own writes). */
  written: string[] = [];
  headOf(branch: string): string | null { return branch === "main" ? this.main : (this.branches.get(branch) ?? null); }
  setHead(branch: string, sha: string) { if (branch === "main") this.main = sha; else this.branches.set(branch, sha); }
  /** A commit on `parent` changing `files` (null deletes); moves main unless told not to. */
  commit(parent: string | null, files: Record<string, Content | null>, moveMain = true): string {
    const tree = new Map(parent ? this.commits.get(parent)!.files : []);
    for (const [p, c] of Object.entries(files)) {
      if (c === null) { tree.delete(p); continue; }
      const b = bytes(c);
      const sha = blobSha(b);
      this.blobs.set(sha, b);
      tree.set(p, { sha, mode: "100644" });
    }
    const sha = newSha();
    this.commits.set(sha, { parent, files: tree });
    if (moveMain) this.main = sha;
    return sha;
  }
  isAncestor(a: string, b: string): boolean {
    for (let x: string | null = b; x; x = this.commits.get(x)?.parent ?? null) if (x === a) return true;
    return false;
  }
  /** What a commit changed against its parent. */
  diff(sha: string): Array<{ path: string; status: "added" | "modified" | "removed" }> {
    const c = this.commits.get(sha)!;
    const a = c.parent ? this.commits.get(c.parent)!.files : new Map<string, { sha: string }>();
    const out: Array<{ path: string; status: "added" | "modified" | "removed" }> = [];
    for (const [p, e] of c.files) if (!a.has(p)) out.push({ path: p, status: "added" }); else if (a.get(p)!.sha !== e.sha) out.push({ path: p, status: "modified" });
    for (const p of a.keys()) if (!c.files.has(p)) out.push({ path: p, status: "removed" });
    return out;
  }
}

/** A fake GitHub client over named repos, counting calls by method. */
function fakeGitHub(repos: Map<string, FakeRepo>) {
  const calls: string[] = [];
  const r = (repo: string) => { const x = repos.get(repo); if (!x) throw new GitHubError("no repo", 404); return x; };
  const commitOf = (repo: FakeRepo, ref: string) => { const c = repo.commits.get(ref); if (!c) throw new GitHubError("no commit", 404); return c; };
  const client: DoorCClient = {
    async getRefSha(co, ref) {
      calls.push("getRefSha");
      const repo = r(co.repo);
      if (ref.startsWith("heads/")) return repo.headOf(ref.slice(6));
      return ref.startsWith("tags/") ? (repo.tags.get(ref.slice(5)) ?? null) : null;
    },
    async listCommits(co, opts = {}) {
      calls.push("listCommits");
      const repo = r(co.repo);
      const out = [];
      for (let x: string | null = opts.sha ?? repo.main; x && out.length < (opts.perPage ?? 20); x = repo.commits.get(x)?.parent ?? null) {
        // Only commits that touched it (a file, or anything under a folder, as GitHub's path filter).
        if (opts.path && !repo.diff(x).some((d) => d.path === opts.path || d.path.startsWith(`${opts.path}/`))) continue;
        out.push({ sha: x, message: "", date: "", login: null });
      }
      return out;
    },
    async listBranches(co) {
      calls.push("listBranches");
      const repo = r(co.repo);
      return [...(repo.main ? [{ name: "main", sha: repo.main }] : []), ...[...repo.branches].map(([name, sha]) => ({ name, sha }))];
    },
    async listTags(co) {
      calls.push("listTags");
      return [...r(co.repo).tags].map(([name, commitSha]) => ({ name, commitSha }));
    },
    async getCommitFiles(co, sha) {
      calls.push("getCommitFiles");
      const repo = r(co.repo);
      commitOf(repo, sha);
      return { files: repo.diff(sha), truncated: false };
    },
    async isAncestor(co, a, b) { calls.push("isAncestor"); return r(co.repo).isAncestor(a, b); },
    async compareCommits(co, base, head) {
      calls.push("compareCommits");
      const repo = r(co.repo);
      if (base === null || base === head) return [];
      const a = commitOf(repo, base).files, b = commitOf(repo, head).files;
      if (!repo.isAncestor(base, head)) throw new CompareIncompleteError("not-ancestor");
      const out: Array<{ path: string; status: "added" | "modified" | "removed" }> = [];
      for (const [p, e] of b) if (!a.has(p)) out.push({ path: p, status: "added" }); else if (a.get(p)!.sha !== e.sha) out.push({ path: p, status: "modified" });
      for (const p of a.keys()) if (!b.has(p)) out.push({ path: p, status: "removed" });
      if (out.length >= 300) throw new CompareIncompleteError("too-many-files");
      return out;
    },
    async listTreeEntries(co, ref) {
      calls.push("listTreeEntries");
      const c = commitOf(r(co.repo), ref);
      return { entries: [...c.files].map(([path, e]) => ({ path, mode: e.mode, type: "blob", sha: e.sha, size: 10 })), truncated: false };
    },
    async getFileAtRef(co, path, ref) {
      calls.push("getFileAtRef");
      const repo = r(co.repo);
      const e = commitOf(repo, ref).files.get(path);
      return e ? new TextDecoder().decode(repo.blobs.get(e.sha)) : null;
    },
    async getBlob(co, sha) { calls.push("getBlob"); const b = r(co.repo).blobs.get(sha); if (!b) throw new GitHubError("no blob", 404); return b; },
    async getTreeArchive() { throw new Error("not in this fake"); },
    async createTag(co, tag, sha) {
      calls.push("createTag");
      const repo = r(co.repo);
      if (repo.tagsRefused) throw new GitHubError("Resource not accessible by integration", 403);
      if (repo.tags.has(tag) || !repo.commits.has(sha)) throw new GitHubError("Reference already exists", 422);
      repo.tags.set(tag, sha);
    },
    async listBranchActivity(co) { calls.push("listBranchActivity"); return r(co.repo).activity; },
    async commitChain(input) {
      calls.push("commitChain");
      const repo = r(input.coords.repo);
      const branch = input.branch ?? "main";
      const fail = repo.chainFails.shift();
      if (fail) throw fail;
      if (repo.headOf(branch) !== input.expectedHead) throw new HeadMovedError(input.expectedHead, repo.headOf(branch));
      let parent = input.expectedHead;
      const shas: string[] = [];
      for (const step of input.steps) {
        const files: Record<string, Content | null> = {};
        for (const f of step.files) files[f.path] = "blobSha" in f ? repo.blobs.get(f.blobSha)! : f.content;
        parent = repo.commit(parent, files, false);
        shas.push(parent);
      }
      await input.beforeMove?.(shas);
      const race = repo.race; repo.race = null; race?.();
      if (repo.headOf(branch) !== input.expectedHead) throw new HeadMovedError(input.expectedHead, repo.headOf(branch));
      repo.setHead(branch, parent);
      repo.written.push(parent);
      const late = repo.landThenFail; repo.landThenFail = null;
      if (late) throw late;
      return { commitShas: shas, head: parent };
    },
  };
  return { client, calls };
}

let db: PGlite;
let owner: string;
const repos = new Map<string, FakeRepo>();
const gh = fakeGitHub(repos);
let cfg: DoorCConfig;
let k = 0;

interface Course { id: string; working: FakeRepo; pub: FakeRepo; wName: string; pName: string; a0: string; p0: string }

/** A course with Alembic's first version on both repos, recorded as Alembic's own. */
async function course(files: Record<string, Content> = { "alembic.json": "{}", "study-guide/ch1.md": "# One\n", "assets/fig.png": new Uint8Array([137, 80, 78, 71, 0, 1]) }): Promise<Course> {
  const id = await seedPackage(db, { owner });
  const n = ++k;
  const wName = `c${n}-private`, pName = `c${n}`;
  await db.query(`update public.packages set private_repo = $2::text::jsonb, public_repo = $3::text::jsonb where id = $1`,
    [id, JSON.stringify({ owner: "yu", name: wName }), JSON.stringify({ owner: "yu", name: pName })]);
  await db.query(`insert into public.course_installations (package_id, installation_id) values ($1, 7)`, [id]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing`, [id, owner]);
  const working = new FakeRepo(), pub = new FakeRepo();
  repos.set(wName, working); repos.set(pName, pub);
  const a0 = working.commit(null, files);
  await own(id, a0);
  const p0 = pub.commit(null, { "study-guide/ch1.md": "# One\n", "README.md": "readme" });
  return { id, working, pub, wName, pName, a0, p0 };
}

/**
 * Record a commit as Alembic's own (a finished queue row that wrote it) and, as the committer does after its move, make
 * it the line (`line` false: a move whose line wasn't recorded, e.g. a crash between the two).
 */
let ownN = 0;
async function own(packageId: string, sha: string, line = true) {
  await db.query(`insert into public.write_queue (package_id, kind, payload, idem_key, status, result, finished_at) values ($1, 'system', '{}', $2, 'done', $3::text::jsonb, now())`,
    [packageId, `system:own-${++ownN}`, JSON.stringify({ commits: [sha] })]);
  if (line) await setWatch(packageId, { line_head: sha });
}

/** Set some of a course's watch columns (the row is made when missing). Values are SQL text (`now() - …`) when raw. */
async function setWatch(packageId: string, cols: Record<string, string | null | { sql: string }>) {
  const names = Object.keys(cols);
  const params: unknown[] = [packageId];
  const vals = names.map((n) => { const v = cols[n]; if (v && typeof v === "object") return v.sql; params.push(v); return `$${params.length}`; });
  await db.query(`insert into public.course_watch (package_id, ${names.join(", ")}) values ($1, ${vals.join(", ")})
                  on conflict (package_id) do update set ${names.map((n) => `${n} = excluded.${n}`).join(", ")}`, params);
}
const HOUR_AGO = { sql: "now() - interval '1 hour'" };

let evN = 0;
async function push(repo: string, i: { before: string; after: string; forced?: boolean; pusher?: string; commits?: string[]; ref?: string }) {
  const id = `00000000-0000-0000-0000-${(++evN).toString(16).padStart(12, "0")}`;
  await db.query(`insert into public.github_events (delivery_id, event, repo_full_name, ref, before_sha, after_sha, forced, pusher_login, commit_ids)
                  values ($1, 'push', $2, $8, $3, $4, $5, $6, $7::text[])`,
    [id, `yu/${repo}`, i.before, i.after, i.forced ?? false, i.pusher ?? "mallory", i.commits ?? [i.after], i.ref ?? "refs/heads/main"]);
  return id;
}

const items = async (pkg: string) => (await db.query<{ dedupe_key: string; interrupt: boolean; payload: { title: string; detail?: string } }>(
  `select dedupe_key, interrupt, payload from public.needs_you where package_id = $1 order by created_at, dedupe_key`, [pkg])).rows;
const rows = async (pkg: string, like: string) => (await db.query<{ idem_key: string; priority: number; pusher_login: string | null; payload: { force?: boolean; files: Array<{ path: string; text: string | null; blob?: { sha: string } }> } }>(
  `select idem_key, priority, pusher_login, payload from public.write_queue where package_id = $1 and idem_key like $2`, [pkg, like])).rows;
const watch = async (pkg: string) => (await db.query<{ line_head: string | null; public_head: string | null; leak_paths: string[] | null; leak_commits: string[] | null; leak_closed_at: string | null; swept_at: string | null }>(
  `select * from public.course_watch where package_id = $1`, [pkg])).rows[0];

const snapshotsOf = async (pkg: string) => (await db.query<{ slug: string; commit_sha: string }>(`select slug, commit_sha from public.course_snapshots where package_id = $1 order by created_at`, [pkg])).rows;
const allRows = async (pkg: string) => (await db.query<{ idem_key: string; status: string }>(`select idem_key, status from public.write_queue where package_id = $1 order by seq`, [pkg])).rows;

/** The working repo as the committer sees it (one by one: no batching), over a fake repo's commits. */
function workingRepoOf(repo: FakeRepo): WorkingRepo {
  const at = (ref: string) => { const c = repo.commits.get(ref); if (!c) throw Object.assign(new Error("Not Found"), { status: 404 }); return c; };
  return {
    async head() { return repo.main!; },
    async readFile(ref, path) { const e = at(ref).files.get(path); return e ? new TextDecoder().decode(repo.blobs.get(e.sha)) : null; },
    async listPaths(ref) { return [...at(ref).files.keys()]; },
    async treeAt(ref) { return new Map(at(ref).files); },
    async readBlob(sha) { return repo.blobs.get(sha)!; },
    async isAncestor(a, b) { return repo.isAncestor(a, b); },
    async recentCommits(limit) {
      const out: Array<{ sha: string; message: string }> = [];
      for (let x = repo.main; x && out.length < limit; x = repo.commits.get(x)?.parent ?? null) out.push({ sha: x, message: "" });
      return out;
    },
    async commitChain(input) {
      if (repo.main !== input.expectedHead) throw new HeadMoved();
      let parent = input.expectedHead;
      const shas: string[] = [];
      for (const step of input.steps) {
        const files: Record<string, Content | null> = {};
        for (const f of step.files) files[f.path] = "blobSha" in f ? repo.blobs.get(f.blobSha)! : f.content;
        parent = repo.commit(parent, files, false);
        shas.push(parent);
      }
      await input.beforeMove?.(shas);
      if (repo.main !== input.expectedHead) throw new HeadMoved();
      repo.main = parent;
      return { commitShas: shas, head: parent };
    },
  };
}

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "yu");
  await db.query(`update public.profiles set github_username = 'yu' where id = $1`, [owner]);
  cfg = {
    sql: { query: async <T,>(text: string, params?: unknown[]) => ({ rows: (await db.query<T>(text, params as unknown[])).rows }) },
    appId: "1", privateKey: "unused", appBotLogin: BOT, clientFor: () => gh.client, now: () => NOW,
  };
}, 120_000);
afterAll(async () => { await db?.close(); });

describe("restore after a force-push to the working repo (door-c-v3 §2)", () => {
  it("[DC.1][DC.3] keeps the course as a snapshot, writes the latest versions forward in one row, says so once in plain words", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# One, edited in Alembic\n", ".github/ci.yml": "on: push", "assets/fig.png": new Uint8Array([137, 80, 78, 71, 0, 2]) });
    await own(c.id, a1);
    // Someone rewrites the course on GitHub: Alembic's last version is dropped.
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n", "study-guide/extra.md": "new", ".github/ci.yml": "on: never", "assets/fig.png": new Uint8Array([1, 2, 3]) });
    const ev = await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);

    expect(c.working.tags.get(`snapshot/before-github-${a1.slice(0, 7)}`)).toBe(a1);
    const snaps = (await db.query<{ name: string; commit_sha: string }>(`select name, commit_sha from public.course_snapshots where package_id = $1`, [c.id])).rows;
    expect(snaps).toEqual([{ name: "Before changes made on GitHub (Nov 13, 2026)", commit_sha: a1 }]);

    const undo = await rows(c.id, `system:undo:${f}`);
    expect(undo).toHaveLength(1);
    expect(undo[0]!.priority).toBe(1);
    expect(undo[0]!.payload.force).toBe(true);
    const byPath = new Map(undo[0]!.payload.files.map((x) => [x.path, x]));
    expect(byPath.get("study-guide/ch1.md")!.text).toBe("# One, edited in Alembic\n");
    expect(byPath.get("assets/fig.png")!.blob!.sha).toBe(c.working.commits.get(a1)!.files.get("assets/fig.png")!.sha);
    expect(byPath.get("study-guide/extra.md")!.text).toBeNull();
    expect(byPath.has(".github/ci.yml")).toBe(false);

    let its = await items(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.dedupe_key).toBe(`force:${f}`);
    expect(its[0]!.interrupt).toBe(true);
    expect(its[0]!.payload.title).toBe("Changes made on GitHub by mallory replaced the course's latest versions; Alembic put them back");
    expect(its[0]!.payload.detail).toContain("Before changes made on GitHub (Nov 13, 2026)");
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect((await watch(c.id))!.line_head).toBe(a1); // the line moves when the restore lands

    // The same push handled again (a redelivery): one snapshot, one row, one item.
    await db.query(`update public.github_events set processed_at = null where delivery_id = $1`, [ev]);
    await doorCPass(cfg);
    expect((await db.query(`select 1 from public.course_snapshots where package_id = $1`, [c.id])).rows).toHaveLength(1);
    expect(await rows(c.id, `system:undo:%`)).toHaveLength(1);
    its = await items(c.id);
    expect(its).toHaveLength(1);
  });

  it("[DC.2] puts back edits accepted from GitHub after Alembic's last version, but never a push that was undone", async () => {
    const c = await course();
    const x1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Edited on GitHub\n" });
    await push(c.wName, { before: c.a0, after: x1, pusher: "yu" });
    await doorCPass(cfg);
    expect((await watch(c.id))!.line_head).toBe(x1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(c.wName, { before: x1, after: f, forced: true });
    await doorCPass(cfg);
    const undo = await rows(c.id, `system:undo:${f}`);
    expect(undo[0]!.payload.files).toEqual([{ path: "study-guide/ch1.md", baseVersion: null, text: "# Edited on GitHub\n" }]);
    expect(c.working.tags.get(`snapshot/before-github-${x1.slice(0, 7)}`)).toBe(x1);

    // A push of something Alembic can't accept is undone; a rewrite dropping it never brings it back.
    const d = await course();
    const x2 = d.working.commit(d.a0, { ".alembic/evil.json": "{}" });
    await push(d.wName, { before: d.a0, after: x2 });
    await doorCPass(cfg);
    expect(await rows(d.id, `system:undo:${x2}`)).toHaveLength(1);
    expect((await watch(d.id))!.line_head).toBe(d.a0); // the undo's commit becomes the line
    const f2 = d.working.commit(d.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(d.wName, { before: x2, after: f2, forced: true });
    await doorCPass(cfg);
    expect(await rows(d.id, `system:undo:${f2}`)).toHaveLength(0);
    expect((await items(d.id)).map((i) => i.dedupe_key)).not.toContain(`force:${f2}`);
    expect(d.working.tags.size).toBe(0);
  });

  it("[DC.4] too many differing files: nothing is written, the earlier course is kept as a snapshot and named", async () => {
    const many: Record<string, Content> = { "alembic.json": "{}" };
    for (let n = 0; n <= MAX_RESTORE_FILES; n++) many[`study-guide/p${n}.md`] = `page ${n}`;
    const c = await course(many);
    const changed: Record<string, Content> = {};
    for (let n = 0; n <= MAX_RESTORE_FILES; n++) changed[`study-guide/p${n}.md`] = `rewritten ${n}`;
    const f = c.working.commit(null, { "alembic.json": "{}", ...changed });
    await push(c.wName, { before: c.a0, after: f, forced: true });
    await doorCPass(cfg);
    expect(await rows(c.id, `system:undo:%`)).toHaveLength(0);
    const all = await items(c.id);
    // The rewrite taken is still checked (DC.39): its page edits are Edited elsewhere, nothing undone.
    expect(all.map((i) => i.dedupe_key).sort()).toEqual([`edited-many:${f}`, `force:${f}`]);
    const its = all.filter((i) => i.dedupe_key === `force:${f}`);
    expect(its[0]!.payload.detail).toMatch(/too many to put back automatically/);
    expect(its[0]!.payload.detail).toContain("“Before changes made on GitHub (Nov 13, 2026)”");
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect(c.working.tags.get(`snapshot/before-github-${c.a0.slice(0, 7)}`)).toBe(c.a0);
    expect((await watch(c.id))!.line_head).toBe(f); // reported once, GitHub's state taken as the line
  });
});

describe("the public-repo watcher (door-c-v3 §3)", () => {
  it("[DC.7][DC.8] a private file in the public copy pauses Publish and the website until it and its earlier versions are gone", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    // A Publish run committed earlier, its website not built yet.
    await db.query(`insert into public.publish_runs (package_id, by_user, working_sha, public_sha, status, committed_at) values ($1, $2, $3, $4, 'committed', now())`,
      [c.id, owner, c.a0, c.p0]);
    const p1 = c.pub.commit(c.p0, { "private/instructor/key.md": "answers" });
    await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);

    const w = (await watch(c.id))!;
    expect(w.leak_paths).toEqual(["private/instructor/key.md"]);
    expect(w.leak_commits).toEqual([p1]);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    let its = await items(c.id);
    expect(its.map((i) => i.dedupe_key)).toEqual([`leak:${p1}`]);
    expect(its[0]!.interrupt).toBe(true);
    expect(its[0]!.payload.title).toBe("Private files were found in the public copy of this course on GitHub (put there by mallory); Alembic removed them from its current version");
    expect(its[0]!.payload.detail).toMatch(/Publish and website updates stay paused/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);

    // Publish stops with the reason; the website build waits.
    await db.query(`insert into public.publish_requests (package_id, by_user) values ($1, $2)`, [c.id, owner]);
    await publishPass({ sql: cfg.sql, appId: "1", privateKey: "unused", templateOwner: "t", publicTemplate: "t" });
    const req = (await db.query<{ status: string; outcome: { status: string; reason: string } }>(`select status, outcome from public.publish_requests where package_id = $1`, [c.id])).rows[0]!;
    expect(req.outcome).toEqual({ status: "stopped", reason: LEAK_PUBLISH_REASON });
    let built = 0;
    await siteBuildPass({ sql: cfg.sql, appId: "1", privateKey: "unused", site: { async build() { built++; return { ok: false, files: new Map(), errors: [], warnings: 0 }; } } });
    expect(built).toBe(0);
    expect((await db.query<{ results: Record<string, unknown> }>(`select results from public.publish_runs where package_id = $1`, [c.id])).rows[0]!.results).toEqual({});

    // Deleted in a new version: still held by the earlier one, so the leak stays open.
    const p2 = c.pub.commit(p1, { "private/instructor/key.md": null });
    await push(c.pName, { before: p1, after: p2 });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    its = await items(c.id);
    expect(its.map((i) => i.dedupe_key)).toContain(`leak-history:${p2}`);

    // The public copy replaced with a clean one (earlier versions gone): closed.
    const p3 = c.pub.commit(c.p0, { "README.md": "readme, clean" });
    await push(c.pName, { before: p2, after: p3, forced: true });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(false);
    its = await items(c.id);
    expect(its.map((i) => i.dedupe_key)).toContain(`leak-closed:${p3}`);
  });

  it("[DC.9] a person's edits to public pages raise one item; Alembic's own Publish raises none", async () => {
    const c = await course();
    const p1 = c.pub.commit(c.p0, { "study-guide/ch1.md": "# One, fixed on GitHub\n", ".alembic/x.json": "{}" });
    await push(c.pName, { before: c.p0, after: p1, pusher: "yu" });
    await doorCPass(cfg);
    let its = await items(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.dedupe_key).toBe(`public-edit:${p1}`);
    expect(its[0]!.payload.title).toBe("The published copy of the course was changed on GitHub by yu");
    expect(its[0]!.payload.detail).toMatch(/next time you publish/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect(await rows(c.id, "system:%")).toHaveLength(1); // only the course's own first version: nothing queued

    const p2 = c.pub.commit(p1, { "study-guide/ch1.md": "# One, published\n" });
    await push(c.pName, { before: p1, after: p2, pusher: BOT });
    await doorCPass(cfg);
    its = await items(c.id);
    expect(its).toHaveLength(1);
    expect((await watch(c.id))!.public_head).toBe(p2);
  });
});

describe("owner decision O-DC1: a leak is removed from the public copy's current version at once (door-c-v3 §3)", () => {
  const live = async (pkg: string) => (await db.query<{ dedupe_key: string; payload: { title: string; detail: string; removal?: string } }>(
    `select dedupe_key, payload from public.needs_you where package_id = $1 and state in ('waiting', 'shown') order by created_at`, [pkg])).rows;
  const pending = async (id: string) => (await db.query<{ processed_at: string | null; attempts: number; removal_waits: number; wait_s: number | null }>(
    `select processed_at, attempts, removal_waits, extract(epoch from not_before - now())::float8 as wait_s from public.github_events where delivery_id = $1`, [id])).rows[0]!;
  const waitOver = async (id: string) => { await db.query(`update public.github_events set not_before = now() - interval '1 second' where delivery_id = $1`, [id]); };
  const removals = async (pkg: string) => (await db.query<{ leak_removals: string[] }>(`select leak_removals from public.course_watch where package_id = $1`, [pkg])).rows[0]!.leak_removals;

  it("[DC.40][DC.41] one commit by Alembic deletes exactly the private files; the item says so in plain words; handled again or seen coming back, nothing more happens", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/instructor/key.md": "answers", "private/notes.md": "n", "study-guide/ch2.md": "# Two\n" });
    const ev = await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);

    // One removal commit on main, made through Alembic's own write, deleting only the private files.
    expect(c.pub.written).toHaveLength(1);
    const r = c.pub.written[0]!;
    expect(c.pub.main).toBe(r);
    expect(c.pub.commits.get(r)!.parent).toBe(p1);
    expect(c.pub.diff(r)).toEqual([{ path: "private/instructor/key.md", status: "removed" }, { path: "private/notes.md", status: "removed" }]);
    expect([...c.pub.commits.get(r)!.files.keys()].sort()).toEqual(["README.md", "study-guide/ch1.md", "study-guide/ch2.md"]);
    expect((await db.query<{ leak_removals: string[] }>(`select leak_removals from public.course_watch where package_id = $1`, [c.id])).rows[0]!.leak_removals).toEqual([r]);

    // The leak stays open (the earlier version holds them): Publish and the website stay paused.
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    let its = await live(c.id);
    expect(its.map((i) => i.dedupe_key)).toEqual([`leak:${p1}`]);
    expect(its[0]!.payload.removal).toBe("removed");
    expect(its[0]!.payload.title).toBe("Private files were found in the public copy of this course on GitHub (put there by mallory); Alembic removed them from its current version");
    expect(its[0]!.payload.detail).toMatch(/took them out of the public copy's current version at once/);
    expect(its[0]!.payload.detail).toMatch(/earlier versions still hold them/);
    expect(its[0]!.payload.detail).toMatch(/Publish and website updates stay paused/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);

    // Handled again (a redelivery): no extra commit, no new item.
    await db.query(`update public.github_events set processed_at = null where delivery_id = $1`, [ev]);
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1);
    expect((await live(c.id)).map((i) => i.dedupe_key)).toEqual([`leak:${p1}`]);

    // Its own removal coming back as a push (the App's): recognised, nothing said, nothing written, the leak stays open.
    await push(c.pName, { before: p1, after: r, pusher: BOT });
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1);
    expect((await live(c.id)).map((i) => i.dedupe_key)).toEqual([`leak:${p1}`]);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!.public_head).toBe(r);
  });

  it("[DC.41] its own removal found by the sweep (no webhook, no pusher known) is recognised too", async () => {
    await db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                    on conflict (package_id) do update set swept_at = now()`);
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/a.md": "x" });
    await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);
    const r = c.pub.written[0]!;
    expect(c.pub.main).toBe(r);
    await db.query(`update public.course_watch set swept_at = now() - interval '1 hour' where package_id = $1`, [c.id]);
    await doorCSweep(cfg);
    await doorCPass(cfg);
    expect((await watch(c.id))!.public_head).toBe(r);
    expect(c.pub.written).toHaveLength(1);
    expect((await live(c.id)).map((i) => i.dedupe_key)).toEqual([`leak:${p1}`]);
  });

  it("[DC.42] every branch is cleaned, not only main; a tag is never moved and keeps the leak open", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const m1 = c.pub.commit(c.p0, { "private/b.md": "b" }); // on main, its push not seen yet
    const d1 = c.pub.commit(c.p0, { "private/a.md": "a", "study-guide/draft.md": "d" }, false);
    c.pub.branches.set("draft", d1);
    c.pub.tags.set("v1", d1);
    await push(c.pName, { before: c.p0, after: d1, ref: "refs/heads/draft" });
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(2);
    const onMain = c.pub.main!, onDraft = c.pub.branches.get("draft")!;
    expect(c.pub.commits.get(onMain)!.parent).toBe(m1);
    expect(c.pub.diff(onMain)).toEqual([{ path: "private/b.md", status: "removed" }]);
    expect(c.pub.commits.get(onDraft)!.parent).toBe(d1);
    expect(c.pub.diff(onDraft)).toEqual([{ path: "private/a.md", status: "removed" }]);
    expect(c.pub.commits.get(onDraft)!.files.has("study-guide/draft.md")).toBe(true);
    expect(c.pub.tags.get("v1")).toBe(d1);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await live(c.id))[0]!.payload.removal).toBe("removed");
  });

  it("[DC.43] never written over a person editing at the same moment: the moved head is read again, checked, and their change kept", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/a.md": "x" });
    let theirs = "";
    c.pub.race = () => { theirs = c.pub.commit(p1, { "study-guide/ch1.md": "# One, fixed meanwhile\n" }); };
    await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1);
    const r = c.pub.written[0]!;
    expect(c.pub.main).toBe(r);
    expect(c.pub.commits.get(r)!.parent).toBe(theirs); // built again on the person's head, never over it
    expect(c.pub.diff(r)).toEqual([{ path: "private/a.md", status: "removed" }]);
    expect((await live(c.id))[0]!.payload.removal).toBe("removed");

    // The person's head no longer holds a private file: nothing written at all.
    const d = await course();
    await setWatch(d.id, { public_head: d.p0 });
    const q1 = d.pub.commit(d.p0, { "private/a.md": "x" });
    d.pub.race = () => { d.pub.commit(q1, { "private/a.md": null }); };
    await push(d.pName, { before: d.p0, after: q1 });
    await doorCPass(cfg);
    expect(d.pub.written).toHaveLength(0);
    expect((await live(d.id))[0]!.payload.removal).toBe("removed");
  });

  it("[DC.44] GitHub failing: the item says it couldn't be removed; busy → tried again (the item follows), refused → the owner deletes them", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/a.md": "x" });
    c.pub.chainFails = [new GitHubError("Server Error", 502)];
    const ev = await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(0);
    expect(await pending(ev)).toMatchObject({ processed_at: null, attempts: 0 }); // a wait, not a failure of the push
    let its = await live(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.removal).toBe("retrying");
    expect(its[0]!.payload.title).toBe("Private files are in the public copy of this course on GitHub (put there by mallory)");
    expect(its[0]!.payload.detail).toMatch(/couldn't remove them from the current version yet; it keeps trying/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    // Next pass, once its wait is over: removed; the one item now says so.
    await waitOver(ev);
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1);
    expect((await pending(ev)).processed_at).not.toBeNull();
    its = await live(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.dedupe_key).toBe(`leak:${p1}`);
    expect(its[0]!.payload.removal).toBe("removed");
    expect(await openLeak(cfg.sql, c.id)).toBe(true);

    // Refused (a protected branch): said once, not tried again; the leak stays open.
    const d = await course();
    await setWatch(d.id, { public_head: d.p0 });
    const q1 = d.pub.commit(d.p0, { "private/a.md": "x" });
    d.pub.chainFails = [new GitHubError("Protected branch update failed", 422)];
    const ev2 = await push(d.pName, { before: d.p0, after: q1 });
    await doorCPass(cfg);
    expect(d.pub.written).toHaveLength(0);
    expect((await pending(ev2)).processed_at).not.toBeNull();
    its = await live(d.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.removal).toBe("failed");
    expect(its[0]!.payload.detail).toMatch(/Alembic couldn't remove them from the current version\. /);
    expect(its[0]!.payload.detail).toMatch(/Delete these files from the public copy/);
    expect(await openLeak(cfg.sql, d.id)).toBe(true);
  });

  it("[DC.41] audit L1: nothing removed (only a tag holds them; a push that added and deleted them itself) never says Alembic removed them", async () => {
    // Only a tag holds the file: no branch is touched.
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const t1 = c.pub.commit(c.p0, { "private/a.md": "x" }, false);
    c.pub.tags.set("v1", t1);
    await push(c.pName, { before: "0".repeat(40), after: t1, ref: "refs/tags/v1" });
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(0);
    let its = await live(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.removal).toBe("removed");
    expect(its[0]!.payload.title).toBe("Private files were found in earlier versions of the public copy of this course on GitHub (put there by mallory)");
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(/Alembic removed|took them out/);
    expect(its[0]!.payload.detail).toMatch(/current version doesn't hold them/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);

    // Added and deleted within one push: the head is clean, nothing to remove.
    const d = await course();
    await setWatch(d.id, { public_head: d.p0 });
    const q1 = d.pub.commit(d.p0, { "private/b.md": "x" });
    const q2 = d.pub.commit(q1, { "private/b.md": null });
    await push(d.pName, { before: d.p0, after: q2, commits: [q1, q2] });
    await doorCPass(cfg);
    expect(d.pub.written).toHaveLength(0);
    its = await live(d.id);
    expect(its[0]!.payload.title).not.toMatch(/Alembic removed/);
    expect(its[0]!.payload.detail).not.toMatch(/took them out/);
  });

  it("[DC.41] audit L2: up to 100 removal commits are kept (one per branch looked at), main's recorded last so it's the last forgotten", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const old = Array.from({ length: 100 }, (_, i) => `old${i}`);
    await db.query(`update public.course_watch set leak_removals = $2::text[] where package_id = $1`, [c.id, old]);
    await expect(db.query(`update public.course_watch set leak_removals = array_append(leak_removals, 'x') where package_id = $1`, [c.id])).rejects.toThrow(/check/i);
    c.pub.commit(c.p0, { "private/b.md": "b" });
    const d1 = c.pub.commit(c.p0, { "private/a.md": "a" }, false);
    c.pub.branches.set("draft", d1);
    await push(c.pName, { before: c.p0, after: d1, ref: "refs/heads/draft" });
    await doorCPass(cfg);
    const kept = await removals(c.id);
    expect(kept).toHaveLength(100);
    expect(kept[0]).toBe(c.pub.main); // newest: main's, recorded last
    expect(kept[1]).toBe(c.pub.branches.get("draft"));
    expect(kept.slice(2)).toEqual(old.slice(0, 98));
  });

  it("[DC.43] audit L4: a rewind right after the move is not taken as removed: the item says it keeps trying, checked again on the next pass", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/a.md": "x" });
    c.pub.chainFails = [new MoveOverturnedError("c1", p1)];
    const ev = await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);
    expect(await pending(ev)).toMatchObject({ processed_at: null, attempts: 0 });
    expect((await live(c.id))[0]!.payload.removal).toBe("retrying");
    await waitOver(ev);
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1);
    expect((await live(c.id))[0]!.payload.removal).toBe("removed");
  });

  it("[DC.44] audit L5: the move's answer timing out is a wait; the next pass finds the branch clean at Alembic's own commit and says it removed them", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/a.md": "x" });
    c.pub.landThenFail = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const ev = await push(c.pName, { before: c.p0, after: p1 });
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1); // it did land
    expect(await pending(ev)).toMatchObject({ processed_at: null, attempts: 0 });
    expect((await live(c.id))[0]!.payload.removal).toBe("retrying");
    await waitOver(ev);
    await doorCPass(cfg);
    expect(c.pub.written).toHaveLength(1);
    expect((await pending(ev)).processed_at).not.toBeNull();
    const its = await live(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.removal).toBe("removed");
    expect(its[0]!.payload.title).toMatch(/Alembic removed them from its current version$/);
    expect(its[0]!.payload.detail).toMatch(/took them out of the public copy's current version at once/);
  });

  it("[DC.44] audit L6: a removal that waits backs off (1, 2, 4 … min, at most 1 h) and holds back only its own course's pushes", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/a.md": "x" });
    c.pub.chainFails = [new GitHubError("Server Error", 502), new GitHubError("Server Error", 502)];
    const ev = await push(c.pName, { before: c.p0, after: p1 });
    const ev2 = await push(c.pName, { before: p1, after: p1, ref: "refs/heads/other" }); // same course, same batch
    const other = await course();
    await setWatch(other.id, { public_head: other.p0 });
    const o1 = other.pub.commit(other.p0, { "study-guide/ch2.md": "# Two\n" });
    const evO = await push(other.pName, { before: other.p0, after: o1 });
    const before = gh.calls.filter((x) => x === "commitChain").length;
    await doorCPass(cfg);
    expect(gh.calls.filter((x) => x === "commitChain").length - before).toBe(1); // ev2 didn't try again in this batch
    let w = await pending(ev);
    expect(w).toMatchObject({ processed_at: null, attempts: 0, removal_waits: 1 });
    expect(w.wait_s!).toBeGreaterThan(50); expect(w.wait_s!).toBeLessThanOrEqual(60);
    expect(await pending(ev2)).toMatchObject({ processed_at: null, attempts: 0, removal_waits: 1 });
    expect((await pending(evO)).processed_at).not.toBeNull(); // another course goes on

    // Within the wait: not tried at all.
    await doorCPass(cfg);
    expect(gh.calls.filter((x) => x === "commitChain").length - before).toBe(1);
    // Wait over, busy again: the next wait doubles.
    await waitOver(ev);
    await doorCPass(cfg);
    w = await pending(ev);
    expect(w.removal_waits).toBe(2);
    expect(w.wait_s!).toBeGreaterThan(110); expect(w.wait_s!).toBeLessThanOrEqual(120);
    // Capped at an hour.
    await db.query(`update public.github_events set removal_waits = 12, not_before = null where delivery_id = $1`, [ev]);
    c.pub.chainFails = [new GitHubError("Server Error", 502)];
    await doorCPass(cfg);
    w = await pending(ev);
    expect(w.wait_s!).toBeGreaterThan(3500); expect(w.wait_s!).toBeLessThanOrEqual(3600);
  });
});

describe("the catch-up sweep (door-c-v3 §4)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const sweptAgo = (pkg: string) => db.query(`update public.course_watch set swept_at = now() - interval '1 hour' where package_id = $1`, [pkg]);

  it("[DC.5] records a baseline first, then costs one call per repo while nothing changed", async () => {
    await notDue(); // courses from other tests are not due
    const c = await course();
    await setWatch(c.id, { line_head: null }); // a course from before the line was kept
    gh.calls.length = 0;
    // The working head is the baseline; the public head is checked once for private files (G5 r1 M4), then recorded.
    expect(await doorCSweep(cfg)).toBe(1);
    expect(gh.calls).toEqual(["getRefSha", "getRefSha"]);
    await doorCPass(cfg);
    expect(await watch(c.id)).toMatchObject({ line_head: c.a0, public_head: c.p0 });
    expect(await items(c.id)).toEqual([]);
    // Not due again for 15 minutes.
    gh.calls.length = 0;
    await doorCSweep(cfg);
    expect(gh.calls).toEqual([]);
    await sweptAgo(c.id);
    await doorCSweep(cfg);
    expect(gh.calls).toEqual(["getRefSha", "getRefSha"]);
  });

  it("[DC.5][DC.10] a push no webhook reported becomes one event Door C handles; a late webhook for it adds nothing", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { line_head: c.a0, public_head: c.p0 });
    const x1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Edited on GitHub\n" });
    const x2 = c.working.commit(x1, { "study-guide/ch2.md": "# Two\n" });
    c.working.activity = [{ before: x1, after: x2, type: "push", login: "yu" }, { before: c.a0, after: x1, type: "push", login: "yu" }];
    gh.calls.length = 0;
    expect(await doorCSweep(cfg)).toBe(1);
    expect(gh.calls).toEqual(["getRefSha", "listCommits", "listBranchActivity", "getRefSha"]);
    const ev = (await db.query<{ before_sha: string; after_sha: string; forced: boolean; pusher_login: string; commit_ids: string[]; source: string }>(
      `select before_sha, after_sha, forced, pusher_login, commit_ids, source from public.github_events where delivery_id = $1`, [`sweep:yu/${c.wName}:${x2}`])).rows[0];
    expect(ev).toEqual({ before_sha: c.a0, after_sha: x2, forced: false, pusher_login: "yu", commit_ids: [x2, x1], source: "sweep" });
    await doorCPass(cfg);
    let its = await items(c.id);
    expect(its.map((i) => i.dedupe_key).sort()).toEqual([`edited:study-guide/ch1.md:${x2}`, `edited:study-guide/ch2.md:${x2}`]);
    expect((await watch(c.id))!.line_head).toBe(x2);

    // The webhook for the first of the two pushes arrives late.
    await push(c.wName, { before: c.a0, after: x1, pusher: "yu" });
    await doorCPass(cfg);
    its = await items(c.id);
    expect(its).toHaveLength(2);
    expect((await watch(c.id))!.line_head).toBe(x2); // an earlier push never moves the recorded head back...
  });

  it("[DC.5] a force-push no webhook reported is recorded as forced and restored; Alembic's own commits only move the recorded head", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1, false); // its line not recorded (a crash between the move and that)
    await setWatch(c.id, { line_head: c.a0, public_head: c.p0 });
    gh.calls.length = 0;
    expect(await doorCSweep(cfg)).toBe(0); // only Alembic's own commit: the line moves
    expect(gh.calls).toEqual(["getRefSha", "listCommits", "getRefSha"]);
    expect((await watch(c.id))!.line_head).toBe(a1);

    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    c.working.activity = [{ before: a1, after: f, type: "force_push", login: "mallory" }];
    await sweptAgo(c.id);
    expect(await doorCSweep(cfg)).toBe(1);
    const ev = (await db.query<{ forced: boolean; pusher_login: string }>(`select forced, pusher_login from public.github_events where delivery_id = $1`, [`sweep:yu/${c.wName}:${f}`])).rows[0];
    expect(ev).toEqual({ forced: true, pusher_login: "mallory" });
    await doorCPass(cfg);
    expect((await rows(c.id, `system:undo:${f}`))[0]!.payload.files).toEqual([{ path: "study-guide/ch1.md", baseVersion: null, text: "# Alembic\n" }]);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
  });

  it("[DC.5] a public push no webhook reported is checked like one (a private file there is found)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { line_head: c.a0, public_head: c.p0 });
    const p1 = c.pub.commit(c.p0, { "private/notes.md": "x" });
    c.pub.activity = [{ before: c.p0, after: p1, type: "push", login: "mallory" }];
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
  });
});

describe("gate G5 round 1 (door-c-v3 §8)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const ZERO = "0".repeat(40);

  it("[DC.13][DC.25] lost webhooks, a rewrite under Alembic's last save: every row waits on the rewritten head (a save, a source's pointer row); the sweep finds it, the lost version is kept and put back, then the rows land on it; a course being saved doesn't count against the push (G5 r1 H1, r3 H-2 / PC)", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic work, latest\n", "study-guide/ch2.md": "# Two from Alembic\n" });
    await own(c.id, a1);
    await setWatch(c.id, { public_head: c.p0, swept_at: HOUR_AGO });
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" }); // no webhook
    c.working.activity = [{ before: a1, after: f, type: "force_push", login: "mallory" }];
    const store = new SqlQueueStore(cfg.sql);
    const q: QueueStore = Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined });
    const repo = workingRepoOf(c.working);
    await store.insert({ packageId: c.id, kind: "system", idem: "source:x", payload: { files: [{ path: "sources/x.json", baseVersion: null, text: "{}\n" }], force: true } });
    await store.insert({ packageId: c.id, kind: "sync", idem: "save:ch3", actorId: owner, payload: { files: [{ path: "study-guide/ch3.md", baseVersion: null, text: "# Teacher's new page\n" }], fromOpenEditor: true } });
    await drainCourse(c.id, "w", q, repo);
    expect(c.working.main).toBe(f); // nothing built on it
    expect((await allRows(c.id)).filter((r) => r.status === "retry").map((r) => r.idem_key)).toEqual(["system:source:x"]);
    // The sweep finds the rewrite (the hold hurried it).
    expect(await doorCSweep(cfg)).toBe(1);
    // A change being saved: Door C waits, and the push's tries are not used up by it.
    await db.query(`insert into public.write_queue (package_id, kind, payload, idem_key, status) values ($1, 'system', '{}', 'system:busy-dc13', 'processing')`, [c.id]);
    for (let n = 0; n < 12; n++) await doorCPass(cfg);
    expect((await db.query<{ attempts: number; processed_at: string | null }>(`select attempts, processed_at from public.github_events where after_sha = $1`, [f])).rows[0]).toEqual({ attempts: 0, processed_at: null });
    await db.query(`delete from public.write_queue where idem_key = 'system:busy-dc13' and package_id = $1`, [c.id]);
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
    // The restore (over the head) lands even behind the held rows; then they land on it.
    await db.query(`update public.write_queue set next_attempt_at = now() where package_id = $1`, [c.id]);
    await drainCourse(c.id, "w", q, repo);
    await db.query(`update public.write_queue set next_attempt_at = now() where package_id = $1`, [c.id]);
    await drainCourse(c.id, "w", q, repo);
    expect((await allRows(c.id)).every((r) => r.status === "done")).toBe(true);
    const head = c.working.commits.get(c.working.main!)!.files;
    const text = (p: string) => new TextDecoder().decode(c.working.blobs.get(head.get(p)!.sha));
    expect(text("study-guide/ch1.md")).toBe("# Alembic work, latest\n");
    expect(text("study-guide/ch2.md")).toBe("# Two from Alembic\n");
    expect(text("study-guide/ch3.md")).toBe("# Teacher's new page\n");
    expect(head.has("sources/x.json")).toBe(true);
    expect(c.working.isAncestor(f, c.working.main!)).toBe(true);
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
  });

  it("[DC.3] a crash after the item, before the restore row: handled again, one snapshot, one row, one item; once the restore landed, the push handled again adds nothing (G5 r1 L1)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    const ev = await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    await db.query(`delete from public.write_queue where package_id = $1 and idem_key = $2`, [c.id, `system:undo:${f}`]);
    await db.query(`update public.github_events set processed_at = null where delivery_id = $1`, [ev]);
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    expect(await rows(c.id, "system:undo:%")).toHaveLength(1);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
    // The restore lands (the committer moves the line to it); the push handled once more: nothing new.
    const r = c.working.commit(f, { "study-guide/ch1.md": "# Alembic\n" });
    await db.query(`update public.write_queue set status = 'done', result = $2::text::jsonb, finished_at = now() where package_id = $1 and idem_key = $3`, [c.id, JSON.stringify({ commits: [r] }), `system:undo:${f}`]);
    await setWatch(c.id, { line_head: r });
    await db.query(`update public.github_events set processed_at = null where delivery_id = $1`, [ev]);
    await doorCPass(cfg);
    expect(await snapshotsOf(c.id)).toHaveLength(1);
    expect(await rows(c.id, "system:undo:%")).toHaveLength(1);
    expect(await items(c.id)).toHaveLength(1);
    expect((await watch(c.id))!.line_head).toBe(r);
  });

  it("[DC.14] an undone push never comes back through a restore: not while its undo waits, nor from a head built on it", async () => {
    const c = await course();
    const h1 = c.working.commit(c.a0, { ".alembic/evil.json": "{\"x\":1}" });
    await push(c.wName, { before: c.a0, after: h1 });
    const h2 = c.working.commit(h1, { "study-guide/ch1.md": "# ok edit\n" });
    await push(c.wName, { before: h1, after: h2, pusher: "yu" });
    await doorCPass(cfg);
    expect(await rows(c.id, `system:undo:${h1}`)).toHaveLength(1);
    const x = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(c.wName, { before: h2, after: x, forced: true });
    await doorCPass(cfg);
    for (const row of await rows(c.id, `system:undo:${x}`)) expect(row.payload.files.map((f) => f.path)).not.toContain(".alembic/evil.json");
    expect(c.working.tags.size).toBe(0); // the course as Alembic last had it is still in the history: nothing lost

    // Its undo landed (the fix is in the history of the accepted head): that head is put back again.
    const d = await course();
    const k1 = d.working.commit(d.a0, { ".alembic/evil.json": "{}" });
    await push(d.wName, { before: d.a0, after: k1 });
    await doorCPass(cfg);
    const fix = d.working.commit(k1, { ".alembic/evil.json": null });
    await db.query(`update public.write_queue set status = 'done', result = $2::text::jsonb, finished_at = now() where package_id = $1 and idem_key = $3`, [d.id, JSON.stringify({ commits: [fix] }), `system:undo:${k1}`]);
    await setWatch(d.id, { line_head: fix }); // as the committer does
    const k2 = d.working.commit(fix, { "study-guide/ch1.md": "# Accepted edit\n" });
    await push(d.wName, { before: fix, after: k2, pusher: "yu", commits: [k2] });
    await doorCPass(cfg);
    const y = d.working.commit(d.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(d.wName, { before: k2, after: y, forced: true });
    await doorCPass(cfg);
    expect((await rows(d.id, `system:undo:${y}`))[0]!.payload.files).toEqual([{ path: "study-guide/ch1.md", baseVersion: null, text: "# Accepted edit\n" }]);
  });

  it("[DC.15] a private file already in the public copy before the first sweep is found by the first look", async () => {
    await notDue();
    const c = await course();
    await db.query(`update public.course_watch set swept_at = null where package_id = $1`, [c.id]);
    const leaked = c.pub.commit(c.p0, { "private/instructor/key.md": "answers" });
    await doorCSweep(cfg);
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    const its = await items(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.title).toBe("Private files were found in the public copy of this course on GitHub; Alembic removed them from its current version");
    expect((await watch(c.id))!.public_head).toBe(leaked);
    expect(c.pub.written).toEqual([c.pub.main]); // removed from the current version (O-DC1)
  });

  it("[DC.16] a private file only in an earlier commit of a push is found; one with a name the contract refuses too", async () => {
    const c = await course();
    const p1 = c.pub.commit(c.p0, { "private/instructor/key.md": "answers" });
    const p2 = c.pub.commit(p1, { "private/instructor/key.md": null });
    await push(c.pName, { before: c.p0, after: p2, commits: [p1, p2] });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!).toMatchObject({ leak_paths: ["private/instructor/key.md"], leak_commits: [p1] });

    const d = await course();
    const q1 = d.pub.commit(d.p0, { "private/instructor/answers 100%.md": "answers" });
    await push(d.pName, { before: d.p0, after: q1 });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, d.id)).toBe(true);
  });

  it("[DC.8][DC.17] a leak stays open while any earlier version still holds the file, however the head was replaced", async () => {
    const c = await course();
    const k1 = c.pub.commit(c.p0, { "private/instructor/key.md": "answers" });
    const k2 = c.pub.commit(k1, { "README.md": "more" });
    await push(c.pName, { before: c.p0, after: k2, commits: [k1, k2] });
    await doorCPass(cfg);
    expect((await watch(c.id))!.leak_commits).toEqual([k1, k2]);
    // The leaking head replaced by one without the file, but on top of the commit that brought it in.
    const k2b = c.pub.commit(k1, { "README.md": "more", "private/instructor/key.md": null });
    await push(c.pName, { before: k2, after: k2b, forced: true });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toContain(`leak-history:${k2b}`);
    // A clean public copy: closed.
    const clean = c.pub.commit(c.p0, { "README.md": "more" });
    await push(c.pName, { before: k2b, after: clean, forced: true });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(false);
  });

  it("[DC.18] every branch and tag of the public copy is watched: a private file pushed to another branch opens a leak; a tag still holding one keeps it open", async () => {
    const c = await course();
    const b1 = c.pub.commit(c.p0, { "private/instructor/key.md": "answers" }, false);
    c.pub.branches.set("draft", b1);
    await push(c.pName, { before: ZERO, after: b1, ref: "refs/heads/draft", commits: [b1] });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!.public_head).toBeNull(); // only main is recorded
    // The branch deleted, but a tag still points at the leaking version: a clean push to main doesn't close it.
    c.pub.branches.delete("draft");
    await push(c.pName, { before: b1, after: ZERO, ref: "refs/heads/draft", commits: [] });
    c.pub.tags.set("v1", b1);
    const m1 = c.pub.commit(c.p0, { "README.md": "readme 2" });
    await push(c.pName, { before: c.p0, after: m1, pusher: "yu" });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    // A branch nobody pushed to while Alembic watched, holding another private file: found when closing is checked.
    c.pub.tags.delete("v1");
    c.pub.branches.set("old", c.pub.commit(c.p0, { "private/notes.md": "x" }, false));
    const m2 = c.pub.commit(m1, { "README.md": "readme 3" });
    await push(c.pName, { before: m1, after: m2, pusher: "yu" });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!.leak_paths).toEqual(["private/instructor/key.md", "private/notes.md"]);
    c.pub.branches.delete("old");
    const m3 = c.pub.commit(m2, { "README.md": "readme 4" });
    await push(c.pName, { before: m2, after: m3, pusher: "yu" });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(false);
  });

  it("[DC.19] a push that creates the branch is never recorded unchecked", async () => {
    const c = await course();
    const x = c.working.commit(null, { "study-guide/ch1.md": "# Replaced\n" });
    await push(c.wName, { before: ZERO, after: x });
    await doorCPass(cfg);
    expect((await watch(c.id))!.line_head).toBe(c.a0);
  });

  it("[DC.20] the sweep names the push that made the head: the App's own push to the public copy is Alembic's, not the person's before it", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { line_head: c.a0, public_head: c.p0, swept_at: HOUR_AGO });
    const p1 = c.pub.commit(c.p0, { "study-guide/ch1.md": "# One, published\n" });
    c.pub.activity = [{ before: c.p0, after: p1, type: "push", login: BOT }, { before: "x", after: c.p0, type: "push", login: "yu" }];
    expect(await doorCSweep(cfg)).toBe(1);
    expect((await db.query<{ pusher_login: string }>(`select pusher_login from public.github_events where delivery_id = $1`, [`sweep:yu/${c.pName}:${p1}`])).rows[0]!.pusher_login).toBe(BOT);
    await doorCPass(cfg);
    expect(await items(c.id)).toEqual([]);
  });

  it("[DC.21] the sweep scales with the number of courses and takes at most a few courses of one installation a pass", async () => {
    expect(sweepBatch(13)).toBe(SWEEP_BATCH);
    expect(sweepBatch(3000)).toBe(200); // each of 3,000 courses every 15 minutes
    expect(sweepBatch(1e6)).toBe(SWEEP_BATCH_MAX);
    const saved = db;
    const dbx = await freshDatabase();
    db = dbx;
    try {
      owner = await seedUser(db, "yu");
      for (let n = 0; n < SWEEP_PER_INSTALLATION + 4; n++) await course();
      await doorCSweep(cfg);
      const swept = (await db.query<{ n: number }>(`select count(*)::int as n from public.course_watch where swept_at is not null`)).rows[0]!.n;
      expect(swept).toBe(SWEEP_PER_INSTALLATION);
    } finally {
      db = saved;
      await dbx.close();
      owner = (await db.query<{ id: string }>(`select id from public.profiles where github_username = 'yu'`)).rows[0]!.id;
    }
  }, 120_000);
});

describe("gate G5 round 2: a rewrite is judged against Alembic's own line (door-c-v3 §9)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const snapshots = async (pkg: string) => (await db.query<{ slug: string; commit_sha: string }>(`select slug, commit_sha from public.course_snapshots where package_id = $1 order by created_at`, [pkg])).rows;
  const lineOf = async (pkg: string) => (await new SqlQueueStore(cfg.sql).line(pkg))!.head;

  it("[DC.22] lost webhooks: the sweep finds a rewrite of Alembic's last save although the recorded head is still in the history; the lost version is kept and put back (H-A)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0, swept_at: HOUR_AGO });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    c.working.activity = [{ before: a1, after: f, type: "force_push", login: "mallory" }];
    expect(await lineOf(c.id)).toBe(a1); // the committer moved the line; saves wait while the head is elsewhere
    expect(await doorCSweep(cfg)).toBe(1);
    const ev = (await db.query<{ before_sha: string; forced: boolean; pusher_login: string }>(`select before_sha, forced, pusher_login from public.github_events where repo_full_name = $1`, [`yu/${c.wName}`])).rows;
    expect(ev).toEqual([{ before_sha: a1, forced: true, pusher_login: "mallory" }]);
    await doorCPass(cfg);
    expect((await snapshots(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    const undo = await rows(c.id, `system:undo:${f}`);
    expect(new Map(undo[0]!.payload.files.map((x) => [x.path, x.text]))).toEqual(new Map([["study-guide/ch1.md", "# Teacher's latest\n"], ["study-guide/ch2.md", null]]));
    expect((await items(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
    expect(await lineOf(c.id)).toBe(a1); // until the restore row (over the head) lands
    expect((await rows(c.id, `system:undo:${f}`))[0]!.payload).toMatchObject({ over: f });
  });

  it("[DC.22] a push GitHub doesn't call forced that drops Alembic's last save is restored all the same (H-A)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Over it\n" });
    await push(c.wName, { before: a1, after: f, forced: false });
    await doorCPass(cfg);
    expect((await snapshots(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    expect((await rows(c.id, `system:undo:${f}`))[0]!.payload.files).toEqual([{ path: "study-guide/ch1.md", baseVersion: null, text: "# Teacher's latest\n" }]);
    // An ordinary push on top of Alembic's last save costs one more call, and is no rewrite.
    const g = c.working.commit(f, { "study-guide/ch3.md": "# Three\n" });
    const r = c.working.commit(g, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, r);
    const p = c.working.commit(r, { "study-guide/ch4.md": "# Four\n" });
    await push(c.wName, { before: r, after: p, pusher: "yu" });
    gh.calls.length = 0;
    await doorCPass(cfg);
    expect(gh.calls.filter((x) => x === "isAncestor")).toHaveLength(1);
    expect(await rows(c.id, `system:undo:${p}`)).toHaveLength(0);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toContain(`edited:study-guide/ch4.md:${p}`);
  });

  it("[DC.22] the first look at a course whose head dropped Alembic's last save records the rewrite, never a silent baseline (L-B)", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1, false);
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    await setWatch(c.id, { line_head: null, public_head: c.p0, swept_at: HOUR_AGO }); // no line yet: the first look
    expect(await doorCSweep(cfg)).toBe(1);
    expect((await db.query(`select before_sha, forced from public.github_events where repo_full_name = $1`, [`yu/${c.wName}`])).rows).toEqual([{ before_sha: a1, forced: true }]);
    await doorCPass(cfg);
    expect((await snapshots(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    expect(await rows(c.id, `system:undo:${f}`)).toHaveLength(1);
    // A course whose head holds Alembic's last save: a baseline, as before.
    const d = await course();
    await setWatch(d.id, { line_head: null, public_head: d.p0, swept_at: HOUR_AGO });
    await doorCSweep(cfg);
    expect((await watch(d.id))!.line_head).toBe(d.a0);
    expect((await db.query(`select 1 from public.github_events where repo_full_name = $1`, [`yu/${d.wName}`])).rows).toHaveLength(0);
  });

  it("[DC.23] the snapshot's name taken by another version: a longer name, and the restore goes on (M-A)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    c.working.tags.set(`snapshot/before-github-${a1.slice(0, 7)}`, c.a0);
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    expect(await snapshots(c.id)).toEqual([{ slug: `before-github-${a1.slice(0, 12)}`, commit_sha: a1 }]);
    expect(c.working.tags.get(`snapshot/before-github-${a1.slice(0, 12)}`)).toBe(a1);
    expect(await rows(c.id, `system:undo:${f}`)).toHaveLength(1);
  });

  it("[DC.23] GitHub refuses the snapshot: the latest versions are still put back, the lost version is listed in History, and the item says plainly it couldn't be kept (M-A)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    c.working.tagsRefused = true;
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    expect(await snapshots(c.id)).toEqual([{ slug: `before-github-${a1}`, commit_sha: a1 }]);
    expect(await rows(c.id, `system:undo:${f}`)).toHaveLength(1);
    const it0 = (await items(c.id))[0]!;
    expect(it0.dedupe_key).toBe(`force:${f}`);
    expect(it0.payload.detail).toMatch(/couldn't keep a named copy/);
    expect(`${it0.payload.title} ${it0.payload.detail}`).not.toMatch(GIT_WORDS);
  });

  it("[DC.23] a rewrite that can't be put back is never let go silently: set aside, it says the latest versions were replaced and names the kept version (M-A)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    // The lost text can't be read back (a non-passing failure every time).
    for (const [sha, b] of c.working.blobs) if (new TextDecoder().decode(b) === "# Teacher's latest\n") c.working.blobs.delete(sha);
    await push(c.wName, { before: a1, after: f, forced: true });
    for (let n = 0; n < 12; n++) await doorCPass(cfg);
    const its = await items(c.id);
    expect(its.map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
    expect(its[0]!.interrupt).toBe(true);
    expect(its[0]!.payload.title).toMatch(/replaced the course's latest versions, and Alembic couldn't put them back/);
    expect(its[0]!.payload.detail).toMatch(/kept as the snapshot/);
    expect((await snapshots(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
  });

  it("[DC.13] the committer's wait ends when Door C reported a rewrite it can't put back, whenever Alembic's save finished (L-A)", async () => {
    const many: Record<string, Content> = { "alembic.json": "{}" };
    for (let n = 0; n <= MAX_RESTORE_FILES; n++) many[`study-guide/p${n}.md`] = `page ${n}`;
    const c = await course(many);
    const a1 = c.working.commit(c.a0, { "study-guide/p0.md": "teacher" });
    const changed: Record<string, Content> = {};
    for (let n = 0; n <= MAX_RESTORE_FILES; n++) changed[`study-guide/p${n}.md`] = `rewritten ${n}`;
    const f = c.working.commit(c.a0, changed);
    const ev = await push(c.wName, { before: a1, after: f, forced: true });
    await db.query(`update public.github_events set received_at = now() - interval '2 seconds' where delivery_id = $1`, [ev]);
    await own(c.id, a1); // its row finished a moment after the push arrived
    await doorCPass(cfg);
    expect((await items(c.id)).map((i) => i.dedupe_key).sort()).toEqual([`edited-many:${f}`, `force:${f}`]); // its edits checked (DC.39)
    expect(await lineOf(c.id)).toBe(f); // reported, GitHub's state is the line: saves go on
  });

  it("[DC.16] a private file added and removed past the 20th commit of a push is found (M-B)", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    let h = c.p0; const ids: string[] = [];
    for (let n = 0; n < 25; n++) {
      h = c.pub.commit(h, n === 21 ? { "private/instructor/key.md": "answers" } : n === 23 ? { "private/instructor/key.md": null } : { "README.md": `r${n}` });
      ids.push(h);
    }
    await push(c.pName, { before: c.p0, after: h, commits: ids });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!.leak_paths).toEqual(["private/instructor/key.md"]);
    expect((await watch(c.id))!.leak_commits).toEqual([ids[21]]);
  });

  it("[DC.16] when GitHub can't say which commits touched the private folders, the leak opens anyway and says it couldn't be fully checked (M-B)", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    let h = c.p0; const ids: string[] = [];
    for (let n = 0; n < 25; n++) { h = c.pub.commit(h, { "README.md": `r${n}` }); ids.push(h); }
    await push(c.pName, { before: c.p0, after: h, commits: ids });
    const listCommits = gh.client.listCommits;
    gh.client.listCommits = async (co, o) => { if (o?.path) throw new GitHubError("Validation Failed", 422); return listCommits(co, o); };
    try {
      await doorCPass(cfg);
    } finally {
      gh.client.listCommits = listCommits;
    }
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toContain(`leak-unchecked:${h}`);
  });

  it("[DC.18] deleting the last branch that held a private file closes the leak (L-D)", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const b = c.pub.commit(c.p0, { "private/instructor/key.md": "answers" }, false);
    c.pub.branches.set("draft", b);
    await push(c.pName, { before: "0".repeat(40), after: b, ref: "refs/heads/draft", commits: [b] });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    c.pub.branches.delete("draft");
    await push(c.pName, { before: b, after: "0".repeat(40), ref: "refs/heads/draft", commits: [] });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(false);
    expect((await items(c.id)).map((i) => i.dedupe_key).filter((k) => k.startsWith("leak-closed:"))).toHaveLength(1);
  });
});

describe("gate G5 round 3: one recorded line (door-c-v3 §10)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const forceItems = async (pkg: string) => (await items(pkg)).filter((i) => i.dedupe_key.startsWith("force:"));

  it("[DC.26] a rewrite too large to put back is reported once and taken as the line: later ordinary pushes are checked (forbidden content undone, edits reported), never judged a rewrite or restored over (H-1, PA)", async () => {
    const files: Record<string, Content> = { "alembic.json": "{}" };
    for (let i = 0; i < 250; i++) files[`study-guide/p${i}.md`] = `# p${i}\n`;
    const c = await course(files);
    const a1 = c.working.commit(c.a0, { "study-guide/p0.md": "# a1\n" });
    await own(c.id, a1);
    const changed: Record<string, Content> = {};
    for (let i = 0; i < 250; i++) changed[`study-guide/p${i}.md`] = `# rewritten ${i}\n`;
    const f = c.working.commit(c.a0, changed);
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    expect((await forceItems(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
    expect((await watch(c.id))!.line_head).toBe(f);
    // The teacher keeps working on GitHub: a forbidden file and an edit.
    const x = c.working.commit(f, { ".alembic/evil.json": "{}", "study-guide/p1.md": "# teacher edit\n" });
    await push(c.wName, { before: f, after: x, pusher: "yu" });
    await doorCPass(cfg);
    const undo = await rows(c.id, `system:undo:${x}`);
    expect(undo.map((r) => r.payload.files.map((q) => [q.path, q.text]))).toEqual([[[".alembic/evil.json", null]]]);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toContain(`edited:study-guide/p1.md:${x}`);
    // Most pages put back by hand: an ordinary push, never a restore over the teacher's newest edit.
    const back: Record<string, Content> = {};
    for (let i = 100; i < 250; i++) back[`study-guide/p${i}.md`] = `# p${i}\n`;
    const y = c.working.commit(x, { ...back, "study-guide/p2.md": "# teacher's newest edit\n" });
    await push(c.wName, { before: x, after: y, pusher: "yu" });
    await doorCPass(cfg);
    for (const r of await rows(c.id, `system:undo:${y}`)) expect(r.payload.files.map((q) => q.path)).not.toContain("study-guide/p2.md");
    expect(await forceItems(c.id)).toHaveLength(1);
    expect(c.working.tags.size).toBe(1);
  });

  it("[DC.26] Alembic's last version gone from GitHub: said once, the push itself still checked, the head taken as the line through its undo (DC.39); later pushes are ordinary (H-1, PB)", async () => {
    const c = await course();
    const ghost = createHash("sha1").update("ghost").digest("hex");
    await own(c.id, ghost);
    const x = c.working.commit(c.a0, { ".alembic/evil.json": "{}", "study-guide/ch1.md": "# edit\n" });
    await push(c.wName, { before: c.a0, after: x, pusher: "yu" });
    await doorCPass(cfg);
    expect((await forceItems(c.id))[0]!.payload.detail).toMatch(/can't be found on GitHub any more/);
    expect((await rows(c.id, `system:undo:${x}`))[0]!.payload.files.map((q) => q.path)).toEqual([".alembic/evil.json"]);
    // Something undone: the line stays until the undo row lands, which moves it (spot-check r5 M).
    expect((await watch(c.id))!.line_head).toBe(ghost);
    await drainCourse(c.id, "w", Object.assign(Object.create(new SqlQueueStore(cfg.sql)) as SqlQueueStore, { baseText: async () => undefined }) as QueueStore, workingRepoOf(c.working));
    const x2 = c.working.main!;
    expect(x2).not.toBe(x);
    expect(c.working.commits.get(x2)!.files.has(".alembic/evil.json")).toBe(false);
    expect((await watch(c.id))!.line_head).toBe(x2);
    const y = c.working.commit(x2, { "study-guide/ch1.md": "# edit 2\n" });
    await push(c.wName, { before: x2, after: y, pusher: "yu" });
    await doorCPass(cfg);
    expect(await forceItems(c.id)).toHaveLength(1);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toContain(`edited:study-guide/ch1.md:${y}`);
    expect((await watch(c.id))!.line_head).toBe(y);
  });

  it("[DC.27] the first look takes a rewrite the earlier Door C already reported as the line (the deploy rule); one it didn't report is a rewrite once", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1, false);
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    await db.query(`select public.needs_you_raise($1, 'edited-elsewhere', 'platform', $2, '{"title":"t"}'::jsonb, null, null, true)`, [c.id, `force:${f}`]);
    await setWatch(c.id, { line_head: null, public_head: c.p0, swept_at: HOUR_AGO });
    expect(await doorCSweep(cfg)).toBe(0);
    expect((await watch(c.id))!.line_head).toBe(f);
    expect(c.working.tags.size).toBe(0);
  });

  it("[DC.23] a rewrite set aside before anything was kept still names the lost version, listed in History, and its head is taken as the line (L-4)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch2.md": "# Other\n" });
    await push(c.wName, { before: a1, after: f, forced: true });
    const list = gh.client.listTreeEntries;
    gh.client.listTreeEntries = async (co, ref) => { if (ref === f) throw new GitHubError("Validation Failed", 422); return list(co, ref); };
    try {
      for (let n = 0; n < 12; n++) await doorCPass(cfg);
    } finally {
      gh.client.listTreeEntries = list;
    }
    const its = await forceItems(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.title).toMatch(/couldn't put them back/);
    expect(its[0]!.payload.detail).toMatch(/listed under Snapshots as “Before changes made on GitHub/);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    expect((await watch(c.id))!.line_head).toBe(f);
  });

  it("[DC.16] a leak opened because a change couldn't be fully checked closes once a clean version is checked (L-2)", async () => {
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    let h = c.p0; const ids: string[] = [];
    for (let n = 0; n < 25; n++) { h = c.pub.commit(h, { "README.md": `r${n}` }); ids.push(h); }
    await push(c.pName, { before: c.p0, after: h, commits: ids });
    const listCommits = gh.client.listCommits;
    gh.client.listCommits = async (co, o) => { if (o?.path) throw new GitHubError("Validation Failed", 422); return listCommits(co, o); };
    try {
      await doorCPass(cfg);
    } finally {
      gh.client.listCommits = listCommits;
    }
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!.leak_commits ?? []).not.toContain(h);
    const p = c.pub.commit(h, { "README.md": "clean" });
    await push(c.pName, { before: h, after: p, pusher: "yu" });
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(false);
  });

  it("[DC.16] the sweep's public listing cut short at 100 commits fails closed: a private file in an older commit of the missed pushes is still found (L-3)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0, swept_at: HOUR_AGO });
    let h = c.p0;
    for (let n = 0; n < 105; n++) h = c.pub.commit(h, n === 1 ? { "private/instructor/key.md": "answers" } : n === 2 ? { "private/instructor/key.md": null } : { "README.md": `r${n}` });
    expect(await doorCSweep(cfg)).toBe(1);
    const ev = (await db.query<{ commit_ids: string[] }>(`select commit_ids from public.github_events where delivery_id = $1`, [`sweep:yu/${c.pName}:${h}`])).rows[0]!;
    expect(ev.commit_ids.at(-1)).toBe("(more)");
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
    expect((await watch(c.id))!.leak_paths).toContain("private/instructor/key.md");
  });
});

describe("gate G5 round 4 (door-c-v3 §11)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const forceItems = async (pkg: string) => (await items(pkg)).filter((i) => i.dedupe_key.startsWith("force:"));
  const qOf = () => { const store = new SqlQueueStore(cfg.sql); return { store, q: Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined }) as QueueStore }; };
  const due = (id: string) => db.query(`update public.write_queue set next_attempt_at = now() where package_id = $1`, [id]);
  const textAt = (c: Course, p: string) => {
    const e = c.working.commits.get(c.working.main!)!.files.get(p);
    return e ? new TextDecoder().decode(c.working.blobs.get(e.sha)) : null;
  };
  const save = (c: Course, idem: string, path: string, text: string) => new SqlQueueStore(cfg.sql).insert({
    packageId: c.id, kind: "sync", idem, actorId: owner, payload: { files: [{ path, baseVersion: null, text }], fromOpenEditor: true } });
  const statusOf = async (c: Course, idem: string) => (await db.query<{ status: string }>(`select status from public.write_queue where package_id = $1 and idem_key = $2`, [c.id, idem])).rows[0]?.status;

  it("[DC.28] main set back to an older version (in the line's history) is a rewrite: kept, put back, and the waiting save lands (H1, K1)", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest save (only copy)\n" });
    await own(c.id, a1);
    await setWatch(c.id, { public_head: c.p0 });
    c.working.main = c.a0; // set back to a0
    c.working.activity = [{ before: a1, after: c.a0, type: "force_push", login: "mallory" }];
    await push(c.wName, { before: a1, after: c.a0, forced: true, commits: [] });
    await save(c, "save:k1", "study-guide/ch2.md", "# new\n");
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    const its = await forceItems(c.id);
    expect(its.map((i) => i.dedupe_key)).toEqual([`force:${c.a0}`]);
    expect(its[0]!.payload.title).toMatch(/by mallory .*put them back/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    const { q } = qOf();
    for (let n = 0; n < 2; n++) { await due(c.id); await drainCourse(c.id, "w", q, workingRepoOf(c.working)); }
    expect(await statusOf(c, "sync:save:k1")).toBe("done");
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Teacher's latest save (only copy)\n");
    expect(textAt(c, "study-guide/ch2.md")).toBe("# new\n");
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
    // A late webhook for the earlier push (its head now in the line, GitHub's head elsewhere): nothing.
    await push(c.wName, { before: c.a0, after: a1, pusher: BOT });
    await push(c.wName, { before: a1, after: c.a0, forced: true, commits: [] });
    await doorCPass(cfg);
    expect(await forceItems(c.id)).toHaveLength(1);
  });

  it("[DC.28] the same, webhook lost: the sweep finds it (H1, K2)", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# latest\n" });
    await own(c.id, a1);
    await setWatch(c.id, { public_head: c.p0, swept_at: HOUR_AGO });
    c.working.main = c.a0;
    c.working.activity = [{ before: a1, after: c.a0, type: "force_push", login: "mallory" }];
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    expect((await rows(c.id, `system:undo:${c.a0}`)).map((r) => r.payload.files.map((f) => [f.path, f.text]))).toEqual([[["study-guide/ch1.md", "# latest\n"]]]);
  });

  it("[DC.28] after a restore landed, the same rewritten head pushed again is put back again: never skipped, by a webhook or by the sweep (H1, K3)", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1);
    await setWatch(c.id, { public_head: c.p0 });
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    const { q } = qOf();
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    const r = c.working.main!;
    expect(r).not.toBe(f);
    // The rewriter pushes the same head again; the webhook is lost: the sweep finds it.
    const again = async (prev: string) => {
      c.working.main = f;
      c.working.activity = [{ before: prev, after: f, type: "force_push", login: "mallory" }];
      await setWatch(c.id, { swept_at: HOUR_AGO });
      expect(await doorCSweep(cfg)).toBe(1);
      await doorCPass(cfg);
      // Not recorded again while its restore waits.
      await setWatch(c.id, { swept_at: HOUR_AGO });
      expect(await doorCSweep(cfg)).toBe(0);
    };
    await again(r);
    await save(c, "save:k3", "study-guide/ch2.md", "# two\n");
    expect((await forceItems(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`, `force:${f}:${r.slice(0, 12)}`]);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1, r]);
    for (let n = 0; n < 2; n++) { await due(c.id); await drainCourse(c.id, "w", q, workingRepoOf(c.working)); }
    expect(await statusOf(c, "sync:save:k3")).toBe("done");
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Alembic\n");
    const r2 = c.working.main!;
    expect((await watch(c.id))!.line_head).toBe(r2);
    // Once more: the sweep saw this head before (against another line), and still looks at it.
    await again(r2);
    await due(c.id);
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Alembic\n");
    expect(c.working.main).not.toBe(r2);
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
    // A redelivery of the first push adds nothing.
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    expect(await forceItems(c.id)).toHaveLength(3);
  });

  it("[DC.29] the line lagging Alembic's own commit (a crash before the line was written): an outside push on top is judged from Alembic's commit, never undoing it nor blaming the pusher (M1, C1)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "private/sources/s1.json": "{\"title\":\"Alembic's record\"}\n", "study-guide/ch2.md": "# Teacher's save\n" });
    await own(c.id, a1, false); // finished, the line not moved
    const x = c.working.commit(a1, { "study-guide/ch1.md": "# mallory's ordinary edit\n" });
    await push(c.wName, { before: a1, after: x, commits: [x] });
    await doorCPass(cfg);
    expect(await rows(c.id, `system:undo:%`)).toEqual([]);
    expect((await items(c.id)).map((i) => i.dedupe_key)).toEqual([`edited:study-guide/ch1.md:${x}`]);
    expect((await watch(c.id))!.line_head).toBe(x);
    expect(textAt(c, "private/sources/s1.json")).not.toBeNull();
  });

  it("[DC.29] Alembic's own push whose line wasn't written is taken into the line at its webhook, without the sweep (M1, C2)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch2.md": "# save\n" });
    await own(c.id, a1, false);
    await push(c.wName, { before: c.a0, after: a1, pusher: BOT });
    await doorCPass(cfg);
    expect((await watch(c.id))!.line_head).toBe(a1);
    // The committer moved the line past it already: no GitHub call.
    const a2 = c.working.commit(a1, { "study-guide/ch2.md": "# save 2\n" });
    await own(c.id, a2);
    gh.calls.length = 0;
    await push(c.wName, { before: c.a0, after: a1, pusher: BOT });
    await doorCPass(cfg);
    expect(gh.calls).toEqual([]);
    expect((await watch(c.id))!.line_head).toBe(a2);
  });

  it("[DC.30] a push on top of a rewrite before its restore lands belongs to that rewrite: one item naming the first pusher, the later page kept and reported as its pusher's (L1, R2)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(c.wName, { before: a1, after: f, forced: true, pusher: "mallory" });
    await doorCPass(cfg);
    const g = c.working.commit(f, { "study-guide/ch3.md": "# co-author page\n", ".alembic/x.json": "{}" });
    await push(c.wName, { before: f, after: g, pusher: "coauthor" });
    await doorCPass(cfg);
    const its = await items(c.id);
    expect(its.filter((i) => i.dedupe_key.startsWith("force:") && !i.dedupe_key.endsWith(":later")).map((i) => i.payload.title)).toEqual([
      "Changes made on GitHub by mallory replaced the course's latest versions; Alembic put them back"]);
    expect(its.map((i) => i.dedupe_key)).toContain(`edited:study-guide/ch3.md:${g}`);
    expect(its.find((i) => i.dedupe_key === `force:${g}:later`)?.payload.title).toMatch(/by coauthor/);
    for (const i of its) expect(`${i.payload.title} ${i.payload.detail ?? ""}`).not.toMatch(GIT_WORDS);
    const { q } = qOf();
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect(textAt(c, "study-guide/ch3.md")).toBe("# co-author page\n");
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Alembic\n");
    expect(textAt(c, ".alembic/x.json")).toBeNull();
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
  });

  it("[DC.31] Door C's row that couldn't be written: the owner is told the earlier version is kept (named) but wasn't written back (L2)", async () => {
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    // GitHub refuses the write for good (a 422).
    const refusing = (repo: WorkingRepo): WorkingRepo => ({ ...repo, async commitChain() { throw Object.assign(new Error("Unprocessable"), { status: 422 }); } });
    const { q } = qOf();
    await drainCourse(c.id, "w", q, refusing(workingRepoOf(c.working)));
    expect(await statusOf(c, `system:undo:${f}`)).toBe("refused");
    const follow = (await items(c.id)).find((i) => i.dedupe_key === `force:${f}:not-written`);
    expect(follow?.interrupt).toBe(true);
    expect(follow?.payload.detail).toMatch(/kept as the snapshot “Before changes made on GitHub/);
    expect(`${follow!.payload.title} ${follow!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect((await watch(c.id))!.line_head).toBe(f);
    // An ordinary push's undo that couldn't be written: said too.
    const x = c.working.commit(f, { ".alembic/evil.json": "{}" });
    await push(c.wName, { before: f, after: x, pusher: "yu" });
    await doorCPass(cfg);
    await drainCourse(c.id, "w", q, refusing(workingRepoOf(c.working)));
    expect((await items(c.id)).find((i) => i.dedupe_key === `undo:${x}:not-written`)?.payload.title).toMatch(/couldn't be undone/);
  });

  it("[DC.32] the first look compares with Alembic's newest commit on the branch, not the newest row finished (a recovered one is older) (L3)", async () => {
    await notDue();
    const c = await course();
    const r1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# r1\n" });
    const r2 = c.working.commit(r1, { "study-guide/ch1.md": "# r2, Alembic's newest\n" });
    const ins = (sha: string, recovered: boolean, ago: string) => db.query(
      `insert into public.write_queue (package_id, kind, payload, idem_key, status, result, finished_at) values ($1, 'system', '{}', $2, 'done', $3::text::jsonb, now() + $4::interval)`,
      [c.id, `system:l3-${sha.slice(0, 8)}`, JSON.stringify({ commits: [sha], recovered }), ago]);
    await ins(r2, false, "1 minute");
    await ins(r1, true, "2 minutes"); // recovered after r2 finished
    const f = c.working.commit(r1, { "study-guide/ch2.md": "# dropped r2\n" });
    c.working.activity = [{ before: r2, after: f, type: "force_push", login: "mallory" }];
    await setWatch(c.id, { line_head: null, public_head: c.p0, swept_at: HOUR_AGO });
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([r2]);
    expect((await forceItems(c.id)).map((i) => i.dedupe_key)).toEqual([`force:${f}`]);
  });
});

describe("gate G5 round 5 (door-c-v3 §12)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const qOf = () => { const store = new SqlQueueStore(cfg.sql); return { store, q: Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined }) as QueueStore }; };
  const due = (id: string) => db.query(`update public.write_queue set next_attempt_at = now() where package_id = $1`, [id]);
  const textAt = (c: Course, p: string) => {
    const e = c.working.commits.get(c.working.main!)!.files.get(p);
    return e ? new TextDecoder().decode(c.working.blobs.get(e.sha)) : null;
  };
  const save = (c: Course, idem: string, path: string, text: string) => new SqlQueueStore(cfg.sql).insert({
    packageId: c.id, kind: "sync", idem, actorId: owner, payload: { files: [{ path, baseVersion: null, text }], fromOpenEditor: true } });
  const statusOf = async (c: Course, idem: string) => (await db.query<{ status: string }>(`select status from public.write_queue where package_id = $1 and idem_key = $2`, [c.id, idem])).rows[0]?.status;
  const drainN = async (c: Course, n = 3) => { const { q } = qOf(); for (let i = 0; i < n; i++) { await due(c.id); await drainCourse(c.id, "w", q, workingRepoOf(c.working)); } };
  const restoreRows = async (c: Course) => (await db.query<{ n: number }>(
    `select count(*)::int as n from public.write_queue where package_id = $1 and idem_key like 'system:undo:%' and jsonb_typeof(payload->'snapshot') = 'string'`, [c.id])).rows[0]!.n;

  it("[DC.33] an undo superseded twice, then main set back to the first head against the same line: a fresh row undoes it and the waiting save lands (M-A, S1)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const { q } = qOf();
    const h = c.working.commit(c.a0, { "private/sources/s1.json": "{\"x\":1}\n" });
    await push(c.wName, { before: c.a0, after: h });
    await doorCPass(cfg);
    const h2 = c.working.commit(h, { "study-guide/ch1.md": "# mallory 2\n" });
    await push(c.wName, { before: h, after: h2 });
    await drainCourse(c.id, "w", q, workingRepoOf(c.working)); // undo:h superseded
    await doorCPass(cfg);
    c.working.main = h;
    await push(c.wName, { before: h2, after: h, forced: true });
    await drainCourse(c.id, "w", q, workingRepoOf(c.working)); // undo:h2 superseded
    await doorCPass(cfg);
    expect(await statusOf(c, `system:undo:${h}:${c.a0.slice(0, 12)}`)).toBe("queued");
    await save(c, "save:r5a", "study-guide/ch9.md", "# saved\n");
    await drainN(c);
    expect(await statusOf(c, "sync:save:r5a")).toBe("done");
    expect(textAt(c, "private/sources/s1.json")).toBeNull();
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
    // Handling the same push again adds nothing.
    await push(c.wName, { before: h2, after: h, forced: true });
    await doorCPass(cfg);
    expect(await rows(c.id, `system:undo:${h}%`)).toHaveLength(2);
  });

  it("[DC.33] rewrite heads toggled before each restore lands: every recurrence against the same line gets a fresh row; the waiting save lands (M-B, S2)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# F1\n" }, false);
    const f2 = c.working.commit(c.a0, { "study-guide/ch1.md": "# F2\n" }, false);
    const { q } = qOf();
    let prev = a1;
    for (const [i, f] of [f1, f2, f1, f2, f1].entries()) {
      c.working.main = f;
      await push(c.wName, { before: prev, after: f, forced: true });
      prev = f;
      if (i > 0) await drainCourse(c.id, "w", q, workingRepoOf(c.working));
      await doorCPass(cfg);
    }
    expect(await restoreRows(c)).toBe(5);
    await save(c, "save:r5b", "study-guide/ch9.md", "# saved\n");
    await drainN(c);
    expect(await statusOf(c, "sync:save:r5b")).toBe("done");
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Teacher's latest\n");
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
  });

  it("[DC.33] the sweep looks at a head again while a save waits and no Door C row is there, though it recorded that head against that line before (M-B)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0, swept_at: HOUR_AGO });
    const { q } = qOf();
    const h = c.working.commit(c.a0, { "private/sources/s1.json": "{\"x\":1}\n" });
    expect(await doorCSweep(cfg)).toBe(1); // webhook lost
    await doorCPass(cfg);
    const h2 = c.working.commit(h, { "study-guide/ch1.md": "# mallory 2\n" });
    await push(c.wName, { before: h, after: h2 });
    await drainCourse(c.id, "w", q, workingRepoOf(c.working)); // undo:h superseded
    await doorCPass(cfg);
    c.working.main = h; // set back, webhook lost
    await drainCourse(c.id, "w", q, workingRepoOf(c.working)); // undo:h2 superseded
    await save(c, "save:r5c", "study-guide/ch9.md", "# saved\n");
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect(await statusOf(c, "sync:save:r5c")).toBe("retry");
    await setWatch(c.id, { swept_at: HOUR_AGO });
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    await drainN(c);
    expect(await statusOf(c, "sync:save:r5c")).toBe("done");
    expect(textAt(c, "private/sources/s1.json")).toBeNull();
    // Nothing waits now: the sweep doesn't look again.
    await setWatch(c.id, { swept_at: HOUR_AGO });
    expect(await doorCSweep(cfg)).toBe(0);
  });

  it("[DC.34] more than 5 rewrites in an hour: Alembic stops putting the course back for an hour, says so once, takes GitHub's version, and resumes after the hour", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# F1\n" }, false);
    const f2 = c.working.commit(c.a0, { "study-guide/ch1.md": "# F2\n" }, false);
    const { q } = qOf();
    let prev = a1;
    const rewrite = async (f: string) => {
      c.working.main = f;
      await push(c.wName, { before: prev, after: f, forced: true });
      prev = f;
      await drainCourse(c.id, "w", q, workingRepoOf(c.working));
      await doorCPass(cfg);
    };
    for (const f of [f1, f2, f1, f2, f1]) await rewrite(f);
    expect(await restoreRows(c)).toBe(5);
    const limitItems = async () => (await items(c.id)).filter((i) => i.dedupe_key.startsWith("force-limit:"));
    expect(await limitItems()).toHaveLength(0);
    await rewrite(f2); // the sixth
    expect(await restoreRows(c)).toBe(5);
    const its = await limitItems();
    expect(its).toHaveLength(1);
    expect(its[0]!.interrupt).toBe(true);
    expect(its[0]!.payload.title).toBe("Changes on GitHub keep replacing the course; Alembic stopped putting it back");
    expect(its[0]!.payload.detail).toMatch(/earlier versions are in History/);
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect((await watch(c.id))!.line_head).toBe(f2);
    expect((await snapshotsOf(c.id)).length).toBeLessThanOrEqual(5);
    await save(c, "save:r5d", "study-guide/ch9.md", "# saved\n");
    await drainN(c);
    expect(await statusOf(c, "sync:save:r5d")).toBe("done");
    expect(textAt(c, "study-guide/ch1.md")).toBe("# F2\n");
    // Within the hour: taken as it is, no new item.
    const s = c.working.main!;
    prev = s;
    const f3 = c.working.commit(c.a0, { "study-guide/ch1.md": "# F3\n" }, false);
    await rewrite(f3);
    expect(await restoreRows(c)).toBe(5);
    expect(await limitItems()).toHaveLength(1);
    expect((await watch(c.id))!.line_head).toBe(f3);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toContain(s); // still kept
    // An hour later: put back again.
    await db.query(`update public.write_queue set created_at = created_at - interval '61 minutes' where package_id = $1`, [c.id]);
    await db.query(`update public.course_snapshots set created_at = created_at - interval '61 minutes' where package_id = $1`, [c.id]);
    await db.query(`update public.course_watch set rewrites_paused_at = rewrites_paused_at - interval '61 minutes' where package_id = $1`, [c.id]);
    await rewrite(f1);
    expect(await restoreRows(c)).toBe(6);
    await drainN(c);
    expect(textAt(c, "study-guide/ch1.md")).toBe("# F3\n");
    expect(await limitItems()).toHaveLength(1);
  });

  it("[DC.35] a Door C row ending after the line moved on never sets the line back; one judged against an older line is never built (L-A, S4)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# rewritten by mallory\n" });
    await push(c.wName, { before: a1, after: f, forced: true });
    await doorCPass(cfg);
    const g = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" }); // put back by hand
    await push(c.wName, { before: f, after: g, forced: true });
    await doorCPass(cfg);
    expect((await watch(c.id))!.line_head).toBe(g);
    await db.query(`update public.write_queue set abandons = 8 where package_id = $1 and idem_key = $2`, [c.id, `system:undo:${f}`]);
    const { q } = qOf();
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect(await statusOf(c, `system:undo:${f}`)).toBe("failed");
    expect((await watch(c.id))!.line_head).toBe(g);
    expect((await items(c.id)).map((i) => i.dedupe_key)).not.toContain(`force:${f}:not-written`);
    await setWatch(c.id, { swept_at: HOUR_AGO });
    await doorCSweep(cfg);
    await doorCPass(cfg);
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Teacher's latest\n");
    expect((await watch(c.id))!.line_head).toBe(c.working.main);

    // A restore judged against an older line, met again on its head after the line moved on: refused, never built.
    const d = await course();
    await setWatch(d.id, { public_head: d.p0 });
    const b1 = d.working.commit(d.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(d.id, b1);
    const x = d.working.commit(d.a0, { "study-guide/ch1.md": "# rewritten\n" });
    await push(d.wName, { before: b1, after: x, forced: true });
    await doorCPass(cfg);
    const y = d.working.commit(d.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await push(d.wName, { before: x, after: y, forced: true });
    await doorCPass(cfg);
    const y2 = d.working.commit(y, { "study-guide/ch2.md": "# teacher's new save\n" });
    await own(d.id, y2); // the teacher saves on the line
    d.working.main = x; // set back to the rewrite, webhook lost
    await drainCourse(d.id, "w", q, workingRepoOf(d.working));
    expect(await statusOf(d, `system:undo:${x}`)).toBe("refused");
    await setWatch(d.id, { swept_at: HOUR_AGO });
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    await drainN(d);
    expect(textAt(d, "study-guide/ch2.md")).toBe("# teacher's new save\n");
    expect((await watch(d.id))!.line_head).toBe(d.working.main);
  });

  it("[DC.36] a webhook setting main back to a head an earlier sweep event listed is judged by the line, not skipped (L-B, S3)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0, swept_at: HOUR_AGO });
    const h1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# h1\n" });
    c.working.commit(h1, { "study-guide/ch1.md": "# h2\n" });
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    await save(c, "save:r5e", "study-guide/ch2.md", "# teacher's save\n");
    await drainN(c, 1);
    const s = c.working.main!;
    expect((await watch(c.id))!.line_head).toBe(s);
    c.working.main = h1;
    await push(c.wName, { before: s, after: h1, forced: true });
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([s]);
    await drainN(c, 1);
    expect(textAt(c, "study-guide/ch2.md")).toBe("# teacher's save\n");
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
  });

  it("[DC.37] main set back to the line from Alembic's own commit the line lags: the own commit is kept and put back, never taken as nothing (L-C)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch2.md": "# Teacher's save\n" });
    await own(c.id, a1, false); // landed, the line not written
    c.working.main = c.a0;
    await push(c.wName, { before: a1, after: c.a0, forced: true, commits: [] });
    await doorCPass(cfg);
    expect((await snapshotsOf(c.id)).map((x) => x.commit_sha)).toEqual([a1]);
    await drainN(c, 1);
    expect(textAt(c, "study-guide/ch2.md")).toBe("# Teacher's save\n");
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
  });

  it("[DC.38] a push on top of a rewrite: a page the rewrite changed too is put back and listed, never kept as the later version; a page the rewrite left alone is kept (L-D)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1);
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# Rewritten\n" });
    await push(c.wName, { before: a1, after: f, forced: true, pusher: "mallory" });
    await doorCPass(cfg);
    const g = c.working.commit(f, { "study-guide/ch1.md": "# Rewritten, then edited\n", "study-guide/ch3.md": "# co-author page\n" });
    await push(c.wName, { before: f, after: g, pusher: "coauthor" });
    await doorCPass(cfg);
    const its = await items(c.id);
    expect(its.map((i) => i.dedupe_key)).not.toContain(`edited:study-guide/ch1.md:${g}`);
    expect(its.map((i) => i.dedupe_key)).toContain(`edited:study-guide/ch3.md:${g}`);
    expect(its.find((i) => i.dedupe_key === `force:${g}:later`)?.payload.detail).toMatch(/put back/);
    await drainN(c, 1);
    expect(textAt(c, "study-guide/ch1.md")).toBe("# Alembic\n");
    expect(textAt(c, "study-guide/ch3.md")).toBe("# co-author page\n");
  });
});

describe("spot-check after round 5: a rewrite taken without being put back is still checked (door-c-v3 §13)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const qOf = () => { const store = new SqlQueueStore(cfg.sql); return { store, q: Object.assign(Object.create(store) as SqlQueueStore, { baseText: async () => undefined }) as QueueStore }; };
  const filesAtMain = (c: Course) => [...c.working.commits.get(c.working.main!)!.files.keys()];
  const textAt = (c: Course, p: string) => {
    const e = c.working.commits.get(c.working.main!)!.files.get(p);
    return e ? new TextDecoder().decode(c.working.blobs.get(e.sha)) : null;
  };

  it("[DC.39] paused: a rewrite carrying forbidden content is taken, but what it brought is checked against the line and the forbidden content undone (H, S5)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    await setWatch(c.id, { rewrites_paused_at: { sql: "now()" } });
    const f = c.working.commit(c.a0, { "study-guide/ch1.md": "# mallory\n", "private/sources/evil.json": "{}", ".alembic/x.json": "{}" });
    await push(c.wName, { before: a1, after: f, forced: true, pusher: "mallory" });
    await doorCPass(cfg);
    // Judged against the line, which stays until the undo lands.
    expect((await watch(c.id))!.line_head).toBe(a1);
    expect(await rows(c.id, `system:undo:${f}%`)).toHaveLength(1);
    const { q } = qOf();
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect(filesAtMain(c)).not.toContain("private/sources/evil.json");
    expect(filesAtMain(c)).not.toContain(".alembic/x.json");
    expect(textAt(c, "study-guide/ch1.md")).toBe("# mallory\n"); // the rewrite itself is taken (the pause)
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
    expect((await items(c.id)).some((i) => i.dedupe_key.startsWith(`undo:${f}`))).toBe(true);
  });

  it("[DC.39] paused, the push's before in its history: the undo row is judged against the current line, and Door C never moves the line under it (M, S6)", async () => {
    await notDue();
    const c = await course();
    await setWatch(c.id, { public_head: c.p0 });
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Teacher's latest\n" });
    await own(c.id, a1);
    await setWatch(c.id, { rewrites_paused_at: { sql: "now()" } });
    const f1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# mallory\n" });
    const f2 = c.working.commit(f1, { "private/sources/evil.json": "{}" });
    await push(c.wName, { before: f1, after: f2, forced: true, commits: [f2] });
    const { q } = qOf();
    // The committer runs at the moment any line is written (before the fix: Door C's move to the head, after it had
    // queued the undo row judged against that head: the row was refused as superseded and the content stayed).
    const orig = cfg.sql.query;
    let fired = false;
    cfg.sql = { query: async (text: string, params?: unknown[]) => {
      if (!fired && /update public.course_watch set line_head/.test(text) && params?.[0] === c.id) { fired = true; await drainCourse(c.id, "w", q, workingRepoOf(c.working)); }
      return orig(text, params);
    } } as typeof cfg.sql;
    try { await doorCPass(cfg); } finally { cfg.sql = { query: orig } as typeof cfg.sql; }
    await drainCourse(c.id, "w", q, workingRepoOf(c.working));
    expect((await db.query<{ status: string; line: string | null }>(`select status, payload->>'line' as line from public.write_queue where package_id = $1 and idem_key like $2`,
      [c.id, `system:undo:${f2}%`])).rows).toEqual([{ status: "done", line: a1 }]);
    expect(filesAtMain(c)).not.toContain("private/sources/evil.json");
    expect((await watch(c.id))!.line_head).toBe(c.working.main);
  });
});

describe("what the sweep leaves alone (door-c-v3 §4)", () => {
  let db2: PGlite;
  afterAll(async () => { await db2?.close(); });

  it("[DC.6] skips a course with an unhandled push or a change being saved; at most SWEEP_BATCH a pass, oldest first", async () => {
    const saved = db;
    db2 = await freshDatabase();
    db = db2;
    try {
      owner = await seedUser(db, "yu");
      const all: Course[] = [];
      for (let n = 0; n < SWEEP_BATCH + 3; n++) {
        const c = await course();
        await db.query(`update public.course_installations set installation_id = $2 where package_id = $1`, [c.id, 100 + n]);
        all.push(c);
      }
      const [busy, waiting, ...rest] = all;
      await db.query(`insert into public.write_queue (package_id, kind, payload, idem_key, status) values ($1, 'system', '{}', 'system:busy', 'processing')`, [busy!.id]);
      await push(waiting!.wName, { before: waiting!.a0, after: waiting!.a0 });
      // Make the waiting push unhandleable this pass (it stays unprocessed while the sweep runs).
      gh.calls.length = 0;
      await doorCSweep(cfg);
      const swept = (await db.query<{ package_id: string }>(`select package_id from public.course_watch where swept_at is not null`)).rows.map((r) => r.package_id);
      expect(swept).toHaveLength(SWEEP_BATCH);
      expect(swept).not.toContain(busy!.id);
      expect(swept).not.toContain(waiting!.id);
      // The one left over is taken next pass, before any course swept already.
      await doorCSweep(cfg);
      const second = (await db.query<{ package_id: string }>(`select package_id from public.course_watch where swept_at is not null`)).rows.map((r) => r.package_id);
      expect(second).toHaveLength(rest.length);
    } finally {
      db = saved;
      owner = (await db.query<{ id: string }>(`select id from public.profiles where github_username = 'yu'`)).rows[0]!.id;
    }
  }, 120_000);
});
