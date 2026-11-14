-- 0096: v3 courses on Discover (S3; docs/specs/v3/discover-v3.md).
--
-- WHY. Discover, the course pages /p/{id}, the feed and the sitemaps all read
-- public.discovery_courses (through discovery_course_matches, the read policy
-- discovery_course_listable and listed-courses.ts). That projection is written
-- only by discovery_refresh_package, which reads the OLD model: a listing
-- consent row (portal_registrations, written by "List publicly", which has no
-- v3 counterpart) and the package's own manifest. A v3 course has neither a
-- consent row nor a manifest that may be shown (packages.manifest is the
-- WORKING manifest: draft chapters, statuses, options). So no v3 course was
-- ever listed (adapt-suggest-update-v3.md §1).
--
-- WHAT. A published v3 course is listed from what Publish produced, nothing
-- else:
--   1. publish_runs.public_manifest: the public alembic.json Publish committed
--      (PublicManifestV3: title, licence, details, published units), stored
--      with the run's intent (so a recovered run carries it too).
--   2. discovery_v3_listable(id): v3, not archived, a recorded public copy,
--      the latest committed run's public manifest with a title and an open
--      licence, a website built at least once, and no open leak (course_watch,
--      0094). The projector asks it; the read policy checks the row the
--      projector wrote plus the live conditions (audit r1, cost).
--   3. discovery_refresh_v3(id): the course row from the public manifest
--      (title; details description / subject / level / audience; licence;
--      units' titles), the website address, the owner's name as credit, the
--      adapted-from link (course_upstreams), dates from the runs. No content
--      signal: accessibility 'unknown', completeness 0 (Alembic judges no
--      content). v3 elements are listed from shared_elements, never here.
--   4. discovery_refresh_package (0029_loop_r2c_1, verbatim) hands a v3
--      course to discovery_refresh_v3 first, so the old projector can never
--      project a v3 working manifest. Every caller (safe/bounded wrappers,
--      queue drains, rebuild) goes through it.
--   5. discovery_course_matches: the 0035 definition with the live set
--      extended by listable v3 rows (the v2 rules unchanged).
--   6. Triggers: a publish run's status or manifest, a leak opening/closing,
--      a lineage row → refresh (best effort, discovery_refresh_safe: the
--      triggering write never fails because of Discover).
-- Old (v2) listings and v3 listings coexist in the one table until the
-- cut-over (A1).
--
-- AUDIT ROUND 1 (spec §9), folded in here (not applied anywhere yet):
--   M1 "adapted from" is the original as it is listed (discovery_v3_original),
--      never the copy's own record; copies follow a change of the original.
--   M2 a failed v3 refresh takes the listing down and queues the course
--      (discovery_v3_refresh_failed, from the best-effort wrapper, the
--      deferred drain and the rebuild); the rebuild includes v3 courses.
--   L1 only listed copies are counted.  L3 a rename refreshes the owner's
--      listings (profiles trigger).  L4 the lineage trigger fires only when the
--      link changes.  L5 element rows of v3 courses are never public (+ sweep).
--   L6 an old consent row of a v3 course is not public
--      (discovery_consent_listable in the portal_registrations read policy).
--   Cost: discovery_courses.listed + publish_runs_committed index; the read
--      policy and search check only the live conditions per row.
--
-- AUDIT ROUND 2 (spec §9), folded in here too:
--   M-a copies follow what the original is now, compared with what each copy
--      shows (discovery_v3_refresh_copies), also after a failed refresh of the
--      original: discovery_v3_refresh_failed recounts its original and queues
--      the copies that show something else.
--   M-b a copy's refresh recounts its original only when the copy's listing
--      comes or goes (a cascade over N copies was O(N²)).
--   L-a the background drain's failure branches (discovery_refresh_ids,
--      discovery_flush_one; redefined verbatim + "v3" lines) take a v3 listing
--      down too, keeping the back-off.
--   L-b deleting a v3 course refreshes its copies (no FK on upstream_id).
--
-- GRANTS. New helpers closed to the API roles; discovery_course_listable and
-- discovery_element_listable keep their grants (create or replace). One new
-- policy predicate, discovery_consent_listable, is executable by anon and
-- authenticated (a read policy calls it; rpc-limits inventory updated).
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0094 (course_watch) and
-- 0095; before the worker/web code that writes publish_runs.public_manifest.
-- Courses published before this migration are listed at their next Publish
-- (their runs carry no public manifest). NOT APPLIED anywhere yet.

-- ---------------------------------------------------------------------------
-- 1. What Publish produced: the public manifest of each run.
-- ---------------------------------------------------------------------------
alter table public.publish_runs add column if not exists public_manifest jsonb
  check (public_manifest is null or (jsonb_typeof(public_manifest) = 'object' and length(public_manifest::text) <= 200000));

-- Audit r1 (cost): the latest committed run of a course, by index.
create index if not exists publish_runs_committed
  on public.publish_runs (package_id, committed_at desc nulls last, created_at desc)
  where status in ('committed', 'site-built', 'site-failed') and public_sha is not null;

-- Audit r1 (cost): true on a row the v3 projector wrote (the course passed
-- discovery_v3_listable at its last refresh; a course that no longer passes has
-- no row: the projector deletes it, and a failed refresh deletes it too, §4b).
-- Null on an old-model row (its rule is checked live, as before). Search, the
-- facets and the read policy read this flag plus the cheap live conditions
-- (archive, public copy, leak) instead of re-deriving the whole v3 rule per row.
alter table public.discovery_courses add column if not exists listed boolean;

-- ---------------------------------------------------------------------------
-- 2. Listability of a v3 course.
-- ---------------------------------------------------------------------------
create or replace function public.discovery_v3_last_run(p_package_id text)
returns table (public_manifest jsonb, committed_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select r.public_manifest, r.committed_at
  from public.publish_runs r
  where r.package_id = p_package_id
    and r.status in ('committed', 'site-built', 'site-failed')
    and r.public_sha is not null
  order by r.committed_at desc nulls last, r.created_at desc
  limit 1
$$;

create or replace function public.discovery_v3_listable(p_package_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.packages p
    cross join lateral public.discovery_v3_last_run(p.id) lr
    where p.id = p_package_id
      and p.manifest ->> 'schemaVersion' = '3'
      and p.archived_at is null
      and coalesce(p.public_repo ->> 'owner', '') <> ''
      and coalesce(p.public_repo ->> 'name', '') <> ''
      and jsonb_typeof(lr.public_manifest) = 'object'
      and btrim(coalesce(lr.public_manifest ->> 'title', '')) <> ''
      and public.discovery_open_license(lr.public_manifest ->> 'license')
      -- the website exists (built at least once)
      and exists (select 1 from public.publish_runs s
                  where s.package_id = p.id and s.status = 'site-built'
                    and coalesce(s.results -> 'site' ->> 'url', '') like 'https://%')
      -- leak pause: private-space files found in the public copy (door-c-v3)
      and not exists (select 1 from public.course_watch w
                      where w.package_id = p.id
                        and w.leak_found_at is not null and w.leak_closed_at is null)
  )
$$;

-- The read policy's predicate (also discovery_course_matches' live set).
-- v3: a row the v3 projector wrote (listed) and, live, not archived, a public
-- copy recorded, no open leak: what can change without a Publish is checked
-- here; what only a Publish changes (licence, title, website built) was
-- checked by the projector (audit r1, cost). Old model: 0025_loop_r1_2's rule,
-- unchanged.
create or replace function public.discovery_course_listable(p_package_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when p.manifest ->> 'schemaVersion' = '3' then
        p.archived_at is null
        and coalesce(p.public_repo ->> 'owner', '') <> ''
        and coalesce(p.public_repo ->> 'name', '') <> ''
        and exists (select 1 from public.discovery_courses c where c.package_id = p.id and c.listed)
        and not exists (select 1 from public.course_watch w
                        where w.package_id = p.id
                          and w.leak_found_at is not null and w.leak_closed_at is null)
      else
        p.storage = 'github'
        and p.archived_at is null
        and public.discovery_open_license(p.manifest ->> 'license')
        and coalesce(p.public_repo ->> 'owner', '') <> ''
        and coalesce(p.public_repo ->> 'name', '') <> ''
        and exists (select 1 from public.portal_registrations r
                    where r.package_id = p.id and r.owner_id = p.owner_id)
    end
    from public.packages p
    where p.id = p_package_id
  ), false)
$$;

-- Audit r1 (L6): the old "List publicly" consent row is public only for an
-- old-model course; a leftover row of a v3 course stays its owner's.
create or replace function public.discovery_consent_listable(p_package_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.packages v
                     where v.id = p_package_id and v.manifest ->> 'schemaVersion' = '3')
     and public.discovery_course_listable(p_package_id)
$$;
revoke all on function public.discovery_consent_listable(text) from public;
grant execute on function public.discovery_consent_listable(text) to anon, authenticated, service_role;

drop policy if exists "public reads listable courses" on public.portal_registrations;
create policy "public reads listable courses" on public.portal_registrations
  for select using (
    public.discovery_consent_listable(package_id)
    or public.caller_owns_package(package_id)
  );

-- Copies made by other people that are listed themselves (audit r1, L1: an
-- unlisted copy, a copy whose licence isn't open, or a leak-paused copy is not
-- counted).
create or replace function public.discovery_v3_adaptations(p_package_id text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct u.package_id)::integer
  from public.course_upstreams u
  join public.packages c on c.id = u.package_id
  join public.packages o on o.id = p_package_id
  where u.upstream_id = p_package_id
    and c.owner_id is distinct from o.owner_id
    and public.discovery_v3_listable(c.id)
$$;

-- What a copy names as its original (audit r1, M1): only what the original's
-- last Publish put on Discover — its public manifest's title, its website, its
-- owner's name — and only while the original is listed itself. Otherwise
-- nothing ("Adapted from another course"): never the copy's own record
-- (course_upstreams.upstream_title is the copy's to edit, and may be the
-- original's unpublished working title).
create or replace function public.discovery_v3_original(p_upstream_id text,
  out title text, out url text, out owner_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_repo jsonb;
begin
  if p_upstream_id is null or not public.discovery_v3_listable(p_upstream_id) then
    return;
  end if;
  select left(btrim(l.public_manifest ->> 'title'), 500) into title from public.discovery_v3_last_run(p_upstream_id) l;
  select left(nullif(btrim(coalesce(nullif(btrim(op.display_name), ''), op.github_username, '')), ''), 500), o.public_repo
    into owner_name, v_repo
  from public.packages o
  left join public.profiles op on op.id = o.owner_id
  where o.id = p_upstream_id;
  select left(s.results -> 'site' ->> 'url', 500) into url
  from public.publish_runs s
  where s.package_id = p_upstream_id and s.status = 'site-built'
    and coalesce(s.results -> 'site' ->> 'url', '') like 'https://%'
  order by s.committed_at desc nulls last, s.created_at desc
  limit 1;
  url := coalesce(url, left('https://' || lower(v_repo ->> 'owner') || '.github.io/' || (v_repo ->> 'name') || '/', 500));
end;
$$;

-- Refresh the copies whose listing shows something else of this course than
-- what it is now (title, website, owner; nothing while it isn't listed).
-- Audit r2 (M-a): compared with what each copy's listing shows, not with this
-- course's own previous row, so a copy left stale by a failed refresh of the
-- original (its row already gone) still follows; a copy that shows the right
-- thing is not touched. Copies with no v3 listing have nothing to show (they
-- read the original afresh when they are listed). Bounded: the first 20 now,
-- the rest through the pending queue (drained in the background);
-- p_pend_only queues all of them (the failure path, §4b).
create or replace function public.discovery_v3_refresh_copies(p_package_id text, p_pend_only boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text;
  v_n integer := 0;
  v_title text;
  v_url text;
  v_owner text;
begin
  if p_package_id is null
     or not exists (select 1 from public.course_upstreams u where u.upstream_id = p_package_id) then
    return;
  end if;
  select o.title, o.url, nullif(o.owner_name, '') into v_title, v_url, v_owner
  from public.discovery_v3_original(p_package_id) o;
  for v_id in
    select u.package_id from public.course_upstreams u
    join public.discovery_courses c on c.package_id = u.package_id and c.listed
    where u.upstream_id = p_package_id
      and (c.adapted_from_package_id, c.adapted_from_title, c.adapted_from_url, c.adapted_from_attribution)
          is distinct from (left(p_package_id, 200), v_title, v_url, v_owner)
    order by u.package_id
  loop
    v_n := v_n + 1;
    if v_n <= 20 and not coalesce(p_pend_only, false) then
      perform public.discovery_refresh_safe(v_id, false, '{}');
    else
      perform public.discovery_pend(v_id, false, '{}');
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The v3 projector.
-- ---------------------------------------------------------------------------
create or replace function public.discovery_refresh_v3(p_package_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg public.packages%rowtype;
  v_m jsonb;
  v_d jsonb;
  v_units jsonb;
  v_last_at timestamptz;
  v_first_at timestamptz;
  v_site text;
  v_title text;
  v_description text;
  v_audience text;
  v_discipline text;
  v_level text;
  v_license text;
  v_chapters text[];
  v_chapter_count integer;
  v_author text;
  v_context jsonb;
  v_up_id text;
  v_up_title text;
  v_up_owner text;
  v_up_url text;
  v_owner text;
  v_repo text;
  v_fingerprint text;
  v_upstream text;
  v_was_listed boolean;
begin
  if p_package_id is null then
    return;
  end if;
  -- One refresh of a package at a time, never waiting (as the v2 projector).
  if coalesce(current_setting('alembic.discovery_nolock', true), '') <> 'on'
     and not pg_catalog.pg_try_advisory_xact_lock(
       pg_catalog.hashtextextended('alembic.discovery:' || p_package_id, 0)) then
    perform public.discovery_pend(p_package_id, false, '{}');
    return;
  end if;

  -- A v3 course's shared elements are listed from shared_elements, never from
  -- the old registry: no element row of it is kept here.
  delete from public.discovery_elements where package_id = p_package_id;

  select u.upstream_id into v_upstream from public.course_upstreams u where u.package_id = p_package_id;
  -- Audit r2 (M-b): its original's count of copies changes only when this
  -- listing comes or goes, so the original is recounted only then (a recount
  -- per copy refresh made a cascade over N copies O(N²)).
  v_was_listed := exists (select 1 from public.discovery_courses c where c.package_id = p_package_id and c.listed);

  select * into v_pkg from public.packages where id = p_package_id;
  if not found or not public.discovery_v3_listable(p_package_id) then
    delete from public.discovery_courses where package_id = p_package_id;
    if v_was_listed then
      perform public.discovery_v3_recount(v_upstream);
    end if;
    -- audit r2 (M-a): every copy that still shows it follows
    perform public.discovery_v3_refresh_copies(p_package_id);
    return;
  end if;

  select l.public_manifest, l.committed_at into v_m, v_last_at from public.discovery_v3_last_run(p_package_id) l;
  select min(r.committed_at) into v_first_at
  from public.publish_runs r
  where r.package_id = p_package_id and r.status in ('committed', 'site-built', 'site-failed')
    and r.public_sha is not null;
  select s.results -> 'site' ->> 'url' into v_site
  from public.publish_runs s
  where s.package_id = p_package_id and s.status = 'site-built'
    and coalesce(s.results -> 'site' ->> 'url', '') like 'https://%'
  order by s.committed_at desc nulls last, s.created_at desc
  limit 1;

  -- Every projected text is bounded (as 0029_loop_r2c_1).
  v_d := case when jsonb_typeof(v_m -> 'details') = 'object' then v_m -> 'details' else '{}'::jsonb end;
  v_title := left(btrim(v_m ->> 'title'), 300);
  v_license := left(v_m ->> 'license', 200);
  v_description := left(btrim(case when jsonb_typeof(v_d -> 'description') = 'string' then v_d ->> 'description' else '' end), 8000);
  v_audience := left(btrim(case when jsonb_typeof(v_d -> 'audience') = 'string' then v_d ->> 'audience' else '' end), 200);
  v_discipline := left(public.discovery_facet_value(case when jsonb_typeof(v_d -> 'subject') = 'string' then v_d ->> 'subject' end), 200);
  v_level := left(public.discovery_facet_value(case when jsonb_typeof(v_d -> 'level') = 'string' then v_d ->> 'level' end), 200);

  -- The published units, in order (older public manifests: `chapters`).
  v_units := case when jsonb_typeof(v_m -> 'units') = 'array' then v_m -> 'units'
                  when jsonb_typeof(v_m -> 'chapters') = 'array' then v_m -> 'chapters'
                  else '[]'::jsonb end;
  select coalesce(array_agg(left(btrim(c ->> 'title'), 200) order by n), '{}') into v_chapters
  from jsonb_array_elements(v_units) with ordinality as t(c, n)
  where jsonb_typeof(c) = 'object' and btrim(coalesce(c ->> 'title', '')) <> '' and n <= 200;
  v_chapter_count := least(jsonb_array_length(v_units), 10000);

  -- Credit: the owner's name, as the element pages and copies credit it.
  select left(btrim(coalesce(nullif(btrim(pr.display_name), ''), pr.github_username, '')), 200) into v_author
  from public.profiles pr where pr.id = v_pkg.owner_id;
  v_context := jsonb_strip_nulls(jsonb_build_object(
    'audience', nullif(v_audience, ''),
    'instructor', nullif(v_author, '')));

  -- Adapted from (course_upstreams: the link only). Title, website and owner
  -- are the original's as it is listed, or none (audit r1, M1).
  v_up_id := v_upstream;
  select o.title, o.url, o.owner_name into v_up_title, v_up_url, v_up_owner
  from public.discovery_v3_original(v_upstream) o;

  v_owner := v_pkg.public_repo ->> 'owner';
  v_repo := v_pkg.public_repo ->> 'name';
  v_site := coalesce(v_site, 'https://' || lower(v_owner) || '.github.io/' || v_repo || '/');

  v_fingerprint := md5(row('v3', v_title, v_description, v_chapters, v_discipline, v_level, v_context,
    v_license, v_chapter_count, v_up_id, v_up_title, v_up_owner, v_up_url, v_owner, v_repo, v_site)::text);

  insert into public.discovery_courses as dc (
    package_id, title, description, keywords, chapter_titles, topics,
    discipline, level, course_context, license, accessibility_status,
    chapter_count, element_count, adapted_from_package_id, adapted_from_title,
    adapted_from_url, adapted_from_attribution, adaptation_count,
    public_repo_url, site_url, listed_at, updated_at, completeness,
    fingerprint, search_text, search_vector, listed
  ) values (
    p_package_id, v_title, v_description, '{}', v_chapters, '{}',
    v_discipline, v_level, v_context, v_license, 'unknown',
    v_chapter_count, 0, left(v_up_id, 200), v_up_title, v_up_url, nullif(v_up_owner, ''),
    public.discovery_v3_adaptations(p_package_id),
    'https://github.com/' || v_owner || '/' || v_repo,
    v_site,
    least(coalesce(v_first_at, now()), now()),
    least(coalesce(v_last_at, now()), now()),
    0, v_fingerprint,
    left(concat_ws(' ', v_title, array_to_string(v_chapters, ' '), v_discipline, v_level, nullif(v_audience, '')), 4000),
    setweight(to_tsvector('english', v_title), 'A')
      || setweight(to_tsvector('english', concat_ws(' ', array_to_string(v_chapters, ' '), v_discipline, v_level)), 'B')
      || setweight(to_tsvector('english', concat_ws(' ', v_description, nullif(v_audience, ''), nullif(v_author, ''))), 'C'),
    true
  )
  on conflict (package_id) do update set
    title = excluded.title,
    description = excluded.description,
    keywords = excluded.keywords,
    chapter_titles = excluded.chapter_titles,
    topics = excluded.topics,
    discipline = excluded.discipline,
    level = excluded.level,
    course_context = excluded.course_context,
    license = excluded.license,
    accessibility_status = excluded.accessibility_status,
    chapter_count = excluded.chapter_count,
    element_count = excluded.element_count,
    adapted_from_package_id = excluded.adapted_from_package_id,
    adapted_from_title = excluded.adapted_from_title,
    adapted_from_url = excluded.adapted_from_url,
    adapted_from_attribution = excluded.adapted_from_attribution,
    adaptation_count = excluded.adaptation_count,
    public_repo_url = excluded.public_repo_url,
    site_url = excluded.site_url,
    listed_at = excluded.listed_at,
    updated_at = excluded.updated_at,
    completeness = excluded.completeness,
    fingerprint = excluded.fingerprint,
    search_text = excluded.search_text,
    search_vector = excluded.search_vector,
    listed = excluded.listed,
    projected_at = now()
  where (dc.fingerprint, dc.adaptation_count, dc.listed_at, dc.updated_at, dc.element_count, dc.completeness, dc.listed)
    is distinct from
        (excluded.fingerprint, excluded.adaptation_count, excluded.listed_at, excluded.updated_at, excluded.element_count, excluded.completeness, excluded.listed);

  if not v_was_listed then
    perform public.discovery_v3_recount(v_upstream);
  end if;

  -- audit r1 (M1) / r2 (M-a): copies that show something else of it follow
  perform public.discovery_v3_refresh_copies(p_package_id);
end;
$$;

-- The original's count of published copies, after a copy's listing changed.
create or replace function public.discovery_v3_recount(p_upstream_id text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.discovery_courses c
     set adaptation_count = public.discovery_v3_adaptations(c.package_id), projected_at = now()
   where c.package_id = p_upstream_id
     and exists (select 1 from public.packages p where p.id = c.package_id and p.manifest ->> 'schemaVersion' = '3')
     and c.adaptation_count is distinct from public.discovery_v3_adaptations(c.package_id)
$$;

-- ---------------------------------------------------------------------------
-- 4. The projector entry point (0029_loop_r2c_1 definition, verbatim, with
--    one addition marked "v3"): a v3 course goes to its own projector, so the
--    old projector never reads a v3 working manifest.
-- ---------------------------------------------------------------------------
create or replace function public.discovery_refresh_package(
  p_package_id text,
  p_content_changed boolean default false,
  p_doc_ids text[] default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg public.packages%rowtype;
  v_reg public.portal_registrations%rowtype;
  v_m jsonb;
  v_live boolean;
  v_course_listed boolean;
  v_title text;
  v_description text;
  v_keywords text[];
  v_chapters text[];
  v_topics text[];
  v_discipline text;
  v_level text;
  v_context jsonb;
  v_license text;
  v_a11y text;
  v_chapter_count integer;
  v_element_count integer;
  v_concepts text;
  v_completeness real;
  v_fingerprint text;
  v_owner text;
  v_repo text;
  v_identity text;
  v_content_at timestamptz;
  v_updated_at timestamptz;
begin
  if p_package_id is null then
    return;
  end if;

  -- v3 (0096): a v3 course is listed from what its Publish produced only.
  if exists (select 1 from public.packages v3
             where v3.id = p_package_id and v3.manifest ->> 'schemaVersion' = '3') then
    perform public.discovery_refresh_v3(p_package_id);
    return;
  end if;

  -- r2c (L-D2): one refresh of a package at a time. Never wait (no deadlock,
  -- no write stalled behind a projector): a refresh that cannot take the lock
  -- is queued and drained later. Re-entrant within one transaction. A rebuild
  -- (one transaction over every package) skips it: transaction-level locks
  -- are held to the end, and thousands would exhaust the shared lock table.
  if coalesce(current_setting('alembic.discovery_nolock', true), '') <> 'on'
     and not pg_catalog.pg_try_advisory_xact_lock(
       pg_catalog.hashtextextended('alembic.discovery:' || p_package_id, 0)) then
    perform public.discovery_pend(p_package_id, p_content_changed, p_doc_ids);
    return;
  end if;

  select * into v_pkg from public.packages where id = p_package_id;
  if not found then
    delete from public.discovery_courses where package_id = p_package_id;
    delete from public.discovery_elements where package_id = p_package_id;
    return;
  end if;
  v_m := coalesce(v_pkg.manifest, '{}'::jsonb);
  v_live := v_pkg.storage = 'github' and v_pkg.archived_at is null;
  v_course_listed := public.discovery_course_listable(p_package_id);

  -- r2c (H-D1): every projected text is bounded.
  v_title := left(coalesce(nullif(btrim(v_m ->> 'title'), ''), v_pkg.title), 300);
  v_license := left(coalesce(v_m ->> 'license', ''), 200);
  v_discipline := left(public.discovery_facet_value(v_m ->> 'discipline'), 200);
  v_level := left(public.discovery_facet_value(v_m -> 'courseContext' ->> 'level'), 200);

  -- ---- elements -----------------------------------------------------------
  -- r2c (M-D1): probe the documents primary key per projection row (a scalar
  -- subquery stays a per-row index probe; the NOT EXISTS form was planned as
  -- a nested-loop anti-join over unanalysed rows — quadratic).
  delete from public.discovery_elements e
  where e.package_id = p_package_id
    -- r2c (M-D1): a hashed set, not a linear `= any (array)` per row.
    and (p_doc_ids is null or e.doc_id in (select unnest(p_doc_ids)))
    and not coalesce((
      select v_live
        and d.package_id = p_package_id
        and d.discoverable
        and not d.tombstoned
        and d.repo = 'public'
        and d.space not in ('private', 'current')
      from public.documents d
      where d.doc_id = e.doc_id
    ), false);

  if v_live then
    insert into public.discovery_elements as de (
      doc_id, package_id, repo, space, kind, permalink_class, path, title,
      description, alt_text, tags, license, package_title, discipline, level,
      course_listed, adapted_from_doc_id, adaptation_count, described,
      listed_at, updated_at, completeness, fingerprint, search_text,
      search_vector
    )
    select
      y.doc_id, y.package_id, y.repo, y.space, y.kind, y.permalink_class,
      y.path, y.title, y.description, y.alt_text, y.tags, y.license, v_title,
      v_discipline, v_level, v_course_listed, y.adapted_from, y.adaptations,
      y.described, y.listed_at, y.updated_at, y.completeness, y.fingerprint,
      left(concat_ws(' ', y.title, array_to_string(y.tags, ' '), y.file_name), 2000),
      setweight(to_tsvector('english', y.title), 'A')
        || setweight(to_tsvector('english', array_to_string(y.tags, ' ')), 'B')
        || setweight(to_tsvector('english', concat_ws(' ',
             y.description, y.alt_text, y.file_name, v_title, v_discipline, y.kind)), 'C')
    from (
      select x.*,
        -- loop r2 (NEW-2): never a future timestamp, whatever a base row holds.
        least(x.registered_at, now()) as listed_at,
        least(coalesce(x.content_changed_at, x.registered_at), now()) as updated_at
      from (
        select
          d.doc_id, d.package_id, d.repo, d.space, d.kind, d.permalink_class,
          d.path, d.registered_at, d.content_changed_at, d.adapted_from,
          c.description, c.alt_text, c.tags, c.file_name,
          left(coalesce(c.description, c.alt_text, c.file_name), 200) as title,
          coalesce(left(nullif(btrim(d.license), ''), 200), v_license) as license,
          (c.description is not null or c.alt_text is not null) as described,
          -- security loop r1 (M2, 0025_2): distinct OTHER educators whose copy
          -- lives in a published, non-archived package.
          (select count(distinct ap.owner_id)::integer
             from public.documents a
             join public.packages ap on ap.id = a.package_id
            where a.adapted_from = d.doc_id and a.package_id <> d.package_id
              and not a.tombstoned
              and ap.storage = 'github' and ap.archived_at is null
              and ap.owner_id <> v_pkg.owner_id) as adaptations,
          ((case when coalesce(array_length(regexp_split_to_array(coalesce(c.description, ''), '\s+'), 1), 0) >= 3
                 and c.description is not null then 1 else 0 end)
            + (case when coalesce(cardinality(d.tags), 0) >= 1 then 1 else 0 end)
            + (case when nullif(btrim(d.license), '') is not null
                      or public.discovery_open_license(v_license) then 1 else 0 end)
          )::real / 3 as completeness,
          -- Covers every input of title, description, alt_text, tags, license,
          -- described, completeness, package_title, discipline, level,
          -- search_text and search_vector (plus the content hash). r2c: the
          -- 'r2c' salt makes the closing rebuild rewrite every row under the caps.
          md5(row('r2c', d.path, d.space, d.kind, d.permalink_class, d.description,
            d.alt_text, coalesce(d.tags, '{}'), coalesce(nullif(btrim(d.license), ''), v_license),
            d.source_hash, v_title, v_discipline, v_level)::text) as fingerprint
        from public.documents d
        -- r2c (H-D1): the bounded texts, computed once per row.
        cross join lateral (
          select
            left(nullif(btrim(d.description), ''), 4000) as description,
            left(nullif(btrim(d.alt_text), ''), 2000) as alt_text,
            (select coalesce(array_agg(left(t, 100) order by n), '{}')
               from unnest(coalesce(d.tags, '{}')) with ordinality as u(t, n)
              where n <= 64) as tags,
            left(regexp_replace(d.path, '^.*/', ''), 300) as file_name
        ) c
        where d.package_id = p_package_id
          and (p_doc_ids is null or d.doc_id in (select unnest(p_doc_ids)))
          and d.discoverable
          and not d.tombstoned
          and d.repo = 'public'
          and d.space not in ('private', 'current')
      ) x
    ) y
    -- r2c (M-D1): an unchanged row is skipped BEFORE its tsvectors are built
    -- (the conflict guard below stays as the belt).
    where not coalesce((
      select (de2.fingerprint, de2.package_id, de2.repo, de2.course_listed,
              de2.adapted_from_doc_id, de2.adaptation_count, de2.described,
              de2.completeness, de2.listed_at, de2.updated_at)
        is not distinct from
             (y.fingerprint, y.package_id, y.repo, v_course_listed,
              y.adapted_from, y.adaptations, y.described,
              y.completeness, y.listed_at, y.updated_at)
      from public.discovery_elements de2
      where de2.doc_id = y.doc_id
    ), false)
    on conflict (doc_id) do update set
      package_id = excluded.package_id,
      repo = excluded.repo,
      space = excluded.space,
      kind = excluded.kind,
      permalink_class = excluded.permalink_class,
      path = excluded.path,
      title = excluded.title,
      description = excluded.description,
      alt_text = excluded.alt_text,
      tags = excluded.tags,
      license = excluded.license,
      package_title = excluded.package_title,
      discipline = excluded.discipline,
      level = excluded.level,
      course_listed = excluded.course_listed,
      adapted_from_doc_id = excluded.adapted_from_doc_id,
      adaptation_count = excluded.adaptation_count,
      described = excluded.described,
      listed_at = excluded.listed_at,
      updated_at = excluded.updated_at,
      completeness = excluded.completeness,
      fingerprint = excluded.fingerprint,
      search_text = excluded.search_text,
      search_vector = excluded.search_vector,
      projected_at = now()
    -- Skip unchanged rows: the fingerprint plus every projected column it does
    -- not cover.
    where (de.fingerprint, de.package_id, de.repo, de.course_listed,
           de.adapted_from_doc_id, de.adaptation_count, de.described,
           de.completeness, de.listed_at, de.updated_at)
      is distinct from
          (excluded.fingerprint, excluded.package_id, excluded.repo, excluded.course_listed,
           excluded.adapted_from_doc_id, excluded.adaptation_count, excluded.described,
           excluded.completeness, excluded.listed_at, excluded.updated_at);
  end if;

  -- ---- course -------------------------------------------------------------
  if not v_course_listed then
    delete from public.discovery_courses where package_id = p_package_id;
    return;
  end if;

  select * into v_reg from public.portal_registrations where package_id = p_package_id;

  -- r2c (H-D1): bounded.
  v_description := left(btrim(coalesce(v_m ->> 'description', '')), 8000);
  select coalesce(array_agg(k order by n), '{}') into v_keywords
  from (
    select left(btrim(k), 80) as k, n
    from jsonb_array_elements_text(
      case when jsonb_typeof(v_m -> 'keywords') = 'array' then v_m -> 'keywords' else '[]'::jsonb end
    ) with ordinality as t(k, n)
  ) s
  where k <> '' and n <= 50;

  select coalesce(array_agg(left(btrim(c ->> 'title'), 200) order by n), '{}') into v_chapters
  from jsonb_array_elements(
    case when jsonb_typeof(v_m -> 'chapters') = 'array' then v_m -> 'chapters' else '[]'::jsonb end
  ) with ordinality as t(c, n)
  where btrim(coalesce(c ->> 'title', '')) <> ''
    and n <= 200; -- r2c (H-D1)
  -- A package without `chapters` is one implicit chapter (manifest.ts).
  v_chapter_count := greatest(coalesce(
    case when jsonb_typeof(v_m -> 'chapters') = 'array'
         then jsonb_array_length(v_m -> 'chapters') end, 0), 1);

  -- The course concept map (public repo; current path, then the legacy one).
  -- r2c (H-D1): only the head of the file can hold the ≤ 40 headings read.
  select left(f.content, 500000) into v_concepts
  from public.sandbox_files f
  where f.package_id = p_package_id
    and f.repo = 'public'
    and f.path in ('concepts/course.md', 'metadata/course.md')
  order by (f.path = 'concepts/course.md') desc
  limit 1;
  v_topics := public.discovery_headings(v_concepts);

  select coalesce(jsonb_object_agg(k, left(btrim(v), 200)), '{}'::jsonb) into v_context
  from jsonb_each_text(
    case when jsonb_typeof(v_m -> 'courseContext') = 'object' then v_m -> 'courseContext' else '{}'::jsonb end
  ) as t(k, v)
  where k in ('courseName', 'level', 'institutionType', 'instructor', 'courseNumber', 'department')
    and btrim(v) <> '';

  -- security loop r1 (M2, 0025_2): the server-recorded check
  -- (packages.a11y_status, service role only), never the manifest field.
  v_a11y := coalesce(v_pkg.a11y_status, 'unknown');
  if v_a11y not in ('pass', 'warn', 'fail', 'unknown') then
    v_a11y := 'unknown';
  end if;

  select count(*)::integer into v_element_count
  from public.discovery_elements where package_id = p_package_id;

  v_completeness := (
      (case when coalesce(array_length(regexp_split_to_array(v_description, '\s+'), 1), 0) >= 15
             and v_description <> '' then 1 else 0 end)
    + (case when cardinality(v_keywords) >= 3 then 1 else 0 end)
    + (case when v_level is not null then 1 else 0 end)
    + (case when v_discipline is not null then 1 else 0 end)
    + (case when cardinality(v_topics) > 0 or v_chapter_count >= 2 then 1 else 0 end)
  )::real / 5;

  v_identity := concat_ws(' ', v_context ->> 'courseName', v_context ->> 'courseNumber',
    v_context ->> 'department', v_context ->> 'institutionType', v_context ->> 'instructor');

  -- security loop r1 (M2, 0025_2): the repository the publish path recorded
  -- (packages.public_repo, service role only), never manifest.publicRepo.
  v_owner := v_pkg.public_repo ->> 'owner';
  v_repo := v_pkg.public_repo ->> 'name';

  -- Covers every listing column except element_count, adaptation_count,
  -- completeness and the timestamps (those are in the upsert guard).
  v_fingerprint := md5(row('r2c', v_title, v_description, v_keywords, v_chapters, v_topics,
    v_discipline, v_level, v_context, v_license, v_a11y, v_chapter_count,
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'packageId'), ''), 200),
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'title'), ''), 500),
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'url'), ''), 500),
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'attribution'), ''), 500),
    v_owner, v_repo)::text);

  select max(d.content_changed_at) into v_content_at
  from public.documents d
  where d.package_id = p_package_id
    and d.repo = 'public'
    and d.space not in ('private', 'current');
  -- greatest() ignores nulls.
  -- loop r2 (NEW-2): never a future timestamp, whatever a base row holds.
  v_updated_at := least(greatest(v_reg.registered_at, v_pkg.listing_changed_at, v_content_at), now());

  insert into public.discovery_courses as dc (
    package_id, title, description, keywords, chapter_titles, topics,
    discipline, level, course_context, license, accessibility_status,
    chapter_count, element_count, adapted_from_package_id, adapted_from_title,
    adapted_from_url, adapted_from_attribution, adaptation_count,
    public_repo_url, site_url, listed_at, updated_at, completeness,
    fingerprint, search_text, search_vector
  ) values (
    p_package_id, v_title, v_description, v_keywords, v_chapters, v_topics,
    v_discipline, v_level, v_context, v_license, v_a11y,
    v_chapter_count, v_element_count,
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'packageId'), ''), 200),
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'title'), ''), 500),
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'url'), ''), 500),
    left(nullif(btrim(v_m -> 'adaptedFrom' ->> 'attribution'), ''), 500),
    public.discovery_course_adaptations(p_package_id),
    'https://github.com/' || v_owner || '/' || v_repo,
    'https://' || v_owner || '.github.io/' || v_repo || '/',
    least(v_reg.registered_at, now()),
    v_updated_at,
    v_completeness, v_fingerprint,
    left(concat_ws(' ', v_title, array_to_string(v_keywords, ' '),
      array_to_string(v_chapters, ' '), array_to_string(v_topics, ' ')), 4000),
    setweight(to_tsvector('english', v_title), 'A')
      || setweight(to_tsvector('english', concat_ws(' ', array_to_string(v_keywords, ' '),
           array_to_string(v_chapters, ' '), array_to_string(v_topics, ' '))), 'B')
      || setweight(to_tsvector('english', concat_ws(' ', v_description, v_discipline,
           v_level, v_identity)), 'C')
  )
  on conflict (package_id) do update set
    title = excluded.title,
    description = excluded.description,
    keywords = excluded.keywords,
    chapter_titles = excluded.chapter_titles,
    topics = excluded.topics,
    discipline = excluded.discipline,
    level = excluded.level,
    course_context = excluded.course_context,
    license = excluded.license,
    accessibility_status = excluded.accessibility_status,
    chapter_count = excluded.chapter_count,
    element_count = excluded.element_count,
    adapted_from_package_id = excluded.adapted_from_package_id,
    adapted_from_title = excluded.adapted_from_title,
    adapted_from_url = excluded.adapted_from_url,
    adapted_from_attribution = excluded.adapted_from_attribution,
    adaptation_count = excluded.adaptation_count,
    public_repo_url = excluded.public_repo_url,
    site_url = excluded.site_url,
    listed_at = excluded.listed_at,
    updated_at = excluded.updated_at,
    completeness = excluded.completeness,
    fingerprint = excluded.fingerprint,
    search_text = excluded.search_text,
    search_vector = excluded.search_vector,
    projected_at = now()
  where (dc.fingerprint, dc.element_count, dc.adaptation_count, dc.completeness,
         dc.listed_at, dc.updated_at)
    is distinct from
        (excluded.fingerprint, excluded.element_count, excluded.adaptation_count,
         excluded.completeness, excluded.listed_at, excluded.updated_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4b. Repair (audit r1, M2). A v3 refresh that fails (best effort: the write
--     that triggered it still commits) takes the course's listing down — never
--     an out-of-date listing (a licence closed, a chapter withdrawn) — and
--     queues the course in discovery_pending, so the existing drain
--     (discovery_flush_pending, pg_cron) projects it again. The best-effort
--     wrapper and the deferred drain (0029_loop_r2c_1, verbatim, one line
--     each marked "v3") call it; a full rebuild includes every v3 course with
--     a committed Publish.
-- ---------------------------------------------------------------------------
create or replace function public.discovery_v3_refresh_failed(p_package_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_package_id is null or not exists (select 1 from public.packages v
       where v.id = p_package_id and v.manifest ->> 'schemaVersion' = '3') then
    return;
  end if;
  delete from public.discovery_courses where package_id = p_package_id;
  perform public.discovery_pend(p_package_id, false, '{}');
  -- Audit r2 (M-a): what the rest of Discover shows of it follows too. Its
  -- original's count (this listing is gone), and its copies that show
  -- something else of it than it is now (queued: the drain refreshes them).
  -- Best effort, each on its own: the listing is down and queued either way.
  begin
    perform public.discovery_v3_recount((select u.upstream_id from public.course_upstreams u where u.package_id = p_package_id));
  exception when others then
    raise warning 'discovery: could not recount the original of %: %', p_package_id, sqlerrm;
  end;
  begin
    perform public.discovery_v3_refresh_copies(p_package_id, true);
  exception when others then
    -- comparing failed: queue every copy
    perform public.discovery_pend(u.package_id, false, '{}')
    from public.course_upstreams u where u.upstream_id = p_package_id;
  end;
exception when others then
  raise warning 'discovery: could not queue the v3 refresh of %: %', p_package_id, sqlerrm;
end;
$$;

create or replace function public.discovery_refresh_safe(
  p_package_id text,
  p_content_changed boolean default false,
  p_doc_ids text[] default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_package_id is null then
    return;
  end if;
  if coalesce(current_setting('alembic.discovery_defer', true), '') = 'on' then
    begin
      insert into public.discovery_refresh_queue as q (txid, package_id, content, doc_ids)
      values (txid_current(), p_package_id, coalesce(p_content_changed, false), p_doc_ids)
      on conflict (txid, package_id) do update set
        content = q.content or excluded.content,
        doc_ids = case
          when q.doc_ids is null or excluded.doc_ids is null then null
          else array(select distinct u from unnest(q.doc_ids || excluded.doc_ids) as u order by u)
        end;
      return;
    exception when others then
      raise warning 'discovery: could not defer the refresh of %: %', p_package_id, sqlerrm;
      -- fall through: refresh now
    end;
  end if;
  begin
    perform public.discovery_refresh_bounded(p_package_id, p_content_changed, p_doc_ids);
  exception
    when query_canceled then
      perform set_config('alembic.discovery_cancelled', 'on', true);
      perform public.discovery_pend(p_package_id, p_content_changed, p_doc_ids);
      perform public.discovery_v3_refresh_failed(p_package_id); -- v3
      raise warning 'discovery: refresh of % cancelled; queued', p_package_id;
    when others then
      raise warning 'discovery: refresh of % failed: %', p_package_id, sqlerrm;
      perform public.discovery_v3_refresh_failed(p_package_id); -- v3
  end;
end;
$$;

create or replace function public.discovery_drain_queue()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_n integer := 0;
begin
  if txid_current_if_assigned() is null then
    return 0; -- nothing written, so nothing queued
  end if;
  for r in
    with q as (
      delete from public.discovery_refresh_queue
      where txid = txid_current()
      returning package_id, content, doc_ids
    )
    select * from q order by package_id
  loop
    begin
      perform public.discovery_refresh_bounded(r.package_id, r.content, r.doc_ids);
    exception
      when query_canceled then
        perform set_config('alembic.discovery_cancelled', 'on', true);
        perform public.discovery_pend(r.package_id, r.content, r.doc_ids);
        perform public.discovery_v3_refresh_failed(r.package_id); -- v3
        raise warning 'discovery: refresh of % cancelled; queued', r.package_id;
      when others then
        raise warning 'discovery: refresh of % failed: %', r.package_id, sqlerrm;
        perform public.discovery_v3_refresh_failed(r.package_id); -- v3
    end;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4b'. The background drain's own failure paths (audit r2, L-a). The drain
--     (discovery_flush_one, through discovery_refresh_ids for a scoped entry)
--     catches a failed refresh and backs off, but left a v3 listing as it was
--     (a licence closed, a chapter withdrawn, an original gone, still shown).
--     Each failure branch now also takes the v3 listing down
--     (discovery_v3_refresh_failed: a no-op for an old-model course; its
--     re-queue merges into the entry being drained without resetting the
--     back-off: discovery_pend). discovery_refresh_ids (0031_loop_r4b_1 §4)
--     and discovery_flush_one (0033_loop_r5_1, its latest definition),
--     verbatim, with the lines marked "v3".
-- ---------------------------------------------------------------------------
create or replace function public.discovery_refresh_ids(
  p_package_id text,
  p_content boolean,
  p_doc_ids text[],
  p_deadline timestamptz,
  out ok boolean,
  out left_ids text[],
  out error text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_i integer := 0;
  v_n integer := coalesce(cardinality(p_doc_ids), 0);
begin
  ok := true;
  left_ids := '{}';
  error := null;
  begin
    perform public.discovery_refresh_package(p_package_id, p_content, coalesce(p_doc_ids, '{}'));
    return;
  exception when others then
    error := left(sqlerrm, 500);
    perform public.discovery_v3_refresh_failed(p_package_id); -- v3
  end;
  if v_n = 0 then
    ok := false;
    return;
  end if;
  -- one id at a time: what refreshes is done, what fails stays
  while v_i < v_n loop
    v_i := v_i + 1;
    if pg_catalog.clock_timestamp() >= p_deadline then
      left_ids := left_ids || p_doc_ids[v_i:v_n];
      exit;
    end if;
    begin
      perform public.discovery_refresh_package(p_package_id, p_content, array[p_doc_ids[v_i]]);
    exception when others then
      left_ids := left_ids || p_doc_ids[v_i];
      error := left(sqlerrm, 500);
    end;
  end loop;
  ok := cardinality(left_ids) = 0;
end;
$$;

create or replace function public.discovery_flush_one(
  p_package_id text,
  p_budget interval default interval '2 seconds'
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q public.discovery_pending%rowtype;
  v_start timestamptz := clock_timestamp();
  v_deadline timestamptz;
  v_chunk text[];
  v_last text;
  v_failed text[] := '{}';
  v_err text;
  v_r record;
  -- r5: this drain already counted its failure (attempts + 1, back-off set)
  v_bumped boolean := false;
begin
  v_deadline := v_start + coalesce(p_budget, interval '2 seconds');
  -- r3c (M3-1): the package's projector lock, up front and without waiting.
  -- Held, the chunks below take it re-entrantly and can never queue into this
  -- entry; not available (another refresh of this package is running), the
  -- entry is left exactly as it is for the next drain.
  if coalesce(current_setting('alembic.discovery_nolock', true), '') <> 'on'
     and not public.discovery_try_lock(p_package_id) then
    return false;
  end if;

  select * into v_q from public.discovery_pending
  where package_id = p_package_id
  for update skip locked;
  if not found then
    return not exists (select 1 from public.discovery_pending where package_id = p_package_id);
  end if;
  -- r3c (M3-2): an entry that failed waits out its back-off (r4b: new work
  -- merged into it cleared next_attempt_at — discovery_pend).
  if v_q.next_attempt_at is not null and v_q.next_attempt_at > now() then
    return false;
  end if;

  begin
    -- r4b: chunks an earlier whole drain set aside, id by id
    if v_q.held_doc_ids is not null then
      select * into v_r from public.discovery_refresh_ids(p_package_id, v_q.content, v_q.held_doc_ids, v_deadline);
      if not v_r.ok then
        -- r5 (P5.A.1.w): record what is still held and the failure, then FALL
        -- THROUGH to the entry's own work (it used to stop here, for good)
        update public.discovery_pending
        set held_doc_ids = nullif(v_r.left_ids, '{}'),
            attempts = attempts + 1,
            last_error = v_r.error,
            next_attempt_at = now() + least(interval '1 minute' * power(2, least(attempts, 10)), interval '1 hour'),
            drained_at = clock_timestamp()
        where package_id = p_package_id;
        v_bumped := true;
      else
        update public.discovery_pending set held_doc_ids = null where package_id = p_package_id;
      end if;
    end if;

    if v_q.doc_ids is not null then
      -- a scoped entry: one refresh; r4b: split id by id when it fails
      select * into v_r from public.discovery_refresh_ids(p_package_id, v_q.content, v_q.doc_ids, v_deadline);
      if v_r.ok and not exists (select 1 from public.discovery_pending
                                where package_id = p_package_id and held_doc_ids is not null) then
        delete from public.discovery_pending where package_id = p_package_id;
        return not exists (select 1 from public.discovery_pending where package_id = p_package_id);
      end if;
      -- r5: what is owed = the ids that failed (or the deadline left) plus the
      -- held ids still failing; one failure per drain
      update public.discovery_pending
      set doc_ids = array(select distinct u from unnest(v_r.left_ids || coalesce(held_doc_ids, '{}')) as u order by u),
          held_doc_ids = null,
          attempts = attempts + (case when v_bumped or v_r.ok then 0 else 1 end),
          last_error = coalesce(v_r.error, last_error),
          next_attempt_at = case when v_bumped or v_r.ok then next_attempt_at
            else now() + least(interval '1 minute' * power(2, least(attempts, 10)), interval '1 hour') end,
          drained_at = clock_timestamp()
      where package_id = p_package_id;
      return false;
    end if;

    v_last := v_q.cursor_doc_id;
    loop
      select array_agg(i order by i) into v_chunk
      from (
        select i from (
          select d.doc_id as i from public.documents d where d.package_id = p_package_id
          union
          select e.doc_id from public.discovery_elements e where e.package_id = p_package_id
        ) u
        where v_last is null or i > v_last
        order by i
        limit 1000
      ) s;
      exit when v_chunk is null;
      -- r4b: each chunk in its own sub-transaction; a chunk that fails is set
      -- aside (retried id by id later) and the drain moves on
      begin
        perform public.discovery_refresh_package(p_package_id, v_q.content, v_chunk);
      exception when others then
        v_failed := v_failed || v_chunk;
        v_err := left(sqlerrm, 500);
        perform public.discovery_v3_refresh_failed(p_package_id); -- v3
      end;
      v_last := v_chunk[cardinality(v_chunk)];
      if clock_timestamp() >= v_deadline then
        update public.discovery_pending
        set cursor_doc_id = v_last,
            drained_at = clock_timestamp(),
            held_doc_ids = case when cardinality(v_failed) > 0
              then array(select distinct u from unnest(coalesce(held_doc_ids, '{}') || v_failed) as u order by u)
              else held_doc_ids end,
            attempts = attempts + (case when v_err is null or v_bumped then 0 else 1 end),
            last_error = coalesce(v_err, last_error),
            next_attempt_at = case when v_err is null or v_bumped then next_attempt_at
              else now() + least(interval '1 minute' * power(2, least(attempts, 10)), interval '1 hour') end
        where package_id = p_package_id;
        return false;
      end if;
    end loop;
    -- every element done: the course row (element_count) last — r4b: in its
    -- own sub-transaction, so a failure keeps this pass's chunks and the cursor
    begin
      perform public.discovery_refresh_package(p_package_id, v_q.content, '{}');
    exception when others then
      perform public.discovery_v3_refresh_failed(p_package_id); -- v3
      update public.discovery_pending
      set cursor_doc_id = v_last,
          held_doc_ids = case when cardinality(v_failed) > 0
            then array(select distinct u from unnest(coalesce(held_doc_ids, '{}') || v_failed) as u order by u)
            else held_doc_ids end,
          attempts = attempts + (case when v_bumped then 0 else 1 end),
          last_error = left(sqlerrm, 500),
          next_attempt_at = case when v_bumped then next_attempt_at
            else now() + least(interval '1 minute' * power(2, least(attempts, 10)), interval '1 hour') end,
          drained_at = clock_timestamp()
      where package_id = p_package_id;
      return false;
    end;
    if cardinality(v_failed) > 0
       or exists (select 1 from public.discovery_pending
                  where package_id = p_package_id and held_doc_ids is not null) then
      -- r4b: what is left is exactly the ids whose chunks failed — a scoped
      -- entry; r5: and the held ids still failing
      update public.discovery_pending
      set doc_ids = array(select distinct u from unnest(coalesce(held_doc_ids, '{}') || v_failed) as u order by u),
          held_doc_ids = null,
          cursor_doc_id = null,
          attempts = attempts + (case when v_bumped then 0 else 1 end),
          last_error = coalesce(v_err, last_error),
          next_attempt_at = case when v_bumped then next_attempt_at
            else now() + least(interval '1 minute' * power(2, least(attempts, 10)), interval '1 hour') end,
          drained_at = clock_timestamp()
      where package_id = p_package_id;
      return false;
    end if;
    delete from public.discovery_pending where package_id = p_package_id;
    return not exists (select 1 from public.discovery_pending where package_id = p_package_id);
  exception when others then
    perform public.discovery_v3_refresh_failed(p_package_id); -- v3
    update public.discovery_pending
    set attempts = attempts + 1,
        last_error = left(sqlerrm, 500),
        -- r3c (M3-2): back off 1, 2, 4 … minutes, at most an hour
        next_attempt_at = now() + least(interval '1 minute' * power(2, least(attempts, 10)), interval '1 hour'),
        drained_at = clock_timestamp()
    where package_id = p_package_id;
    raise warning 'discovery: pending refresh of % failed: %', p_package_id, sqlerrm;
    return false;
  end;
end;
$$;

-- 0029_loop_r2c_1 §6, with v3 courses with a committed Publish among the
-- candidates (and a failed one queued, as above). Marked "v3".
create or replace function public.discovery_rebuild_report()
returns table (package_id text, ok boolean, error text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  perform set_config('alembic.discovery_nolock', 'on', true);
  delete from public.discovery_courses c where not public.discovery_course_listable(c.package_id);
  delete from public.discovery_elements e where not public.discovery_element_listable(e.doc_id);
  for v_id in
    select p.id
    from public.packages p
    where (p.storage = 'github'
      and p.archived_at is null
      and (
        exists (select 1 from public.portal_registrations r where r.package_id = p.id)
        or exists (select 1 from public.documents d where d.package_id = p.id and d.discoverable)
      ))
      -- v3: every course with a committed Publish
      or (p.manifest ->> 'schemaVersion' = '3'
          and p.archived_at is null
          and exists (select 1 from public.publish_runs r
                      where r.package_id = p.id and r.status in ('committed', 'site-built', 'site-failed')
                        and r.public_sha is not null))
    order by p.id
  loop
    begin
      perform public.discovery_refresh_package(v_id, false);
      delete from public.discovery_pending q where q.package_id = v_id;
      package_id := v_id; ok := true; error := null;
    exception when others then
      raise warning 'discovery: rebuild of % failed: %', v_id, sqlerrm;
      perform public.discovery_v3_refresh_failed(v_id); -- v3
      package_id := v_id; ok := false; error := left(sqlerrm, 500);
    end;
    return next;
  end loop;
  -- what is left pending belongs to packages that are no longer candidates
  delete from public.discovery_pending q
  where not exists (select 1 from public.packages p where p.id = q.package_id);
  perform set_config('alembic.discovery_nolock', 'off', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 4c. Old element rows of a v3 course are never public (audit r1, L5): a v3
--     course's shared figures and sections are listed from shared_elements.
--     discovery_element_listable (0022) and discovery_element_matches (0035),
--     verbatim with one line each marked "v3"; and a one-time sweep.
-- ---------------------------------------------------------------------------
create or replace function public.discovery_element_listable(p_doc_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.documents d
    join public.packages p on p.id = d.package_id
    where d.doc_id = p_doc_id
      and d.discoverable
      and not d.tombstoned
      and d.repo = 'public'
      and d.space not in ('private', 'current')
      and p.storage = 'github'
      and p.archived_at is null
      and coalesce(p.manifest ->> 'schemaVersion', '') <> '3' -- v3
  )
$$;

-- (load pg_trgm so its setting below is known, as 0035)
select extensions.similarity('a', 'a');

create or replace function public.discovery_element_matches(p_q text)
returns table (doc_id text, path text, relevance double precision)
language sql
stable
security definer
set search_path = ''
set pg_trgm.word_similarity_threshold = 0.45
as $$
  with q as materialized (
    select v.q, v.q <> '' as has_q,
           case when v.q <> '' then websearch_to_tsquery('english', v.q) end as web,
           public.discovery_prefix_query(v.q) as prefix,
           (select count(*) from public.discovery_query_words(v.q))::integer as n_words,
           case when v.q <> '' then public.discovery_transposed_query(v.q) end as transposed
    from (select left(btrim(coalesce(p_q, '')), 200) as q) v
  ),
  words as materialized (
    select w.tok, w.web, w.prefix from q cross join public.discovery_query_words(q.q) w
  ),
  live as not materialized (
    select e.doc_id, d.path, e.search_vector, e.search_text
    from public.discovery_elements e
    join public.documents d on d.doc_id = e.doc_id
    join public.packages p on p.id = d.package_id
    where d.discoverable
      and not d.tombstoned
      and d.repo = 'public'
      and d.space not in ('private', 'current')
      and p.storage = 'github'
      and p.archived_at is null
      and coalesce(p.manifest ->> 'schemaVersion', '') <> '3' -- v3
  ),
  tiered as (
    select m.doc_id, m.path, m.search_vector, m.search_text,
           case when coalesce(m.search_vector @@ q.web, false)
                  or (q.n_words > 0 and m.n_hit = q.n_words)
                  or (q.n_words = 0 and m.phrase_hit) then 1
                when m.phrase_hit or m.n_hit > 0 then 2 end as tier
    from (
      select l.doc_id, l.path, l.search_vector, l.search_text,
             coalesce(l.search_vector @@ q.web
                      or l.search_vector @@ q.prefix
                      or q.q operator(extensions.<%) l.search_text, false) as phrase_hit,
             h.n_hit
      from live l
      cross join q
      cross join lateral (
        select count(*)::integer as n_hit
        from words t
        where l.search_vector @@ t.web
           or l.search_vector @@ t.prefix
           or t.tok operator(extensions.<%) l.search_text
      ) h
      where q.has_q
    ) m
    cross join q
  ),
  hits as (select * from tiered where tier is not null)
  -- no query: every listed element
  select l.doc_id, l.path, 1.0::double precision
  from live l cross join q
  where not q.has_q
  union all
  -- the best non-empty tier: all words, else any word
  select h.doc_id, h.path,
         public.discovery_relevance(h.search_vector, h.search_text, q.web, q.prefix, q.q)
  from hits h cross join q
  where h.tier = (select min(tier) from hits)
  union all
  -- nothing matched: one adjacent-letter transposition per word
  select l.doc_id, l.path,
         public.discovery_relevance(l.search_vector, l.search_text, q.transposed, q.prefix, q.q)
  from live l cross join q
  where q.has_q
    and q.transposed is not null
    and not exists (select 1 from hits)
    and l.search_vector @@ q.transposed
$$;
revoke all on function public.discovery_element_matches(text) from public, anon, authenticated;

-- One-time sweep: element rows of v3 courses, and any old-model course row of
-- a v3 course (the v3 projector writes its own, listed = true, at its next
-- refresh or rebuild).
delete from public.discovery_elements e
using public.packages p
where p.id = e.package_id and p.manifest ->> 'schemaVersion' = '3';
delete from public.discovery_courses c
using public.packages p
where p.id = c.package_id and p.manifest ->> 'schemaVersion' = '3' and c.listed is null;

-- ---------------------------------------------------------------------------
-- 5. Search: the 0035 definition; the live set adds listable v3 rows.
-- ---------------------------------------------------------------------------
select extensions.similarity('a', 'a');

create or replace function public.discovery_course_matches(p_q text)
returns table (package_id text, relevance double precision)
language sql
stable
security definer
set search_path = ''
set pg_trgm.word_similarity_threshold = 0.45
as $$
  with q as materialized (
    select v.q, v.q <> '' as has_q,
           case when v.q <> '' then websearch_to_tsquery('english', v.q) end as web,
           public.discovery_prefix_query(v.q) as prefix,
           (select count(*) from public.discovery_query_words(v.q))::integer as n_words,
           case when v.q <> '' then public.discovery_transposed_query(v.q) end as transposed
    from (select left(btrim(coalesce(p_q, '')), 200) as q) v
  ),
  words as materialized (
    select w.tok, w.web, w.prefix from q cross join public.discovery_query_words(q.q) w
  ),
  live as not materialized (
    select c.package_id, c.search_vector, c.search_text
    from public.discovery_courses c
    join public.packages p on p.id = c.package_id
    where (coalesce(p.manifest ->> 'schemaVersion', '') <> '3'
      and p.storage = 'github'
      and p.archived_at is null
      and public.discovery_open_license(p.manifest ->> 'license')
      and coalesce(p.public_repo ->> 'owner', '') <> ''
      and coalesce(p.public_repo ->> 'name', '') <> ''
      and exists (select 1 from public.portal_registrations r
                  where r.package_id = c.package_id and r.owner_id = p.owner_id))
       -- v3 (audit r1, cost): discovery_course_listable's v3 branch, inline
       or (c.listed
           and p.manifest ->> 'schemaVersion' = '3'
           and p.archived_at is null
           and coalesce(p.public_repo ->> 'owner', '') <> ''
           and coalesce(p.public_repo ->> 'name', '') <> ''
           and not exists (select 1 from public.course_watch w
                           where w.package_id = c.package_id
                             and w.leak_found_at is not null and w.leak_closed_at is null))
  ),
  tiered as (
    select m.package_id, m.search_vector, m.search_text,
           case when coalesce(m.search_vector @@ q.web, false)
                  or (q.n_words > 0 and m.n_hit = q.n_words)
                  or (q.n_words = 0 and m.phrase_hit) then 1
                when m.phrase_hit or m.n_hit > 0 then 2 end as tier
    from (
      select l.package_id, l.search_vector, l.search_text,
             coalesce(l.search_vector @@ q.web
                      or l.search_vector @@ q.prefix
                      or q.q operator(extensions.<%) l.search_text, false) as phrase_hit,
             h.n_hit
      from live l
      cross join q
      cross join lateral (
        select count(*)::integer as n_hit
        from words t
        where l.search_vector @@ t.web
           or l.search_vector @@ t.prefix
           or t.tok operator(extensions.<%) l.search_text
      ) h
      where q.has_q
    ) m
    cross join q
  ),
  hits as (select * from tiered where tier is not null)
  -- no query: every listed course
  select l.package_id, 1.0::double precision
  from live l cross join q
  where not q.has_q
  union all
  -- the best non-empty tier: all words, else any word
  select h.package_id,
         public.discovery_relevance(h.search_vector, h.search_text, q.web, q.prefix, q.q)
  from hits h cross join q
  where h.tier = (select min(tier) from hits)
  union all
  -- nothing matched: one adjacent-letter transposition per word
  select l.package_id,
         public.discovery_relevance(l.search_vector, l.search_text, q.transposed, q.prefix, q.q)
  from live l cross join q
  where q.has_q
    and q.transposed is not null
    and not exists (select 1 from hits)
    and l.search_vector @@ q.transposed
$$;
revoke all on function public.discovery_course_matches(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. What changes a v3 listing: a run's status or manifest, a leak, a lineage row.
-- ---------------------------------------------------------------------------
create or replace function public.discovery_on_publish_runs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status
     or new.public_manifest is distinct from old.public_manifest
     or new.public_sha is distinct from old.public_sha then
    perform public.discovery_refresh_safe(new.package_id, false, '{}');
  end if;
  return null;
end;
$$;
create trigger discovery_publish_runs
  after insert or update on public.publish_runs
  for each row execute function public.discovery_on_publish_runs();

create or replace function public.discovery_on_course_watch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.discovery_refresh_safe(old.package_id, false, '{}');
  elsif tg_op = 'INSERT' or new.leak_found_at is distinct from old.leak_found_at
        or new.leak_closed_at is distinct from old.leak_closed_at then
    perform public.discovery_refresh_safe(new.package_id, false, '{}');
  end if;
  return null;
end;
$$;
create trigger discovery_course_watch
  after insert or update or delete on public.course_watch
  for each row execute function public.discovery_on_course_watch();

create or replace function public.discovery_on_course_upstreams()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The listing reads only the link itself (audit r1, L4): an update of the
  -- record's other columns (its title and owner as recorded, licences, the
  -- compare bookkeeping) refreshes nothing.
  if tg_op = 'UPDATE' and new.package_id is not distinct from old.package_id
     and new.upstream_id is not distinct from old.upstream_id then
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.discovery_refresh_safe(old.package_id, false, '{}');
    perform public.discovery_refresh_safe(old.upstream_id, false, '{}');
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.discovery_refresh_safe(new.package_id, false, '{}');
    perform public.discovery_refresh_safe(new.upstream_id, false, '{}');
  end if;
  return null;
end;
$$;
create trigger discovery_course_upstreams
  after insert or update or delete on public.course_upstreams
  for each row execute function public.discovery_on_course_upstreams();

-- The owner's name is the credit on their v3 listings (and on their copies'
-- "adapted from", through discovery_v3_refresh_copies): a rename refreshes
-- them (audit r1, L3). Bounded: the first 20 now, the rest queued.
create or replace function public.discovery_on_profiles()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text;
  v_n integer := 0;
begin
  if new.display_name is not distinct from old.display_name
     and new.github_username is not distinct from old.github_username then
    return null;
  end if;
  for v_id in
    select c.package_id
    from public.discovery_courses c
    join public.packages p on p.id = c.package_id
    where p.owner_id = new.id and c.listed
    order by c.package_id
  loop
    v_n := v_n + 1;
    if v_n <= 20 then
      perform public.discovery_refresh_safe(v_id, false, '{}');
    else
      perform public.discovery_pend(v_id, false, '{}');
    end if;
  end loop;
  return null;
end;
$$;
create trigger discovery_profiles
  after update of display_name, github_username on public.profiles
  for each row execute function public.discovery_on_profiles();

-- An original deleted outright (no foreign key from course_upstreams.upstream_id,
-- 0079): its copies stop naming it (audit r2, L-b). Best effort: a failure
-- never fails the delete.
create or replace function public.discovery_on_v3_package_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform public.discovery_v3_refresh_copies(old.id);
  exception when others then
    raise warning 'discovery: could not refresh the copies of deleted %: %', old.id, sqlerrm;
  end;
  return null;
end;
$$;
create trigger discovery_v3_package_delete
  after delete on public.packages
  for each row when (old.manifest ->> 'schemaVersion' = '3')
  execute function public.discovery_on_v3_package_delete();

-- ---------------------------------------------------------------------------
-- 7. Grants: every new function closed to the API roles.
-- ---------------------------------------------------------------------------
revoke all on function public.discovery_v3_last_run(text) from public, anon, authenticated;
revoke all on function public.discovery_v3_listable(text) from public, anon, authenticated;
revoke all on function public.discovery_v3_adaptations(text) from public, anon, authenticated;
revoke all on function public.discovery_v3_recount(text) from public, anon, authenticated;
revoke all on function public.discovery_refresh_v3(text) from public, anon, authenticated;
revoke all on function public.discovery_refresh_package(text, boolean, text[]) from public, anon, authenticated;
revoke all on function public.discovery_on_publish_runs() from public, anon, authenticated;
revoke all on function public.discovery_on_course_watch() from public, anon, authenticated;
revoke all on function public.discovery_on_course_upstreams() from public, anon, authenticated;
revoke all on function public.discovery_v3_original(text) from public, anon, authenticated;
revoke all on function public.discovery_v3_refresh_copies(text, boolean) from public, anon, authenticated;
revoke all on function public.discovery_v3_refresh_failed(text) from public, anon, authenticated;
revoke all on function public.discovery_refresh_safe(text, boolean, text[]) from public, anon, authenticated;
revoke all on function public.discovery_drain_queue() from public, anon, authenticated;
revoke all on function public.discovery_on_profiles() from public, anon, authenticated;
revoke all on function public.discovery_on_v3_package_delete() from public, anon, authenticated;
revoke all on function public.discovery_refresh_ids(text, boolean, text[], timestamptz) from public, anon, authenticated;
revoke all on function public.discovery_flush_one(text, interval) from public, anon, authenticated;
