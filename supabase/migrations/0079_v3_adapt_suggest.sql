-- 0079: Adapt, Suggest back, Update available (workspace v3, E4).
--
-- docs/specs/v3/adapt-suggest-update-v3.md; design §8.6 #28–31, §10.1.
-- course_upstreams / upstream_files: an adapted course's link to the course it
-- was adapted from, and each copied file's lineage (by file identity: the
-- header uid, or the original path for a file without one) with the version
-- of the original it is based on. Also recorded in the working repo
-- (.alembic/upstream.json), so this is a rebuildable projection.
-- course_suggestions / suggestion_mutes: changes an adopter suggests back to
-- the original, and the people its owner muted.
-- Members read their course's rows; an author reads their own suggestions;
-- every write is a service-role function that takes the acting person and
-- checks their role itself (the ledger's pattern, L-11).
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: any (after 0040, 0042).

create table public.course_upstreams (
  package_id         text primary key references public.packages (id) on delete cascade,
  -- No foreign key: the link (and its credit) outlives the original's row.
  upstream_id        text not null,
  upstream_title     text not null check (length(upstream_title) between 1 and 300),
  upstream_owner     uuid references public.profiles (id) on delete set null,
  adapted_by         uuid not null references public.profiles (id),
  adapted_at         timestamptz not null default now(),
  adapted_public_sha text not null check (adapted_public_sha ~ '^[0-9a-f]{40}$'),
  -- The original's licence when the course was adapted (never changes), and as last acknowledged (a change is a
  -- one-time notice; it bounds the copy's licence through canAdapt). Licence ids only (audit r1 L5).
  adopted_licence    text not null check (adopted_licence ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$'),
  licence            text not null check (licence ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,39}$'),
  -- The original's public head last compared (moves and the licence are read again only after it publishes).
  checked_public_sha text check (checked_public_sha ~ '^[0-9a-f]{40}$'),
  check (upstream_id <> package_id)
);
create index course_upstreams_upstream on public.course_upstreams (upstream_id);

create table public.upstream_files (
  package_id       text not null references public.course_upstreams (package_id) on delete cascade,
  file_key         text not null check (file_key ~ '^(uid|path):.' and length(file_key) <= 1100),
  upstream_path    text not null check (length(upstream_path) between 1 and 1024),
  local_path       text not null check (length(local_path) between 1 and 1024),
  -- sha256 of the text (text files) or the git blob id (other files) of the original's published version the copy is based on.
  upstream_version text not null check (upstream_version ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  -- The same for this course's file right after it was copied or an update was taken.
  local_version    text not null check (local_version ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  is_binary        boolean not null default false,
  -- "Removed upstream; your copy kept" was said (once).
  removed_noticed  boolean not null default false,
  -- A Take on its way (audit r1 M6): {writeId, upstreamVersion, localVersion}; the bases move only once it landed.
  taking           jsonb,
  primary key (package_id, file_key)
);

create table public.course_suggestions (
  id            uuid primary key default gen_random_uuid(),
  upstream_id   text not null references public.packages (id) on delete cascade,
  from_package  text not null references public.packages (id) on delete cascade,
  author_id     uuid not null references public.profiles (id) on delete cascade,
  note          text not null default '' check (length(note) <= 2000),
  -- [{path (the original's), baseVersion, text}]: the text is data, never instructions (design §5.7).
  files         jsonb not null check (jsonb_typeof(files) = 'array' and octet_length(files::text) <= 1100000),
  paths         text[] not null check (cardinality(paths) between 1 and 20),
  state         text not null default 'open' check (state in ('open', 'accepted', 'declined', 'withdrawn')),
  decision_note text check (length(decision_note) <= 2000),
  decided_by    uuid references public.profiles (id),
  decided_at    timestamptz,
  write_id      text,
  created_at    timestamptz not null default now(),
  check (upstream_id <> from_package)
);
create index course_suggestions_open on public.course_suggestions (upstream_id) where state = 'open';
create index course_suggestions_author on public.course_suggestions (author_id, created_at desc);

create table public.suggestion_mutes (
  package_id text not null references public.packages (id) on delete cascade,
  muted_user uuid not null references public.profiles (id) on delete cascade,
  muted_by   uuid not null references public.profiles (id),
  muted_at   timestamptz not null default now(),
  primary key (package_id, muted_user)
);

do $$
declare t text;
begin
  foreach t in array array['course_upstreams', 'upstream_files', 'course_suggestions', 'suggestion_mutes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
create policy "members read" on public.course_upstreams for select to authenticated
  using ((select public.course_role(package_id)) is not null);
create policy "members read" on public.upstream_files for select to authenticated
  using ((select public.course_role(package_id)) is not null);
-- The original's members read what was suggested to it; the author reads their own.
create policy "original's members or the author read" on public.course_suggestions for select to authenticated
  using ((select public.course_role(upstream_id)) is not null or author_id = (select auth.uid()));
create policy "owner and deputy read" on public.suggestion_mutes for select to authenticated
  using ((select public.course_role(package_id)) in ('owner', 'deputy'));

-- suggestion_items_refresh (service role): one "Suggestion received" item per group of open suggestions that share a
-- file (connected through shared paths), from people not muted. A group that grows or shrinks gets a new item (its
-- key is its members); items of groups that no longer exist go obsolete. The item never holds the text or the note.
create function public.suggestion_items_refresh(p_upstream text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_count int := 0; v_keys text[] := '{}'; g record;
begin
  perform pg_advisory_xact_lock(hashtext('suggestions:' || p_upstream));
  for g in
    with recursive s as (
      select c.id, c.paths, c.author_id from public.course_suggestions c
       where c.upstream_id = p_upstream and c.state = 'open'
         and not exists (select 1 from public.suggestion_mutes m where m.package_id = p_upstream and m.muted_user = c.author_id)
    ),
    edges as (select x.id as a, y.id as b from s x join s y on x.paths && y.paths),
    reach (a, b) as (select a, b from edges union select r.a, e.b from reach r join edges e on e.a = r.b),
    comp as (select a as id, min(b::text) as root from reach group by a),
    grouped as (
      select array_agg(s.id order by s.id) as ids, count(distinct s.author_id)::int as people
        from comp join s on s.id = comp.id group by comp.root
    )
    select 'suggestion:' || md5(array_to_string(gg.ids, ',')) as key, gg.ids, gg.people,
           (select array_agg(distinct p order by p) from s, unnest(s.paths) p where s.id = any (gg.ids)) as paths
      from grouped gg
  loop
    v_keys := v_keys || g.key;
    if not exists (select 1 from public.needs_you n where n.package_id = p_upstream and n.dedupe_key = g.key and n.state in ('waiting', 'shown')) then
      perform public.needs_you_raise(
        p_upstream, 'suggestion', 'platform', g.key,
        jsonb_build_object('from', 'adopter', 'suggestions', to_jsonb(g.ids), 'paths', to_jsonb(g.paths), 'people', g.people,
          'title', case when cardinality(g.ids) = 1 then 'a suggested change to ' || g.paths[1]
                        else cardinality(g.ids) || ' suggested changes to ' || g.paths[1] end
                   || case when cardinality(g.paths) > 1 then ' and ' || (cardinality(g.paths) - 1) || ' more' else '' end),
        null, g.paths[1], false, '{}'::uuid[], false);
      v_count := v_count + 1;
    end if;
  end loop;
  update public.needs_you n set state = 'obsolete'
   where n.package_id = p_upstream and n.kind = 'suggestion' and n.payload ->> 'from' = 'adopter'
     and n.state in ('waiting', 'shown') and not (n.dedupe_key = any (v_keys));
  return v_count;
end $$;

-- suggestion_send (service role): the owner or deputy of an adapted course suggests changes back to its original.
-- Every path must be one of the course's linked files; the original must exist and not be archived; at most 10 open
-- suggestions per person per original.
create function public.suggestion_send(p_actor uuid, p_from text, p_note text, p_files jsonb, p_paths text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_up text; v_id uuid;
begin
  if public.course_role_of(p_from, p_actor) is distinct from 'owner' and public.course_role_of(p_from, p_actor) is distinct from 'deputy' then
    raise exception 'Only the owner or deputy suggests changes back' using errcode = '42501';
  end if;
  select upstream_id into v_up from public.course_upstreams where package_id = p_from;
  if v_up is null then raise exception 'This course was not adapted from another' using errcode = '22023'; end if;
  if not exists (select 1 from public.packages p where p.id = v_up and p.archived_at is null) then
    raise exception 'The original course is archived or gone' using errcode = '22023';
  end if;
  if p_paths is null or cardinality(p_paths) = 0 or exists (
    select 1 from unnest(p_paths) x where not exists (select 1 from public.upstream_files f where f.package_id = p_from and f.upstream_path = x and not f.is_binary)
  ) then
    raise exception 'Only files that came from the original can be suggested back' using errcode = '22023';
  end if;
  -- The files are exactly the paths named: one each, with a base version and a text.
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) <> cardinality(p_paths)
     or (select count(distinct x) from unnest(p_paths) x) <> cardinality(p_paths)
     or (select count(distinct f ->> 'path') from jsonb_array_elements(p_files) f) <> cardinality(p_paths)
     or exists (select 1 from jsonb_array_elements(p_files) f
                 where not ((f ->> 'path') = any (p_paths)) or coalesce(f ->> 'baseVersion', '') !~ '^[0-9a-f]{64}$' or jsonb_typeof(f -> 'text') is distinct from 'string') then
    raise exception 'A suggestion''s files must match its paths' using errcode = '22023';
  end if;
  -- Only a published course can have been adapted from (audit r2 M-A: a link rebuilt from a forged record reaches no one).
  if not exists (select 1 from public.publish_runs r where r.package_id = v_up and r.status in ('committed', 'site-built', 'site-failed') and r.public_sha is not null) then
    raise exception 'The original course takes no suggestions' using errcode = '22023';
  end if;
  -- Two sends at once can't both pass the cap (audit r1 L2).
  perform pg_advisory_xact_lock(hashtext('suggestion-send:' || v_up || ':' || p_actor::text));
  if (select count(*) from public.course_suggestions where upstream_id = v_up and author_id = p_actor and state = 'open') >= 10 then
    raise exception 'You have 10 suggestions waiting for this course already' using errcode = '22023';
  end if;
  insert into public.course_suggestions (upstream_id, from_package, author_id, note, files, paths)
  values (v_up, p_from, p_actor, coalesce(p_note, ''), p_files, p_paths)
  returning id into v_id;
  perform public.suggestion_items_refresh(v_up);
  return v_id;
end $$;

-- suggestion_withdraw (service role): the author takes back an open suggestion.
create function public.suggestion_withdraw(p_actor uuid, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.course_suggestions;
begin
  select * into s from public.course_suggestions where id = p_id for update;
  if not found or s.author_id <> p_actor then raise exception 'Not your suggestion' using errcode = '42501'; end if;
  if s.state <> 'open' then raise exception 'This suggestion was already decided' using errcode = '22023'; end if;
  -- Its text isn't kept once withdrawn (audit r2 M-B); the paths stay for the record.
  update public.course_suggestions set state = 'withdrawn', decided_at = now(), files = '[]'::jsonb where id = p_id;
  perform public.suggestion_items_refresh(s.upstream_id);
end $$;

-- suggestion_decide (service role): the original's owner or deputy accepts or declines. Taken under the row lock, so
-- of two decisions at once only one wins; the caller queues an accepted change afterwards and reopens on failure.
create function public.suggestion_decide(p_actor uuid, p_id uuid, p_decision text, p_note text default null, p_expected text default null)
returns public.course_suggestions language plpgsql security definer set search_path = '' as $$
declare s public.course_suggestions;
begin
  if p_decision not in ('accepted', 'declined', 'open') then raise exception 'Bad decision' using errcode = '22023'; end if;
  select * into s from public.course_suggestions where id = p_id for update;
  if not found then raise exception 'No such suggestion' using errcode = '22023'; end if;
  -- Decided from the page of the course it was sent to, never another the person also runs (audit r1 L3).
  if p_expected is not null and s.upstream_id <> p_expected then raise exception 'That suggestion is for another course' using errcode = '22023'; end if;
  if public.course_role_of(s.upstream_id, p_actor) is distinct from 'owner' and public.course_role_of(s.upstream_id, p_actor) is distinct from 'deputy' then
    raise exception 'Only the owner or deputy decides suggestions' using errcode = '42501';
  end if;
  if p_decision = 'open' then
    -- Reopen an acceptance whose change couldn't be queued (only that: a decline or withdrawal stands).
    if s.state <> 'accepted' or s.write_id is not null then raise exception 'This suggestion can''t be reopened' using errcode = '22023'; end if;
    update public.course_suggestions set state = 'open', decided_by = null, decided_at = null, decision_note = null where id = p_id returning * into s;
  else
    if s.state <> 'open' then raise exception 'This suggestion was already decided or withdrawn' using errcode = '22023'; end if;
    -- A declined suggestion's text isn't kept (audit r2 M-B); an accepted one keeps it until it is brought in.
    update public.course_suggestions set state = p_decision, decided_by = p_actor, decided_at = now(),
           decision_note = nullif(left(coalesce(p_note, ''), 2000), ''),
           files = case when p_decision = 'declined' then '[]'::jsonb else files end
     where id = p_id returning * into s;
  end if;
  perform public.suggestion_items_refresh(s.upstream_id);
  return s;
end $$;

-- suggestion_accepted_queued (service role): the queue row that brought an accepted suggestion in.
create function public.suggestion_accepted_queued(p_id uuid, p_write text)
returns void language sql security definer set search_path = '' as $$
  update public.course_suggestions set write_id = p_write where id = p_id and state = 'accepted' and write_id is null
$$;

-- suggestion_mute (service role): the owner mutes (or unmutes) a person's suggestions to their course.
create function public.suggestion_mute(p_actor uuid, p_package text, p_user uuid, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.course_role_of(p_package, p_actor) is distinct from 'owner' then
    raise exception 'Only the owner mutes suggestions' using errcode = '42501';
  end if;
  if p_user = p_actor then raise exception 'You can''t mute yourself' using errcode = '22023'; end if;
  if p_on then
    insert into public.suggestion_mutes (package_id, muted_user, muted_by) values (p_package, p_user, p_actor) on conflict do nothing;
  else
    delete from public.suggestion_mutes where package_id = p_package and muted_user = p_user;
  end if;
  perform public.suggestion_items_refresh(p_package);
end $$;

-- upstream_link_record (service role): a course just made by adapting another records its link and files.
create function public.upstream_link_record(
  p_package text, p_upstream text, p_title text, p_owner uuid, p_actor uuid, p_sha text, p_licence text, p_files jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.course_role_of(p_package, p_actor) is distinct from 'owner' then
    raise exception 'Only the new course''s owner records its original' using errcode = '42501';
  end if;
  insert into public.course_upstreams (package_id, upstream_id, upstream_title, upstream_owner, adapted_by, adapted_public_sha, adopted_licence, licence, checked_public_sha)
  values (p_package, p_upstream, left(p_title, 300), p_owner, p_actor, p_sha, p_licence, p_licence, p_sha);
  insert into public.upstream_files (package_id, file_key, upstream_path, local_path, upstream_version, local_version, is_binary)
  select p_package, f ->> 'key', f ->> 'upstreamPath', f ->> 'localPath', f ->> 'upstreamVersion', f ->> 'localVersion', coalesce((f ->> 'binary')::boolean, false)
    from jsonb_array_elements(p_files) f;
end $$;

-- upstream_baseline_set (service role): after Take or Keep mine, the files' new bases (and moved paths); after
-- a removal was said, removed_noticed. Only the course's owner or deputy (matrix: take an upstream update).
create function public.upstream_baseline_set(p_package text, p_actor uuid, p_entries jsonb)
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
      removed_noticed  = coalesce((e.x ->> 'removedNoticed')::boolean, f.removed_noticed),
      taking           = case when e.x ? 'taking' then nullif(e.x -> 'taking', 'null'::jsonb) else f.taking end
      from e where f.package_id = p_package and f.file_key = e.x ->> 'key'
    returning 1)
  select count(*)::int into v_n from u;
  return v_n;
end $$;

-- upstream_takes_settle (service role): Takes whose write has finished. Landed: the bases move to what was taken.
-- Anything else (refused, failed, both versions kept with the course's own on top): the Take is let go and the
-- update is offered again (audit r1 M6). Returns how many were settled.
create function public.upstream_takes_settle(p_package text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  with t as (
    select f.file_key, f.local_path, f.taking, q.status, q.result
      from public.upstream_files f
      join public.write_queue q on q.id::text = f.taking ->> 'writeId' and q.package_id = f.package_id
     where f.package_id = p_package and f.taking is not null and q.status in ('done', 'bounced', 'refused', 'failed')
  ),
  o as (
    select t.*, (select x ->> 'outcome' from jsonb_array_elements(coalesce(t.result -> 'files', '[]'::jsonb)) x where x ->> 'path' = t.local_path limit 1) as outcome
      from t
  ),
  u as (
    update public.upstream_files f set
      upstream_version = case when o.status = 'done' and o.outcome in ('landed', 'combined') then o.taking ->> 'upstreamVersion' else f.upstream_version end,
      local_version    = case when o.status = 'done' and o.outcome = 'landed' then o.taking ->> 'localVersion' else f.local_version end,
      taking           = null
      from o where f.package_id = p_package and f.file_key = o.file_key
    returning 1)
  select count(*)::int into v_n from u;
  -- A Take whose write row is gone (its outcome can't be known): let go, so the update is offered again.
  update public.upstream_files f set taking = null
   where f.package_id = p_package and f.taking is not null
     and not exists (select 1 from public.write_queue q where q.id::text = f.taking ->> 'writeId');
  return v_n;
end $$;

-- upstream_pending (service role): this course's linked files whose original changed since their base (`changed`),
-- or is no longer published (`removed`, until said once). Database only: the original's published_files.
create function public.upstream_pending(p_package text)
returns table (file_key text, upstream_path text, local_path text, is_binary boolean, change text, upstream_version text, taking boolean)
language sql stable security definer set search_path = '' as $$
  select f.file_key, f.upstream_path, f.local_path, f.is_binary,
         case when pf.path is null then 'removed' else 'changed' end,
         case when f.is_binary then pf.blob_sha else pf.version end,
         f.taking is not null
    from public.upstream_files f
    join public.course_upstreams u on u.package_id = f.package_id
    left join public.published_files pf on pf.package_id = u.upstream_id and pf.path = f.upstream_path
   where f.package_id = p_package
     and ((pf.path is null and not f.removed_noticed)
       or (pf.path is not null and (case when f.is_binary then pf.blob_sha else pf.version end) is distinct from f.upstream_version))
   order by f.upstream_path
$$;

-- course_copies (authenticated): the courses adapted from this one and their owners, for its members (#28).
create function public.course_copies(p text)
returns table (package_id text, title text, owner_name text, adapted_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select u.package_id, pk.title, coalesce(pr.display_name, pr.github_username, 'someone'), u.adapted_at
    from public.course_upstreams u
    join public.packages pk on pk.id = u.package_id
    left join public.profiles pr on pr.id = pk.owner_id
   where u.upstream_id = p and (select public.course_role(p)) is not null
   order by u.adapted_at desc
   limit 200
$$;

revoke execute on function public.suggestion_items_refresh(text) from public, anon, authenticated;
revoke execute on function public.suggestion_send(uuid, text, text, jsonb, text[]) from public, anon, authenticated;
revoke execute on function public.suggestion_withdraw(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.suggestion_decide(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.suggestion_accepted_queued(uuid, text) from public, anon, authenticated;
revoke execute on function public.suggestion_mute(uuid, text, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.upstream_link_record(text, text, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.upstream_baseline_set(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.upstream_pending(text) from public, anon, authenticated;
revoke execute on function public.upstream_takes_settle(text) from public, anon, authenticated;
revoke execute on function public.course_copies(text) from public, anon;
grant execute on function public.suggestion_items_refresh(text) to service_role;
grant execute on function public.suggestion_send(uuid, text, text, jsonb, text[]) to service_role;
grant execute on function public.suggestion_withdraw(uuid, uuid) to service_role;
grant execute on function public.suggestion_decide(uuid, uuid, text, text, text) to service_role;
grant execute on function public.suggestion_accepted_queued(uuid, text) to service_role;
grant execute on function public.suggestion_mute(uuid, text, uuid, boolean) to service_role;
grant execute on function public.upstream_link_record(text, text, text, uuid, uuid, text, text, jsonb) to service_role;
grant execute on function public.upstream_baseline_set(text, uuid, jsonb) to service_role;
grant execute on function public.upstream_pending(text) to service_role;
grant execute on function public.upstream_takes_settle(text) to service_role;
grant execute on function public.course_copies(text) to authenticated, service_role;
