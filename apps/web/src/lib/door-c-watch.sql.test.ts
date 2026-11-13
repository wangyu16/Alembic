/**
 * Door C, the rest (door-c-v3; migration 0094): force-push restore, the public-repo watcher and the catch-up sweep,
 * run against the real schema (PGlite) and a fake GitHub holding real commit graphs.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { CompareIncompleteError, GitHubError } from "@alembic/github-bridge";
import { freshDatabase, seedPackage, seedUser } from "./discovery-pglite";
import { doorCPass, doorCSweep, LEAK_PUBLISH_REASON, MAX_RESTORE_FILES, openLeak, SWEEP_BATCH, type DoorCClient, type DoorCConfig } from "../../../worker/src/door-c-loop";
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
  main: string | null = null;
  activity: Array<{ before: string; after: string; type: string; login: string | null }> = [];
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
      if (ref === "heads/main") return repo.main;
      return ref.startsWith("tags/") ? (repo.tags.get(ref.slice(5)) ?? null) : null;
    },
    async listCommits(co, opts = {}) {
      calls.push("listCommits");
      const repo = r(co.repo);
      const out = [];
      for (let x: string | null = opts.sha ?? repo.main; x && out.length < (opts.perPage ?? 20); x = repo.commits.get(x)?.parent ?? null) {
        out.push({ sha: x, message: "", date: "", login: null });
      }
      return out;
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
      if (repo.tags.has(tag) || !repo.commits.has(sha)) throw new GitHubError("Reference already exists", 422);
      repo.tags.set(tag, sha);
    },
    async listBranchActivity(co) { calls.push("listBranchActivity"); return r(co.repo).activity; },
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

/** Record a commit as Alembic's own (a finished queue row that wrote it). */
let ownN = 0;
async function own(packageId: string, sha: string) {
  await db.query(`insert into public.write_queue (package_id, kind, payload, idem_key, status, result, finished_at) values ($1, 'system', '{}', $2, 'done', $3::text::jsonb, now())`,
    [packageId, `system:own-${++ownN}`, JSON.stringify({ commits: [sha] })]);
}

let evN = 0;
async function push(repo: string, i: { before: string; after: string; forced?: boolean; pusher?: string; commits?: string[] }) {
  const id = `00000000-0000-0000-0000-${(++evN).toString(16).padStart(12, "0")}`;
  await db.query(`insert into public.github_events (delivery_id, event, repo_full_name, ref, before_sha, after_sha, forced, pusher_login, commit_ids)
                  values ($1, 'push', $2, 'refs/heads/main', $3, $4, $5, $6, $7::text[])`,
    [id, `yu/${repo}`, i.before, i.after, i.forced ?? false, i.pusher ?? "mallory", i.commits ?? [i.after]]);
  return id;
}

const items = async (pkg: string) => (await db.query<{ dedupe_key: string; interrupt: boolean; payload: { title: string; detail?: string } }>(
  `select dedupe_key, interrupt, payload from public.needs_you where package_id = $1 order by created_at, dedupe_key`, [pkg])).rows;
const rows = async (pkg: string, like: string) => (await db.query<{ idem_key: string; priority: number; pusher_login: string | null; payload: { force?: boolean; files: Array<{ path: string; text: string | null; blob?: { sha: string } }> } }>(
  `select idem_key, priority, pusher_login, payload from public.write_queue where package_id = $1 and idem_key like $2`, [pkg, like])).rows;
const watch = async (pkg: string) => (await db.query<{ working_head: string | null; public_head: string | null; leak_paths: string[] | null; leak_commits: string[] | null; leak_closed_at: string | null; swept_at: string | null }>(
  `select * from public.course_watch where package_id = $1`, [pkg])).rows[0];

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
    expect((await watch(c.id))!.working_head).toBe(f);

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
    expect((await watch(c.id))!.working_head).toBe(x1);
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
    expect((await watch(d.id))!.working_head).toBe(x2);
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
    const its = await items(c.id);
    expect(its).toHaveLength(1);
    expect(its[0]!.payload.detail).toMatch(/too many to put back automatically/);
    expect(its[0]!.payload.detail).toContain("“Before changes made on GitHub (Nov 13, 2026)”");
    expect(`${its[0]!.payload.title} ${its[0]!.payload.detail}`).not.toMatch(GIT_WORDS);
    expect(c.working.tags.get(`snapshot/before-github-${c.a0.slice(0, 7)}`)).toBe(c.a0);
  });
});

describe("the public-repo watcher (door-c-v3 §3)", () => {
  it("[DC.7][DC.8] a private file in the public copy pauses Publish and the website until it and its earlier versions are gone", async () => {
    const c = await course();
    await db.query(`insert into public.course_watch (package_id, public_head) values ($1, $2)`, [c.id, c.p0]);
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
    expect(its[0]!.payload.title).toBe("Private files are in the public copy of this course on GitHub (put there by mallory)");
    expect(its[0]!.payload.detail).toMatch(/Publish and website updates are paused/);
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

describe("the catch-up sweep (door-c-v3 §4)", () => {
  const notDue = () => db.query(`insert into public.course_watch (package_id, swept_at) select id, now() from public.packages
                                  on conflict (package_id) do update set swept_at = now()`);
  const sweptAgo = (pkg: string) => db.query(`update public.course_watch set swept_at = now() - interval '1 hour' where package_id = $1`, [pkg]);

  it("[DC.5] records a baseline first, then costs one call per repo while nothing changed", async () => {
    await notDue(); // courses from other tests are not due
    const c = await course();
    gh.calls.length = 0;
    expect(await doorCSweep(cfg)).toBe(0);
    expect(gh.calls).toEqual(["getRefSha", "getRefSha"]);
    expect(await watch(c.id)).toMatchObject({ working_head: c.a0, public_head: c.p0 });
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
    await db.query(`insert into public.course_watch (package_id, working_head, public_head) values ($1, $2, $3)`, [c.id, c.a0, c.p0]);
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
    expect((await watch(c.id))!.working_head).toBe(x2);

    // The webhook for the first of the two pushes arrives late.
    await push(c.wName, { before: c.a0, after: x1, pusher: "yu" });
    await doorCPass(cfg);
    its = await items(c.id);
    expect(its).toHaveLength(2);
    expect((await watch(c.id))!.working_head).toBe(x2); // an earlier push never moves the recorded head back...
  });

  it("[DC.5] a force-push no webhook reported is recorded as forced and restored; Alembic's own commits only move the recorded head", async () => {
    await notDue();
    const c = await course();
    const a1 = c.working.commit(c.a0, { "study-guide/ch1.md": "# Alembic\n" });
    await own(c.id, a1);
    await db.query(`insert into public.course_watch (package_id, working_head, public_head) values ($1, $2, $3)`, [c.id, c.a0, c.p0]);
    gh.calls.length = 0;
    expect(await doorCSweep(cfg)).toBe(0); // only Alembic's own commit
    expect(gh.calls).toEqual(["getRefSha", "listCommits", "getRefSha"]);
    expect((await watch(c.id))!.working_head).toBe(a1);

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
    await db.query(`insert into public.course_watch (package_id, working_head, public_head) values ($1, $2, $3)`, [c.id, c.a0, c.p0]);
    const p1 = c.pub.commit(c.p0, { "private/notes.md": "x" });
    c.pub.activity = [{ before: c.p0, after: p1, type: "push", login: "mallory" }];
    expect(await doorCSweep(cfg)).toBe(1);
    await doorCPass(cfg);
    expect(await openLeak(cfg.sql, c.id)).toBe(true);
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
      for (let n = 0; n < SWEEP_BATCH + 3; n++) all.push(await course());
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
