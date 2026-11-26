-- 0106: Discover's course cards name each course's owner (owner request 2026-11-26).
--
-- WHY. A card on Discover lists who made the course: the owner's name, then their title and affiliation when they
-- filled them in (0105). The course page reads one owner through discovery_course_owner(id); a results page shows up
-- to 50 courses, and 50 calls per page (each a round trip) is what this avoids.
--
-- WHAT. discovery_course_owners(ids): the owners of the listed courses among `ids`, one row per listed course, in one
-- call. The SAME rule as 0105's discovery_course_owner: a course only if its page would show (a discovery_courses row
-- and discovery_course_listable), only its OWNER (never a co-author: who works on a course is not public), and the name
-- as the listing credits it (display name, else GitHub name). Narrower than 0105: no bio and no web page (a card shows
-- neither; the course page's own call still does). At most 50 ids a call (Discover's largest page, MAX_PAGE_SIZE in
-- lib/discovery-search.ts): more is refused, not cut, so a caller that outgrows the bound finds out at once.
--
-- WHY A FUNCTION, NOT THE LISTING. Putting the owner into discovery_courses (or discovery_search_courses' result)
-- would copy profile text into the projection, needing a profiles trigger to keep it fresh (0105 chose not to: a
-- change shows at once, the 0096 trigger stays name-only), and would change discovery_search_courses' return type
-- (drop and recreate the search). A second read keyed by the page's ids is additive and leaves search alone; it costs
-- one round trip per results page, not one per card, and Discover caches the page with it.
--
-- READ-ONLY PRE-CHECK: none (one new function). DEPLOY ORDER: after 0105, before the web code that calls it (until
-- then the cards credit the course as before: its instructor, else the publisher's account name).

create or replace function public.discovery_course_owners(p_package_ids text[])
returns table (package_id text, display_name text, github_username text, title text, affiliation text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(cardinality(p_package_ids), 0) > 50 then
    raise exception 'discovery_course_owners: at most 50 courses a call' using errcode = '22023';
  end if;
  return query
    select p.id,
           left(btrim(coalesce(nullif(btrim(pr.display_name), ''), pr.github_username, '')), 200),
           pr.github_username, pr.title, pr.affiliation
    from public.packages p
    join public.profiles pr on pr.id = p.owner_id
    where p.id = any (p_package_ids)
      and exists (select 1 from public.discovery_courses c where c.package_id = p.id)
      and public.discovery_course_listable(p.id);
end
$$;
revoke all on function public.discovery_course_owners(text[]) from public;
grant execute on function public.discovery_course_owners(text[]) to anon, authenticated, service_role;
