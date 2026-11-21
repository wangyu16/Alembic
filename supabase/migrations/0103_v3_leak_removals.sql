-- 0103: Door C removes a leaked private file from the public copy's current version (owner decision O-DC1,
-- 2026-11-21; door-c-v3 §3).
--
-- WHY. When Door C finds private-space files in a course's public repo, it now deletes them from every branch's
-- current version at once (a new commit by Alembic's App; never a history rewrite). Its own removal commit comes back
-- as a push to the public repo (webhook or sweep); Door C must know it as its own write so it neither raises a second
-- item nor acts on it again.
--
-- WHAT. course_watch.leak_removals: the removal commits Door C made for the course, newest first, at most 50. Each is
-- recorded before the branch is moved to it.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0094, before the worker that uses it (the old worker ignores it).

alter table public.course_watch
  add column if not exists leak_removals text[] not null default '{}'
    check (cardinality(leak_removals) <= 50);
