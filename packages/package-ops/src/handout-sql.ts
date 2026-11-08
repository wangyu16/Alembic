/**
 * The hand-out's queued log entries over Postgres (migration 0084) and a course's working repository: shared by the
 * web server (right after a take-back or a return) and the worker's pass (which resumes whatever is left).
 */
import { appendQueued, logPartsIn, type AppendDeps, type LogEntry } from "./handout";
import { SqlQueueStore, type SqlClient } from "./sql-queue-store";

export interface LogRepo {
  head(): Promise<string>;
  readFile(ref: string, path: string): Promise<string | null>;
  listPaths(ref: string): Promise<string[]>;
}

export function sqlAppendDeps(sql: SqlClient, handoutId: string, packageId: string, repo: LogRepo, build: (log: string, entries: LogEntry[]) => Promise<string[]>): AppendDeps {
  return {
    async settle() { await sql.query(`select public.queued_log_settle($1::uuid)`, [handoutId]); },
    async open() {
      const { rows } = await sql.query<{ seq: string; entry: LogEntry; append_row: string | null }>(
        `select seq::text, entry, append_row::text from public.queued_log_entries where handout_id = $1::uuid and appended_at is null and failed_at is null order by seq`, [handoutId]);
      const a = await sql.query<{ n: number }>(`select append_attempts as n from public.handouts where id = $1::uuid`, [handoutId]);
      return { entries: rows.map((r) => ({ seq: Number(r.seq), entry: typeof r.entry === "string" ? (JSON.parse(r.entry) as LogEntry) : r.entry, appendRow: r.append_row })), attempts: a.rows[0]?.n ?? 0 };
    },
    async logParts() {
      const head = await repo.head();
      const parts = logPartsIn(await repo.listPaths(head));
      const out: Array<{ path: string; text: string }> = [];
      for (const p of parts) out.push({ path: p, text: (await repo.readFile(head, p)) ?? "" });
      return out;
    },
    build,
    enqueue: (i) => new SqlQueueStore(sql).insert({ packageId, kind: "system", idem: i.idem, payload: { files: i.files, summary: i.summary } }),
    async setAside(seq, reason) {
      await sql.query(`select public.queued_log_set_aside($1::uuid, $2::bigint, $3)`, [handoutId, seq, reason]);
    },
    async tie(from, to, row) {
      const { rows } = await sql.query<{ n: number }>(`select public.queued_log_tie($1::uuid, $2::bigint, $3::bigint, $4::uuid) as n`, [handoutId, from, to, row]);
      return rows[0]?.n ?? 0;
    },
  };
}

/** Hand-outs that have ended with queued entries still to append. */
export async function handoutsWithQueuedEntries(sql: SqlClient, limit = 20): Promise<Array<{ id: string; packageId: string }>> {
  const { rows } = await sql.query<{ id: string; package_id: string }>(
    `select distinct h.id::text as id, h.package_id from public.handouts h
       join public.queued_log_entries e on e.handout_id = h.id and e.appended_at is null and e.failed_at is null
      where h.state in ('back', 'taken-back') limit $1`, [limit]);
  return rows.map((r) => ({ id: r.id, packageId: r.package_id }));
}

export async function appendQueuedSql(sql: SqlClient, handoutId: string, packageId: string, repo: LogRepo, build: (log: string, entries: LogEntry[]) => Promise<string[]>) {
  return appendQueued(handoutId, sqlAppendDeps(sql, handoutId, packageId, repo, build));
}
