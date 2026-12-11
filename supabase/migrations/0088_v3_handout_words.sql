-- 0088: Plain words for a return that couldn't finish (blind round H, item 9): "the course's review history", not
-- "the course's records". Only the wording function used by handback_advance; no table, queue or committer change.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: any (after 0086).

create or replace function public.handback_plain_reason(p_status text, p_reason text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_status = 'failed' then 'GitHub couldn''t be reached to save it. Drop the same zip again in a few minutes.'
    when coalesce(p_reason, '') ilike '%private/coursewerk/%' or coalesce(p_reason, '') ilike '%record%' then
      'The course''s review history changed in Alembic while it was on your computer, so it couldn''t come back. Page changes that went in are kept. Take the course back without the computer, or drop the zip again.'
    when coalesce(p_reason, '') ilike '%stopped%' then 'Bringing it back was stopped.'
    else 'A change couldn''t go in. Drop the same zip again; if it happens again, take the course back without the computer.'
  end
$$;
