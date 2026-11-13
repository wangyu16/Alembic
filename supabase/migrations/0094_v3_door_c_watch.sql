-- 0094: Door C, the rest (door-c-v3 §1; B1, S1): what Door C remembers per
-- course for force-push restore, the public-repo watcher and the catch-up sweep.
--
-- course_watch: the last working/public heads Door C finished handling, when
-- the sweep last looked, and an open leak (private-space files found in the
-- public repo: Publish stops and website builds wait until it closes).
-- github_events.source: 'sweep' marks a push the sweep found that no webhook
-- reported (handled by the same Door C code).
--
-- Service role only; nothing here is readable by members.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: before the worker that uses it
-- (the old worker ignores both).

create table public.course_watch (
  package_id      text primary key references public.packages (id) on delete cascade,
  working_head    text check (working_head ~ '^[0-9a-f]{40}$'),
  working_seen_at timestamptz,   -- when that push was received (orders pushes handled out of order)
  working_handled_at timestamptz, -- when Door C finished handling it (the committer's line compares this: G5 r2 L-A)
  public_head     text check (public_head ~ '^[0-9a-f]{40}$'),
  public_seen_at  timestamptz,
  swept_at        timestamptz,
  leak_paths      text[],
  leak_commits    text[] check (cardinality(leak_commits) between 1 and 20), -- public heads where it was seen (first + latest)
  leak_found_at   timestamptz,
  leak_closed_at  timestamptz,
  check ((leak_found_at is null) = (leak_commits is null))
);
create index course_watch_swept on public.course_watch (swept_at nulls first);
create index course_watch_open_leak on public.course_watch (package_id) where leak_found_at is not null and leak_closed_at is null;
alter table public.course_watch enable row level security;
revoke all on public.course_watch from anon, authenticated;

alter table public.github_events
  add column source text not null default 'webhook' check (source in ('webhook', 'sweep'));
-- Door C asks whether a processed sweep event already listed a late webhook's head.
create index github_events_sweep_commits on public.github_events using gin (commit_ids) where source = 'sweep';
