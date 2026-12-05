-- 0087: Hand-out fixes after closed-loop audit round 2 (docs/specs/v3/hand-out-v3.md §11, §15; items M1, M2, the
-- queued-entry note).
--
-- - M1: a stopped attempt never stages onto the next one. handback_staged takes the rows' own attempt (their keys
--   `system:handback:<id>:<attempt>:<k>`, or `p_attempt`) and lands them only when that is the attempt checking now;
--   otherwise it bounces them and answers false. handback_refuse with `p_attempt` acts only on that attempt.
--   handback_touch keeps a long staging (pictures uploading) from being taken for abandoned.
-- - M2: the committer never writes a row of a stopped return, even one that was being written when the return
--   stopped and came back to retry (or was reclaimed after a worker crash): committer_next bounces a
--   `system:handback:<id>:<attempt>:…` row unless that attempt is still checking or landing.
-- - A queued log entry Coursewerk refuses to write is set aside (`failed_at`, with its reason) instead of blocking
--   every later hand-out; it is never appended.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0086, with the app that passes attempts (the old app's three-argument
-- calls still resolve: the attempt is read from the rows' keys).

alter table public.queued_log_entries add column if not exists failed_at timestamptz;
alter table public.queued_log_entries add column if not exists failure text check (failure is null or length(failure) <= 2000);

-- Is this queue row a change of a return attempt that is still live? (true for rows that aren't a return's)
create or replace function public.handback_row_live(p_idem text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when p_idem not like 'system:handback:%' then true
    else exists (select 1 from public.handbacks b
                  where b.id::text = split_part(p_idem, ':', 3) and b.attempt::text = split_part(p_idem, ':', 4)
                    and b.status in ('checking', 'landing'))
  end
$$;

create or replace function public.handback_touch(p_id uuid, p_attempt int)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.handbacks set updated_at = now() where id = p_id and attempt = p_attempt and status = 'checking';
  return found;
end $$;

drop function if exists public.handback_staged(uuid, uuid[], jsonb);
create function public.handback_staged(p_id uuid, p_rows uuid[], p_result jsonb, p_attempt int default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare b public.handbacks; v_attempt int;
begin
  select * into b from public.handbacks where id = p_id for update;
  if not found then return false; end if;
  -- The attempt these rows belong to: given, or read from their keys (every key must name the same one).
  v_attempt := p_attempt;
  if v_attempt is null then
    select min(case when split_part(q.idem_key, ':', 4) ~ '^[0-9]{1,9}$' then split_part(q.idem_key, ':', 4)::int end) into v_attempt from public.write_queue q
     where q.id = any (coalesce(p_rows, '{}')) and q.idem_key like 'system:handback:' || p_id || ':%';
    if exists (select 1 from public.write_queue q where q.id = any (coalesce(p_rows, '{}'))
                and (q.idem_key not like 'system:handback:' || p_id || ':%' or split_part(q.idem_key, ':', 4) <> v_attempt::text)) then
      v_attempt := -1;
    end if;
    v_attempt := coalesce(v_attempt, b.attempt); -- nothing queued: the current attempt
  end if;
  if b.status = 'checking' and b.attempt = v_attempt then
    update public.handbacks set status = 'landing', queue_rows = coalesce(p_rows, '{}'), result = p_result, updated_at = now() where id = p_id;
    return true;
  end if;
  -- A stopped attempt: what it queued never lands.
  update public.write_queue set status = 'bounced', finished_at = now(), result = jsonb_build_object('reason', 'the return was stopped')
   where id = any (coalesce(p_rows, '{}')) and status in ('queued', 'retry');
  if v_attempt > 0 then
    update public.write_queue set status = 'bounced', finished_at = now(), result = jsonb_build_object('reason', 'the return was stopped')
     where package_id = b.package_id and kind = 'system' and idem_key like 'system:handback:' || p_id || ':' || v_attempt || ':%' and status in ('queued', 'retry');
  end if;
  return false;
end $$;

drop function if exists public.handback_refuse(uuid, text, text, jsonb);
create function public.handback_refuse(p_id uuid, p_status text, p_message text, p_problems jsonb, p_attempt int default null)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.handbacks;
begin
  if p_status not in ('refused', 'failed') then raise exception 'bad status' using errcode = '22023'; end if;
  select * into b from public.handbacks where id = p_id for update;
  if not found then return; end if;
  if p_attempt is not null and p_attempt <> b.attempt then
    -- An attempt that was already replaced: only its own changes are stopped, the live attempt is left alone.
    update public.write_queue set status = 'bounced', finished_at = now(), result = jsonb_build_object('reason', 'the return was stopped')
     where package_id = b.package_id and kind = 'system' and idem_key like 'system:handback:' || p_id || ':' || p_attempt || ':%' and status in ('queued', 'retry');
    return;
  end if;
  perform public.handback_cancel_rows(p_id);
  update public.handbacks set status = p_status, message = left(p_message, 2000), problems = p_problems, updated_at = now()
   where id = p_id and status in ('checking', 'landing') returning * into b;
  if found and not b.late then
    update public.handouts set state = 'out' where id = b.handout_id and state = 'returning';
  end if;
end $$;

-- committer_next: as 0037, and a row of a stopped return is bounced, never written (M2).
create or replace function public.committer_next(p_package text, p_holder text, p_fence bigint)
returns setof public.write_queue language plpgsql security definer set search_path = '' as $$
declare r public.write_queue; dep text;
begin
  if not public.committer_holds(p_package, p_holder, p_fence) then
    raise exception 'lease lost' using errcode = '40001';
  end if;
  loop
    select * into r from public.write_queue
     where package_id = p_package and status in ('queued', 'processing', 'retry')
     order by priority desc, seq
     limit 1
     for update;
    if not found then return; end if;
    if r.depends_on is not null then
      select status into dep from public.write_queue where id = r.depends_on;
      if dep in ('bounced', 'refused', 'failed') then
        update public.write_queue
           set status = 'bounced', finished_at = now(),
               result = jsonb_build_object('reason', 'depends on a change that did not land')
         where id = r.id;
        continue;
      end if;
      if dep is distinct from 'done' then return; end if;   -- wait, in order
    end if;
    -- A change of a return that was stopped (taken back, refused, timed out, replaced by a new attempt): never
    -- written, also when it was being written then and came back to retry or was reclaimed (hand-out-v3 §11).
    if r.kind = 'system' and not public.handback_row_live(r.idem_key) then
      update public.write_queue
         set status = 'bounced', finished_at = now(), result = jsonb_build_object('reason', 'the return was stopped')
       where id = r.id;
      continue;
    end if;
    if r.status = 'retry' and r.next_attempt_at > now() then return; end if;  -- wait, in order
    if r.status = 'processing' then
      update public.course_committer set last_retry_at = now() where package_id = p_package;
    end if;
    update public.write_queue
       set status = 'processing', attempts = attempts + 1,
           abandons = abandons + (case when r.status = 'processing' then 1 else 0 end)
     where id = r.id
     returning * into r;
    return next r;
    return;
  end loop;
end $$;

-- A queued entry Coursewerk won't write: set aside with its reason, never appended, blocking nothing.
create or replace function public.queued_log_set_aside(p_handout uuid, p_seq bigint, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_pkg text;
begin
  update public.queued_log_entries set failed_at = now(), failure = left(p_reason, 2000)
   where handout_id = p_handout and seq = p_seq and appended_at is null and append_row is null
  returning package_id into v_pkg;
  if v_pkg is not null then perform public.handout_resume_agent(v_pkg); end if;
end $$;

-- Tying skips entries set aside.
create or replace function public.queued_log_tie(p_handout uuid, p_from bigint, p_to bigint, p_row uuid)
returns int language sql security definer set search_path = '' as $$
  with u as (
    update public.queued_log_entries set append_row = p_row
     where handout_id = p_handout and seq between p_from and p_to and appended_at is null and append_row is null and failed_at is null
    returning 1)
  select count(*)::int from u
$$;

-- The open entries are those neither appended nor set aside.
create or replace function public.handout_resume_agent(p_package text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.handouts where package_id = p_package and state in ('out', 'returning'))
     or exists (select 1 from public.queued_log_entries where package_id = p_package and appended_at is null and failed_at is null) then
    return false;
  end if;
  update public.agent_sessions set state = 'idle', updated_at = now() where package_id = p_package and state = 'paused:handout';
  return true;
end $$;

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
  if exists (select 1 from public.queued_log_entries where package_id = p_package and appended_at is null and failed_at is null) then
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

revoke execute on function public.handback_row_live(text) from public, anon, authenticated;
revoke execute on function public.handback_touch(uuid, int) from public, anon, authenticated;
revoke execute on function public.handback_staged(uuid, uuid[], jsonb, int) from public, anon, authenticated;
revoke execute on function public.handback_refuse(uuid, text, text, jsonb, int) from public, anon, authenticated;
revoke execute on function public.queued_log_set_aside(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.handback_row_live(text) to service_role;
grant execute on function public.handback_touch(uuid, int) to service_role;
grant execute on function public.handback_staged(uuid, uuid[], jsonb, int) to service_role;
grant execute on function public.handback_refuse(uuid, text, text, jsonb, int) to service_role;
grant execute on function public.queued_log_set_aside(uuid, bigint, text) to service_role;
