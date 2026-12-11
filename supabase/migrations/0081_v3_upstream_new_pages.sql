-- 0081: Updates offer the original's new pages; a three-way Take; suggestions named by their sender
-- (blind re-check of Block A, 2026-11-07; docs/specs/v3/adapt-suggest-update-v3.md §4, §7).
--
-- upstream_files.upstream_blob: the git blob id of the original's page the copy is based on, in its public
--   repository, so a later Take can combine the original's new text with the copy's own edits (three-way) instead of
--   replacing the whole page.
-- upstream_files.adding: a page new in the original, being added to the copy; its row stays only if the write lands.
-- upstream_skipped: new pages the adopter chose not to add ("Keep mine"), until the original changes them again.
-- upstream_new_pages: the original's published pages the copy doesn't have linked yet (and hasn't skipped).
-- upstream_link_add: link pages being added (owner or deputy).
-- upstream_takes_settle: also settles pages being added (landed: kept; anything else: removed again).
-- suggestion_items_refresh: one person's suggestions are named for them ("2 suggestions from Ada").
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0080; before the app that reads `upstream_new_pages`.

alter table public.upstream_files add column if not exists upstream_blob text check (upstream_blob ~ '^[0-9a-f]{40}$');
alter table public.upstream_files add column if not exists adding boolean not null default false;

create table if not exists public.upstream_skipped (
  package_id    text not null references public.course_upstreams (package_id) on delete cascade,
  upstream_path text not null check (length(upstream_path) between 1 and 1024),
  version       text not null check (version ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  primary key (package_id, upstream_path)
);
alter table public.upstream_skipped enable row level security;
revoke all on public.upstream_skipped from anon, authenticated;
grant select on public.upstream_skipped to authenticated;
create policy "members read" on public.upstream_skipped for select to authenticated
  using ((select public.course_role(package_id)) is not null);

-- The original's published pages not linked to this course and not skipped at their current version.
create or replace function public.upstream_new_pages(p_package text)
returns table (upstream_path text, blob_sha text, version text, is_binary boolean)
language sql stable security definer set search_path = '' as $$
  select pf.path, pf.blob_sha, pf.version, pf.version is null
    from public.course_upstreams u
    join public.published_files pf on pf.package_id = u.upstream_id
   where u.package_id = p_package
     and not exists (select 1 from public.upstream_files f where f.package_id = p_package and f.upstream_path = pf.path)
     and not exists (select 1 from public.upstream_skipped s where s.package_id = p_package and s.upstream_path = pf.path
                       and s.version = coalesce(pf.version, pf.blob_sha))
   order by pf.path
   limit 500
$$;

-- Link pages being added (each {key, upstreamPath, localPath, upstreamVersion, localVersion, binary, upstreamBlob,
-- taking}); a key or path already linked is left as it is.
create or replace function public.upstream_link_add(p_package text, p_actor uuid, p_entries jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if public.course_role_of(p_package, p_actor) is distinct from 'owner' and public.course_role_of(p_package, p_actor) is distinct from 'deputy' then
    raise exception 'Only the owner or deputy takes or keeps an update' using errcode = '42501';
  end if;
  with ins as (
    insert into public.upstream_files (package_id, file_key, upstream_path, local_path, upstream_version, local_version, is_binary, upstream_blob, taking, adding)
    select p_package, e ->> 'key', e ->> 'upstreamPath', e ->> 'localPath', e ->> 'upstreamVersion', e ->> 'localVersion',
           coalesce((e ->> 'binary')::boolean, false), e ->> 'upstreamBlob', e -> 'taking', true
      from jsonb_array_elements(p_entries) e
     where not exists (select 1 from public.upstream_files f where f.package_id = p_package and f.upstream_path = e ->> 'upstreamPath')
    on conflict (package_id, file_key) do nothing
    returning 1)
  select count(*)::int into v_n from ins;
  return v_n;
end $$;

-- "Keep mine" for new pages: not offered again until the original changes them.
create or replace function public.upstream_skip(p_package text, p_actor uuid, p_entries jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if public.course_role_of(p_package, p_actor) is distinct from 'owner' and public.course_role_of(p_package, p_actor) is distinct from 'deputy' then
    raise exception 'Only the owner or deputy takes or keeps an update' using errcode = '42501';
  end if;
  with ins as (
    insert into public.upstream_skipped (package_id, upstream_path, version)
    select p_package, e ->> 'upstreamPath', e ->> 'version' from jsonb_array_elements(p_entries) e
    on conflict (package_id, upstream_path) do update set version = excluded.version
    returning 1)
  select count(*)::int into v_n from ins;
  return v_n;
end $$;

-- upstream_baseline_set now also records the original's blob (`upstreamBlob`).
create or replace function public.upstream_baseline_set(p_package text, p_actor uuid, p_entries jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if public.course_role_of(p_package, p_actor) is distinct from 'owner' and public.course_role_of(p_package, p_actor) is distinct from 'deputy' then
    raise exception 'Only the owner or deputy takes or keeps an update' using errcode = '42501';
  end if;
  with e as (select j.value as x from jsonb_array_elements(p_entries) j),
  u as (
    update public.upstream_files f set
      upstream_version = coalesce(e.x ->> 'upstreamVersion', f.upstream_version),
      local_version    = coalesce(e.x ->> 'localVersion', f.local_version),
      upstream_path    = coalesce(e.x ->> 'upstreamPath', f.upstream_path),
      local_path       = coalesce(e.x ->> 'localPath', f.local_path),
      upstream_blob    = coalesce(e.x ->> 'upstreamBlob', f.upstream_blob),
      removed_noticed  = coalesce((e.x ->> 'removedNoticed')::boolean, f.removed_noticed),
      taking           = case when e.x ? 'taking' then nullif(e.x -> 'taking', 'null'::jsonb) else f.taking end
      from e where f.package_id = p_package and f.file_key = e.x ->> 'key'
    returning 1)
  select count(*)::int into v_n from u;
  return v_n;
end $$;

-- Takes (and pages being added) whose write has finished. Landed: the bases move to what was taken (a combined
-- write: the original's version, with the copy's own text as it landed unknown until read, so the copy's base stays).
-- Anything else: let go; a page being added is unlinked again (offered again).
create or replace function public.upstream_takes_settle(p_package text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  with t as (
    select f.file_key, f.local_path, f.taking, f.adding, q.status, q.result
      from public.upstream_files f
      join public.write_queue q on q.id::text = f.taking ->> 'writeId' and q.package_id = f.package_id
     where f.package_id = p_package and f.taking is not null and q.status in ('done', 'bounced', 'refused', 'failed')
  ),
  o as (
    select t.*, (select x ->> 'outcome' from jsonb_array_elements(coalesce(t.result -> 'files', '[]'::jsonb)) x where x ->> 'path' = t.local_path limit 1) as outcome
      from t
  ),
  gone as (
    delete from public.upstream_files f using o
     where f.package_id = p_package and f.file_key = o.file_key and o.adding
       and not (o.status = 'done' and o.outcome in ('landed', 'combined'))
    returning 1
  ),
  u as (
    update public.upstream_files f set
      upstream_version = case when o.status = 'done' and o.outcome in ('landed', 'combined') then o.taking ->> 'upstreamVersion' else f.upstream_version end,
      upstream_blob    = case when o.status = 'done' and o.outcome in ('landed', 'combined') then coalesce(o.taking ->> 'upstreamBlob', f.upstream_blob) else f.upstream_blob end,
      local_version    = case when o.status = 'done' and o.outcome = 'landed' then o.taking ->> 'localVersion' else f.local_version end,
      taking           = null,
      adding           = false
      from o where f.package_id = p_package and f.file_key = o.file_key and not (o.adding and not (o.status = 'done' and o.outcome in ('landed', 'combined')))
    returning 1)
  select (select count(*) from u)::int + (select count(*) from gone)::int into v_n;
  -- A Take whose write row is gone (its outcome can't be known): let go (a page being added is unlinked again).
  delete from public.upstream_files f
   where f.package_id = p_package and f.taking is not null and f.adding
     and not exists (select 1 from public.write_queue q where q.id::text = f.taking ->> 'writeId');
  update public.upstream_files f set taking = null
   where f.package_id = p_package and f.taking is not null
     and not exists (select 1 from public.write_queue q where q.id::text = f.taking ->> 'writeId');
  return v_n;
end $$;

-- One Needs-you item for every open suggestion; one person's are named for them (blind re-check LOW).
create or replace function public.suggestion_items_refresh(p_upstream text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_paths text[]; v_people int; v_name text; v_key text; v_count int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('suggestions:' || p_upstream));
  select array_agg(c.id order by c.id), count(distinct c.author_id)::int, min(coalesce(pr.display_name, pr.github_username))
    into v_ids, v_people, v_name
    from public.course_suggestions c left join public.profiles pr on pr.id = c.author_id
   where c.upstream_id = p_upstream and c.state = 'open'
     and not exists (select 1 from public.suggestion_mutes m where m.package_id = p_upstream and m.muted_user = c.author_id);
  if v_ids is not null then
    select array_agg(distinct p order by p) into v_paths
      from public.course_suggestions c, unnest(c.paths) p where c.id = any (v_ids);
    v_key := 'suggestion:' || md5(array_to_string(v_ids, ','));
    if not exists (select 1 from public.needs_you n where n.package_id = p_upstream and n.dedupe_key = v_key and n.state in ('waiting', 'shown')) then
      perform public.needs_you_raise(
        p_upstream, 'suggestion', 'platform', v_key,
        jsonb_build_object('from', 'adopter', 'suggestions', to_jsonb(v_ids), 'paths', to_jsonb(v_paths), 'people', v_people,
          'count', cardinality(v_ids),
          'title', case
            when v_people = 1 and v_name is not null then
              case when cardinality(v_ids) = 1 then 'A suggestion from ' || left(v_name, 80) else cardinality(v_ids) || ' suggestions from ' || left(v_name, 80) end
            when cardinality(v_ids) = 1 then '1 suggestion from another teacher'
            else cardinality(v_ids) || ' suggestions from ' || v_people || ' other teachers' end),
        null, null, false, '{}'::uuid[], false);
      v_count := 1;
    end if;
  end if;
  update public.needs_you n set state = 'obsolete'
   where n.package_id = p_upstream and n.kind = 'suggestion' and n.payload ->> 'from' = 'adopter'
     and n.state in ('waiting', 'shown') and n.dedupe_key is distinct from v_key;
  return v_count;
end $$;

-- One offer of the course type's update at a time, for every member (blind re-check R3): an offer of an earlier
-- release is retired as soon as a newer one exists, whoever opens the course.
create or replace function public.update_offers_retire(p_package text)
returns int language sql security definer set search_path = '' as $$
  with newest as (
    select id from public.needs_you
     where package_id = p_package and kind = 'update' and payload ->> 'from' = 'course-type' and state in ('waiting', 'shown')
     order by created_at desc limit 1),
  u as (
    update public.needs_you set state = 'obsolete'
     where package_id = p_package and kind = 'update' and payload ->> 'from' = 'course-type' and state in ('waiting', 'shown')
       and id not in (select id from newest)
    returning 1)
  select count(*)::int from u
$$;

revoke execute on function public.upstream_new_pages(text) from public, anon, authenticated;
revoke execute on function public.upstream_link_add(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.upstream_skip(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.upstream_baseline_set(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.upstream_takes_settle(text) from public, anon, authenticated;
revoke execute on function public.suggestion_items_refresh(text) from public, anon, authenticated;
revoke execute on function public.update_offers_retire(text) from public, anon, authenticated;
grant execute on function public.upstream_new_pages(text) to service_role;
grant execute on function public.upstream_link_add(text, uuid, jsonb) to service_role;
grant execute on function public.upstream_skip(text, uuid, jsonb) to service_role;
grant execute on function public.upstream_baseline_set(text, uuid, jsonb) to service_role;
grant execute on function public.upstream_takes_settle(text) to service_role;
grant execute on function public.suggestion_items_refresh(text) to service_role;
grant execute on function public.update_offers_retire(text) to service_role;

-- Every course: one offer now, and suggestions named for their sender.
do $$
declare r record;
begin
  for r in select distinct package_id from public.needs_you where kind = 'update' and payload ->> 'from' = 'course-type' and state in ('waiting', 'shown') loop
    perform public.update_offers_retire(r.package_id);
  end loop;
  for r in select distinct upstream_id from public.course_suggestions where state = 'open' loop
    perform public.suggestion_items_refresh(r.upstream_id);
  end loop;
end $$;
