-- 0086: Hand-out fixes after closed-loop audit round 1 (docs/specs/v3/hand-out-v3.md §11; audit items 2, 6, 8, 14, 15).
--
-- - Each check of a bundle is an attempt (`handbacks.attempt`, raised by handback_begin): its queued changes carry it
--   in their keys, so a bundle brought back again after a change was refused queues new changes, never the old
--   refused ones (item 2).
-- - A return that stops (refused, failed, timed out, taken back) stops its changes that haven't started: they are
--   bounced in the queue, whatever their key (handback_cancel_rows), so nothing of a stopped return lands later.
-- - A return whose changes haven't all gone in after 24 hours is refused, and the owner may take the course back
--   while it is being brought back (one click out; item 6).
-- - A new hand-out waits until the last one's queued log entries are appended (item 8).
-- - handback_begin refuses a read-only course (item 14).
-- - The refusal recorded for a change that didn't go in is a plain outcome; the queue's own reason is kept in
--   `problems` for diagnosis (item 15).
--
-- READ-ONLY PRE-CHECK: select count(*) from public.handbacks;  -- any number; the new column defaults to 1
-- DEPLOY ORDER: after 0084 (and 0085); before the app that uses `attempt` (it reads it when present, so either order
-- works for one deploy).

alter table public.handbacks add column if not exists attempt int not null default 1 check (attempt >= 1);
grant select (attempt) on public.handbacks to authenticated;

-- handback_cancel_rows: bounce every change of this return that hasn't started (queued or waiting to retry).
create or replace function public.handback_cancel_rows(p_id uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare v_pkg text; v_n int;
begin
  select package_id into v_pkg from public.handbacks where id = p_id;
  if v_pkg is null then return 0; end if;
  update public.write_queue set status = 'bounced', finished_at = now(), result = jsonb_build_object('reason', 'the return was stopped')
   where package_id = v_pkg and kind = 'system' and idem_key like 'system:handback:' || p_id || ':%' and status in ('queued', 'retry');
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- The plain outcome of a change that didn't go in (the queue's reason stays in `problems`).
create or replace function public.handback_plain_reason(p_status text, p_reason text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_status = 'failed' then 'GitHub couldn''t be reached to save it. Drop the same zip again in a few minutes.'
    when coalesce(p_reason, '') ilike '%private/coursewerk/%' or coalesce(p_reason, '') ilike '%record%' then
      'The course''s records changed in Alembic while it was on your computer, so they couldn''t come back. Page changes that went in are kept. Take the course back without the computer, or drop the zip again.'
    when coalesce(p_reason, '') ilike '%stopped%' then 'Bringing it back was stopped.'
    else 'A change couldn''t go in. Drop the same zip again; if it happens again, take the course back without the computer.'
  end
$$;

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
  -- The last hand-out's decisions still going into the records: the log has one writer at a time.
  if exists (select 1 from public.queued_log_entries where package_id = p_package and appended_at is null) then
    raise exception 'entries-pending' using errcode = '55006';
  end if;
  if exists (select 1 from public.agent_jobs where package_id = p_package and status = 'running')
     or exists (select 1 from public.agent_changesets where package_id = p_package and status = 'pending')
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

-- handout_take_back: also while it is being brought back (the owner's way out of a return that doesn't finish): the
-- return stops, its changes that haven't started are bounced; what already went in stays.
create or replace function public.handout_take_back(p_package text, p_by uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.handouts; b record;
begin
  perform pg_advisory_xact_lock(hashtext('handout:' || p_package));
  if public.course_role_of(p_package, p_by) is distinct from 'owner' then
    raise exception 'Only the course owner can take it back' using errcode = '42501';
  end if;
  select * into v from public.handouts where package_id = p_package and state in ('out', 'returning') for update;
  if not found then raise exception 'not-out' using errcode = '22023'; end if;
  for b in select id from public.handbacks where handout_id = v.id and status in ('checking', 'landing') loop
    update public.handbacks set status = 'refused', message = 'Taken back without the computer while it was coming in.', updated_at = now() where id = b.id;
    perform public.handback_cancel_rows(b.id);
  end loop;
  update public.handouts set state = 'taken-back', ended_at = now(), ended_how = 'taken-back', ended_by = p_by where id = v.id;
  update public.needs_you set state = 'obsolete' where package_id = p_package and dedupe_key like 'handout-reminder:' || v.id || ':%' and state in ('waiting', 'shown');
  perform public.handout_resume_agent(p_package);
  return v.id;
end $$;

-- handback_begin: as 0084, plus the attempt (raised whenever a bundle is checked again) and the read-only check.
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
  if exists (select 1 from public.packages where id = h.package_id and archived_at is not null) then
    raise exception 'The course is read-only' using errcode = '22023';
  end if;
  select * into b from public.handbacks where handout_id = p_handout and bundle_sha256 = p_sha for update;
  v_have := found;
  if v_have and (b.status in ('landing', 'done') or (b.status = 'checking' and b.updated_at > now() - interval '15 minutes')) then
    return jsonb_build_object('id', b.id, 'status', b.status, 'late', b.late, 'repeat', true, 'result', b.result, 'at', b.updated_at, 'attempt', b.attempt);
  end if;
  v_late := h.state in ('back', 'taken-back');
  if not v_late then
    if h.state = 'returning' and (not v_have or b.status <> 'checking') then
      raise exception 'returning' using errcode = '55006';
    end if;
    update public.handouts set state = 'returning' where id = h.id;
  end if;
  if v_have then
    perform public.handback_cancel_rows(b.id); -- an abandoned attempt's changes never land after this one's
    update public.handbacks set status = 'checking', late = v_late, message = null, problems = null, attempt = attempt + 1, updated_at = now()
     where id = b.id returning * into b;
    return jsonb_build_object('id', b.id, 'status', 'checking', 'late', v_late, 'repeat', false, 'attempt', b.attempt);
  end if;
  insert into public.handbacks (handout_id, package_id, by_user, bundle_sha256, late)
  values (h.id, h.package_id, p_by, p_sha, v_late) returning * into b;
  return jsonb_build_object('id', b.id, 'status', 'checking', 'late', v_late, 'repeat', false, 'attempt', b.attempt);
end $$;

-- handback_staged: true when this attempt is still the one checking (else it was taken back meanwhile, and the
-- caller stops what it queued).
drop function if exists public.handback_staged(uuid, uuid[], jsonb);
create function public.handback_staged(p_id uuid, p_rows uuid[], p_result jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.handbacks set status = 'landing', queue_rows = coalesce(p_rows, '{}'), result = p_result, updated_at = now()
   where id = p_id and status = 'checking';
  if found then return true; end if;
  perform public.handback_cancel_rows(p_id);
  return false;
end $$;

-- handback_refuse: as 0084, and its changes that haven't started are stopped (also when it was already ended).
create or replace function public.handback_refuse(p_id uuid, p_status text, p_message text, p_problems jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.handbacks;
begin
  if p_status not in ('refused', 'failed') then raise exception 'bad status' using errcode = '22023'; end if;
  perform public.handback_cancel_rows(p_id);
  update public.handbacks set status = p_status, message = left(p_message, 2000), problems = p_problems, updated_at = now()
   where id = p_id and status in ('checking', 'landing') returning * into b;
  if found and not b.late then
    update public.handouts set state = 'out' where id = b.handout_id and state = 'returning';
  end if;
end $$;

-- handback_advance: as 0084, with plain outcomes and a 24-hour bound on a return whose changes don't all go in (a
-- blocked queue, a removed installation): it is refused and the course is out again.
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
      perform public.handback_refuse(b.id, 'refused', public.handback_plain_reason(v_bad.status, v_bad.reason),
        jsonb_build_array(coalesce(v_bad.reason, v_bad.status)));
      continue;
    end if;
    select count(*) into v_open from public.write_queue q where q.id = any (b.queue_rows) and q.status <> 'done';
    if v_open > 0 then
      if b.updated_at < now() - interval '24 hours' then
        perform public.handback_refuse(b.id, 'refused', 'Its changes didn''t go in within a day. Drop the same zip again, or take the course back without the computer.', jsonb_build_array('timed out'));
      end if;
      continue;
    end if;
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

revoke execute on function public.handback_cancel_rows(uuid) from public, anon, authenticated;
revoke execute on function public.handback_plain_reason(text, text) from public, anon, authenticated;
revoke execute on function public.handback_staged(uuid, uuid[], jsonb) from public, anon, authenticated;
grant execute on function public.handback_cancel_rows(uuid) to service_role;
grant execute on function public.handback_plain_reason(text, text) to service_role;
grant execute on function public.handback_staged(uuid, uuid[], jsonb) to service_role;
