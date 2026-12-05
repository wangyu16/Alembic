-- 0105: A few words about the person behind a course (profile details).
--
-- WHY. A course credits its people by name only (profiles.display_name, 0016). Educators asked to say who they are as
-- well: their title, where they teach, a line or two about themselves, a web page. Readers of a course page and fellow
-- members of a course want the same.
--
-- WHAT.
--   1. profiles gets four optional columns: `title` (at most 100 characters, one line), `affiliation` (200, one line),
--      `bio` (500, plain text, line breaks allowed), `website` (an https:// address of at most 300 characters, no
--      spaces). CHECKs hold the limits; the app cleans the text first (apps/web/src/lib/profile-details.ts), so the
--      CHECKs only stop what skips the app (PostgREST with the person's own key).
--   2. `authenticated` may update the four on its own row, as it may display_name (column grant; the row restriction
--      is 0016's "update own profile" policy). Every other column stays service-role only (is_admin, ai_status,
--      github_*).
--   3. Who reads them, the same people who read the name:
--      - the person, their own row (0001's "read own profile");
--      - fellow members of a course, through course_member_profiles (0036's, with the four columns added; the return
--        type changes, so it is dropped and made again with 0036's grants);
--      - anyone, for a LISTED course's owner only, through discovery_course_owner(id): the course page /p/{id} shows
--        it. Listed = the rule the page itself goes by (a discovery_courses row its read policy shows:
--        discovery_course_listable). Nothing for any other course, and no other column. Co-authors are not shown
--        there: who works on a course is not public.
--   Not in the listing row (discovery_courses) and never in a course's published files: a change shows at once, and
--   the 0096 profiles trigger (name changes only) is untouched.
--
-- READ-ONLY PRE-CHECK: none (four new nullable columns, CHECKs every row passes since all four are null, one column
-- grant, one function replaced with a wider result, one new function). DEPLOY ORDER: after 0104, before the web code
-- that saves and shows the details (until then the old pages ignore the new columns; the new Settings page saving
-- before this migration reports "couldn't be saved").

alter table public.profiles add column if not exists title text;
alter table public.profiles add column if not exists affiliation text;
alter table public.profiles add column if not exists bio text;
alter table public.profiles add column if not exists website text;

-- One line each, no control characters; the bio keeps its line breaks only.
alter table public.profiles drop constraint if exists profiles_title_check;
alter table public.profiles add constraint profiles_title_check
  check (title is null or (char_length(title) <= 100 and title !~ '[\x01-\x1f\x7f]'));
alter table public.profiles drop constraint if exists profiles_affiliation_check;
alter table public.profiles add constraint profiles_affiliation_check
  check (affiliation is null or (char_length(affiliation) <= 200 and affiliation !~ '[\x01-\x1f\x7f]'));
alter table public.profiles drop constraint if exists profiles_bio_check;
alter table public.profiles add constraint profiles_bio_check
  check (bio is null or (char_length(bio) <= 500 and bio !~ '[\x01-\x09\x0b-\x1f\x7f]'));
-- A web address that opens safely: https only, no spaces or control characters.
alter table public.profiles drop constraint if exists profiles_website_check;
alter table public.profiles add constraint profiles_website_check
  check (website is null or (char_length(website) <= 300 and website ~ '^https://[^\s\x01-\x1f\x7f]+$'));

-- The person sets their own (row: the "update own profile" policy).
grant update (title, affiliation, bio, website) on public.profiles to authenticated;

comment on table public.profiles is
  'One row per platform user. authenticated may UPDATE only display_name, title, affiliation, bio, website (column grants, 0016, 0105); is_admin/ai_status/github_* are service-role only.';

-- Fellow members' names and details (0036's, with the details).
drop function if exists public.course_member_profiles(text);
create function public.course_member_profiles(p text)
returns table (user_id uuid, role text, deputy_until timestamptz, github_username text, display_name text,
               title text, affiliation text, bio text, website text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, m.role, m.deputy_until, pr.github_username, pr.display_name,
         pr.title, pr.affiliation, pr.bio, pr.website
  from public.course_members m
  join public.profiles pr on pr.id = m.user_id
  where m.package_id = p and public.course_role(p) is not null
  order by m.role desc, m.added_at
$$;
revoke execute on function public.course_member_profiles(text) from public, anon;
grant execute on function public.course_member_profiles(text) to authenticated;

-- A listed course's owner, as its page shows them: the name the listing credits (display name, else GitHub name) and
-- the details. Nothing unless the course page itself would show (a listing row its read policy lets through).
create or replace function public.discovery_course_owner(p_package_id text)
returns table (display_name text, github_username text, title text, affiliation text, bio text, website text)
language sql stable security definer set search_path = '' as $$
  select left(btrim(coalesce(nullif(btrim(pr.display_name), ''), pr.github_username, '')), 200),
         pr.github_username, pr.title, pr.affiliation, pr.bio, pr.website
  from public.packages p
  join public.profiles pr on pr.id = p.owner_id
  where p.id = p_package_id
    and exists (select 1 from public.discovery_courses c where c.package_id = p.id)
    and public.discovery_course_listable(p.id)
$$;
revoke all on function public.discovery_course_owner(text) from public;
grant execute on function public.discovery_course_owner(text) to anon, authenticated, service_role;
