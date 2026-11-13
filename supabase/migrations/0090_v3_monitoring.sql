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
-- READ-ONLY PRE-CHECK: none (new objects only; reads write_queue, github_events, gateway_usage, publish_requests,
-- agent_jobs, holds, ai_jobs, ledger_entries, profiles, auth.users). DEPLOY ORDER: before the worker and web that use it.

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
  -- GitHub pushes that failed: still failing, or given up within the hour (Door C, 0065).
  gh as (
    select count(*) as failed
      from public.github_events
     where last_error is not null and (processed_at is null or processed_at > now() - interval '1 hour')
  ),
  gw as (
    select count(*) as pending, max(now() - created_at) as oldest from public.gateway_usage where not captured
  ),
  pub as (
    select count(*) as failed
      from public.publish_requests
     where status = 'failed' and coalesce(finished_at, created_at) > now() - interval '24 hours'
  ),
  ag as (
    select count(*) as overdue, max(now() - started_at) as oldest
      from public.agent_jobs
     where status = 'running' and started_at < now() - p_agent_limit
  ),
  -- Holds the orphan sweep (every 5 minutes) should already have released: an ended job's after 15 minutes, a
  -- running job's after its idle time + 15 minutes (the same last-activity rule as ledger_sweep_orphans).
  hl as (
    select count(*) as orphans, max(now() - x.last_at) as oldest
      from (
        select j.status, greatest(j.created_at, coalesce((select max(e.created_at) from public.ledger_entries e where e.job_id = h.job_id), j.created_at)) as last_at
          from public.holds h join public.ai_jobs j on j.id = h.job_id
         where h.status = 'open' and j.status in ('running', 'done', 'cancelled')
      ) x
     where x.last_at < now() - case when x.status = 'running' then p_hold_idle + interval '15 minutes' else interval '15 minutes' end
  )
  select jsonb_build_object(
    'worker_age_s',           public.monitor_liveness(),
    'write_queue_waiting',    q.waiting,
    'write_queue_oldest_s',   floor(extract(epoch from q.oldest))::bigint,
    'github_failed_1h',       gh.failed,
    'gateway_pending',        gw.pending,
    'gateway_oldest_s',       floor(extract(epoch from gw.oldest))::bigint,
    'publish_failed_24h',     pub.failed,
    'agent_overdue',          ag.overdue,
    'agent_overdue_oldest_s', floor(extract(epoch from ag.oldest))::bigint,
    'orphan_holds',           hl.orphans,
    'orphan_hold_oldest_s',   floor(extract(epoch from hl.oldest))::bigint,
    'at',                     now()
  )
  from q, gh, gw, pub, ag, hl;
$$;

-- Record one evaluation (p_states: [{signal, state: green|amber|red, value}]). Red with no open episode opens one;
-- green closes the open one; amber changes nothing (an episode closes only at green). Returns the episodes whose
-- email is still owed: 'opened' (open, not yet told) and 'closed' (told it opened, not yet told it ended). An episode
-- that ended before anyone was told it began is marked told both ways (no "recovered" for an unseen problem).
create function public.monitor_record(p_states jsonb)
returns table (id bigint, signal text, change text, opened_at timestamptz, closed_at timestamptz, open_value text)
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
      insert into public.monitor_alerts (signal, open_value) values (s ->> 'signal', left(s ->> 'value', 200))
        on conflict (signal) where closed_at is null do nothing;
    elsif s ->> 'state' = 'green' then
      update public.monitor_alerts a set closed_at = now() where a.signal = s ->> 'signal' and a.closed_at is null;
    end if;
  end loop;
  update public.monitor_alerts a set open_notified_at = a.closed_at, close_notified_at = a.closed_at
   where a.closed_at is not null and a.open_notified_at is null;
  return query
    select a.id, a.signal, case when a.closed_at is null then 'opened' else 'closed' end, a.opened_at, a.closed_at, a.open_value
      from public.monitor_alerts a
     where (a.closed_at is null and a.open_notified_at is null)
        or (a.closed_at is not null and a.close_notified_at is null)
     order by a.id;
end $$;

create function public.monitor_mark_notified(p_ids bigint[], p_change text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_change = 'opened' then
    update public.monitor_alerts set open_notified_at = now() where id = any (p_ids) and open_notified_at is null;
  elsif p_change = 'closed' then
    update public.monitor_alerts set close_notified_at = now() where id = any (p_ids) and closed_at is not null and close_notified_at is null;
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
grant execute on function public.monitor_heartbeat(text) to service_role;
grant execute on function public.monitor_liveness() to service_role;
grant execute on function public.monitor_signals(interval, interval) to service_role;
grant execute on function public.monitor_record(jsonb) to service_role;
grant execute on function public.monitor_mark_notified(bigint[], text) to service_role;
grant execute on function public.monitor_operators() to service_role;
grant select on public.monitor_alerts to service_role;
