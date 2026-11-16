-- 0099: extension seams (docs/specs/v3/extension-seams-v3.md). Additive; existing kinds keep their meaning.
--
-- 1. Needs-you kinds as data: `needs_you_kinds` holds, per kind, its label, rank and decider, seeded from the
--    registry in packages/package-contract/src/needs-you-kinds.ts (a test checks the two agree). needs_you.kind
--    references it instead of a fixed CHECK list, so a new kind is a new row. needs_you_answer, the checkpoint, the
--    email (notify_items) and the push (push_pending) read decider and rank from it.
-- 2. SECURITY: needs_you_answer used to let any member answer a kind missing from its owner/deputy list. Now a kind
--    without a decider row (defence in depth: the reference makes one impossible) is the owner's or deputy's.
--    Deciders are unchanged for every existing kind (method-version stays owner-only; notify and push now say so too,
--    where they offered it to a deputy).
-- 3. Ranks are one order (design §6.3: approvals, blockers, questions, information); before, the checkpoint and the
--    email disagreed on to-confirm, credit, review, ready and method-version.
-- 4. Generic answers: an answer `{choice}` must be one of the item's payload.choices (or "OK" when it has none).
-- 5. payload.v: needs_you_raise stamps v = 1 when the caller gives none.
-- 6. agent_jobs.task_id / task_source: the ready-made task a job was started from ('type' | 'addon'), so its title
--    is read from the task, not recovered from the request text.
--
-- READ-ONLY PRE-CHECK: select distinct kind from public.needs_you; -- every value is one of the 13 seeded below.
-- DEPLOY ORDER: any (the web build reading task_id/task_source and notify_items.label needs this first).

-- ---------------------------------------------------------------------------
-- 1. The kinds.
-- ---------------------------------------------------------------------------
create table public.needs_you_kinds (
  id         text primary key check (id ~ '^[a-z][a-z0-9-]{1,39}$'),
  label      text not null check (length(label) between 1 and 80),
  rank       int not null default 3 check (rank between 0 and 3),
  -- member: anyone on the course; lead: the owner or deputy; owner: the owner alone.
  decider    text not null default 'lead' check (decider in ('member', 'lead', 'owner')),
  created_at timestamptz not null default now()
);
alter table public.needs_you_kinds enable row level security;
revoke all on public.needs_you_kinds from anon, authenticated;
grant select on public.needs_you_kinds to authenticated;
create policy "anyone signed in reads the kinds" on public.needs_you_kinds for select to authenticated using (true);

insert into public.needs_you_kinds (id, label, rank, decider) values
  ('approve',          'Approve',                        0, 'lead'),
  ('to-confirm',       'Please confirm',                 1, 'lead'),
  ('problem',          'Problem to fix',                 1, 'member'),
  ('both-changed',     'Two versions to choose between', 1, 'member'),
  ('reconnect',        'Reconnect your GitHub account',  1, 'lead'),
  ('credit',           'AI credit running low',          1, 'member'),
  ('question',         'Question from the assistant',    2, 'member'),
  ('review',           'Ready for your review',          2, 'member'),
  ('edited-elsewhere', 'Changed outside Alembic',        3, 'member'),
  ('suggestion',       'Suggestion',                     3, 'lead'),
  ('update',           'Update available',               3, 'lead'),
  ('ready',            'Ready to publish',               3, 'lead'),
  ('method-version',   'Course checks can be updated',   3, 'owner');

-- The fixed kind list goes; the reference to the kinds takes its place (the agent-only-questions check stays).
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.needs_you'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%kind%' and pg_get_constraintdef(oid) not ilike '%origin%' loop
    execute format('alter table public.needs_you drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.needs_you add constraint needs_you_kind_fkey foreign key (kind) references public.needs_you_kinds (id);

-- Who decides a kind: its row, else the owner or deputy (fail closed).
create function public.needs_you_decider(p_kind text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select k.decider from public.needs_you_kinds k where k.id = p_kind), 'lead')
$$;

-- May someone with this course role decide this kind? (The coarse floor; addressed-to and per-kind context apart.)
create function public.needs_you_role_decides(p_kind text, p_role text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case public.needs_you_decider(p_kind)
           when 'member' then p_role is not null
           when 'owner' then p_role is not distinct from 'owner'
           else p_role in ('owner', 'deputy')
         end
$$;

-- ---------------------------------------------------------------------------
-- 2–5. The item functions, reading the kinds.
-- ---------------------------------------------------------------------------
create or replace function public.needs_you_raise(
  p_package text, p_kind text, p_origin text, p_dedupe text, p_payload jsonb,
  p_chapter text default null, p_target text default null, p_interrupt boolean default false,
  p_addressed uuid[] default '{}', p_supersede boolean default false
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
begin
  -- The payload's version (extension-seams-v3 §1): 1 unless the caller says otherwise.
  if jsonb_typeof(v_payload) = 'object' and not (v_payload ? 'v') then v_payload := v_payload || '{"v": 1}'::jsonb; end if;
  if exists (select 1 from public.needs_you where package_id = p_package and dedupe_key = p_dedupe and state = 'answered') then
    return null;  -- answered once: never comes back for unchanged content
  end if;
  if p_supersede then
    update public.needs_you set state = 'superseded'
     where package_id = p_package and dedupe_key = p_dedupe and state in ('waiting', 'shown');
  end if;
  insert into public.needs_you (package_id, kind, origin, dedupe_key, payload, chapter, target_path, interrupt, addressed_to)
  values (p_package, p_kind, p_origin, p_dedupe, v_payload, p_chapter, p_target, p_interrupt, p_addressed)
  on conflict (package_id, dedupe_key) where state in ('waiting', 'shown') do nothing
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.needs_you_checkpoint(p_package text, p_cap int default 10)
returns setof uuid language plpgsql security definer set search_path = '' as $$
declare v_shown int;
begin
  select count(*) into v_shown from public.needs_you where package_id = p_package and state = 'shown';
  return query
  with pick as (
    select y.id from public.needs_you y
      left join public.needs_you_kinds k on k.id = y.kind
     where y.package_id = p_package and y.state = 'waiting'
     order by y.interrupt desc, coalesce(k.rank, 3), y.chapter nulls first, y.created_at
     limit greatest(p_cap - v_shown, 0))
  update public.needs_you n set state = 'shown', shown_at = now() from pick where n.id = pick.id
  returning n.id;
end $$;

create or replace function public.needs_you_answer(p_id uuid, p_answer jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare n public.needs_you; v_role text;
begin
  select * into n from public.needs_you where id = p_id for update;
  if not found or n.state not in ('waiting', 'shown') then
    raise exception 'This item is no longer open' using errcode = '22023';
  end if;
  v_role := public.course_role(n.package_id);
  if v_role is null then raise exception 'Not a member of this course' using errcode = '42501'; end if;
  -- The kind's decider (needs_you_kinds); a kind without one is the owner's or deputy's (fail closed).
  if not public.needs_you_role_decides(n.kind, v_role) then
    if public.needs_you_decider(n.kind) = 'owner' then
      raise exception 'Only the owner can decide this' using errcode = '42501';
    end if;
    raise exception 'Only the owner (or deputy) can decide this' using errcode = '42501';
  end if;
  -- Matrix "edited-elsewhere.accept-undo": a co-author only for materials paths. The
  -- platform decides that with editActionForPath when it raises the item and
  -- records it as payload.materials (security review 2026-10-27).
  if n.kind = 'edited-elsewhere' and v_role = 'co-author' and coalesce(n.payload ->> 'materials', 'false') <> 'true' then
    raise exception 'Only the owner (or deputy) can decide this' using errcode = '42501';
  end if;
  if jsonb_typeof(p_answer) is distinct from 'object' or length(p_answer::text) > 4096 then
    raise exception 'Bad answer' using errcode = '22023';
  end if;
  -- A generic answer is one of the item's own choices (or OK when it offers none).
  if p_answer ? 'choice' then
    if jsonb_typeof(n.payload -> 'choices') = 'array' and jsonb_array_length(n.payload -> 'choices') > 0 then
      if jsonb_typeof(p_answer -> 'choice') is distinct from 'string' or not ((n.payload -> 'choices') @> jsonb_build_array(p_answer -> 'choice')) then
        raise exception 'That answer isn''t one of the choices' using errcode = '22023';
      end if;
    elsif (p_answer ->> 'choice') is distinct from 'OK' or jsonb_typeof(p_answer -> 'choice') is distinct from 'string' then
      raise exception 'That answer isn''t one of the choices' using errcode = '22023';
    end if;
  end if;
  -- An item addressed to particular people is theirs to answer, whatever its
  -- kind (security review 2026-10-27; was only checked for both-changed).
  if cardinality(n.addressed_to) > 0 and not ((select auth.uid()) = any (n.addressed_to)) then
    raise exception 'This item is for someone else' using errcode = '42501';
  end if;
  update public.needs_you set state = 'answered', answer = p_answer, answered_by = (select auth.uid()), answered_at = now()
   where id = p_id;
end $$;

-- The email: its can_decide from the kinds, plus the kind's label and rank (a kind added as data reads by its label).
drop function public.notify_items(uuid);
create function public.notify_items(p_user uuid)
returns table (id uuid, package_id text, course_title text, kind text, chapter text, title text, created_at timestamptz,
               can_decide boolean, label text, rank int)
language sql stable security definer set search_path = '' as $$
  select y.id, y.package_id, k.title, y.kind, y.chapter, y.payload ->> 'title', y.created_at,
         public.needs_you_role_decides(y.kind, public.course_role_of(y.package_id, p_user)),
         nk.label, coalesce(nk.rank, 3)
    from public.needs_you y
    join public.course_members m on m.package_id = y.package_id and m.user_id = p_user
    join public.packages k on k.id = y.package_id
    left join public.needs_you_kinds nk on nk.id = y.kind
   where y.state in ('waiting', 'shown')
     and (cardinality(y.addressed_to) = 0 or p_user = any (y.addressed_to))
     and exists (select 1 from auth.users u where u.id = p_user and (u.banned_until is null or u.banned_until <= now()))
   order by k.title, y.created_at
$$;

-- The push: can_decide from the kinds (same columns as 0078).
create or replace function public.push_pending(p_window interval default interval '2 days')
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
         public.needs_you_role_decides(y.kind, public.course_role_of(y.package_id, c.user_id))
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

revoke execute on function public.needs_you_decider(text) from public, anon, authenticated;
revoke execute on function public.needs_you_role_decides(text, text) from public, anon, authenticated;
grant execute on function public.needs_you_decider(text) to service_role;
grant execute on function public.needs_you_role_decides(text, text) to service_role;
revoke execute on function public.notify_items(uuid) from public, anon, authenticated;
grant execute on function public.notify_items(uuid) to service_role;
revoke execute on function public.push_pending(interval) from public, anon, authenticated;
grant execute on function public.push_pending(interval) to service_role;

-- ---------------------------------------------------------------------------
-- 6. The ready-made task a job was started from.
-- ---------------------------------------------------------------------------
alter table public.agent_jobs add column if not exists task_id text check (task_id is null or task_id ~ '^[a-z0-9][a-z0-9-]{0,63}$');
alter table public.agent_jobs add column if not exists task_source text check (task_source is null or task_source in ('type', 'addon'));
alter table public.agent_jobs add constraint agent_jobs_task_identity check ((task_id is null) = (task_source is null));
grant select (task_id, task_source) on public.agent_jobs to authenticated;
