-- 0101: The nightly backup's age, seen by monitoring (S6 minimal-cost production plan).
--
-- Supabase's free plan keeps no backups: the production VM dumps the database every night (apps/backup: pg_dump,
-- encrypted with age, to the backups R2 bucket; docs/runbooks/production.md). This adds:
--   * backup_runs: one row per backup run (good or failed), with the object written and its size; the newest 400 kept;
--   * backup_record(ok, object, bytes, detail): the backup job records its run (it connects as the database owner);
--   * monitor_signals(): also 'backup_age_s' (since the newest good run; null when there has never been one),
--     'backup_last_bytes' and 'backup_last_error' (the newest run's error when it failed after the last good one).
--     /admin/health shows "Backup age": amber after 26 h, red after 50 h (packages/notify THRESHOLDS.backupAgeS).
--     Where no backup has ever run (testing), the signal is "not set up here" unless the web and worker are told
--     backups are expected (ALEMBIC_BACKUPS_EXPECTED=1, written by the production deploy scripts): then "never" is red.
--     Otherwise the same as 0100's (create or replace: the grants of 0090 stay).
-- Service-role only, like the rest of monitoring.
--
-- READ-ONLY PRE-CHECK: none (a new table and functions). DEPLOY ORDER: any time before the backup job's first run;
-- the old web and worker ignore the new keys.

create table public.backup_runs (
  id          bigint generated always as identity primary key,
  finished_at timestamptz not null default now(),
  ok          boolean not null,
  object_key  text check (object_key is null or object_key ~ '^[A-Za-z0-9._/-]{1,200}$'),
  bytes       bigint check (bytes is null or bytes >= 0),
  detail      text check (detail is null or length(detail) <= 500),
  check (not ok or (object_key is not null and bytes is not null))
);
create index backup_runs_finished on public.backup_runs (finished_at desc);
alter table public.backup_runs enable row level security;
revoke all on public.backup_runs from public, anon, authenticated;

-- Record one backup run; keeps the newest 400 rows.
create function public.backup_record(p_ok boolean, p_object text, p_bytes bigint, p_detail text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.backup_runs (ok, object_key, bytes, detail) values (p_ok, p_object, p_bytes, left(p_detail, 500));
  delete from public.backup_runs where id in (select id from public.backup_runs order by finished_at desc, id desc offset 400);
end;
$$;

create or replace function public.monitor_signals(
  p_agent_limit interval default interval '45 minutes',  -- the orchestrator ends a job at 30 + 5 minutes
  p_hold_idle   interval default interval '1 hour'       -- ledger_sweep_orphans' idle time
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with
  -- The save queue: each course's first unfinished row (the committer's order); it is waiting when it is due.
  heads as (
    select distinct on (q.package_id) q.created_at, q.next_attempt_at, q.held_since
      from public.write_queue q
     where q.status in ('queued', 'processing', 'retry')
     order by q.package_id, q.priority desc, q.seq
  ),
  -- A save held for Door C (0095) is waiting since its first hold, whatever its next try says (each hold moves that
  -- on by 30 s: G5 r3 L-1).
  q as (
    select (select count(*) from public.write_queue where status in ('queued', 'processing', 'retry')) as waiting,
           (select max(case when h.held_since is not null then now() - h.held_since
                             when h.next_attempt_at <= now() then now() - greatest(h.created_at, h.next_attempt_at) end)
              from heads h) as oldest
  ),
  -- GitHub pushes that failed for their own reasons (attempts > 0: Door C counts no GitHub outage or rate limit) and
  -- are still failing, or were given up within the hour. 10 = door-c-loop.ts MAX_EVENT_ATTEMPTS: a push processed
  -- with fewer attempts went through in the end, and its stale last_error doesn't count (audit M1).
  -- Saves that ended failed (the committer gave up on them) within the day (round 2 LOW-4).
  qf as (
    select count(*) as failed from public.write_queue where status = 'failed' and finished_at > now() - interval '24 hours'
  ),
  gh as (
    select count(*) as failed
      from public.github_events
     where last_error is not null and attempts > 0
       and (processed_at is null or (processed_at > now() - interval '1 hour' and attempts >= 10))
  ),
  gw as (
    select count(*) as pending, max(now() - created_at) as oldest from public.gateway_usage where not captured
  ),
  pub as (
    select count(*) as failed
      from public.publish_requests
     where status = 'failed' and coalesce(finished_at, created_at) > now() - interval '24 hours'
       -- GitHub limiting the course's account (audit M4), or failing on its side (a 5xx, round 2 LOW-5, as Door C counts
       -- pushes), is not Alembic failing (publish-loop.ts marks both).
       and coalesce(outcome ->> 'rateLimited', '') <> 'true'
       and coalesce(outcome ->> 'githubSide', '') <> 'true'
  ),
  -- Running past the limit, unless its sandbox is resting (the orchestrator moves the job's clock on when the rest
  -- ends; audit L5). Only a current rest excuses it: one whose wake time is more than 15 minutes past (an orchestrator
  -- that died mid-rest never cleared it) doesn't (round 2 LOW-3).
  ag as (
    select count(*) as overdue, max(now() - j.started_at) as oldest
      from public.agent_jobs j
     where j.status = 'running' and j.started_at < now() - p_agent_limit
       and not exists (select 1 from public.agent_sessions s join public.agent_sandboxes b on b.ref = s.sandbox_ref
                        where s.id = j.session_id and b.rest_started_at is not null
                          and b.resting_until > now() - interval '15 minutes')
  ),
  -- Requests waiting to start (round 2 LOW-4): started_at is when it was asked, until it starts.
  st as (
    select count(*) as waiting, max(now() - j.started_at) as oldest from public.agent_jobs j where j.status = 'starting'
  ),
  -- Holds the orphan sweep (every 5 minutes) should already have released: an ended job's after 15 minutes, a
  -- running job's after its idle time + 15 minutes (the same last-activity rule as ledger_sweep_orphans); a hold with
  -- a release_after still ahead is not the sweep's yet, and its 15 minutes count from release_after.
  -- Starts from the open holds (holds_open), one index probe each for the job and its last entry (audit M2).
  hl as (
    select count(*) as orphans, max(now() - x.last_at) as oldest
      from (
        -- release_after (0091, try mode's settle delay): not the sweep's before it, so the slack counts from it.
        select j.status, greatest(j.created_at, le.last_at, h.release_after) as last_at
          from public.holds h
          join public.ai_jobs j on j.id = h.job_id
          left join lateral (select e.created_at as last_at from public.ledger_entries e
                              where e.job_id = h.job_id order by e.created_at desc limit 1) le on true
         where h.status = 'open' and j.status in ('running', 'done', 'cancelled')
      ) x
     where x.last_at < now() - case when x.status = 'running' then p_hold_idle + interval '15 minutes' else interval '15 minutes' end
  ),
  -- Things the ledger couldn't do on its own (0091's ledger_problems, e.g. a month-end run that couldn't finish a
  -- course): any is red, so the operator is emailed (round 2 LOW-4).
  lp as (
    select count(*) as problems from public.ledger_problems
  ),
  -- Setup problems on Alembic's side (0100), open until they are found fixed: any is red.
  sp as (
    select count(*) as problems, coalesce(jsonb_agg(p.kind order by p.kind), '[]'::jsonb) as kinds
      from public.setup_problems p where p.resolved_at is null
  ),
  -- The nightly backup (0101): the newest good run's age and size, and the newest run's error when it failed after it.
  bk as (
    select (select max(finished_at) from public.backup_runs where ok) as last_ok,
           (select bytes from public.backup_runs where ok order by finished_at desc, id desc limit 1) as last_bytes,
           (select r.detail from public.backup_runs r where not r.ok
               and r.finished_at > coalesce((select max(finished_at) from public.backup_runs where ok), '-infinity')
             order by r.finished_at desc, r.id desc limit 1) as last_error
  )
  select jsonb_build_object(
    'worker_age_s',           public.monitor_liveness(),
    'write_queue_waiting',    q.waiting,
    'write_queue_oldest_s',   floor(extract(epoch from q.oldest))::bigint,
    'write_queue_failed_24h', qf.failed,
    'github_failed_1h',       gh.failed,
    'gateway_pending',        gw.pending,
    'gateway_oldest_s',       floor(extract(epoch from gw.oldest))::bigint,
    'publish_failed_24h',     pub.failed,
    'agent_overdue',          ag.overdue,
    'agent_overdue_oldest_s', floor(extract(epoch from ag.oldest))::bigint,
    'agent_starting',         st.waiting,
    'agent_starting_oldest_s', floor(extract(epoch from st.oldest))::bigint,
    'orphan_holds',           hl.orphans,
    'orphan_hold_oldest_s',   floor(extract(epoch from hl.oldest))::bigint,
    'ledger_problems',        lp.problems,
    'setup_problems',         sp.problems,
    'setup_problem_kinds',    sp.kinds,
    'backup_age_s',           floor(extract(epoch from now() - bk.last_ok))::bigint,
    'backup_last_bytes',      bk.last_bytes,
    'backup_last_error',      bk.last_error,
    'at',                     now()
  )
  from q, qf, gh, gw, pub, ag, st, hl, lp, sp, bk;
$$;

revoke execute on function public.backup_record(boolean, text, bigint, text) from public, anon, authenticated;
grant execute on function public.backup_record(boolean, text, bigint, text) to service_role;
grant select on public.backup_runs to service_role;
