import "server-only";
/**
 * Hand a course to my computer and back (Door E part b; docs/specs/v3/hand-out-v3.md): the server's side. The logic
 * is package-ops' (planBundle, runHandBack, appendQueued); this joins it to the database (migration 0084), the course's
 * repository, the owner's sources, and Coursewerk's pinned release.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitBlobSha } from "@alembic/github-bridge";
import { assistantReleaseFor, fileKind, siteTypeKeyOf, WorkingManifestV3Schema } from "@alembic/package-contract";
import { buildLogLines, bucketRelease, ensureRelease, runChainCheck } from "@alembic/package-ops/coursewerk-release";
import {
  appendQueuedSql, previewHandBack, ReleaseUnavailable, runHandBack, type HandBackPreview, SqlQueueStore, type HandBackDeps, type HandBackOutcome, type HandBackStage, type HandoutRow, type SqlClient,
} from "@alembic/package-ops";
import { directDb } from "@/lib/db";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { chapterTitles } from "@/lib/chapter-titles";
import { pageName } from "@/lib/page-name";

export type Refusal = { ok: false; status: number; message: string };
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** The course type's pinned job release (Coursewerk's for its type), unpacked once on this server (hand-out-v3 §9). */
export async function coursewerkDir(typeKey: string): Promise<string> {
  const release = assistantReleaseFor(typeKey, process.env["ALEMBIC_ASSISTANT_PINS"]);
  const url = process.env["SUPABASE_URL"] ?? process.env["NEXT_PUBLIC_SUPABASE_URL"], key = process.env["SUPABASE_SECRET_KEY"];
  if (!release || !url || !key) throw new ReleaseUnavailable("no release is pinned here");
  return ensureRelease(release, bucketRelease(url, key, release.sha256));
}

export async function roleOf(sql: SqlClient, packageId: string, userId: string): Promise<string | null> {
  const { rows } = await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2::uuid) as r`, [packageId, userId]);
  return rows[0]?.r ?? null;
}

/** The open hand-out of a course and who has it, for the banner (any member). */
export async function openHandout(packageId: string): Promise<{ id: string; at: string; by: string; name: string | null; state: string } | null> {
  const sql = directDb();
  if (!sql) return null;
  const { rows } = await sql.query<{ id: string; at: string; by: string; name: string | null; state: string }>(
    `select h.id::text, h.at::text, h.by_user::text as by, coalesce(p.display_name, p.github_username) as name, h.state
       from public.handouts h left join public.profiles p on p.id = h.by_user
      where h.package_id = $1 and h.state in ('out', 'returning')`, [packageId]);
  return rows[0] ?? null;
}

/** The course's last ended hand-out (a late return of its folder brings content only). */
export async function lastHandout(packageId: string): Promise<{ id: string; state: string; ended_at: string | null } | null> {
  const sql = directDb();
  if (!sql) return null;
  const { rows } = await sql.query<{ id: string; state: string; ended_at: string | null }>(
    `select id::text, state, ended_at::text from public.handouts where package_id = $1 order by at desc limit 1`, [packageId]);
  return rows[0] ?? null;
}

/** Append whatever queued entries are left now (best effort; the worker's pass does it otherwise). */
export async function appendNow(packageId: string, handoutId: string): Promise<void> {
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c) return;
  const { rows } = await sql.query<{ n: number }>(`select count(*)::int as n from public.queued_log_entries where handout_id = $1::uuid and appended_at is null`, [handoutId]);
  if (!rows[0]?.n) return;
  // The course's own type (its projected settings; none recorded: the default type).
  const { rows: t } = await sql.query<{ type: string | null }>(`select manifest->>'type' as type from public.packages where id = $1`, [packageId]);
  const dir = await coursewerkDir(siteTypeKeyOf(t[0]));
  await appendQueuedSql(sql, handoutId, packageId, c.repo, (log, entries) => buildLogLines(dir, log, entries));
}

/** The owner takes the course back without the computer. */
export async function takeBack(packageId: string, userId: string): Promise<{ ok: true; stopped: boolean } | Refusal> {
  const sql = directDb();
  if (!sql) return { ok: false, status: 503, message: "This course can't be reached right now." };
  const stopped = (await openHandout(packageId).catch(() => null))?.state === "returning";
  let id: string;
  try {
    const { rows } = await sql.query<{ id: string }>(`select public.handout_take_back($1, $2::uuid)::text as id`, [packageId, userId]);
    id = rows[0]!.id;
  } catch (e) {
    const msg = (e as Error).message;
    if (/owner/.test(msg)) return { ok: false, status: 403, message: "Only the course owner can take it back." };
    if (/not-out/.test(msg)) return { ok: false, status: 409, message: "The course isn't on a computer." };
    throw e;
  }
  await appendNow(packageId, id).catch((e) => console.error("hand-out append:", (e as Error).message));
  return { ok: true, stopped };
}

/** The return's dependencies over the database, the course's repository and Coursewerk's release. */
export function handBackDeps(sql: SqlClient, packageId: string, userId: string, c: NonNullable<Awaited<ReturnType<typeof courseRepo>>>): HandBackDeps {
  const coords = { owner: c.owner, repo: c.name };
  // The course's settings now (its chapters and title, and its type, whose release does the type's own check).
  const course = async () => {
    const head = await freshHead(packageId, c);
    const m = WorkingManifestV3Schema.safeParse(JSON.parse((await c.repo.readFile(head, "alembic.json")) ?? "null"));
    if (!m.success) throw new Error("the course's settings can't be read");
    return { units: m.data.units.map((u) => ({ slug: u.slug, title: u.title })), title: m.data.title, type: m.data.type };
  };
  return {
    async handouts() {
      const { rows } = await sql.query<{ id: string; state: HandoutRow["state"]; head_sha: string; at: string; files: unknown; log_parts: unknown }>(
        `select id::text, state, head_sha, at::text, files, log_parts from public.handouts where package_id = $1 order by at desc limit 20`, [packageId]);
      const j = <T,>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
      return rows.map((r) => ({ id: r.id, packageId, state: r.state, head: r.head_sha, at: r.at, tags: j<Record<string, string>>(r.files), logParts: j<Array<{ path: string; blob: string }>>(r.log_parts) }));
    },
    course,
    async begin(handoutId, bundleSha) {
      const { rows } = await sql.query<{ r: { id: string; status: string; late: boolean; repeat: boolean; result?: unknown; at?: string } }>(
        `select public.handback_begin($1::uuid, $2::uuid, $3) as r`, [handoutId, userId, bundleSha]);
      return rows[0]!.r;
    },
    async earlierLog(h) {
      // The log as handed out, part by part by blob id (a handful of reads, never the whole course).
      const parts: string[] = [];
      for (const p of h.logParts) parts.push(new TextDecoder().decode(await c.client.getBlob(coords, p.blob)));
      return parts.join("");
    },
    async chainCheck(returned, earlier) {
      return runChainCheck(await coursewerkDir(siteTypeKeyOf(await course())), returned, earlier);
    },
    async storeFigure(path, bytes) {
      // The upload path's ledger (the committer takes a blob only from it); the bytes were checked as an upload is.
      const sha = gitBlobSha(bytes);
      const known = await sql.query<{ n: number }>(`select count(*)::int as n from public.course_blobs where package_id = $1 and sha = $2`, [packageId, sha]);
      if (!known.rows[0]?.n) {
        const made = await c.client.uploadBlob(coords, bytes);
        if (made !== sha) throw new Error(`${path}: the upload didn't arrive whole`);
      }
      await sql.query(`insert into public.course_blobs (package_id, sha, size, kind, path, uploaded_by) values ($1, $2, $3, $4, $5, $6::uuid) on conflict do nothing`,
        [packageId, sha, bytes.length, String(fileKind(path)), path, userId]);
      return { sha, size: bytes.length };
    },
    async rememberBase(versions, commit) {
      await sql.query(
        `insert into public.doc_versions (package_id, path, version, commit_sha) select $1, p, v, $4 from unnest($2::text[], $3::text[]) as t(p, v) on conflict do nothing`,
        [packageId, versions.map((v) => v.path), versions.map((v) => v.version), commit]);
    },
    enqueue: (i) => new SqlQueueStore(sql).insert({
      packageId, kind: "system", idem: i.idem, dependsOn: i.dependsOn,
      // keptSummary: History says when the computer's version was kept aside; fromComputer: the two-versions item says where it came from.
      payload: { files: i.files, summary: i.summary, ...(i.keptSummary ? { keptSummary: i.keptSummary } : {}), ...(i.fromComputer ? { fromComputer: i.fromComputer, fromComputerOwner: userId } : {}) } as never,
    }),
    async changedSince(h) {
      // One comparison: the files changed in Alembic since the hand-out (a page changed in both places "will need your choice").
      const head = await freshHead(packageId, c);
      if (head === h.head) return new Set<string>();
      const files = await c.client.compareCommits(coords, h.head, head);
      return files.length >= 300 ? null : new Set(files.map((f) => f.path));
    },
    async staged(id, rows, result, attempt) {
      const { rows: r } = await sql.query<{ ok: boolean }>(`select public.handback_staged($1::uuid, $2::uuid[], $3::text::jsonb, $4::int) as ok`, [id, rows, JSON.stringify(result), attempt ?? null]);
      return r[0]?.ok !== false;
    },
    async touch(id, attempt) {
      await sql.query(`select public.handback_touch($1::uuid, $2::int)`, [id, attempt]);
    },
    async known(handoutId, bundleSha) {
      const { rows: r } = await sql.query<{ status: string }>(`select status from public.handbacks where handout_id = $1::uuid and bundle_sha256 = $2`, [handoutId, bundleSha]);
      return r[0]?.status ?? null;
    },
    async refuse(id, status, message, problems, attempt) {
      await sql.query(`select public.handback_refuse($1::uuid, $2, $3, $4::text::jsonb, $5::int)`, [id, status, message, problems ? JSON.stringify(problems) : null, attempt ?? null]);
    },
    async lateReview(paths) {
      await sql.query(
        `select public.needs_you_raise($1, 'review', 'platform', $2, $3::text::jsonb, null, null, false, array[$4::uuid], false)`,
        [packageId, `handback-late:${createHash("sha256").update(paths.join("\n")).digest("hex").slice(0, 16)}`,
          JSON.stringify({ from: "handback-late", paths: paths.slice(0, 200), title: `${paths.length === 1 ? "A page" : `${paths.length} pages`} came back from your computer after you took the course back`, detail: paths.length === 1 ? "Look it over, or let the assistant check it." : "Look them over, or let the assistant check them." }),
          userId]);
    },
  };
}

export type { HandBackOutcome, HandBackPreview, HandBackStage };

/** Bring a returned folder back (already unpacked): runHandBack with the server's dependencies. */
export async function handBack(packageId: string, userId: string, files: ReadonlyMap<string, Uint8Array>, zip: Uint8Array, personName: string | null, stage: (s: HandBackStage) => void): Promise<HandBackOutcome | Refusal> {
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c) return { ok: false, status: 503, message: "This course can't be reached right now. Try again in a few minutes." };
  if ((await roleOf(sql, packageId, userId)) !== "owner") return { ok: false, status: 403, message: "Only the course owner can bring it back." };
  try {
    return await runHandBack({ packageId, files, bundleSha: sha256(zip), personName }, handBackDeps(sql, packageId, userId, c), stage);
  } catch (e) {
    const plain = plainRefusal((e as Error).message);
    if (plain) return plain;
    throw e;
  }
}

/** The database's refusals as the owner reads them (audit item 15). */
function plainRefusal(msg: string): Refusal | null {
  if (/returning/.test(msg)) return { ok: false, status: 409, message: "Another copy of the course is being brought back now. Wait for it to finish (this page shows when it's back)." };
  if (/read-only/.test(msg)) return { ok: false, status: 409, message: "This course is read-only, so nothing can be brought back into it." };
  if (/owner/.test(msg)) return { ok: false, status: 403, message: "Only the course owner can bring it back." };
  return null;
}

/** What bringing the folder back would do, before anything changes (the summary the owner confirms). */
export async function previewBack(packageId: string, userId: string, files: ReadonlyMap<string, Uint8Array>, zip: Uint8Array, stage: (s: HandBackStage) => void): Promise<HandBackPreview | Refusal> {
  const sql = directDb();
  const c = await courseRepo(packageId);
  if (!sql || !c) return { ok: false, status: 503, message: "This course can't be reached right now. Try again in a few minutes." };
  if ((await roleOf(sql, packageId, userId)) !== "owner") return { ok: false, status: 403, message: "Only the course owner can bring it back." };
  return previewHandBack({ packageId, files, bundleSha: sha256(zip) }, handBackDeps(sql, packageId, userId, c), stage);
}

/**
 * A checked zip kept for the confirming click (30 minutes): the owner doesn't send it twice. A server that no longer
 * has it asks the page to send it again. One per person and course (a new one replaces it), the folder this server's
 * own (0700, owned by this process's user; else a private folder of this process), at most 1 GB in all (the oldest
 * go first), swept on every keep and every ten minutes (audit round 2, L2, L3).
 */
const STASH_MAX_BYTES = 1024 * 1024 * 1024;
const STASH_TTL_MS = 30 * 60_000;
let privateStash: string | null = null;
function trustedDir(path: string): boolean {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
    return (st.mode & 0o022) === 0;
  } catch {
    return false;
  }
}
function stashDir(): string {
  const dir = join(tmpdir(), `alembic-handback-${typeof process.getuid === "function" ? process.getuid() : "u"}`);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!trustedDir(dir)) {
    // Ours but too open: close it; someone else's: use a private folder of this process instead.
    try { if (typeof process.getuid !== "function" || lstatSync(dir).uid === process.getuid()) chmodSync(dir, 0o700); } catch { /* checked below */ }
  }
  if (trustedDir(dir)) return dir;
  if (!privateStash || !trustedDir(privateStash)) privateStash = mkdtempSync(join(tmpdir(), "alembic-handback-"));
  return privateStash;
}
const owner = (packageId: string, userId: string) => createHash("sha256").update(`${packageId}\n${userId}`).digest("hex").slice(0, 32);
const stashName = (dir: string, packageId: string, userId: string, sha: string) => join(dir, `${owner(packageId, userId)}-${sha}.zip`);

/** Remove kept zips past their time, then the oldest while the folder holds more than its cap. */
export function sweepStash(): void {
  try {
    const dir = stashDir();
    const now = Date.now();
    const files = readdirSync(dir).flatMap((f) => { try { const st = statSync(join(dir, f)); return [{ f, at: st.mtimeMs, size: st.size }]; } catch { return []; } });
    let total = 0;
    for (const x of files.sort((a, b) => b.at - a.at)) {
      if (now - x.at > STASH_TTL_MS || total + x.size > STASH_MAX_BYTES) { rmSync(join(dir, x.f), { force: true }); continue; }
      total += x.size;
    }
  } catch (e) {
    console.error("hand-back stash sweep:", (e as Error).message);
  }
}
const g = globalThis as { __alembicStashSweep?: boolean };
if (!g.__alembicStashSweep) {
  g.__alembicStashSweep = true;
  setInterval(sweepStash, 10 * 60_000).unref?.();
}

export function stashBundle(packageId: string, userId: string, zip: Uint8Array): string {
  const sha = sha256(zip);
  try {
    const dir = stashDir();
    const mine = `${owner(packageId, userId)}-`;
    for (const f of readdirSync(dir)) if (f.startsWith(mine) && f !== `${mine}${sha}.zip`) rmSync(join(dir, f), { force: true });
    writeFileSync(stashName(dir, packageId, userId, sha), zip, { mode: 0o600 });
    sweepStash();
  } catch (e) {
    console.error("hand-back stash:", (e as Error).message);
  }
  return sha;
}
export function stashedBundle(packageId: string, userId: string, sha: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/.test(sha)) return null;
  try {
    const b = new Uint8Array(readFileSync(stashName(stashDir(), packageId, userId, sha)));
    return sha256(b) === sha ? b : null;
  } catch {
    return null;
  }
}
export function dropStash(packageId: string, userId: string, sha: string): void {
  if (!/^[0-9a-f]{64}$/.test(sha)) return;
  try { rmSync(stashName(stashDir(), packageId, userId, sha), { force: true }); } catch { /* gone */ }
}

/** Where a return stands (advancing it first: the worker does the same every half minute). */
export async function handBackStatus(handbackId: string): Promise<{ status: string; message: string | null; done: number; total: number; result: Record<string, unknown> | null; handoutId: string; late: boolean; bothChanged: Array<{ path: string; title: string; item?: string }> } | null> {
  const sql = directDb();
  if (!sql) return null;
  await sql.query(`select public.handback_advance($1::uuid)`, [handbackId]);
  const { rows } = await sql.query<{ status: string; message: string | null; result: Record<string, unknown> | null; handout_id: string; late: boolean; total: number; done: number }>(
    `select b.status, b.message, b.result, b.handout_id::text, b.late, cardinality(b.queue_rows) as total,
            (select count(*)::int from public.write_queue q where q.id = any (b.queue_rows) and q.status = 'done') as done
       from public.handbacks b where b.id = $1::uuid`, [handbackId]);
  const r = rows[0];
  if (!r) return null;
  // Pages whose two versions are waiting for a choice (the return's changes that met changes made in Alembic).
  let bothChanged: Array<{ path: string; title: string; item?: string }> = [];
  if (r.status === "done") {
    const { rows: met } = await sql.query<{ path: string }>(
      `select distinct f->>'path' as path from public.handbacks b join public.write_queue q on q.id = any (b.queue_rows),
              jsonb_array_elements(coalesce(q.result->'files', '[]'::jsonb)) f
        where b.id = $1::uuid and f->>'outcome' = 'both-changed'`, [handbackId]);
    if (met.length) {
      const { rows: pk } = await sql.query<{ package_id: string }>(`select package_id from public.handbacks where id = $1::uuid`, [handbackId]);
      const chapters = pk[0] ? await chapterTitles(pk[0].package_id).catch(() => []) : [];
      // Each page's own two-versions item, so the page links straight to it (blind round H2, U2).
      const { rows: its } = await sql.query<{ id: string; target_path: string }>(
        `select n.id::text, n.target_path from public.handbacks b join public.write_queue q on q.id = any (b.queue_rows)
           join public.needs_you n on n.package_id = b.package_id and n.kind = 'both-changed' and n.dedupe_key like 'both:' || q.id || ':%'
          where b.id = $1::uuid and n.state in ('waiting', 'shown')`, [handbackId]);
      const item = new Map(its.map((x) => [x.target_path, x.id]));
      bothChanged = met.filter((m) => !m.path.startsWith("private/coursewerk/")).map((m) => ({ path: m.path, title: pageName(m.path, chapters), ...(item.get(m.path) ? { item: item.get(m.path)! } : {}) }));
    }
  }
  return { status: r.status, message: r.message, done: r.done, total: r.total, result: r.result, handoutId: r.handout_id, late: r.late, bothChanged };
}
