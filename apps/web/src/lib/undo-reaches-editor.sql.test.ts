/**
 * An Undo (any restore) reaches an open editor, and a stale editor can't silently put the undone text back
 * (assistant-sessions-v3 §22.6 #1). Over the real queue SQL (PGlite, service role) and a fake working repo; the
 * versions are recorded as the worker's committer records them (`recordLandedVersion`, the same helper), and a trigger
 * stands in for Realtime: it notes every row change of `doc_versions` the publication would send.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { drainCourse, ownLandedVersion, recordLandedVersion, SqlQueueStore, type QueueStore, type WorkingRepo } from "@alembic/package-ops";
import { asRole, freshDatabase, seedPackage, seedUser } from "./discovery-pglite";

const h = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const PATH = "study-guide/gases.md";
const A = "# Gases\n\n## Pressure\n\nPressure is force per area.\n\n## Volume\n\nVolume is space.\n";
const KEPT = "## Kept by the assistant\n\nThe ideal gas law relates them.\n\n";
const B = A.replace("## Volume", `${KEPT}## Volume`); // the assistant's kept change: a new section

let db: PGlite;
let owner: string;
const sql = { query: <T,>(text: string, params?: unknown[]) => asRole(db, "service_role", () => db.query<T>(text, params)) };

function fakeRepo(initial: Record<string, string>): WorkingRepo & { file(p: string): string | null; headId(): string; history(p: string): Array<string | null> } {
  const id = (n: number) => createHash("sha1").update(`u${n}`).digest("hex");
  const commits = [{ sha: id(0), parent: null as string | null, files: new Map(Object.entries(initial)), message: "init" }];
  let head = id(0);
  const by = (s: string) => commits.find((c) => c.sha === s)!;
  return {
    async head() { return head; },
    async readFile(ref, p) { return by(ref).files.get(p) ?? null; },
    async recentCommits(n) { const out = []; let c: string | null = head; while (c && out.length < n) { const x = by(c); out.push({ sha: x.sha, message: x.message, byAlembic: false }); c = x.parent; } return out; },
    async isAncestor(commit, of) { let c: string | null = of; while (c) { if (c === commit) return true; c = by(c).parent; } return false; },
    async commitChain({ expectedHead, steps, beforeMove }) {
      if (expectedHead !== head) throw new Error("moved");
      let parent = head; let files = new Map(by(head).files); const shas: string[] = []; const staged: typeof commits = [];
      for (const s of steps) { files = new Map(files); for (const f of s.files) "blobSha" in f ? files.set(f.path, `blob:${f.blobSha}`) : f.content === null ? files.delete(f.path) : files.set(f.path, f.content); const sha = id(commits.length + staged.length); staged.push({ sha, parent, files, message: s.message }); shas.push(sha); parent = sha; }
      await beforeMove?.(shas);
      commits.push(...staged);
      head = parent; return { commitShas: shas, head };
    },
    file(p) { return by(head).files.get(p) ?? null; },
    headId() { return head; },
    history(p) { const out: Array<string | null> = []; let c: string | null = head; while (c) { const x = by(c); out.push(x.files.get(p) ?? null); c = x.parent; } return out; },
  };
}

/** The worker's store (committer-loop.ts): after a row is done, what the course now holds is recorded at the row's commit. */
function workerStore(repo: WorkingRepo): QueueStore {
  const store = new SqlQueueStore(sql);
  const payloads = new Map<string, Awaited<ReturnType<SqlQueueStore["next"]>>>();
  return {
    acquire: store.acquire.bind(store), roleOf: store.roleOf.bind(store), changesetBlocked: store.changesetBlocked.bind(store),
    async next(p, holder, fence) { const r = await store.next(p, holder, fence); if (r) payloads.set(r.id, r); return r; },
    async finish(i) {
      await store.finish(i);
      const res = i.result as { head?: string; at?: string; files?: Array<{ path: string; outcome: string }> } | undefined;
      const head = res?.at ?? res?.head;
      const row = payloads.get(i.id);
      if (i.status !== "done" || !head || !row) return;
      const outcomeOf = new Map((res?.files ?? []).map((x) => [x.path, x.outcome]));
      for (const f of row.payload.files) {
        if (f.text === null) continue;
        const text = outcomeOf.get(f.path) === "landed" ? f.text : await repo.readFile(head, f.path);
        if (text !== null) await recordLandedVersion(sql, row.packageId, f.path, h(text), head);
      }
    },
    async baseText(p, path, version) {
      const { rows } = await sql.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3`, [p, path, version]);
      if (!rows[0]) return undefined;
      const t = await repo.readFile(rows[0].commit_sha, path);
      return t !== null && h(t) === version ? t : undefined;
    },
  };
}

/** What Realtime would send an editor listening to INSERT and UPDATE of this course's `doc_versions`. */
const events = async (pkg: string) =>
  (await db.query<{ op: string; version: string; commit_sha: string }>(`select op, version, commit_sha from version_events where package_id = $1 order by n`, [pkg])).rows;

beforeAll(async () => {
  db = await freshDatabase();
  owner = await seedUser(db, "owner");
  await db.query(`create table version_events (n serial, op text, package_id text, version text, commit_sha text)`);
  await db.query(`create function note_version() returns trigger language plpgsql as $$ begin insert into version_events (op, package_id, version, commit_sha) values (tg_op, new.package_id, new.version, new.commit_sha); return new; end $$`);
  await db.query(`create trigger note_version after insert or update on public.doc_versions for each row execute function note_version()`);
}, 90_000);
afterAll(async () => { await db?.close(); });

/** The page opened at A; the assistant's change B kept; then Undo in History (a restore of A's commit). */
async function keptThenUndone() {
  const pkg = await seedPackage(db, { owner });
  const repo = fakeRepo({ [PATH]: A });
  const c0 = repo.headId();
  await sql.query(`insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4) on conflict do nothing`, [pkg, PATH, h(A), c0]);
  const store = workerStore(repo);
  const q = new SqlQueueStore(sql);
  await q.insert({ packageId: pkg, kind: "sync", idem: "kept", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(A), text: B }], fromOpenEditor: false } });
  await drainCourse(pkg, "w1", store, repo);
  const c1 = repo.headId();
  expect(repo.file(PATH)).toBe(B);
  await q.insert({ packageId: pkg, kind: "restore", idem: "undo:x:study-guide/gases.md:1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(B), text: A, restoreOf: c0 }], summary: "Undid the assistant's change" } });
  await drainCourse(pkg, "w1", store, repo);
  const c2 = repo.headId();
  expect(repo.file(PATH)).toBe(A);
  return { pkg, repo, store, q, c0, c1, c2 };
}

describe("[AS.51] §22.6 #1: an Undo in History reaches an open editor; a stale editor never silently puts it back", () => {
  it("[AS.51a] [AS.51] the restore of an earlier text is a row change an open editor hears (its version moves to the Undo's commit)", async () => {
    const { pkg, c0, c1, c2 } = await keptThenUndone();
    const ev = await events(pkg);
    // The Keep was a new version (INSERT); the Undo brought back A, a version the page already had: an UPDATE to c2.
    expect(ev).toEqual([
      { op: "INSERT", version: h(A), commit_sha: c0 },
      { op: "INSERT", version: h(B), commit_sha: c1 },
      { op: "UPDATE", version: h(A), commit_sha: c2 },
    ]);
    const row = (await db.query<{ commit_sha: string }>(`select commit_sha from public.doc_versions where package_id = $1 and path = $2 and version = $3`, [pkg, PATH, h(A)])).rows[0]!;
    expect(row.commit_sha).toBe(c2);
  });

  it("[AS.51b] [AS.51] control: the old statement (`on conflict do nothing`) sent nothing for the Undo, so the editor kept the undone text", async () => {
    const pkg = await seedPackage(db, { owner });
    const old = `insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4) on conflict do nothing`;
    await sql.query(old, [pkg, PATH, h(A), "0".repeat(40)]);
    await sql.query(old, [pkg, PATH, h(B), "1".repeat(40)]);
    await sql.query(old, [pkg, PATH, h(A), "2".repeat(40)]); // the Undo
    expect((await events(pkg)).map((e) => e.op)).toEqual(["INSERT", "INSERT"]);
    // The same landing recorded again at the same commit is no event (nothing changed).
    await recordLandedVersion(sql, pkg, PATH, h(A), "2".repeat(40));
    await recordLandedVersion(sql, pkg, PATH, h(A), "2".repeat(40));
    expect((await events(pkg)).map((e) => e.op)).toEqual(["INSERT", "INSERT", "UPDATE"]);
  });

  it("[AS.51c] [AS.51] the open editor listens to both INSERT and UPDATE of doc_versions", () => {
    const src = readFileSync(resolve(__dirname, "../app/workspace/[packageId]/(studio)/doc/[...path]/doc-editor.tsx"), "utf8");
    expect(src).toMatch(/event: "INSERT", schema: "public", table: "doc_versions"/);
    expect(src).toMatch(/event: "UPDATE", schema: "public", table: "doc_versions"/);
    // Every landing path of the worker records through the helper (no `on conflict do nothing` left for landings).
    for (const f of ["committer-loop.ts", "door-c-loop.ts"]) {
      const w = readFileSync(resolve(__dirname, "../../../worker/src", f), "utf8");
      expect(w).toMatch(/recordLandedVersion\(/);
      expect(w).not.toMatch(/insert into public\.doc_versions/);
    }
  });

  it("[AS.51d] [AS.51] a stale editor (still on the kept text) typing elsewhere: combined over the Undo, the undone section stays out", async () => {
    const { pkg, repo, store, q } = await keptThenUndone();
    const typed = B.replace("Volume is space.", "Volume is space. Typed later.");
    await q.insert({ packageId: pkg, kind: "sync", idem: "stale-1", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(B), text: typed }], fromOpenEditor: true } });
    await drainCourse(pkg, "w1", store, repo);
    expect(repo.file(PATH)).toBe(A.replace("Volume is space.", "Volume is space. Typed later."));
    expect(repo.file(PATH)).not.toContain("Kept by the assistant");
  });

  it("[AS.51e] [AS.51] a stale editor typing inside the undone section: both kept (never landed over it), and the editor is told", async () => {
    const { pkg, repo, store, q, c2 } = await keptThenUndone();
    const typed = B.replace("The ideal gas law relates them.", "The ideal gas law relates them, PV = nRT.");
    const id = await q.insert({ packageId: pkg, kind: "sync", idem: "stale-2", actorId: owner, payload: { files: [{ path: PATH, baseVersion: h(B), text: typed }], fromOpenEditor: true } });
    await drainCourse(pkg, "w1", store, repo);
    const row = (await db.query<{ status: string; payload: { files: Array<{ path: string; text: string }> }; result: { head?: string; at?: string; files: Array<{ path: string; outcome: string }> } }>(`select status, payload, result from public.write_queue where id = $1`, [id])).rows[0]!;
    expect(row.result.files[0]!.outcome).toBe("both-changed");
    // The Undo's version is kept in the page's history (c2 is an ancestor of the head; the typist's text on top).
    expect(await repo.isAncestor!(c2, repo.headId())).toBe(true);
    expect(repo.history(PATH)).toContain(A);
    // The editor hears "both kept", not just "Saved": the course holds its text on top, as a Both-changed outcome.
    const own = await ownLandedVersion(row, PATH, async () => true);
    expect(own).toMatchObject({ version: h(typed), both: true });
  });
});
