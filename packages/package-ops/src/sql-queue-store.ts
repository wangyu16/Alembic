/**
 * QueueStore over the Postgres functions of migration 0037, through a
 * minimal SQL seam (`query(text, params) → { rows }`) that both PGlite (tests)
 * and a node-postgres pool (the worker) satisfy. Runs as the service role.
 */

import type { Role } from "@alembic/package-contract";
import type { QueueRow, QueueStore, RowKind, RowStatus } from "./course-committer";

export interface SqlClient {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

interface Raw {
  id: string;
  package_id: string;
  kind: RowKind;
  actor_id: string | null;
  invoker_id: string | null;
  attempts: number;
  abandons: number;
  planned_shas: string[] | null;
  created_at: string | Date;
  payload: QueueRow["payload"] | string;
  /** Returned with the claim (save speed, second batch): the row waited through an outage. */
  after_outage?: boolean | null;
}

/** The lease committer_acquire takes or renews (its default, 60 s). */
export const LEASE_MS = 60_000;

/** Postgres: the function doesn't exist (a migration not applied yet). */
const undefinedFunction = (e: unknown) => (e as { code?: unknown })?.code === "42883";
/** Postgres: serialization failure, raised by the committer's fenced functions as "lease lost" / "claim lost". */
const claimLost = (e: unknown) => (e as { code?: unknown })?.code === "40001";

/**
 * Whether migration 0116 (committer_take, committer_finish_landed) is applied: learnt at the first call (an undefined
 * function falls back to the separate calls and is remembered for this process), so applying the migration and
 * deploying the worker can happen in either order.
 */
let has0116: boolean | undefined;
/** Tests: forget what was learnt. */
export function forget0116(): void { has0116 = undefined; }

/** A version a landed row recorded: what the course holds of `path` at `commit`. */
export interface LandedVersion { path: string; version: string; commit: string }

/** The columns a claimed row is read with, and whether it waited through an outage (as `toRow` computes it). */
const ROW_COLS = `w.id, w.package_id, w.kind, w.actor_id, w.invoker_id, w.attempts, w.abandons, w.planned_shas, w.created_at, w.payload`;
const AFTER = (claimed: string) => `(coalesce(w.created_at < (select c.last_retry_at from public.course_committer c where c.package_id = w.package_id), false)
              or exists (select 1 from public.write_queue x where x.id = any(${claimed}::uuid[]) and x.attempts > 1)) as after_outage`;

export class SqlQueueStore implements Omit<QueueStore, "baseText"> {
  constructor(private readonly sql: SqlClient) {}

  /**
   * Every write here is fenced on a live lease in the database, and committer_acquire takes a lease over only after
   * it lapsed there: the committer may renew only when less than a step needs is left (queue-and-jobs-v3 §3.1).
   */
  leaseMs(): number {
    return LEASE_MS;
  }

  /**
   * Renew (or take) the lease and claim the next row in one call (0116 committer_take). `fence` given: nothing is
   * claimed unless the lease is still that fence. Before 0116: acquire, then next.
   */
  async acquireNext(packageId: string, holder: string, fence: string | null): Promise<{ fence: string | null; row?: QueueRow }> {
    if (has0116 !== false) {
      try {
        const { rows } = await this.sql.query<{
          o_fence: string | number | null; o_id: string | null; o_package_id: string; o_kind: Raw["kind"]; o_actor_id: string | null; o_invoker_id: string | null;
          o_attempts: number; o_abandons: number; o_planned_shas: string[] | null; o_created_at: string | Date; o_payload: Raw["payload"]; o_after_outage: boolean | null;
        }>(`select * from public.committer_take($1, $2, $3::bigint)`, [packageId, holder, fence]);
        has0116 = true;
        const r = rows[0];
        const f = r?.o_fence === null || r?.o_fence === undefined ? null : String(r.o_fence);
        if (!r || !r.o_id) return { fence: f };
        return {
          fence: f,
          row: this.fromRaw({ id: r.o_id, package_id: r.o_package_id, kind: r.o_kind, actor_id: r.o_actor_id, invoker_id: r.o_invoker_id, attempts: r.o_attempts,
            abandons: r.o_abandons, planned_shas: r.o_planned_shas, created_at: r.o_created_at, payload: r.o_payload }, r.o_after_outage === true),
        };
      } catch (e) {
        if (!undefinedFunction(e)) throw e;
        has0116 = false;
      }
    }
    const f = await this.acquire(packageId, holder);
    if (f === null || (fence !== null && f !== fence)) return { fence: f };
    const row = await this.next(packageId, holder, f);
    return { fence: f, ...(row ? { row } : {}) };
  }

  async acquire(packageId: string, holder: string): Promise<string | null> {
    const { rows } = await this.sql.query<{ f: string | number | null }>(`select public.committer_acquire($1, $2) as f`, [packageId, holder]);
    const f = rows[0]?.f;
    return f === null || f === undefined ? null : String(f);
  }

  async next(packageId: string, holder: string, fence: string): Promise<QueueRow | undefined> {
    const { rows } = await this.sql.query<Raw>(
      `select id, package_id, kind, actor_id, invoker_id, attempts, abandons, planned_shas, created_at, payload from public.committer_next($1, $2, $3)`,
      [packageId, holder, fence],
    );
    const r = rows[0];
    if (!r) return undefined;
    return this.toRow(r);
  }

  /**
   * Write batching (write-batching-v3 rule 1): claim the row committer_next would return once the `claimed` rows are
   * finished (same order: priority, then seq), only if it is a `sync` row that is queued or due for retry and depends
   * on nothing and carries no upload or move (a blob by id, `movedFrom`: these go one at a time, as `batchable`
   * says); any other row there (a course operation, a system row, a restore, a changeset, an upload, a row
   * still marked as being processed, a retry not yet due) ends the batch and claims nothing. Claimed as
   * committer_next claims ('processing', attempts + 1), fenced on the lease.
   */
  async nextInBatch(packageId: string, holder: string, fence: string, claimed: string[]): Promise<QueueRow | undefined> {
    const { rows } = await this.sql.query<Raw>(
      `with cand as (
         select q.id, q.kind, q.status, q.depends_on, q.next_attempt_at,
                exists (select 1 from jsonb_array_elements(case when jsonb_typeof(q.payload->'files') = 'array' then q.payload->'files' else '[]'::jsonb end) f
                         where coalesce(jsonb_typeof(f->'blob'), 'null') not in ('null', 'boolean')
                            or (jsonb_typeof(f->'movedFrom') = 'string' and f->>'movedFrom' <> '')) as upload
           from public.write_queue q
          where q.package_id = $1 and q.status in ('queued', 'processing', 'retry') and q.id <> all($4::uuid[])
          order by q.priority desc, q.seq
          limit 1
          for update
       )
       update public.write_queue w
          set status = 'processing', attempts = w.attempts + 1
         from cand
        where w.id = cand.id and cand.kind = 'sync' and not cand.upload and cand.depends_on is null
          and (cand.status = 'queued' or (cand.status = 'retry' and cand.next_attempt_at <= now()))
          and public.committer_holds($1, $2, $3::bigint)
       returning ${ROW_COLS}, ${AFTER("$4")}`,
      [packageId, holder, fence, claimed],
    );
    const r = rows[0];
    return r ? this.fromRaw(r, r.after_outage === true) : undefined;
  }

  /**
   * Door C's own row (`payload.over`, door-c-v3 §2) claimed out of order, the oldest queued or due one, as
   * committer_next claims a row: asked when the front row waits off the line (G5 r3), so the row that moves the line
   * is never kept behind it.
   */
  async nextOver(packageId: string, holder: string, fence: string): Promise<QueueRow | undefined> {
    const { rows } = await this.sql.query<Raw>(
      `with cand as (
         select q.id from public.write_queue q
          where q.package_id = $1 and q.kind = 'system' and jsonb_typeof(q.payload->'over') = 'string'
            and (q.status = 'queued' or (q.status = 'retry' and q.next_attempt_at <= now()))
          order by q.seq limit 1
          for update
       )
       update public.write_queue w
          set status = 'processing', attempts = w.attempts + 1
         from cand
        where w.id = cand.id and public.committer_holds($1, $2, $3::bigint)
       returning ${ROW_COLS}, ${AFTER("'{}'")}`,
      [packageId, holder, fence],
    );
    const r = rows[0];
    return r ? this.fromRaw(r, r.after_outage === true) : undefined;
  }

  /**
   * Write batching: give back a claim that was not used (a row claimed for a batch but not decided, or decided on
   * commits that did not land): queued again with its attempt not counted, so it is neither abandoned nor closer to
   * failing. Only this attempt's own claim, under the live lease; anything else is left as it is.
   */
  async release(rowId: string, holder: string, fence: string, attempts: number): Promise<void> {
    await this.sql.query(
      `update public.write_queue w set status = 'queued', attempts = w.attempts - 1
        where w.id = $1 and w.status = 'processing' and w.attempts = $4
          and public.committer_holds(w.package_id, $2, $3::bigint)`,
      [rowId, holder, fence, attempts],
    );
  }

  /**
   * A row waiting for Door C (door-c-v3 §2): back to wait, the attempt given back (a held cycle is not a try, and
   * doesn't grow the back-off: G5 r2 M-C), and the course's catch-up sweep nudged so the wait is a minute or two,
   * not up to 15 (L-C). Fenced as `release`; the outage mark is not moved (a hold is not an outage). `held_since`
   * (0095) keeps the time of the wait's first hold, so monitoring sees how long it has waited (G5 r3 L-1).
   */
  async hold(i: { id: string; holder: string; fence: string; attempts: number; error: string; retryAfterSeconds: number }): Promise<void> {
    const set = `status = 'retry', attempts = greatest(w.attempts - 1, 0), last_error = $5,
              next_attempt_at = now() + make_interval(secs => $6), finished_at = null`;
    const where = `where w.id = $1 and w.status = 'processing' and w.attempts = $4
          and public.committer_holds(w.package_id, $2, $3::bigint)
        returning w.package_id`;
    const params = [i.id, i.holder, i.fence, i.attempts, i.error, i.retryAfterSeconds];
    let rows: Array<{ package_id: string }>;
    try {
      ({ rows } = await this.sql.query<{ package_id: string }>(
        `update public.write_queue w set ${set}, held_since = coalesce(w.held_since, now()) ${where}`, params));
    } catch (e) {
      if ((e as { code?: unknown })?.code !== "42703") throw e; // before migration 0095: no held_since
      ({ rows } = await this.sql.query<{ package_id: string }>(`update public.write_queue w set ${set} ${where}`, params));
    }
    if (!rows[0]) return;
    try {
      await this.sql.query(
        `update public.course_watch set swept_at = null
          where package_id = $1 and swept_at is not null and swept_at < now() - interval '1 minute'`,
        [rows[0].package_id],
      );
    } catch (e) {
      if ((e as { code?: unknown })?.code !== "42P01") throw e; // before migration 0094: nothing to nudge
    }
  }

  /**
   * Door C's row ended without writing (G5 r4 L2): one follow-up item in the family of the one that said the changes
   * were put back (`force:<head>…`) or undone (`undo:<head>…`): the earlier version was kept (the snapshot named) but
   * couldn't be written back. No Git words.
   */
  async doorCNotWritten(row: QueueRow): Promise<void> {
    const over = row.payload.over;
    if (!over) return;
    const snapshot = row.payload.snapshot;
    const key = /^system:undo:(.+)$/.exec(await this.idemOf(row.id))?.[1] ?? over;
    const payload = snapshot
      ? {
          title: "Alembic couldn't put back the course's latest versions after changes made on GitHub",
          detail: `The course as it was is kept as the snapshot “${snapshot}”, but it couldn't be written back. Restore it from History to bring it back, or ask Alembic support for help.`,
        }
      : {
          title: "Changes on GitHub couldn't be undone",
          detail: "The earlier versions were kept in History, but Alembic couldn't write them back, so the changes made on GitHub are still in the course. Restore the pages from History, or ask Alembic support for help.",
        };
    await this.sql.query(`select public.needs_you_raise($1, 'edited-elsewhere', 'platform', $2, $3::text::jsonb, null, null, $4)`,
      [row.packageId, `${snapshot ? "force" : "undo"}:${key}:not-written`, JSON.stringify({ ...payload, materials: false }), !!snapshot]);
  }

  private async idemOf(id: string): Promise<string> {
    const { rows } = await this.sql.query<{ k: string }>(`select idem_key as k from public.write_queue where id = $1`, [id]);
    return rows[0]?.k ?? "";
  }

  /**
   * The course's line (door-c-v3 §2, G5 r3): `head` is line_head, the working repo's accepted current version; `own`
   * (only when there is no line yet) Alembic's newest finished commit, for the first look. Null before migration 0094
   * (no line kept: nothing is checked).
   */
  async line(packageId: string): Promise<{ head: string | null; own: string | null } | null> {
    let head: string | null;
    try {
      const { rows } = await this.sql.query<{ head: string | null }>(`select line_head as head from public.course_watch where package_id = $1`, [packageId]);
      head = rows[0]?.head ?? null;
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      if (code === "42P01" || code === "42703") return null;
      throw e;
    }
    return { head, own: head ? null : await this.lastOwnCommit(packageId) };
  }

  /**
   * Move the course's line from `from` (null: none yet) to `to`, by compare-and-set (door-c-v3 §2): false when it was
   * no longer `from` (someone else moved it first). The only way line_head changes.
   */
  async advanceLine(packageId: string, from: string | null, to: string): Promise<boolean> {
    const { rows } = from === null
      ? await this.sql.query<{ ok: number }>(
          `insert into public.course_watch (package_id, line_head) values ($1, $2)
           on conflict (package_id) do update set line_head = excluded.line_head where course_watch.line_head is null returning 1 as ok`,
          [packageId, to])
      : await this.sql.query<{ ok: number }>(
          `update public.course_watch set line_head = $3 where package_id = $1 and line_head = $2 returning 1 as ok`, [packageId, from, to]);
    return rows.length > 0;
  }

  /**
   * Alembic's last commit on the course's working branch (Door C's force-push check): the last of the commits of
   * the newest finished row that made or found any. A row's `head` is the branch's head when it finished, which can
   * be someone else's commit (a batch's or a recovered row's), so it is used only if no row has commits at all.
   *
   * A recovered row (found landed after a crash) is finished late, possibly after a row that committed on top of
   * it meanwhile (a priority system row); so when the newest is a recovered row, the newest row that is not
   * recovered is returned too, and the caller keeps whichever of the two is newer on the branch (`newestOwnCommit`).
   * Newest finished first.
   */
  async lastOwnCommits(packageId: string): Promise<string[]> {
    const { rows } = await this.sql.query<{ sha: string | null; recovered: boolean | null; other: string | null; head: string | null }>(
      `with d as (
         select result->'commits'->>-1 as sha, coalesce(result->>'recovered', '') = 'true' as recovered, finished_at, seq
           from public.write_queue
          where package_id = $1 and status = 'done' and (result->'commits'->>-1) is not null
       ),
       newest as (select sha, recovered from d order by finished_at desc nulls last, seq desc limit 1),
       mine as (select sha from d where not recovered order by finished_at desc nulls last, seq desc limit 1)
       select (select sha from newest) as sha, (select recovered from newest) as recovered, (select sha from mine) as other,
              (select result->>'head' from public.write_queue where package_id = $1 and status = 'done' and result ? 'head'
                order by finished_at desc nulls last, seq desc limit 1) as head`,
      [packageId],
    );
    const r = rows[0];
    if (!r?.sha) return r?.head ? [r.head] : [];
    return r.recovered === true && r.other && r.other !== r.sha ? [r.sha, r.other] : [r.sha];
  }

  /** Alembic's last commit when the order of the candidates needn't be asked (the first of `lastOwnCommits`). */
  async lastOwnCommit(packageId: string): Promise<string | null> {
    return (await this.lastOwnCommits(packageId))[0] ?? null;
  }

  /**
   * `claimed`: the batch's rows ahead of this one (nextInBatch). One by one, each of them is finished before this row
   * is claimed, and finishing a row on a later attempt moves the outage mark (committer_finish): so a row joining a
   * batch behind a retried row counts as waiting through an outage, exactly as alone (write-batching round 3, C6).
   */
  private async toRow(r: Raw, claimed: string[] = []): Promise<QueueRow> {
    // Compared in SQL (microseconds), not through JS dates (G2 r3 LOW).
    const { rows: c } = await this.sql.query<{ after: boolean }>(
      `select coalesce(q.created_at < c.last_retry_at, false)
              or exists (select 1 from public.write_queue x where x.id = any($2::uuid[]) and x.attempts > 1) as after
         from public.write_queue q left join public.course_committer c on c.package_id = q.package_id
        where q.id = $1`,
      [r.id, claimed],
    );
    return this.fromRaw(r, c[0]?.after === true);
  }

  /** A claimed row as the committer takes it, its outage mark already known (returned with the claim). */
  private fromRaw(r: Raw, afterOutage: boolean): QueueRow {
    return {
      abandons: Number(r.abandons ?? 0),
      plannedShas: r.planned_shas ?? [],
      afterOutage,
      id: r.id,
      packageId: r.package_id,
      kind: r.kind,
      actorId: r.actor_id,
      invokerId: r.invoker_id,
      attempts: Number(r.attempts),
      payload: typeof r.payload === "string" ? (JSON.parse(r.payload) as QueueRow["payload"]) : r.payload,
    };
  }

  /**
   * Finish a row; `versions` (a done row's landed versions, from the worker) are recorded with it, in one call and one
   * transaction under the same fence (0116 committer_finish_landed). Before 0116: committer_finish, then the wait's
   * mark and each version, as before.
   */
  async finish(i: { id: string; holder: string; fence: string; status: RowStatus; result?: unknown; error?: string; retryAfterSeconds?: number; versions?: LandedVersion[] }): Promise<void> {
    if (has0116 !== false) {
      let recorded: boolean;
      try {
        const { rows } = await this.sql.query<{ ok: boolean | null }>(`select public.committer_finish_landed($1, $2, $3, $4, $5::text::jsonb, $6, $7, $8::text::jsonb) as ok`, [
          i.id, i.holder, i.fence, i.status, i.result === undefined ? null : JSON.stringify(i.result), i.error ?? null, i.retryAfterSeconds ?? null,
          i.status === "done" && i.versions?.length ? JSON.stringify(i.versions) : null,
        ]);
        has0116 = true;
        recorded = rows[0]?.ok !== false;
      } catch (e) {
        if (!undefinedFunction(e)) throw e;
        has0116 = false;
        recorded = false;
      }
      // The row is finished; its versions weren't recorded with it (self-audit M2): one by one, as before 0116.
      if (has0116 && !recorded) await this.recordVersions(i);
      if (has0116) return;
    }
    await this.finishSeparately(i);
    await this.recordVersions(i);
  }

  private async recordVersions(i: { id: string; status: RowStatus; versions?: LandedVersion[] }): Promise<void> {
    if (i.status !== "done" || !i.versions?.length) return;
    const packageId = await this.packageOf(i.id);
    for (const v of i.versions) await recordLandedVersion(this.sql, packageId, v.path, v.version, v.commit);
  }

  private async packageOf(id: string): Promise<string> {
    const { rows } = await this.sql.query<{ p: string }>(`select package_id as p from public.write_queue where id = $1`, [id]);
    return rows[0]?.p ?? "";
  }

  private async finishSeparately(i: { id: string; holder: string; fence: string; status: RowStatus; result?: unknown; error?: string; retryAfterSeconds?: number }): Promise<void> {
    await this.sql.query(`select public.committer_finish($1, $2, $3, $4, $5::text::jsonb, $6, $7)`, [
      i.id,
      i.holder,
      i.fence,
      i.status,
      i.result === undefined ? null : JSON.stringify(i.result),
      i.error ?? null,
      i.retryAfterSeconds ?? null,
    ]);
    // An ordinary retry ends a wait for Door C (0095, G5 r3 L-1): the next hold starts a new one.
    if (i.status === "retry") {
      await this.sql.query(`update public.write_queue set held_since = null where id = $1 and held_since is not null`, [i.id]).catch((e: unknown) => {
        if ((e as { code?: unknown })?.code !== "42703") throw e; // before migration 0095
      });
    }
  }

  /** All these claims current? One statement, each checked by committer_claim_current exactly as `claimCurrent`. */
  async claimsCurrent(claims: Array<{ id: string; attempts: number }>, holder: string, fence: string): Promise<boolean> {
    if (claims.length === 0) return true;
    const { rows } = await this.sql.query<{ ok: boolean | null }>(
      `select bool_and(public.committer_claim_current(t.id, $1, $2::bigint, t.a)) as ok from unnest($3::uuid[], $4::int[]) as t(id, a)`,
      [holder, fence, claims.map((c) => c.id), claims.map((c) => c.attempts)],
    );
    return rows[0]?.ok === true;
  }

  /**
   * committer_record_planned is itself fenced (the claim checked, and again in its UPDATE under the row's lock): its
   * "claim lost" is the answer false, nothing recorded (queue-and-jobs-v3 §3.1). One statement instead of a check and a
   * record.
   */
  async recordPlannedIfCurrent(rowId: string, holder: string, fence: string, attempts: number, shas: string[]): Promise<boolean> {
    try {
      await this.recordPlanned(rowId, holder, fence, attempts, shas);
      return true;
    } catch (e) {
      if (claimLost(e)) return false;
      throw e;
    }
  }

  async claimCurrent(rowId: string, holder: string, fence: string, attempts: number): Promise<boolean> {
    const { rows } = await this.sql.query<{ ok: boolean }>(`select public.committer_claim_current($1, $2, $3, $4) as ok`, [rowId, holder, fence, attempts]);
    return rows[0]?.ok === true;
  }

  async recordPlanned(rowId: string, holder: string, fence: string, attempts: number, shas: string[]): Promise<void> {
    await this.sql.query(`select public.committer_record_planned($1, $2, $3, $4, $5::text[])`, [rowId, holder, fence, attempts, shas]);
  }

  /** An agent changeset may not run on an archived (read-only) course or while the assistant is paused (agent-runtime §15 M4). */
  async changesetBlocked(row: QueueRow): Promise<string | null> {
    const { rows } = await this.sql.query<{ archived: boolean; state: string | null }>(
      `select p.archived_at is not null as archived, s.state from public.packages p left join public.agent_sessions s on s.package_id = p.id where p.id = $1`,
      [row.packageId],
    );
    const r = rows[0];
    if (!r) return "the course no longer exists";
    if (r.archived) return "the course is read-only";
    if (r.state === "paused:owner" || r.state === "paused:handout") return "the assistant is paused for this course";
    return null;
  }

  /** For a course adapted from another: the licence it was adapted under (the fixed bound), or null. */
  async upstreamLicence(packageId: string): Promise<string | null> {
    return (await this.upstreamLicences(packageId))?.[0] ?? null;
  }

  /** For a course adapted from another (migration 0079): the licence it was adapted under and the original's now; or null. */
  async upstreamLicences(packageId: string): Promise<string[] | null> {
    try {
      const { rows } = await this.sql.query<{ a: string; l: string }>(`select adopted_licence as a, licence as l from public.course_upstreams where package_id = $1`, [packageId]);
      return rows[0] ? [...new Set([rows[0].a, rows[0].l])] : null;
    } catch (e) {
      // Only before migration 0079 exists (no course can have been adapted then); any other failure refuses the change.
      if ((e as { code?: string }).code === "42P01") return null;
      throw e;
    }
  }

  /** The paths in the course's public copy now (course-map-v3 §7: an older term's published pages start on). */
  async publishedPaths(packageId: string): Promise<string[]> {
    const { rows } = await this.sql.query<{ path: string }>(`select path from public.published_files where package_id = $1`, [packageId]);
    return rows.map((r) => r.path);
  }

  async roleOf(packageId: string, userId: string): Promise<Role> {
    const { rows } = await this.sql.query<{ r: string | null }>(`select public.course_role_of($1, $2) as r`, [packageId, userId]);
    const r = rows[0]?.r;
    return r === "owner" || r === "deputy" || r === "co-author" ? r : "none";
  }

  /** Is this blob in the course's upload ledger for this kind of file? (contract v3 §11.2, K1.10) */
  async blobKnown(packageId: string, sha: string, kind: string): Promise<boolean> {
    const { rows } = await this.sql.query<{ n: number }>(`select count(*)::int as n from public.course_blobs where package_id = $1 and sha = $2 and kind = $3`, [packageId, sha, kind]);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** Insert a row (service role): returns its id. */
  /**
   * Record a commit Alembic made outside the queue (a new course's first commit, from creation or an import) as its
   * own, so Door C never treats it as a change made on GitHub.
   */
  async recordOwnCommit(packageId: string, sha: string, summary: string): Promise<void> {
    await this.sql.query(
      `insert into public.write_queue (package_id, kind, idem_key, payload, status, result)
       values ($1, 'system', $2, $3::text::jsonb, 'done', $4::text::jsonb) on conflict do nothing`,
      [packageId, `own:${sha}`, JSON.stringify({ files: [], summary }), JSON.stringify({ head: sha, commits: [sha], files: [] })],
    );
    // A new course's first version is its line (door-c-v3 §2), unless one is kept already.
    await this.advanceLine(packageId, null, sha).catch((e: unknown) => {
      if ((e as { code?: unknown })?.code !== "42P01" && (e as { code?: unknown })?.code !== "42703") throw e; // before migration 0094
    });
  }

  async insert(i: { packageId: string; kind: RowKind; idem: string; payload: QueueRow["payload"]; actorId?: string | null; invokerId?: string | null; pusher?: string | null; priority?: 0 | 1; dependsOn?: string | null }): Promise<string> {
    const { rows } = await this.sql.query<{ id: string }>(
      `select public.queue_insert($1, $2, $3, $4::text::jsonb, $5, $6, $7, $8::smallint, $9) as id`,
      [i.packageId, i.kind, i.idem, JSON.stringify(i.payload), i.actorId ?? null, i.invokerId ?? null, i.pusher ?? null, i.priority ?? 0, i.dependsOn ?? null],
    );
    return rows[0]!.id;
  }
}

/**
 * Record what the course now holds of a file because a change landed at `commit` (the committer's rows, Door C's
 * outside commits). A text the page had before (a restore, an Undo in History, a revert on GitHub) has its version
 * row already: it moves to this commit and its `recorded_at` to now, so the row changes and Realtime tells every open
 * editor (doc-editor listens to INSERT and UPDATE). It was `on conflict do nothing`: a restored version raised no event
 * and an open editor kept showing the undone text (assistant-sessions-v3 §22.6 #1). Any commit holding the text serves
 * as a merge base (readers check the text's hash), so moving the row loses nothing.
 * Only for landings at a new head; versions merely seen (a read, a hand-out) keep `on conflict do nothing`.
 */
export const RECORD_LANDED_VERSION_SQL =
  `insert into public.doc_versions (package_id, path, version, commit_sha) values ($1, $2, $3, $4)
   on conflict (package_id, path, version) do update set commit_sha = excluded.commit_sha, recorded_at = now()
   where public.doc_versions.commit_sha is distinct from excluded.commit_sha`;

export async function recordLandedVersion(sql: SqlClient, packageId: string, path: string, version: string, commit: string): Promise<void> {
  await sql.query(RECORD_LANDED_VERSION_SQL, [packageId, path, version, commit]);
}
