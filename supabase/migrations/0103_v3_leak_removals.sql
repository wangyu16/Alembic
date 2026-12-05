-- 0103: Door C removes a leaked private file from the public copy's current version (owner decision O-DC1,
-- 2026-11-21; door-c-v3 §3).
--
-- WHY. When Door C finds private-space files in a course's public repo, it now deletes them from every branch's
-- current version at once (a new commit by Alembic's App; never a history rewrite). Its own removal commit comes back
-- as a push to the public repo (webhook or sweep); Door C must know it as its own write so it neither raises a second
-- item nor acts on it again. A removal that has to wait (GitHub busy, the branch changing meanwhile) is tried again
-- later, backing off, so one course can't hold Door C's batch.
--
-- WHAT.
-- - course_watch.leak_removals: the removal commits Door C made for the course, newest first, at most 100 (one per
--   branch Door C looks at, REFS_PAGE; main's recorded last so it is the last forgotten). Each is recorded before the
--   branch is moved to it.
-- - github_events.removal_waits / not_before: how often the push's removal waited, and when it is tried again
--   (min(2^n x 1 min, 1 h)); Door C skips the push until then.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0094, before the worker that uses it (the old worker ignores it).

alter table public.course_watch
  add column if not exists leak_removals text[] not null default '{}'
    check (cardinality(leak_removals) <= 100);

alter table public.github_events
  add column if not exists removal_waits int not null default 0,
  add column if not exists not_before timestamptz;
