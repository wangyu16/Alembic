-- 0090: Monitoring, the provider-independent part (C9; docs/specs/v3/monitoring-v3.md).
--
-- Found on testing: the VM's Docker network went down, the worker, gateway and web lost DNS, and nobody was told.
-- Slow failures (the save queue backing up, GitHub pushes failing, gateway captures stuck, Publish failing, assistant
-- jobs stuck, holds the sweep missed) were only in logs. This adds:
--   * worker_heartbeats: one row per worker, last_seen (the worker writes it every minute);
--   * monitor_signals(): the signals, computed from existing tables (read only);
--   * monitor_alerts: one row per episode (red opens it, green closes it), so each episode is emailed once when it
--     begins and once when it ends;
--   * monitor_record / monitor_mark_notified / monitor_operators / monitor_liveness / monitor_heartbeat.
-- Everything is service-role only (the worker, /api/health, and /admin/health behind requireAdmin).
--
-- READ-ONLY PRE-CHECK: none (new objects and indexes only; reads write_queue, github_events, gateway_usage,
-- publish_requests, agent_jobs, agent_sessions, agent_sandboxes, holds, ai_jobs, ledger_entries, profiles, auth.users).
-- DEPLOY ORDER: before the worker and web that use it.
--
-- Audit round 1 (2026-11-13, edited in place: 0090 was never applied): only real GitHub failures count (M1); the
-- holds signal starts from the open holds, with indexes (M2, L6); a "back to normal" is owed once an opened email was
-- attempted (M3); below red closes an episode (M4); no new email for a signal within 30 min of its last told close
-- (L1); Publish failures from GitHub's rate limit and jobs whose sandbox rests don't count (M4, L5).
-- Audit round 2 (2026-11-13, edited in place again): who was told is kept per recipient, so a refused address doesn't
-- re-send the others (LOW-2, monitor_mark_told); a sandbox's rest excuses its jobs only while it is current (LOW-3);
-- failed saves and requests waiting to start are signals (LOW-4); a Publish stopped by GitHub's own failure (5xx,
-- outcome.githubSide) doesn't count (LOW-5). 0092 redefines monitor_signals after the ledger's 0091.

-- Indexes the signals use (audit M2, L6): the last ledger entry of a job, the open holds, and the failing pushes.
create index if not exists ledger_entries_job_at on public.ledger_entries (job_id, created_at) where job_id is not null;
create index if not exists holds_open on public.holds (job_id) where status = 'open';
create index if not exists github_events_failing on public.github_events (processed_at) where last_error is not null and attempts > 0;
-- Saves that ended failed, by when (round 2 LOW-4).
create index if not exists write_queue_failed on public.write_queue (finished_at) where status = 'failed';

create table public.worker_heartbeats (
  worker     text primary key check (worker ~ '^[A-Za-z0-9._:@-]{1,100}$'),
  started_at timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);
alter table public.worker_heartbeats enable row level security;
revoke all on public.worker_heartbeats from public, anon, authenticated;

create table public.monitor_alerts (
  id                 bigint generated always as identity primary key,
  signal             text not null check (signal ~ '^[a-z][a-z0-9_]{0,40}$'),
  opened_at          timestamptz not null default now(),
  open_value         text check (open_value is null or length(open_value) <= 200),
  closed_at          timestamptz,
  open_notified_at   timestamptz,
  close_notified_at  timestamptz,
  -- An "opened" email was attempted (the worker marks it before sending): its "back to normal" is owed even when the
  -- send was never confirmed (audit M3; each email's idempotency key makes a resend safe).
  open_attempted_at  timestamptz,
  -- The "opened" email is not sent before this: 30 minutes after the signal's last close the operators were told of
  -- (flapping, audit L1). An episode that ends before then is recorded and never emailed.
  notify_after       timestamptz not null default now(),
  -- Who was told of each change (round 2 LOW-2): an email that went to some operators isn't sent to them again, and
  -- the change is marked told once all have it (or the rest were given up on after a day).
  open_told          text[] not null default '{}' check (cardinality(open_told) <= 100),
  close_told         text[] not null default '{}' check (cardinality(close_told) <= 100),
  check (closed_at is null or closed_at >= opened_at)
);
-- At most one open episode per signal.
create unique index monitor_alerts_one_open on public.monitor_alerts (signal) where closed_at is null;
create index monitor_alerts_unsent on public.monitor_alerts (id) where open_notified_at is null or close_notified_at is null;
alter table public.monitor_alerts enable row level security;
revoke all on public.monitor_alerts from public, anon, authenticated;

-- A worker says it is alive. Rows of workers gone a week are dropped (a container gets a new name when recreated).
create function public.monitor_heartbeat(p_worker text)
returns void language sql security definer set search_path = '' as $$
  insert into public.worker_heartbeats (worker) values (p_worker)
    on conflict (worker) do update set last_seen = now();
  delete from public.worker_heartbeats where last_seen < now() - interval '7 days';
$$;

-- Seconds since any worker last said it was alive (null: none ever did). Cheap: for /api/health.
create function public.monitor_liveness()
returns bigint language sql stable security definer set search_path = '' as $$
  select floor(extract(epoch from now() - max(last_seen)))::bigint from public.worker_heartbeats;
$$;

-- The signals (monitoring-v3 §2). Ages in whole seconds; null when there is nothing to age.
create function public.monitor_signals(
  p_agent_limit interval default interval '45 minutes',  -- the orchestrator ends a job at 30 + 5 minutes
  p_hold_idle   interval default interval '1 hour'       -- ledger_sweep_orphans' idle time
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with
  -- The save queue: each course's first unfinished row (the committer's order); it is waiting when it is due.
  heads as (
    select distinct on (q.package_id) q.created_at, q.next_attempt_at
      from public.write_queue q
     where q.status in ('queued', 'processing', 'retry')
     order by q.package_id, q.priority desc, q.seq
  ),
  q as (
    select (select count(*) from public.write_queue where status in ('queued', 'processing', 'retry')) as waiting,
           (select max(now() - greatest(h.created_at, h.next_attempt_at)) from heads h where h.next_attempt_at <= now()) as oldest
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
  -- running job's after its idle time + 15 minutes (the same last-activity rule as ledger_sweep_orphans).
  -- Starts from the open holds (holds_open), one index probe each for the job and its last entry (audit M2).
  hl as (
    select count(*) as orphans, max(now() - x.last_at) as oldest
      from (
        select j.status, greatest(j.created_at, coalesce(le.last_at, j.created_at)) as last_at
          from public.holds h
          join public.ai_jobs j on j.id = h.job_id
          left join lateral (select e.created_at as last_at from public.ledger_entries e
                              where e.job_id = h.job_id order by e.created_at desc limit 1) le on true
         where h.status = 'open' and j.status in ('running', 'done', 'cancelled')
      ) x
     where x.last_at < now() - case when x.status = 'running' then p_hold_idle + interval '15 minutes' else interval '15 minutes' end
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
    'at',                     now()
  )
  from q, qf, gh, gw, pub, ag, st, hl;
$$;

-- Record one evaluation (p_states: [{signal, state: green|amber|red, value}]). Red with no open episode opens one;
-- amber or green closes the open one (audit M4: an episode is "red", and ends when the signal drops below red).
-- Returns the episodes whose email is owed: 'opened' (open, not yet told, past notify_after) and 'closed' (ended, an
-- "opened" email was attempted, not yet told it ended). An episode that ended before any "opened" email was
-- attempted is marked told both ways (no "recovered" for an unseen problem).
-- Flapping (audit L1): a signal that opens again within 30 minutes of a close the operators were told of is
-- recorded at once but emailed only if it is still open when those 30 minutes are over.
-- Each owed change carries who was told of it already and since when it is owed (round 2 LOW-2).
create function public.monitor_record(p_states jsonb)
returns table (id bigint, signal text, change text, opened_at timestamptz, closed_at timestamptz, open_value text,
               told text[], attempted_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare s jsonb;
begin
  if jsonb_typeof(p_states) is distinct from 'array' then raise exception 'states must be an array' using errcode = '22023'; end if;
  -- Two workers evaluating at once: one at a time.
  perform pg_advisory_xact_lock(hashtextextended('monitor_record', 0));
  for s in select * from jsonb_array_elements(p_states) loop
    if coalesce(s ->> 'state', '') not in ('green', 'amber', 'red') then raise exception 'bad state' using errcode = '22023'; end if;
    if s ->> 'state' = 'red' then
      insert into public.monitor_alerts (signal, open_value, notify_after)
        values (s ->> 'signal', left(s ->> 'value', 200),
                greatest(now(), coalesce((select max(p.closed_at) from public.monitor_alerts p
                                           where p.signal = s ->> 'signal' and p.open_attempted_at is not null) + interval '30 minutes', now())))
        on conflict (signal) where closed_at is null do nothing;
    else
      update public.monitor_alerts a set closed_at = now() where a.signal = s ->> 'signal' and a.closed_at is null;
    end if;
  end loop;
  update public.monitor_alerts a set open_notified_at = a.closed_at, close_notified_at = a.closed_at
   where a.closed_at is not null and a.open_notified_at is null and a.open_attempted_at is null;
  return query
    select a.id, a.signal, case when a.closed_at is null then 'opened' else 'closed' end, a.opened_at, a.closed_at, a.open_value,
           case when a.closed_at is null then a.open_told else a.close_told end,
           case when a.closed_at is null then a.open_attempted_at else a.closed_at end
      from public.monitor_alerts a
     where (a.closed_at is null and a.open_notified_at is null and a.notify_after <= now())
        or (a.closed_at is not null and a.close_notified_at is null)
     order by a.id;
end $$;

-- 'attempted': the worker is about to send these "opened" emails; returns the ids still open and untold (only those
-- are sent), under monitor_record's lock so a close recorded at the same moment is seen. 'opened' / 'closed': told.
create function public.monitor_mark_notified(p_ids bigint[], p_change text)
returns setof bigint language plpgsql security definer set search_path = '' as $$
begin
  if p_change = 'attempted' then
    perform pg_advisory_xact_lock(hashtextextended('monitor_record', 0));
    return query update public.monitor_alerts set open_attempted_at = coalesce(open_attempted_at, now())
      where id = any (p_ids) and closed_at is null and open_notified_at is null returning id;
  elsif p_change = 'opened' then
    return query update public.monitor_alerts set open_notified_at = now() where id = any (p_ids) and open_notified_at is null returning id;
  elsif p_change = 'closed' then
    return query update public.monitor_alerts set close_notified_at = now()
      where id = any (p_ids) and closed_at is not null and close_notified_at is null returning id;
  else
    raise exception 'bad change' using errcode = '22023';
  end if;
end $$;

-- These operators were sent this change (round 2 LOW-2): kept, so a retry goes only to the others.
create function public.monitor_mark_told(p_id bigint, p_change text, p_to text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_change = 'opened' then
    update public.monitor_alerts set open_told = array(select distinct x from unnest(open_told || p_to) x where x is not null order by 1)
     where id = p_id;
  elsif p_change = 'closed' then
    update public.monitor_alerts set close_told = array(select distinct x from unnest(close_told || p_to) x where x is not null order by 1)
     where id = p_id;
  else
    raise exception 'bad change' using errcode = '22023';
  end if;
end $$;

-- Who is told: the operators (profiles.is_admin, the same flag requireAdmin checks), with an address, not suspended.
create function public.monitor_operators()
returns table (user_id uuid, email text)
language sql stable security definer set search_path = '' as $$
  select p.id, u.email::text
    from public.profiles p join auth.users u on u.id = p.id
   where p.is_admin and u.email is not null and u.email <> ''
     and (u.banned_until is null or u.banned_until <= now());
$$;

revoke execute on function public.monitor_heartbeat(text) from public, anon, authenticated;
revoke execute on function public.monitor_liveness() from public, anon, authenticated;
revoke execute on function public.monitor_signals(interval, interval) from public, anon, authenticated;
revoke execute on function public.monitor_record(jsonb) from public, anon, authenticated;
revoke execute on function public.monitor_mark_notified(bigint[], text) from public, anon, authenticated;
revoke execute on function public.monitor_operators() from public, anon, authenticated;
revoke execute on function public.monitor_mark_told(bigint, text, text[]) from public, anon, authenticated;
grant execute on function public.monitor_heartbeat(text) to service_role;
grant execute on function public.monitor_liveness() to service_role;
grant execute on function public.monitor_signals(interval, interval) to service_role;
grant execute on function public.monitor_record(jsonb) to service_role;
grant execute on function public.monitor_mark_notified(bigint[], text) to service_role;
grant execute on function public.monitor_operators() to service_role;
grant execute on function public.monitor_mark_told(bigint, text, text[]) to service_role;
grant select on public.monitor_alerts to service_role;
