-- 0094: Door C, the rest (door-c-v3 §1; B1, S1): what Door C remembers per
-- course for force-push restore, the public-repo watcher and the catch-up sweep.
--
-- course_watch: the course's line (line_head: the working repo's accepted current
-- version, changed only by compare-and-set: the committer after each move, Door C
-- after each push it judged; door-c-v3 §2, G5 r3 redesign), when Alembic stopped
-- putting the course back for an hour (the per-course limit, G5 r5), the last public head
-- Door C handled, when the sweep last looked, and an open leak (private-space files
-- found in the public repo: Publish stops and website builds wait until it closes).
-- No line yet (a course from before this migration): the first look sets it
-- (door-c-v3 §4; deploy rule in §2).
-- github_events.source: 'sweep' marks a push the sweep found that no webhook
-- reported (handled by the same Door C code).
--
-- Service role only; nothing here is readable by members.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: before the worker that uses it
-- (the old worker ignores both).

create table public.course_watch (
  package_id      text primary key references public.packages (id) on delete cascade,
  line_head       text check (line_head ~ '^[0-9a-f]{40}$'), -- the accepted current version of the working repo's main
  public_head     text check (public_head ~ '^[0-9a-f]{40}$'),
  public_seen_at  timestamptz,
  swept_at        timestamptz,
  leak_paths      text[],
  leak_commits    text[] check (cardinality(leak_commits) <= 20), -- commits where it was seen (first + latest); none: a check that couldn't be finished (G5 r3 L-2)
  leak_found_at   timestamptz,
  leak_closed_at  timestamptz,
  rewrites_paused_at timestamptz, -- the per-course limit (G5 r5): Alembic stopped putting the course back for an hour
  check ((leak_found_at is null) = (leak_commits is null))
);
create index course_watch_swept on public.course_watch (swept_at nulls first);
create index course_watch_open_leak on public.course_watch (package_id) where leak_found_at is not null and leak_closed_at is null;
alter table public.course_watch enable row level security;
revoke all on public.course_watch from anon, authenticated;

alter table public.github_events
  add column source text not null default 'webhook' check (source in ('webhook', 'sweep'));
