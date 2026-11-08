-- 0084: Hand a course to my computer and back (Door E part b; design §7.5 b, §4.5, §18.1; docs/specs/v3/hand-out-v3.md).
--
-- `handouts`: one row per hand-out (at most one `out` or `returning` per course), with the commit it was handed out
-- at, the decision log as it was then (its head, record count and parts by blob id), and every file's version then
-- (`files`: path -> 't:<sha256 of the text>' | 'b:<git blob id>'), the base of everything that comes back.
-- `queued_log_entries`: Alembic's own decision-log entries while a course is out (one chain, one writer); appended
-- after the computer's entries, each exactly once (tied to the one queued change that appends it, then marked).
-- `handbacks`: one row per bundle brought back (unique per hand-out and bundle hash: the same bundle twice does
-- nothing twice), with its state and the queued changes that carry it.
-- Every write is the server's (service role) through the functions below; members read the hand-out (the banner),
-- the owner reads the returns.
--
-- READ-ONLY PRE-CHECK: none (new tables and functions). DEPLOY ORDER: any (after 0083); the app's hand-out actions
-- need it, nothing else does.

create table if not exists public.handouts (
  id              uuid primary key default gen_random_uuid(),
  package_id      text not null references public.packages (id) on delete cascade,
  by_user         uuid not null references public.profiles (id),
  at              timestamptz not null default now(),
  head_sha        text not null check (head_sha ~ '^[0-9a-f]{40}$'),
  log_head        text check (log_head is null or log_head ~ '^[0-9a-f]{64}$'),
  log_records     int not null default 0 check (log_records >= 0),
  log_parts       jsonb not null default '[]' check (jsonb_typeof(log_parts) = 'array'),
  files           jsonb not null default '{}' check (jsonb_typeof(files) = 'object'),
  state           text not null default 'out' check (state in ('out', 'returning', 'back', 'taken-back')),
  ended_at        timestamptz,
  ended_how       text check (ended_how is null or ended_how in ('returned', 'taken-back')),
  ended_by        uuid references public.profiles (id),
  append_attempts int not null default 0,
  check ((state in ('out', 'returning')) = (ended_at is null))
);
create unique index if not exists handouts_one_open on public.handouts (package_id) where state in ('out', 'returning');
create index if not exists handouts_package_idx on public.handouts (package_id, at desc);

create table if not exists public.queued_log_entries (
  handout_id  uuid not null references public.handouts (id) on delete cascade,
  seq         bigint generated always as identity,
  package_id  text not null references public.packages (id) on delete cascade,
  entry       jsonb not null check (jsonb_typeof(entry) = 'object' and pg_column_size(entry) <= 65536),
  created_at  timestamptz not null default now(),
  append_row  uuid,
  appended_at timestamptz,
  primary key (handout_id, seq),
  check (appended_at is null or append_row is not null)
);
create index if not exists queued_log_entries_open on public.queued_log_entries (package_id) where appended_at is null;

create table if not exists public.handbacks (
  id            uuid primary key default gen_random_uuid(),
  handout_id    uuid not null references public.handouts (id) on delete cascade,
  package_id    text not null references public.packages (id) on delete cascade,
  by_user       uuid not null references public.profiles (id),
  bundle_sha256 text not null check (bundle_sha256 ~ '^[0-9a-f]{64}$'),
  late          boolean not null,
  status        text not null default 'checking' check (status in ('checking', 'landing', 'done', 'refused', 'failed')),
  queue_rows    uuid[] not null default '{}',
  message       text check (message is null or length(message) <= 2000),
  problems      jsonb,
  result        jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (handout_id, bundle_sha256)
);
create index if not exists handbacks_landing on public.handbacks (status) where status in ('checking', 'landing');

alter table public.handouts enable row level security;
alter table public.queued_log_entries enable row level security;
alter table public.handbacks enable row level security;
revoke all on public.handouts, public.queued_log_entries, public.handbacks from anon, authenticated;
-- The banner: members read who has it and since when (not the file list).
grant select (id, package_id, by_user, at, state, ended_at, ended_how) on public.handouts to authenticated;
grant select (id, handout_id, package_id, late, status, message, problems, result, created_at, updated_at) on public.handbacks to authenticated;
drop policy if exists handouts_members_read on public.handouts;
create policy handouts_members_read on public.handouts for select to authenticated
  using ((select public.course_role(package_id)) is not null);
drop policy if exists handbacks_owner_read on public.handbacks;
create policy handbacks_owner_read on public.handbacks for select to authenticated
  using ((select public.course_role(package_id)) = 'owner');

-- ---------------------------------------------------------------------------
-- handout_start: the owner hands the course out at `p_head`. One open hand-out per course: asked again, the open
-- one is returned (`existing`). Refused while the assistant works or has changes waiting (its work would be refused
-- half-way). Pauses the assistant (`paused:handout`, unless the owner paused it already) and records each text
-- file's version at the hand-out commit as a merge base, in one transaction.
-- ---------------------------------------------------------------------------
create or replace function public.handout_start(
  p_package text, p_by uuid, p_head text, p_log_head text, p_log_records int, p_log_parts jsonb, p_files jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_open public.handouts; v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('handout:' || p_package));
  if public.course_role_of(p_package, p_by) is distinct from 'owner' then
    raise exception 'Only the course owner can hand it to a computer' using errcode = '42501';
  end if;
  if exists (select 1 from public.packages where id = p_package and archived_at is not null) then
    raise exception 'The course is read-only' using errcode = '22023';
  end if;
  select * into v_open from public.handouts where package_id = p_package and state in ('out', 'returning');
  if found then
    return jsonb_build_object('id', v_open.id, 'existing', true, 'head', v_open.head_sha, 'state', v_open.state);
  end if;
  if exists (select 1 from public.agent_jobs where package_id = p_package and status = 'running')
     or exists (select 1 from public.agent_changesets where package_id = p_package and status = 'pending')
     -- (a registry row stays 'queued' until the agent asks again: the queue row says whether it is still waiting)
     or exists (select 1 from public.write_queue where package_id = p_package and kind = 'changeset' and status in ('queued', 'processing', 'retry')) then
    raise exception 'assistant-busy' using errcode = '55006';
  end if;
  insert into public.handouts (package_id, by_user, head_sha, log_head, log_records, log_parts, files)
  values (p_package, p_by, p_head, p_log_head, coalesce(p_log_records, 0), coalesce(p_log_parts, '[]'), coalesce(p_files, '{}'))
  returning id into v_id;
  insert into public.agent_sessions (id, package_id, state)
  values ('as-' || substr(md5(random()::text || clock_timestamp()::text), 1, 12), p_package, 'paused:handout')
  on conflict (package_id) do update set state = case when public.agent_sessions.state = 'paused:owner' then 'paused:owner' else 'paused:handout' end,
                                        updated_at = now();
  insert into public.doc_versions (package_id, path, version, commit_sha)
  select p_package, f.key, substr(f.value, 3), p_head from jsonb_each_text(coalesce(p_files, '{}')) f
   where f.value ~ '^t:[0-9a-f]{64}$'
  on conflict do nothing;
  return jsonb_build_object('id', v_id, 'existing', false, 'head', p_head, 'state', 'out');
end $$;

-- handout_resume_agent: the assistant goes on only when no hand-out is open and no queued entry is left.
create or replace function public.handout_resume_agent(p_package text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.handouts where package_id = p_package and state in ('out', 'returning'))
     or exists (select 1 from public.queued_log_entries where package_id = p_package and appended_at is null) then
    return false;
  end if;
  update public.agent_sessions set state = 'idle', updated_at = now() where package_id = p_package and state = 'paused:handout';
  return true;
end $$;

-- handout_queue_log_entry: while a hand-out is open, Alembic's own log entry waits here (§4.5); null = append it now.
create or replace function public.handout_queue_log_entry(p_package text, p_entry jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_h uuid; v_seq bigint;
begin
  perform pg_advisory_xact_lock(hashtext('handout:' || p_package));
  select id into v_h from public.handouts where package_id = p_package and state in ('out', 'returning');
  if v_h is null then return null; end if;
  insert into public.queued_log_entries (handout_id, package_id, entry) values (v_h, p_package, p_entry) returning seq into v_seq;
  return v_seq;
end $$;

-- handout_take_back: the owner ends the hand-out without the computer; the queued entries are appended next (the
-- app, or the worker's pass), and the assistant resumes after them.
create or replace function public.handout_take_back(p_package text, p_by uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.handouts;
begin
  perform pg_advisory_xact_lock(hashtext('handout:' || p_package));
  if public.course_role_of(p_package, p_by) is distinct from 'owner' then
    raise exception 'Only the course owner can take it back' using errcode = '42501';
  end if;
  select * into v from public.handouts where package_id = p_package and state in ('out', 'returning') for update;
  if not found then raise exception 'not-out' using errcode = '22023'; end if;
  if v.state = 'returning' then raise exception 'returning' using errcode = '55006'; end if;
  update public.handouts set state = 'taken-back', ended_at = now(), ended_how = 'taken-back', ended_by = p_by where id = v.id;
  update public.needs_you set state = 'obsolete' where package_id = p_package and dedupe_key like 'handout-reminder:' || v.id || ':%' and state in ('waiting', 'shown');
  perform public.handout_resume_agent(p_package);
  return v.id;
end $$;

-- ---------------------------------------------------------------------------
-- Returns. handback_begin claims a bundle for a hand-out: the same bundle again answers with its row (a finished or
-- landing one as it is; a refused, failed or abandoned one checked again). A normal return turns the hand-out to
-- `returning` (one at a time); a late one (the hand-out already ended) brings content only.
-- ---------------------------------------------------------------------------
create or replace function public.handback_begin(p_handout uuid, p_by uuid, p_sha text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare h public.handouts; b public.handbacks; v_late boolean; v_have boolean;
begin
  select * into h from public.handouts where id = p_handout;
  if not found then raise exception 'no such hand-out' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('handout:' || h.package_id));
  select * into h from public.handouts where id = p_handout for update;
  if public.course_role_of(h.package_id, p_by) is distinct from 'owner' then
    raise exception 'Only the course owner can bring it back' using errcode = '42501';
  end if;
  select * into b from public.handbacks where handout_id = p_handout and bundle_sha256 = p_sha for update;
  v_have := found;
  if v_have and (b.status in ('landing', 'done') or (b.status = 'checking' and b.updated_at > now() - interval '15 minutes')) then
    return jsonb_build_object('id', b.id, 'status', b.status, 'late', b.late, 'repeat', true, 'result', b.result, 'at', b.updated_at);
  end if;
  v_late := h.state in ('back', 'taken-back');
  if not v_late then
    if h.state = 'returning' and (not v_have or b.status <> 'checking') then
      raise exception 'returning' using errcode = '55006';
    end if;
    update public.handouts set state = 'returning' where id = h.id;
  end if;
  if v_have then
    update public.handbacks set status = 'checking', late = v_late, message = null, problems = null, updated_at = now() where id = b.id;
    return jsonb_build_object('id', b.id, 'status', 'checking', 'late', v_late, 'repeat', false);
  end if;
  insert into public.handbacks (handout_id, package_id, by_user, bundle_sha256, late)
  values (h.id, h.package_id, p_by, p_sha, v_late) returning * into b;
  return jsonb_build_object('id', b.id, 'status', 'checking', 'late', v_late, 'repeat', false);
end $$;

-- handback_staged: the bundle's changes are queued (`p_rows`, in order); the return now lands.
create or replace function public.handback_staged(p_id uuid, p_rows uuid[], p_result jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.handbacks set status = 'landing', queue_rows = coalesce(p_rows, '{}'), result = p_result, updated_at = now()
   where id = p_id and status = 'checking';
end $$;

-- handback_refuse: the bundle can't come back (`refused`) or something broke (`failed`); a normal return's hand-out
-- is out again, so the owner can bring it back again.
create or replace function public.handback_refuse(p_id uuid, p_status text, p_message text, p_problems jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.handbacks;
begin
  if p_status not in ('refused', 'failed') then raise exception 'bad status' using errcode = '22023'; end if;
  update public.handbacks set status = p_status, message = left(p_message, 2000), problems = p_problems, updated_at = now()
   where id = p_id and status in ('checking', 'landing') returning * into b;
  if found and not b.late then
    update public.handouts set state = 'out' where id = b.handout_id and state = 'returning';
  end if;
end $$;

-- handback_advance: every return whose changes have all landed is finished (the hand-out is back, the assistant
-- resumes once no queued entry is left); one whose change didn't land is refused with the reason; a check abandoned
-- for 15 minutes (the server died mid-way) is failed so the same bundle can be brought back again. Idempotent;
-- the worker calls it every half minute, the return's own request while it waits. Returns the returns finished.
create or replace function public.handback_advance(p_only uuid default null)
returns int language plpgsql security definer set search_path = '' as $$
declare b public.handbacks; v_bad record; v_open int; v_n int := 0;
begin
  for b in select * from public.handbacks
            where (p_only is null or id = p_only)
              and (status = 'landing' or (status = 'checking' and updated_at < now() - interval '15 minutes'))
            for update skip locked loop
    if b.status = 'checking' then
      perform public.handback_refuse(b.id, 'failed', 'Bringing it back stopped half-way. Drop the same zip again.', null);
      continue;
    end if;
    select q.status, coalesce(q.result ->> 'reason', q.last_error) as reason into v_bad
      from public.write_queue q where q.id = any (b.queue_rows) and q.status in ('refused', 'failed', 'bounced')
     order by q.seq limit 1;
    if found then
      perform public.handback_refuse(b.id, 'refused', coalesce(v_bad.reason, 'a change could not go in'), null);
      continue;
    end if;
    select count(*) into v_open from public.write_queue q where q.id = any (b.queue_rows) and q.status <> 'done';
    if v_open > 0 then continue; end if;
    update public.handbacks set status = 'done', updated_at = now() where id = b.id;
    if not b.late then
      update public.handouts set state = 'back', ended_at = now(), ended_how = 'returned', ended_by = b.by_user
       where id = b.handout_id and state = 'returning';
      update public.needs_you set state = 'obsolete'
       where package_id = b.package_id and dedupe_key like 'handout-reminder:' || b.handout_id || ':%' and state in ('waiting', 'shown');
      perform public.handout_resume_agent(b.package_id);
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- Queued entries: tie the oldest open ones (from `p_from` to `p_to`) to the change that appends them, mark them
-- appended once it landed, untie them if it didn't (they go into the next try). Exactly once per entry.
-- ---------------------------------------------------------------------------
create or replace function public.queued_log_tie(p_handout uuid, p_from bigint, p_to bigint, p_row uuid)
returns int language sql security definer set search_path = '' as $$
  with u as (
    update public.queued_log_entries set append_row = p_row
     where handout_id = p_handout and seq between p_from and p_to and appended_at is null and append_row is null
    returning 1)
  select count(*)::int from u
$$;

create or replace function public.queued_log_settle(p_handout uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare v_pkg text; v_done int;
begin
  select package_id into v_pkg from public.handouts where id = p_handout;
  update public.queued_log_entries e set appended_at = now()
    from public.write_queue q
   where e.handout_id = p_handout and e.appended_at is null and q.id = e.append_row and q.status = 'done';
  get diagnostics v_done = row_count;
  -- A change that didn't land appended nothing: its entries are untied and tried again.
  update public.queued_log_entries e set append_row = null
    from public.write_queue q
   where e.handout_id = p_handout and e.appended_at is null and q.id = e.append_row and q.status in ('refused', 'failed', 'bounced');
  if found then update public.handouts set append_attempts = append_attempts + 1 where id = p_handout; end if;
  if v_pkg is not null then perform public.handout_resume_agent(v_pkg); end if;
  return v_done;
end $$;

-- ---------------------------------------------------------------------------
-- handout_reminders: a course out for 30 days or more reminds its owner in Needs you, once per 30 days (Confirm =
-- keep it there). Hourly from the worker. Returns the reminders raised.
-- ---------------------------------------------------------------------------
create or replace function public.handout_reminders()
returns int language plpgsql security definer set search_path = '' as $$
declare h public.handouts; v_n int := 0; v_k int; v_id uuid;
begin
  for h in select * from public.handouts where state = 'out' and at <= now() - interval '30 days' loop
    v_k := floor(extract(epoch from now() - h.at) / (30 * 86400))::int;
    v_id := public.needs_you_raise(
      h.package_id, 'to-confirm', 'platform', 'handout-reminder:' || h.id || ':' || v_k,
      jsonb_build_object('from', 'handout', 'handoutId', h.id, 'since', h.at,
        'title', 'The course has been on your computer for ' || (v_k * 30) || ' days',
        'detail', 'Bring it back from the course page, or take it back without the computer. Confirm to keep it there for now.'),
      null, null, false, array[h.by_user], false);
    if v_id is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;

revoke execute on function public.handout_start(text, uuid, text, text, int, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.handout_resume_agent(text) from public, anon, authenticated;
revoke execute on function public.handout_queue_log_entry(text, jsonb) from public, anon, authenticated;
revoke execute on function public.handout_take_back(text, uuid) from public, anon, authenticated;
revoke execute on function public.handback_begin(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.handback_staged(uuid, uuid[], jsonb) from public, anon, authenticated;
revoke execute on function public.handback_refuse(uuid, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.handback_advance(uuid) from public, anon, authenticated;
revoke execute on function public.queued_log_tie(uuid, bigint, bigint, uuid) from public, anon, authenticated;
revoke execute on function public.queued_log_settle(uuid) from public, anon, authenticated;
revoke execute on function public.handout_reminders() from public, anon, authenticated;
grant execute on function public.handout_start(text, uuid, text, text, int, jsonb, jsonb) to service_role;
grant execute on function public.handout_resume_agent(text) to service_role;
grant execute on function public.handout_queue_log_entry(text, jsonb) to service_role;
grant execute on function public.handout_take_back(text, uuid) to service_role;
grant execute on function public.handback_begin(uuid, uuid, text) to service_role;
grant execute on function public.handback_staged(uuid, uuid[], jsonb) to service_role;
grant execute on function public.handback_refuse(uuid, text, text, jsonb) to service_role;
grant execute on function public.handback_advance(uuid) to service_role;
grant execute on function public.queued_log_tie(uuid, bigint, bigint, uuid) to service_role;
grant execute on function public.queued_log_settle(uuid) to service_role;
grant execute on function public.handout_reminders() to service_role;
