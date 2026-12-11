-- 0104: A finished save keeps a small stub of what it carried, not the whole text (write queue retention).
--
-- WHY. Every queue row kept its full `payload` (the texts it carried) for ever. On testing (read-only query,
-- 2026-11-24) write_queue was 591 MB of a 641 MB database (free plan: 500 MB), almost all of it the TOAST of
-- finished rows: done assistant change sets alone 550 MB. Production runs on the same free plan.
--
-- WHAT A FINISHED ROW STILL NEEDS (reader inventory, docs/specs/v3/queue-and-jobs-v3.md §10):
-- - Only rows that are queued, processing or retry are ever claimed and committed (committer_next, nextInBatch,
--   nextOver: open statuses only), and a finished row never becomes open again (committer_finish, release and hold
--   change only 'processing' rows; the handout functions only bounce queued/retry rows). So no finished payload is
--   ever replayed.
-- - The key stays: idempotency is `unique (package_id, kind, idem_key)` and queue_insert never reads the payload.
-- - A dependent row reads only its dependency's status (committer_next).
-- - Status, `result`, `last_error`, `planned_shas`, `idem_key` are untouched: they carry everything History, Door C
--   (own commits), Publish, hand-backs, suggestions, the assistant's report and monitoring read.
-- - Payload fields still read on finished rows, all kept in the stub:
--     `line` (Door C's judgment key, door-c-loop.ts doorCKey), `over`, `snapshot` and other small top-level values;
--     `op` of a course operation (committer-loop.ts raiseBothChanged: the removeChapter that removed a page);
--     a sync (and restore) row's file paths (the page's "saved at" fallback, doc page) and the sha256 of each text sent
--     (ownLandedVersion: the version the open editor goes on from).
--
-- WHAT. `write_queue.compacted_at` (when the payload was replaced; null = whole). `write_queue_stub` builds the stub:
-- a payload of 2 KB or less is kept whole and only marked; a larger one keeps the fields above and
-- `compacted: { v: 1, at, bytes, whole: false, files }`. `write_queue_compact` replaces, in one bounded batch, the
-- payload of rows finished more than `p_done_days` (done, 3) or `p_ended_days` (refused, bounced, 14) ago; failed rows
-- only when `p_failed_days` is given (the worker doesn't: queue-and-jobs-v3 §2.4/§2.6 offer their text back, not built
-- yet; they are rare and the operator is alerted about each). Never a row an open row depends on; at most p_limit rows
-- and ~p_max_bytes (32 MB stored) per call, always at least one; rows locked by someone else are skipped; twice = once. The worker's `queue-compact`
-- schedule calls it (apps/worker/src/queue-compact-job.ts). A CHECK keeps a compacted row finished for ever.
--
-- AFTER THE WORKER HAS CLEARED THE BACKLOG (owner, SQL editor, once per project): `vacuum full public.write_queue;
-- analyze public.write_queue;` gives the freed space back (docs/runbooks/production.md §Database size).
--
-- READ-ONLY PRE-CHECK: none (a new nullable column, two partial indexes on heap columns, a CHECK that every row passes
-- since no row is compacted yet, added NOT VALID then validated without blocking saves, two new functions). DEPLOY ORDER: after 0103, before the worker that calls
-- write_queue_compact (the old worker doesn't; the new one logs the missing function and goes on).

alter table public.write_queue add column if not exists compacted_at timestamptz;

-- A compacted row is a finished row, for ever: nothing can claim, retry or replay it.
alter table public.write_queue drop constraint if exists write_queue_compacted_finished;
alter table public.write_queue add constraint write_queue_compacted_finished
  check (compacted_at is null or status in ('done', 'refused', 'bounced', 'failed')) not valid;
alter table public.write_queue validate constraint write_queue_compacted_finished;  -- without blocking saves

-- The rows still to look at: finished and whole (stays small: rows leave it once compacted).
create index if not exists write_queue_compactable on public.write_queue (finished_at)
  where compacted_at is null and status in ('done', 'refused', 'bounced', 'failed');
-- What open rows depend on (the compaction's "never a dependency" test; open rows are few).
create index if not exists write_queue_open_depends on public.write_queue (depends_on)
  where depends_on is not null and status in ('queued', 'processing', 'retry');

-- ---------------------------------------------------------------------------
-- write_queue_stub: what a finished row keeps of its payload (pure; stable only because a time prints in the
-- session's time zone).
-- ---------------------------------------------------------------------------
create or replace function public.write_queue_stub(p_kind text, p_payload jsonb, p_at timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_bytes int := coalesce(octet_length(p_payload::text), 0);
  v_out jsonb;
  v_files jsonb := '[]'::jsonb;
  v_n int := 0;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return jsonb_build_object('compacted', jsonb_build_object('v', 1, 'at', p_at, 'bytes', v_bytes, 'whole', false, 'files', 0));
  end if;
  if p_payload ? 'compacted' then
    return p_payload;  -- twice = once
  end if;
  if jsonb_typeof(p_payload -> 'files') = 'array' then
    v_n := jsonb_array_length(p_payload -> 'files');
  end if;
  if v_bytes <= 2048 then
    return p_payload || jsonb_build_object('compacted', jsonb_build_object('v', 1, 'at', p_at, 'bytes', v_bytes, 'whole', true, 'files', v_n));
  end if;
  -- Small top-level values (Door C's line, over, snapshot; summary; harness; force; fromOpenEditor ...).
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_out
    from jsonb_each(p_payload) e
   where e.key not in ('files', 'compacted', 'op') and octet_length(e.value::text) <= 512;
  -- A course operation's op (removeChapter's slug is read later); a large one keeps its name and slug.
  if p_payload ? 'op' then
    if octet_length((p_payload -> 'op')::text) <= 512 then
      v_out := v_out || jsonb_build_object('op', p_payload -> 'op');
    elsif jsonb_typeof(p_payload -> 'op') = 'object' then
      v_out := v_out || jsonb_build_object('op', jsonb_strip_nulls(jsonb_build_object('op', p_payload -> 'op' -> 'op', 'slug', p_payload -> 'op' -> 'slug')));
    end if;
  end if;
  -- A person's save or restore: each file's path and the sha256 of the text sent (null text = a deletion: path only).
  if v_n > 0 and p_kind in ('sync', 'restore') then
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'path', x.f -> 'path',
             'version', case when jsonb_typeof(x.f -> 'text') = 'string' then encode(sha256(convert_to(x.f ->> 'text', 'UTF8')), 'hex') end))
             order by x.i), '[]'::jsonb)
      into v_files
      from jsonb_array_elements(p_payload -> 'files') with ordinality as x(f, i)
     where jsonb_typeof(x.f) = 'object' and jsonb_typeof(x.f -> 'path') = 'string';
  end if;
  if jsonb_typeof(p_payload -> 'files') = 'array' then
    v_out := v_out || jsonb_build_object('files', v_files);
  end if;
  return v_out || jsonb_build_object('compacted', jsonb_build_object('v', 1, 'at', p_at, 'bytes', v_bytes, 'whole', false, 'files', v_n));
end $$;

-- ---------------------------------------------------------------------------
-- write_queue_compact: one bounded batch (service role; the worker's queue-compact schedule). At most `p_limit` rows
-- and about `p_max_bytes` of stored payload (always at least one row), oldest first. `p_failed_days` null: failed rows
-- are kept whole (queue-and-jobs-v3 §2.4/§2.6 offer their text back; the worker's default until that is built).
-- Returns { rows, bytes_before, bytes_after, more }; `more`: rows were still due beyond this batch.
-- ---------------------------------------------------------------------------
create or replace function public.write_queue_compact(p_limit int default 25, p_done_days int default 3, p_ended_days int default 14,
                                                      p_failed_days int default null, p_max_bytes bigint default 33554432)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_budget bigint := greatest(coalesce(p_max_bytes, 33554432), 1);
  v_done interval := make_interval(days => greatest(coalesce(p_done_days, 3), 1));     -- never under a day
  v_ended interval := make_interval(days => greatest(coalesce(p_ended_days, 14), 1));
  v_failed interval := case when p_failed_days is null then null else make_interval(days => greatest(p_failed_days, 1)) end;
  v_now timestamptz := now();
  v_due int;
  v_take uuid[];
  v_ids uuid[];
  v_rows int := 0;
  v_before bigint := 0;
  v_after bigint := 0;
begin
  -- The due rows, oldest first, no lock taken: up to p_limit + 1 (to tell `more`), each with the stored size of the
  -- rows before it (pg_column_size reads the stored size, not the text).
  select count(*)::int, coalesce(array_agg(c.id order by c.finished_at, c.seq) filter (where c.n <= v_limit and c.before_me < v_budget), '{}')
    into v_due, v_take
    from (
      select q.id, q.finished_at, q.seq,
             row_number() over w as n,
             coalesce(sum(pg_column_size(q.payload)) over w, 0) - pg_column_size(q.payload) as before_me
        from public.write_queue q
       where q.compacted_at is null
         and q.status in ('done', 'refused', 'bounced', 'failed')
         and q.finished_at < v_now - least(v_done, v_ended, v_failed)
         and q.finished_at < v_now - (case q.status when 'done' then v_done when 'failed' then v_failed else v_ended end)
         -- Never a row an open row depends on (committer_next reads only its status; kept whole anyway).
         and not exists (select 1 from public.write_queue d
                          where d.depends_on = q.id and d.status in ('queued', 'processing', 'retry'))
      window w as (order by q.finished_at, q.seq rows between unbounded preceding and current row)
       order by q.finished_at, q.seq
       limit v_limit + 1
    ) c;
  -- Locked only now, only the rows taken; a row someone else holds is skipped (the next call takes it).
  select coalesce(array_agg(l.id), '{}') into v_ids from (
    select q.id from public.write_queue q
     where q.id = any (v_take) and q.compacted_at is null and q.status in ('done', 'refused', 'bounced', 'failed')
     for update of q skip locked
  ) l;
  with u as (
    update public.write_queue w
       set payload = public.write_queue_stub(w.kind, w.payload, v_now), compacted_at = v_now
     where w.id = any (v_ids) and w.compacted_at is null and w.status in ('done', 'refused', 'bounced', 'failed')
    returning (w.payload -> 'compacted' ->> 'bytes')::bigint as b, octet_length(w.payload::text)::bigint as a
  )
  select count(*)::int, coalesce(sum(u.b), 0), coalesce(sum(u.a), 0) into v_rows, v_before, v_after from u;
  return jsonb_build_object('rows', v_rows, 'bytes_before', v_before, 'bytes_after', v_after, 'more', v_due > cardinality(v_take));
end $$;

revoke execute on function public.write_queue_stub(text, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function public.write_queue_compact(int, int, int, int, bigint) from public, anon, authenticated;
grant execute on function public.write_queue_stub(text, jsonb, timestamptz) to service_role;
grant execute on function public.write_queue_compact(int, int, int, int, bigint) to service_role;
