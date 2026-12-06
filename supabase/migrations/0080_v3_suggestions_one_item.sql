-- 0080: Suggestions received as ONE Needs-you item (blind round A M3, 2026-11-07).
--
-- docs/specs/v3/adapt-suggest-update-v3.md §3. 0079 raised one item per group of suggestions sharing a page; the
-- blind round found a list of items naming file paths. Now one item holds every open suggestion from people not muted:
-- "N suggestions from other teachers", with their pages (the app names them by title). A new set of suggestions gets a
-- new item (its key is its members); the item of a set that no longer exists goes obsolete. Never the text or a note.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0079; any order with the app (the app reads `paths` and `count`).

create or replace function public.suggestion_items_refresh(p_upstream text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_paths text[]; v_people int; v_key text; v_count int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('suggestions:' || p_upstream));
  select array_agg(c.id order by c.id), count(distinct c.author_id)::int
    into v_ids, v_people
    from public.course_suggestions c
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
          'title', case when cardinality(v_ids) = 1 then '1 suggestion from another teacher'
                        else cardinality(v_ids) || ' suggestions from other teachers' end),
        null, null, false, '{}'::uuid[], false);
      v_count := 1;
    end if;
  end if;
  update public.needs_you n set state = 'obsolete'
   where n.package_id = p_upstream and n.kind = 'suggestion' and n.payload ->> 'from' = 'adopter'
     and n.state in ('waiting', 'shown') and n.dedupe_key is distinct from v_key;
  return v_count;
end $$;

revoke execute on function public.suggestion_items_refresh(text) from public, anon, authenticated;
grant execute on function public.suggestion_items_refresh(text) to service_role;

-- Bring every course's open suggestions into the one item now.
do $$
declare r record;
begin
  for r in select distinct upstream_id from public.course_suggestions where state = 'open' loop
    perform public.suggestion_items_refresh(r.upstream_id);
  end loop;
end $$;
