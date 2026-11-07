-- 0082: A real merge base per adapted page (audit round 3 F2/F5, 2026-11-07; adapt-suggest-update-v3 §3–§4, §7).
--
-- upstream_files.upstream_version is the OFFER baseline: the original's version the copy has seen and answered
-- (taken, kept, or handed to the assistant), so the same update isn't offered twice. It is not proof of what the
-- copy's text holds: "Keep mine" moves it without the copy taking anything.
-- upstream_files.merge_version / merge_blob are the MERGE BASE: the original's version (sha256, and its blob in the
-- original's public repository) whose text the copy actually took in. It moves only when that is true: at adaptation
-- (a byte copy), and when a Take lands (landed or combined). Suggestions, Take and Accept combine from it; null means
-- no base the copy can prove, and the person is asked page by page.
-- Values read back from a copy's own .alembic/upstream.json are hints: upstream_merge_verify keeps a merge base only
-- when the copy's own history holds that very text.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0081; before the app that reads merge_version.

alter table public.upstream_files add column if not exists merge_version text check (merge_version ~ '^[0-9a-f]{64}$');
alter table public.upstream_files add column if not exists merge_blob text check (merge_blob ~ '^[0-9a-f]{40}$');

-- Existing links: a merge base only where the copy's own history holds the original's text at the offer baseline
-- (then the copy really took it in); otherwise none (asked page by page).
update public.upstream_files f set merge_version = f.upstream_version, merge_blob = f.upstream_blob
 where not f.is_binary and f.merge_version is null
   and exists (select 1 from public.doc_versions d where d.package_id = f.package_id and d.path = f.local_path and d.version = f.upstream_version);

-- A copy's link: each page's merge base starts as the version copied (a byte copy, so the copy holds it).
create or replace function public.upstream_link_record(
  p_package text, p_upstream text, p_title text, p_owner uuid, p_actor uuid, p_sha text, p_licence text, p_files jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.course_role_of(p_package, p_actor) is distinct from 'owner' then
    raise exception 'Only the new course''s owner records its original' using errcode = '42501';
  end if;
  insert into public.course_upstreams (package_id, upstream_id, upstream_title, upstream_owner, adapted_by, adapted_public_sha, adopted_licence, licence, checked_public_sha)
  values (p_package, p_upstream, left(p_title, 300), p_owner, p_actor, p_sha, p_licence, p_licence, p_sha);
  insert into public.upstream_files (package_id, file_key, upstream_path, local_path, upstream_version, local_version, is_binary, upstream_blob, merge_version, merge_blob)
  select p_package, f ->> 'key', f ->> 'upstreamPath', f ->> 'localPath', f ->> 'upstreamVersion', f ->> 'localVersion', coalesce((f ->> 'binary')::boolean, false),
         f ->> 'upstreamBlob',
         case when coalesce((f ->> 'binary')::boolean, false) then null else f ->> 'upstreamVersion' end,
         case when coalesce((f ->> 'binary')::boolean, false) then null else f ->> 'upstreamBlob' end
    from jsonb_array_elements(p_files) f;
end $$;

-- A link rebuilt from the copy's own record (hints only): keep a page's merge base only where the copy's own history
-- holds that very text; the rest have none.
create or replace function public.upstream_merge_verify(p_package text)
returns int language sql security definer set search_path = '' as $$
  with u as (
    update public.upstream_files f set merge_version = null, merge_blob = null
     where f.package_id = p_package and f.merge_version is not null
       and not exists (select 1 from public.doc_versions d where d.package_id = f.package_id and d.path = f.local_path and d.version = f.merge_version)
    returning 1)
  select count(*)::int from u
$$;

-- Takes (and pages being added) whose write has finished. Landed or combined: the offer baseline AND the merge base
-- move to the version taken (the copy's text took it in). Anything else: let go; a page being added is unlinked again.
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
      merge_version    = case when o.status = 'done' and o.outcome in ('landed', 'combined') and not f.is_binary then o.taking ->> 'upstreamVersion' else f.merge_version end,
      merge_blob       = case when o.status = 'done' and o.outcome in ('landed', 'combined') and not f.is_binary then o.taking ->> 'upstreamBlob' else f.merge_blob end,
      local_version    = case when o.status = 'done' and o.outcome = 'landed' then o.taking ->> 'localVersion' else f.local_version end,
      taking           = null,
      adding           = false
      from o where f.package_id = p_package and f.file_key = o.file_key and not (o.adding and not (o.status = 'done' and o.outcome in ('landed', 'combined')))
    returning 1)
  select (select count(*) from u)::int + (select count(*) from gone)::int into v_n;
  delete from public.upstream_files f
   where f.package_id = p_package and f.taking is not null and f.adding
     and not exists (select 1 from public.write_queue q where q.id::text = f.taking ->> 'writeId');
  update public.upstream_files f set taking = null
   where f.package_id = p_package and f.taking is not null
     and not exists (select 1 from public.write_queue q where q.id::text = f.taking ->> 'writeId');
  return v_n;
end $$;

revoke execute on function public.upstream_link_record(text, text, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.upstream_merge_verify(text) from public, anon, authenticated;
revoke execute on function public.upstream_takes_settle(text) from public, anon, authenticated;
grant execute on function public.upstream_link_record(text, text, text, uuid, uuid, text, text, jsonb) to service_role;
grant execute on function public.upstream_merge_verify(text) to service_role;
grant execute on function public.upstream_takes_settle(text) to service_role;
