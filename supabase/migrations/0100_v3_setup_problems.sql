-- 0100: Setup problems on Alembic's side, seen by monitoring (G9 critic 3).
--
-- Found on testing: a new teacher's course couldn't be created six times because the course template repository was
-- private (other accounts' installations can't generate from it); only the web log said why. This adds:
--   * setup_problems: one open row per kind of setup problem ('course_template': the template new courses are made
--     from can't be reached; 'publish_template': the one public copies are made from), with how often and when last;
--   * setup_problem_record(kind, detail): raise it (or count it again while open);
--   * setup_problem_resolve(kind): it was found fixed (the template check passed, or a course was made);
--   * monitor_signals(): also 'setup_problems' (open rows) and 'setup_problem_kinds' (red on the health page, so the
--     operators are emailed). Otherwise the same as 0095's (create or replace: the grants of 0090 stay).
-- Everything is service-role only (the web reports and resolves; /admin/health and the worker read the signals).
--
-- READ-ONLY PRE-CHECK: none (a new table and functions). DEPLOY ORDER: before the web that records problems (the old
-- web never calls them; the new one logs and goes on when they are missing). The worker needs no change.

create table public.setup_problems (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind ~ '^[a-z][a-z0-9_]{0,40}$'),
  detail      text check (detail is null or length(detail) <= 500),
  first_at    timestamptz not null default now(),
  last_at     timestamptz not null default now(),
  times       integer not null default 1 check (times >= 1),
  resolved_at timestamptz,
  check (resolved_at is null or resolved_at >= first_at)
);
-- At most one open problem per kind.
create unique index setup_problems_one_open on public.setup_problems (kind) where resolved_at is null;
alter table public.setup_problems enable row level security;
revoke all on public.setup_problems from public, anon, authenticated;

-- Raise a problem of this kind, or count it again while it is open (the latest detail kept).
create function public.setup_problem_record(p_kind text, p_detail text)
returns void language sql security definer set search_path = '' as $$
  insert into public.setup_problems (kind, detail) values (p_kind, left(p_detail, 500))
    on conflict (kind) where resolved_at is null
    do update set detail = excluded.detail, last_at = now(), times = least(public.setup_problems.times, 2147483646) + 1;
$$;

-- The problem of this kind was found fixed. True when one was open.
create function public.setup_problem_resolve(p_kind text)
returns boolean language sql security definer set search_path = '' as $$
  with r as (update public.setup_problems set resolved_at = now() where kind = p_kind and resolved_at is null returning 1)
  select exists (select 1 from r);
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
    'at',                     now()
  )
  from q, qf, gh, gw, pub, ag, st, hl, lp, sp;
$$;

revoke execute on function public.setup_problem_record(text, text) from public, anon, authenticated;
revoke execute on function public.setup_problem_resolve(text) from public, anon, authenticated;
grant execute on function public.setup_problem_record(text, text) to service_role;
grant execute on function public.setup_problem_resolve(text) to service_role;
grant select on public.setup_problems to service_role;
