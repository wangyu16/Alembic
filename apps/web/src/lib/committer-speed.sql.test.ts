/**
 * Save speed (2026-12-08): what one person's save costs the committer in GitHub requests, end to end. The worker's own
 * `drainOne` runs over the real queue SQL (PGlite, every migration) and the real GitHub client, against a small fake of
 * GitHub's REST API that counts every request. Measured on testing before: ~12 sequential requests per save, among
 * them a new installation token on every pass and a second read of the head's commit to learn its tree.
 */
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { FetchLike, FetchResponse } from "@alembic/github-bridge";
import { enqueueSync, SqlQueueStore, type SqlClient } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";
import { drainOne, forgetCourseTokens } from "../../../worker/src/committer-loop";

const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const sha1 = (t: string) => createHash("sha1").update(t).digest("hex");
const PATH = "study-guide/gases.md";
const T0 = "# Gases\n\n## Pressure\n\nText.\n";

function res(status: number, json: unknown): FetchResponse {
  const text = JSON.stringify(json);
  return { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(text), text: async () => text, headers: { get: () => null } };
}

/** GitHub's REST API for one repository, as far as the committer uses it; every request is counted. */
class FakeGitHub {
  trees = new Map<string, Map<string, string>>();
  commits = new Map<string, { tree: string; parents: string[]; message: string }>();
  main: string;
  calls: string[] = [];
  minted = 0;
  inFlight = 0;
  /** The most `GET contents` requests in flight at once. */
  mostReads = 0;
  constructor(files: Record<string, string>) {
    const tree = this.putTree(new Map(Object.entries(files)));
    this.main = this.putCommit({ tree, parents: [], message: "init" });
  }
  private putTree(t: Map<string, string>) { const s = sha1(JSON.stringify([...t].sort())); this.trees.set(s, t); return s; }
  private putCommit(c: { tree: string; parents: string[]; message: string }) { const s = sha1(JSON.stringify(c) + this.commits.size); this.commits.set(s, c); return s; }
  file(path: string) { return this.trees.get(this.commits.get(this.main)!.tree)!.get(path) ?? null; }

  fetch: FetchLike = async (url, init) => {
    const method = init?.method ?? "GET";
    const u = new URL(url);
    const path = u.pathname;
    const route = `${method} ${path.replace(/^\/repos\/yu\/gc-private/, "").replace(/\b[0-9a-f]{40}\b/g, ":sha").replace(/^\/contents\/.*/, "/contents")}`;
    this.calls.push(route);
    const reading = route === "GET /contents";
    if (reading) { this.inFlight++; this.mostReads = Math.max(this.mostReads, this.inFlight); }
    await new Promise((r) => setTimeout(r, 3)); // a request takes time: reads asked together overlap
    if (reading) this.inFlight--;
    const body = init?.body ? JSON.parse(init.body) : undefined;
    let m: RegExpMatchArray | null;
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(path) && method === "POST") {
      this.minted++;
      return res(201, { token: `tok-${this.minted}`, expires_at: new Date(Date.now() + 3600_000).toISOString() });
    }
    const p = path.replace(/^\/repos\/yu\/gc-private/, "");
    if (p === "/git/ref/heads/main" && method === "GET") return res(200, { object: { sha: this.main } });
    if ((m = p.match(/^\/git\/commits\/(\w+)$/)) && method === "GET") {
      const c = this.commits.get(m[1]!);
      return c ? res(200, { tree: { sha: c.tree }, message: c.message }) : res(404, { message: "Not Found" });
    }
    if (p === "/commits" && method === "GET") {
      const out = [];
      for (let x: string | undefined = this.main; x && out.length < Number(u.searchParams.get("per_page") ?? 20); x = this.commits.get(x)!.parents[0]) {
        out.push({ sha: x, commit: { message: this.commits.get(x)!.message, author: { date: "2026-12-08T00:00:00Z" } }, author: null });
      }
      return res(200, out);
    }
    if ((m = p.match(/^\/contents\/(.+)$/)) && method === "GET") {
      const c = this.commits.get(u.searchParams.get("ref") ?? "");
      const text = c ? this.trees.get(c.tree)!.get(decodeURIComponent(m[1]!)) : undefined;
      return text === undefined ? res(404, { message: "Not Found" }) : res(200, { content: Buffer.from(text).toString("base64"), encoding: "base64", sha: sha1(text) });
    }
    if (p === "/git/trees" && method === "POST") {
      const t = new Map(this.trees.get(body.base_tree)!);
      for (const e of body.tree as Array<{ path: string; content?: string; sha?: string | null }>) {
        if (e.sha === null) t.delete(e.path); else if (typeof e.content === "string") t.set(e.path, e.content);
      }
      return res(201, { sha: this.putTree(t) });
    }
    if (p === "/git/commits" && method === "POST") return res(201, { sha: this.putCommit(body) });
    if (p === "/git/refs/heads/main" && method === "PATCH") { this.main = body.sha; return res(200, {}); }
    return res(404, { message: `unhandled ${method} ${p}` });
  };
}

let db: PGlite;
let owner: string;
let sql: SqlClient;
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "yu");
  // As the worker: the service role, one statement at a time on PGlite's one connection (the committer now asks
  // for some reads together; `set role` must not interleave).
  let chain: Promise<unknown> = Promise.resolve();
  sql = { query: <T,>(text: string, params?: unknown[]) => { const run = chain.then(() => asRole(db, "service_role", () => db.query<T>(text, params))); chain = run.catch(() => {}); return run.then((r) => ({ rows: r.rows })); } };
}, 180_000);
afterAll(async () => { await db?.close(); });

async function course() {
  const pkg = await seedPackage(db, { owner });
  await db.query(`update public.packages set private_repo = $2::text::jsonb where id = $1`, [pkg, JSON.stringify({ owner: "yu", name: "gc-private" })]);
  await db.query(`insert into public.course_installations (package_id, installation_id) values ($1, 4242)`, [pkg]);
  await db.query(`insert into public.course_members (package_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing`, [pkg, owner]);
  const gh = new FakeGitHub({ "alembic.json": "{}\n", [PATH]: T0 });
  await db.query(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4)`, [pkg, PATH, sha256(T0), gh.main]);
  return { pkg, gh };
}

const save = (pkg: string, text: string, from: string) =>
  enqueueSync(sql, { actorId: owner, packageId: pkg, syncId: randomUUID(), files: [{ path: PATH, baseVersion: from, text }], fromOpenEditor: true });

describe("a one-file save's GitHub requests (save speed, 2026-12-08)", () => {
  it("[SP.2][SP.8] at most 7 GitHub requests per save once the token is kept: the token is minted once across passes, the head's tree known from the last save, no history scan, the texts read together", async () => {
    forgetCourseTokens();
    const { pkg, gh } = await course();
    const logs: string[] = [];
    const cfg = { sql, appId: "1", privateKey: pem, holder: "w-speed", fetchImpl: gh.fetch, log: (m: string) => logs.push(m) };

    const T1 = T0.replace("Text.", "Text one.");
    await save(pkg, T1, sha256(T0));
    expect(await drainOne(cfg, pkg)).toBe(1);
    const first = gh.calls.splice(0);
    expect(gh.file(PATH)).toBe(T1);
    expect(first.filter((c) => c.endsWith("/access_tokens"))).toHaveLength(1); // the first pass mints the token
    expect(first.filter((c) => c === "GET /commits")).toHaveLength(0); // no planned commits: nothing to scan for (§3.1)
    expect(first.length).toBeLessThanOrEqual(9);

    const T2 = T1.replace("Text one.", "Text two.");
    await save(pkg, T2, sha256(T1));
    expect(await drainOne(cfg, pkg)).toBe(1);
    const second = gh.calls.splice(0);
    expect(gh.file(PATH)).toBe(T2);
    // The second pass: no new token (before: one per pass), the head's tree known (the first pass built that commit:
    // second batch, it was read again), no trailer scan (second batch: the row has no planned commits).
    expect(second.filter((c) => c.endsWith("/access_tokens"))).toHaveLength(0);
    expect(second.filter((c) => c === "GET /git/commits/:sha")).toHaveLength(0);
    expect(second.filter((c) => c === "GET /commits")).toHaveLength(0);
    expect(second.length).toBeLessThanOrEqual(7);
    expect(second).toEqual([
      "GET /git/ref/heads/main", // the head (its tree known from the last save's build)
      "GET /contents", "GET /contents", // the page at the head and the settings, together (the base text is the head's page: read once)
      "POST /git/trees", "POST /git/commits", "GET /git/ref/heads/main", "PATCH /git/refs/heads/main",
    ]);
    expect(gh.mostReads).toBeGreaterThanOrEqual(2); // reads asked together

    // Recorded as before: the row done, the version at its commit.
    const { rows } = await db.query<{ status: string }>(`select status from public.write_queue where package_id = $1 order by seq`, [pkg]);
    expect(rows.map((r) => r.status)).toEqual(["done", "done"]);
    const v = await db.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and version = $2`, [pkg, sha256(T2)]);
    expect(v.rows[0]?.commit_sha).toBe(gh.main);
    expect(logs.filter((l) => l.startsWith("[slow]"))).toEqual([]); // quick rows log nothing
  });

  it("[SP.5] a row slower than 2 s logs one [slow] line with the token, each GitHub request, the database and the version record", async () => {
    forgetCourseTokens();
    const { pkg, gh } = await course();
    const logs: string[] = [];
    let t = 0;
    const cfg = { sql, appId: "1", privateKey: pem, holder: "w-speed", fetchImpl: gh.fetch, log: (m: string) => logs.push(m), now: () => (t += 50) };
    await save(pkg, T0.replace("Text.", "Slow."), sha256(T0));
    expect(await drainOne(cfg, pkg)).toBe(1);
    const slow = logs.filter((l) => l.startsWith("[slow]"));
    expect(slow).toHaveLength(1);
    expect(slow[0]).toMatch(/^\[slow\] committer row [0-9a-f-]{36} \(done\) \d+ ms: token \d+ ms, github \d+ calls \d+ ms \(GET git\/ref \d+, .*PATCH git\/refs \d+\), db \d+ statements \d+ ms, record version \d+ ms$/);
    expect(slow[0]).not.toContain(PATH); // never a file's name
  });
});

/** The worker's database client, counting every statement it sends. */
function counting(inner: SqlClient) {
  const statements: string[] = [];
  const client: SqlClient = { query: <T,>(text: string, params?: unknown[]) => { statements.push(text.replace(/\s+/g, " ").trim().slice(0, 60)); return inner.query<T>(text, params); } };
  return { client, statements };
}

describe("a one-file save's cost, second batch (2026-12-09)", () => {
  it("[SP.8] a one-file save: at most 11 database statements (the course's place, the claim with the lease, the line, the role, the base, the record, the next in the batch, the claims check, the line's move, the finish with its versions, the next claim)", async () => {
    forgetCourseTokens();
    const { pkg, gh } = await course();
    await db.query(`insert into public.course_watch (package_id, line_head) values ($1, $2) on conflict (package_id) do update set line_head = excluded.line_head`, [pkg, gh.main]);
    const { client, statements } = counting(sql);
    const cfg = { sql: client, appId: "1", privateKey: pem, holder: "w-speed2", fetchImpl: gh.fetch };
    const T1 = T0.replace("Text.", "Text one.");
    await save(pkg, T1, sha256(T0));
    expect(await drainOne(cfg, pkg)).toBe(1);
    expect(gh.file(PATH)).toBe(T1);
    expect(statements.length).toBeLessThanOrEqual(11);
    expect(statements.filter((s) => /committer_acquire/.test(s))).toEqual([]); // renewed with the claims only
    expect(statements.filter((s) => /committer_take/.test(s))).toHaveLength(2);
    expect(statements.filter((s) => /committer_finish_landed/.test(s))).toHaveLength(1);
    expect(statements.filter((s) => /doc_versions \(package_id/.test(s))).toEqual([]); // the version recorded with the finish
    // Recorded as before: the version at its commit, the line moved to it.
    const v = await db.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and version = $2`, [pkg, sha256(T1)]);
    expect(v.rows[0]?.commit_sha).toBe(gh.main);
    const l = await db.query<{ line_head: string }>(`select line_head from public.course_watch where package_id = $1`, [pkg]);
    expect(l.rows[0]?.line_head).toBe(gh.main);
  });

  it("[SP.8] after someone else's commit the head's tree is read again; after Alembic's own, not", async () => {
    forgetCourseTokens();
    const { pkg, gh } = await course();
    const cfg = { sql, appId: "1", privateKey: pem, holder: "w-speed2", fetchImpl: gh.fetch };
    await save(pkg, T0.replace("Text.", "A."), sha256(T0));
    await drainOne(cfg, pkg);
    gh.calls.splice(0);
    // A commit Alembic didn't build (as Door C would see it): its tree is unknown.
    const before = gh.main;
    gh.commits.set("f".repeat(40), { tree: gh.commits.get(before)!.tree, parents: [before], message: "outside" });
    gh.main = "f".repeat(40);
    // Door C took it as the course's line (an outside commit is judged before saves build on it).
    await db.query(`insert into public.course_watch (package_id, line_head) values ($1, $2) on conflict (package_id) do update set line_head = excluded.line_head`, [pkg, gh.main]);
    await save(pkg, T0.replace("Text.", "B."), sha256(T0.replace("Text.", "A.")));
    expect(await drainOne(cfg, pkg)).toBe(1);
    const calls = gh.calls.splice(0);
    expect(calls.filter((c) => c === "GET /git/commits/:sha")).toHaveLength(1);
    expect(calls.length).toBeLessThanOrEqual(9); // the base text is at the earlier commit here: one read more
    await save(pkg, T0.replace("Text.", "C."), sha256(T0.replace("Text.", "B.")));
    expect(await drainOne(cfg, pkg)).toBe(1);
    expect(gh.calls.filter((c) => c === "GET /git/commits/:sha")).toHaveLength(0);
  });

  it("[SP.8] an Undo/Restore: no history read (it read it twice), the settings with its text: at most 7 requests", async () => {
    forgetCourseTokens();
    const { pkg, gh } = await course();
    const cfg = { sql, appId: "1", privateKey: pem, holder: "w-speed2", fetchImpl: gh.fetch };
    const T1 = T0.replace("Text.", "Text one.");
    await save(pkg, T1, sha256(T0));
    await drainOne(cfg, pkg);
    gh.calls.splice(0);
    const store = new SqlQueueStore(sql);
    const id = await store.insert({ packageId: pkg, kind: "restore", idem: randomUUID(), actorId: owner, payload: { files: [{ path: PATH, baseVersion: sha256(T1), text: T0, restoreOf: "0".repeat(40) }], summary: "Undid" } });
    expect(await drainOne(cfg, pkg)).toBe(1);
    const calls = gh.calls.splice(0);
    expect(gh.file(PATH)).toBe(T0);
    expect(calls.filter((c) => c === "GET /commits")).toHaveLength(0);
    expect(calls.length).toBeLessThanOrEqual(7);
    expect(gh.mostReads).toBeGreaterThanOrEqual(2); // the page and the settings together
    const { rows } = await db.query<{ status: string }>(`select status from public.write_queue where id = $1`, [id]);
    expect(rows[0]?.status).toBe("done");
    // The restored text's version moved to the new commit (open editors hear of it, §22.6 #1).
    const v = await db.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and version = $2`, [pkg, sha256(T0)]);
    expect(v.rows[0]?.commit_sha).toBe(gh.main);
  });
});

describe("a queued change wakes the worker (migration 0115)", () => {
  it("[SP.3] every insert into the write queue notifies alembic_write_queue with its course, at commit; nothing else", async () => {
    const { pkg } = await course();
    const heard: string[] = [];
    const unlisten = await db.listen("alembic_write_queue", (p) => heard.push(p));
    await save(pkg, T0.replace("Text.", "Woken."), sha256(T0));
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toEqual([pkg]);
    // A rolled-back insert says nothing.
    await db.exec(`begin`);
    await db.query(`select public.queue_insert($1, 'sync', $2, $3::jsonb, $4::uuid, null, null, 0::smallint, null)`, [pkg, randomUUID(), JSON.stringify({ files: [{ path: PATH, baseVersion: null, text: "x" }] }), owner]);
    await db.exec(`rollback`);
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toEqual([pkg]);
    await unlisten();
  });
});
