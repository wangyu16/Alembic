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
import { enqueueSync, type SqlClient } from "@alembic/package-ops";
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
  it("[SP.2] at most 9 GitHub requests per save once the token is kept: the token is minted once across passes, the head's commit is read once, the texts are read together", async () => {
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
    expect(first.length).toBeLessThanOrEqual(10);

    const T2 = T1.replace("Text one.", "Text two.");
    await save(pkg, T2, sha256(T1));
    expect(await drainOne(cfg, pkg)).toBe(1);
    const second = gh.calls.splice(0);
    expect(gh.file(PATH)).toBe(T2);
    // The second pass: no new token (before: one per pass), the head's commit read once (before: twice, the build
    // read it again for its tree), the trailer scan kept (one page of history).
    expect(second.filter((c) => c.endsWith("/access_tokens"))).toHaveLength(0);
    expect(second.filter((c) => c === "GET /git/commits/:sha")).toHaveLength(1);
    expect(second.filter((c) => c === "GET /commits")).toHaveLength(1);
    expect(second.length).toBeLessThanOrEqual(9);
    expect(second).toEqual([
      "GET /git/ref/heads/main", "GET /git/commits/:sha", // the head and its tree
      "GET /commits", // the trailer scan (unchanged in this batch)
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
