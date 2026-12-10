import "server-only";
/**
 * Where one person's save is, and the version of the page the course holds because of it (own-landing, RC.13), read
 * on the server for the signed-in person's own sync only (the row's text and outcome are not readable by members,
 * migration 0060). Shared by the editor's wait (`GET …/sync`, save speed 2026-12-08) and the older server action kept
 * as its fallback.
 *
 * GitHub is asked only when the database can't say: whether a Both-changed outcome left this text on top when its
 * version isn't recorded at that commit (audit 1 LOW-4b), and whether the editor's newest commit is already past this
 * one, which it asks about only after a co-author's version came in (audit 1 LOW-4a).
 */
import { normalizePath } from "@alembic/package-contract";
import { ownLandedVersion, syncQueueKey, type SqlClient } from "@alembic/package-ops";
import type { OwnLanded } from "@/lib/orz-editor/own-landing";
import { courseRepo, textVersion } from "@/lib/course-v3";

export type SyncWhere = "pending" | "done" | "none";

type Row = {
  status: string;
  role: string | null;
  payload: { files?: Array<{ path: string; text: string | null }> } | null;
  result: { head?: string; at?: string; files?: Array<{ path: string; outcome: string }> } | null;
};

/** The row's status in the editor's words: written (done), on its way (pending), or not there (none). */
export const whereOf = (status: string | undefined): SyncWhere =>
  status === "done" ? "done" : status === "queued" || status === "processing" || status === "retry" ? "pending" : "none";

/** Read this person's sync row (null: not theirs, not there, or they are no longer a member). */
export async function ownSyncRow(sql: SqlClient, i: { packageId: string; userId: string; syncId: string }): Promise<Row | null> {
  if (!/^[0-9a-f-]{36}$/i.test(i.syncId)) return null;
  const { rows } = await sql.query<Row>(
    `select q.status, public.course_role_of($1, $3::uuid) as role, case when q.status = 'done' then q.payload end as payload, q.result
       from public.write_queue q where q.package_id = $1 and q.kind = 'sync' and q.idem_key = $2 and q.actor_id = $3::uuid limit 1`,
    [i.packageId, syncQueueKey(i.syncId), i.userId]);
  const row = rows[0];
  // Still a member of this course (audit 1): a person removed meanwhile learns nothing more about it.
  return row && row.role && row.role !== "none" ? row : null;
}

/**
 * The version of this page the course holds because of this row, when it holds exactly the text sent (landed, or kept
 * on top when both changed), and the commit holding it; else null. `haveCommit`: the editor's newest commit, given
 * only when it came from a co-author (then `behind` says whether it is already past this one).
 */
export async function ownLandedOf(sql: SqlClient, packageId: string, row: Row, path: string, haveCommit?: string): Promise<OwnLanded | null> {
  let p: string;
  try { p = normalizePath(path); } catch { return null; }
  let course: Promise<Awaited<ReturnType<typeof courseRepo>>> | null = null;
  const repoOf = () => (course ??= courseRepo(packageId).catch(() => null));
  const own = await ownLandedVersion(row, p, async (version, commit) => {
    const { rows: v } = await sql.query(`select 1 from public.doc_versions where package_id = $1 and path = $2 and version = $3 and commit_sha = $4`, [packageId, p, version, commit]);
    if (v.length > 0) return true;
    // A text the page already had at an earlier commit is recorded there, not at this one (audit 1 LOW-4b): read
    // what this commit holds (rare: only after both changed).
    const c = await repoOf();
    const text = c ? await c.repo.readFile(commit, p).catch(() => null) : null;
    return text !== null && textVersion(text) === version;
  });
  if (!own) return null;
  // Whether the editor's newest known commit is already past this one (a co-author's version it brought in after):
  // then it keeps that one (audit 1 LOW-4a).
  if (!own.commit || !haveCommit || !/^[0-9a-f]{40}$/.test(haveCommit) || haveCommit === own.commit) return own;
  const c = await repoOf();
  const behind = !!c && !(await c.client.isAncestor({ owner: c.owner, repo: c.name }, haveCommit, own.commit).catch(() => true));
  return behind ? { ...own, behind: true } : own;
}

/** The row's text for this page was kept beside another version (both changed): on top or not, `ownLandedOf` says. */
export function keptBeside(row: Pick<Row, "result">, path: string): boolean {
  let p: string;
  try { p = normalizePath(path); } catch { return false; }
  return row.result?.files?.find((f) => f.path === p)?.outcome === "both-changed";
}

/** Waiting for a save: at most this long per request, asking the database this often. */
export const WAIT_MAX_MS = 10_000;
export const WAIT_EVERY_MS = 250;

/**
 * Wait (at most `maxMs`) until this person's save is written into the course or ends otherwise, then say where it is
 * and, once written, the page's version because of it: one request instead of the editor's polls and its separate ask.
 * `own` is undefined when the version couldn't be learnt here (the editor then asks the older way).
 */
export async function waitForOwnSync(
  sql: SqlClient,
  i: { packageId: string; userId: string; syncId: string; path: string; haveCommit?: string },
  o: { maxMs?: number; everyMs?: number; aborted?: () => boolean; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<{ status: SyncWhere; own?: OwnLanded | null; kept?: true }> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = now() + (o.maxMs ?? WAIT_MAX_MS);
  for (;;) {
    const row = await ownSyncRow(sql, i);
    const status = whereOf(row?.status);
    if (status === "done" && row) {
      const own = await ownLandedOf(sql, i.packageId, row, i.path, i.haveCommit).catch(() => undefined);
      if (own === undefined) return { status };
      // Kept beside another version, the other on top (BV12 D2): the editor shows the course's text, this one in Needs you.
      const kept = own === null && keptBeside(row, i.path);
      return kept ? { status, own, kept: true } : { status, own };
    }
    if (status !== "pending" || now() >= until || o.aborted?.()) return { status };
    await sleep(Math.min(o.everyMs ?? WAIT_EVERY_MS, Math.max(0, until - now())));
  }
}
