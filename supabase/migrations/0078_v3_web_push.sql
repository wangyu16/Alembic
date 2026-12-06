-- 0078: Web push for Needs you (workspace v3, C8 second half; docs/specs/v3/web-push-v3.md,
-- owner-approved 2026-11-05: quiet hours 21:00–07:00, one per course per hour, and "the
-- assistant finished your request" with the same limits).
--
-- push_subscriptions: one row per device a person turned push on for (at most 10 a
--   person). A person reads, adds and removes only their own rows (RLS). The browser's
--   time zone is stored with each device; the newest device's zone is the person's.
-- push_sent: per person and course, when the last push went and the newest event it
--   covered (service role only).
-- push_subscribe (authenticated): add this device for the caller; a device that was
--   another person's (signed out without turning push off) moves to the caller.
-- push_pending / push_devices / push_claim / push_device_ok / push_device_drop:
--   service role only, used by the worker's push schedule.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0077.

create table public.push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  endpoint   text not null unique check (endpoint ~ '^https://[^[:space:]]+$' and length(endpoint) <= 1000),
  p256dh     text not null check (p256dh ~ '^[A-Za-z0-9_-]{40,200}={0,2}$'),
  auth       text not null check (auth ~ '^[A-Za-z0-9_-]{16,64}={0,2}$'),
  time_zone  text not null default 'UTC' check (time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$'),
  created_at timestamptz not null default now(),
  last_ok_at timestamptz
);
create index push_subscriptions_user on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (user_id, endpoint, p256dh, auth, time_zone) on public.push_subscriptions to authenticated;
create policy "own devices: read" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "own devices: add" on public.push_subscriptions
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "own devices: remove" on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

-- At most 10 devices a person, however the row arrives. The person's profile row is
-- locked first so two devices added at once can't both slip under the limit.
create function public.push_subscriptions_cap()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.profiles where id = new.user_id for update;
  if (select count(*) from public.push_subscriptions where user_id = new.user_id) >= 10 then
    raise exception 'You have notifications on for 10 devices already. Turn them off on one first.' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.push_subscriptions_cap() from public, anon, authenticated;
create trigger push_subscriptions_cap before insert on public.push_subscriptions
  for each row execute function public.push_subscriptions_cap();

create table public.push_sent (
  user_id      uuid not null references public.profiles (id) on delete cascade,
  package_id   text not null references public.packages (id) on delete cascade,
  last_push_at timestamptz not null,
  through_at   timestamptz not null,
  primary key (user_id, package_id)
);
alter table public.push_sent enable row level security;
revoke all on public.push_sent from anon, authenticated;

-- This device, for the caller. The endpoint is the browser's own address for this
-- device: if it was registered by someone who signed out here, it is theirs no more.
create function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_time_zone text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (select auth.uid());
begin
  if v_user is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if exists (select 1 from auth.users u where u.id = v_user and u.banned_until is not null and u.banned_until > now()) then
    raise exception 'account suspended' using errcode = '42501';
  end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, time_zone)
  values (v_user, p_endpoint, p_p256dh, p_auth, coalesce(nullif(p_time_zone, ''), 'UTC'));
end $$;
revoke execute on function public.push_subscribe(text, text, text, text) from public, anon;
grant execute on function public.push_subscribe(text, text, text, text) to authenticated;

-- What is new for each person with push on, per course, since that course's last push
-- (or since the person turned push on, or p_window ago, whichever is latest): live
-- Needs-you items for everyone or for them, and their own assistant requests that ended.
-- The planner decides what counts and what to send; no text or path leaves here.
create function public.push_pending(p_window interval default interval '2 days')
returns table (
  user_id uuid, time_zone text, package_id text, course_title text,
  last_push_at timestamptz, since timestamptz,
  source text, kind text, at timestamptz, addressed_to_me boolean, can_decide boolean
)
language sql stable security definer set search_path = '' as $$
  with people as (
    select s.user_id, min(s.created_at) as first_on, (array_agg(s.time_zone order by s.created_at desc))[1] as tz
      from public.push_subscriptions s
      join auth.users u on u.id = s.user_id
     where u.banned_until is null or u.banned_until <= now()
     group by s.user_id
  ), courses as (
    select p.user_id, p.tz, m.package_id, k.title, ps.last_push_at,
           greatest(ps.through_at, p.first_on, now() - p_window) as since
      from people p
      join public.course_members m on m.user_id = p.user_id
      join public.packages k on k.id = m.package_id
      left join public.push_sent ps on ps.user_id = p.user_id and ps.package_id = m.package_id
  )
  select c.user_id, c.tz, c.package_id, c.title, c.last_push_at, c.since,
         'item', y.kind, y.created_at, c.user_id = any (y.addressed_to),
         y.kind not in ('approve', 'to-confirm', 'suggestion', 'update', 'method-version', 'reconnect', 'ready')
           or public.course_role_of(y.package_id, c.user_id) in ('owner', 'deputy')
    from courses c
    join public.needs_you y on y.package_id = c.package_id
   where y.state in ('waiting', 'shown')
     and y.created_at > c.since
     and (cardinality(y.addressed_to) = 0 or c.user_id = any (y.addressed_to))
  union all
  select c.user_id, c.tz, c.package_id, c.title, c.last_push_at, c.since,
         'job', j.status, j.ended_at, true, true
    from courses c
    join public.agent_jobs j on j.package_id = c.package_id and j.invoker_id = c.user_id
   where j.status in ('done', 'failed')
     and not j.automatic
     and j.ended_at is not null
     and j.ended_at > c.since
$$;

create function public.push_devices(p_user uuid)
returns table (endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = '' as $$
  select s.endpoint, s.p256dh, s.auth from public.push_subscriptions s where s.user_id = p_user order by s.created_at
$$;

-- Record a push for (person, course) before it goes: true only when the last one was an
-- hour ago or more, so two workers (or a retry) never send twice within the hour.
create function public.push_claim(p_user uuid, p_package text, p_through timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_ok boolean;
begin
  insert into public.push_sent as t (user_id, package_id, last_push_at, through_at)
  values (p_user, p_package, now(), p_through)
  on conflict (user_id, package_id) do update
     set last_push_at = now(), through_at = greatest(t.through_at, excluded.through_at)
   where t.last_push_at <= now() - interval '1 hour'
  returning true into v_ok;
  return coalesce(v_ok, false);
end $$;

create function public.push_device_ok(p_endpoint text)
returns void language sql security definer set search_path = '' as $$
  update public.push_subscriptions set last_ok_at = now() where endpoint = p_endpoint
$$;

-- The push service no longer knows this device (404/410): drop it at once.
create function public.push_device_drop(p_endpoint text)
returns void language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint
$$;

do $$
declare f text;
begin
  foreach f in array array['push_pending(interval)', 'push_devices(uuid)', 'push_claim(uuid, text, timestamptz)',
                           'push_device_ok(text)', 'push_device_drop(text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
