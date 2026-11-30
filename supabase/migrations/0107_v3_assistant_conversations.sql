-- 0107: conversations with the course assistant (docs/specs/v3/assistant-sessions-v3.md, phase 1; owner answers
-- 2026-11-29, §13).
--
-- WHY. The assistant becomes conversational: a person talks with it in a warm sandbox, a reply is a turn, its changes
-- are a draft until the person clicks Keep changes (or Discard). Under the hood a warm conversation is one long
-- agent_jobs row (kind 'conversation'), so every guarantee keyed on "the session's running job" (the sandbox's auth,
-- the gateway key, the hold, one live job per course) holds unchanged. A conversation is visible ONLY to the person
-- who started it (owner, Q6; §7.1): its turns, its events, its Broadcast channel and its drafts.
--
-- WHAT.
-- 1. agent_conversations: one person, one course; its state (§2.1: warming, ready, working, waiting, resting, ended),
--    budget (the hold, 200 credits by default, §8), the "More careful" switch, and the clocks the orchestrator's idle
--    and warm-limit rules read. At most one live conversation per course.
-- 2. agent_turns: one message and its reply (queued, working, done, stopped, failed), its model, its credits (from the
--    gateway's usage rows, §8). At most one working turn per conversation.
-- 3. agent_conversation_inbox: what the sandbox's relay reads with its long poll (a message, Stop, set_model, revert,
--    end), in order, by cursor. Service role only.
-- 4. agent_jobs.kind ('request' | 'conversation') and conversation_id. A conversation job's task is a fixed text
--    (members read `task`; the first message never goes there).
-- 5. agent_session_events: conversation_id and turn_id, the conversation's event kinds (§5), filled conversation_id
--    for any event of a conversation's job (a trigger: an event can't escape the narrowed rule by leaving it out), the
--    REPLACED read rule (job events: members, as before; conversation events: the starter only), and the
--    supabase_realtime publication (as doc_versions, 0056).
-- 6. agent_changesets: a 'draft' status (one rolling draft per conversation), 'keeping' (a Keep on its way to the
--    queue: claimed from the draft, so a second click or a new hand-in can't take it again) and 'discarded';
--    conversation_id.
--    Members no longer read pending_payload (up to 50 MB of file text) or pending_paths: the table's select grant
--    becomes a column grant without them. The read rule hides a conversation's changesets (drafts above all) from
--    everyone but their starter; diffs come only from the server, which re-checks the person.
-- 7. agent_sandboxes.cache_commits: the per-course working-copy cache's commits (§3; written in phase 2).
-- 8. The Broadcast channel `assistant:<conversation id>` (text deltas, never stored): readable by the conversation's
--    starter while they have a role in the course; nobody but the server sends (no insert policy). The rule is a
--    function (testable without the realtime schema) used by a policy on realtime.messages, modelled on 0058.
-- 9. The Needs-you kind 'unsaved-changes' ("Unsaved changes from the assistant", §6 Q7): raised for the starter only
--    when a conversation ends with a draft; Keep or Discard there; after 7 days the draft is purged.
-- 10. gateway_usage (job_id, created_at): per-turn metering reads a conversation's calls by time (§8).
--
-- Nothing reads or judges content (FD-09/FD-10): only who may see what, and the conversation's mechanics.
--
-- READ-ONLY PRE-CHECK: select distinct kind from public.agent_session_events; -- each in the 0069 list.
--                     select distinct status from public.agent_changesets;   -- each in the 0069 list.
-- DEPLOY ORDER: after 0106 (0108 independent). Before the web and worker builds that use conversations; the current
-- builds keep working with it (the assistant page reads only granted columns of agent_changesets: job_id, status,
-- queue_row_id).

-- ---------------------------------------------------------------------------
-- 1. Conversations.
-- ---------------------------------------------------------------------------
create table public.agent_conversations (
  id             text primary key check (id ~ '^ac-[a-z0-9]{12}$'),
  session_id     text not null references public.agent_sessions (id) on delete cascade,
  package_id     text not null references public.packages (id) on delete cascade,
  invoker_id     uuid references public.profiles (id) on delete set null,
  job_id         text,  -- the conversation's job (agent_jobs, below); set when it is queued
  state          text not null default 'waiting' check (state in ('warming', 'ready', 'working', 'waiting', 'resting', 'ended')),
  scope          jsonb not null default '{}' check (jsonb_typeof(scope) = 'object' and pg_column_size(scope) <= 4096),
  title          text check (title is null or length(title) <= 200),
  budget_credits numeric(12, 4) not null check (budget_credits > 0),
  careful        boolean not null default false,
  -- What the assistant is told with the next message ("Ana left out slides/gases.slides.md"), then cleared.
  pending_note   text check (pending_note is null or length(pending_note) <= 4000),
  started_at     timestamptz not null default now(),
  ready_at       timestamptz,
  last_turn_at   timestamptz,
  panel_seen_at  timestamptz,
  relay_seen_at  timestamptz,
  -- The assistant's hand-ins into the draft this hour (a bound: a looping script can't rewrite the draft endlessly).
  draft_window_at timestamptz,
  draft_window_n  int not null default 0 check (draft_window_n >= 0),
  ended_at       timestamptz,
  end_reason     text check (end_reason is null or end_reason in ('person', 'idle', 'limit', 'role', 'handout', 'credit', 'failed', 'rest', 'start')),
  check ((state = 'ended') = (ended_at is not null))
);
create unique index agent_conversations_one_live on public.agent_conversations (package_id) where state <> 'ended';
create index agent_conversations_invoker on public.agent_conversations (invoker_id, started_at desc);

-- ---------------------------------------------------------------------------
-- 2. Turns.
-- ---------------------------------------------------------------------------
create table public.agent_turns (
  id                text primary key check (id ~ '^at-[a-z0-9]{12}$'),
  conversation_id   text not null references public.agent_conversations (id) on delete cascade,
  seq               int not null check (seq >= 1),
  message           text not null check (length(message) between 1 and 8000),
  status            text not null default 'queued' check (status in ('queued', 'working', 'done', 'stopped', 'failed')),
  model             text not null default 'default' check (model in ('default', 'strong')),
  created_at        timestamptz not null default now(),
  started_at        timestamptz,
  ended_at          timestamptz,
  credits           numeric(12, 4) not null default 0 check (credits >= 0),
  -- Some of the turn's calls were charged by estimate (a stopped call, G-1); the panel says "about".
  credits_estimated boolean not null default false,
  -- The turn's window is closed (a later turn started, or the conversation ended): its credits won't change.
  credits_final     boolean not null default false,
  end_reason        text check (end_reason is null or end_reason in ('done', 'stopped', 'budget', 'limit', 'error', 'ended')),
  summary           text check (summary is null or length(summary) <= 4000),
  unique (conversation_id, seq)
);
create unique index agent_turns_one_working on public.agent_turns (conversation_id) where status = 'working';
create index agent_turns_queued on public.agent_turns (conversation_id, seq) where status = 'queued';

-- ---------------------------------------------------------------------------
-- 3. The relay's inbox (service role only).
-- ---------------------------------------------------------------------------
create table public.agent_conversation_inbox (
  id              bigint generated always as identity primary key,
  conversation_id text not null references public.agent_conversations (id) on delete cascade,
  kind            text not null check (kind in ('message', 'stop', 'set_model', 'revert', 'end')),
  turn_id         text references public.agent_turns (id) on delete cascade,
  payload         jsonb not null default '{}' check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 65536),
  created_at      timestamptz not null default now()
);
create index agent_conversation_inbox_conv on public.agent_conversation_inbox (conversation_id, id);

-- ---------------------------------------------------------------------------
-- 4. Jobs: a conversation is a kind of job.
-- ---------------------------------------------------------------------------
alter table public.agent_jobs add column if not exists kind text not null default 'request' check (kind in ('request', 'conversation'));
alter table public.agent_jobs add column if not exists conversation_id text references public.agent_conversations (id) on delete set null;
-- Members read `task` (0072): a conversation's job never carries its messages (§7.1).
alter table public.agent_jobs add constraint agent_jobs_conversation_task check (kind <> 'conversation' or task = 'Conversation with the assistant');
alter table public.agent_conversations add constraint agent_conversations_job_fkey foreign key (job_id) references public.agent_jobs (id) on delete set null;
-- The busy line ("Ana is talking with the assistant on this course") needs the kind; nothing else of it is new.
grant select (kind) on public.agent_jobs to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Events.
-- ---------------------------------------------------------------------------
alter table public.agent_session_events add column if not exists conversation_id text references public.agent_conversations (id) on delete cascade;
alter table public.agent_session_events add column if not exists turn_id text references public.agent_turns (id) on delete cascade;
create index if not exists agent_session_events_conv on public.agent_session_events (conversation_id, seq) where conversation_id is not null;

do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.agent_session_events'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%kind%' loop
    execute format('alter table public.agent_session_events drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.agent_session_events add constraint agent_session_events_kind_check check (kind in (
  'message', 'tool', 'progress', 'question', 'handover-note',
  -- A conversation's (§5): the person's message, streamed text (stored when a block completes), a step and its end,
  -- a changed file, the turn's credits, and the turn's end.
  'turn-start', 'text', 'step', 'step-done', 'file', 'cost', 'done', 'stopped', 'error'));

-- Any event of a conversation's job belongs to that conversation, whoever wrote it (the orchestrator's progress lines
-- included): an event can't fall under the members' rule by leaving conversation_id out.
create function public.agent_event_conversation() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.conversation_id is null and new.job_id is not null then
    select j.conversation_id into new.conversation_id from public.agent_jobs j where j.id = new.job_id and j.kind = 'conversation';
  end if;
  if new.conversation_id is null and new.turn_id is not null then
    select t.conversation_id into new.conversation_id from public.agent_turns t where t.id = new.turn_id;
  end if;
  return new;
end $$;
revoke execute on function public.agent_event_conversation() from public, anon, authenticated;
create trigger agent_session_events_conversation before insert on public.agent_session_events
  for each row execute function public.agent_event_conversation();

-- The ONE read rule (a single permissive policy, so no second one can widen it): job events for members, as before;
-- a conversation's events for its starter only, while they still have a role in the course. An event of a
-- conversation job that somehow has no conversation_id is nobody's (fail closed).
drop policy if exists agent_session_events_members_read on public.agent_session_events;
create policy agent_session_events_read on public.agent_session_events for select to authenticated
  using (
    exists (select 1 from public.agent_sessions s where s.id = session_id and (select public.course_role(s.package_id)) is not null)
    and case
          when conversation_id is not null then
            exists (select 1 from public.agent_conversations c where c.id = conversation_id and c.invoker_id = (select auth.uid()))
          else
            job_id is null or not exists (select 1 from public.agent_jobs j where j.id = job_id and j.kind = 'conversation')
        end
  );

-- ---------------------------------------------------------------------------
-- 6. Changesets: drafts, and no member reads of their payload.
-- ---------------------------------------------------------------------------
alter table public.agent_changesets add column if not exists conversation_id text references public.agent_conversations (id) on delete cascade;
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.agent_changesets'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%status%' loop
    execute format('alter table public.agent_changesets drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.agent_changesets add constraint agent_changesets_status_check
  check (status in ('proposed', 'pending', 'queued', 'done', 'refused', 'failed', 'purged', 'draft', 'keeping', 'discarded'));
alter table public.agent_changesets add constraint agent_changesets_draft_conversation check (status not in ('draft', 'keeping', 'discarded') or conversation_id is not null);
create unique index agent_changesets_one_draft on public.agent_changesets (conversation_id) where status = 'draft';
create index agent_changesets_drafts_ended on public.agent_changesets (updated_at) where status = 'draft';

revoke select on public.agent_changesets from authenticated;
grant select (id, package_id, job_id, invoker_id, status, queue_row_id, depends_on, files, record_bytes, reason, created_at, updated_at, conversation_id)
  on public.agent_changesets to authenticated;
drop policy if exists agent_changesets_members_read on public.agent_changesets;
create policy agent_changesets_read on public.agent_changesets for select to authenticated
  using (
    (select public.course_role(package_id)) is not null
    and (conversation_id is null or invoker_id = (select auth.uid()))
    and (status <> 'draft' or invoker_id = (select auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- 1–2 (read rules). Conversations and turns: the starter only, while they have a role in the course.
-- ---------------------------------------------------------------------------
alter table public.agent_conversations enable row level security;
alter table public.agent_turns enable row level security;
alter table public.agent_conversation_inbox enable row level security;
revoke all on public.agent_conversations, public.agent_turns, public.agent_conversation_inbox from anon, authenticated;
grant select on public.agent_conversations, public.agent_turns to authenticated;
create policy agent_conversations_starter_read on public.agent_conversations for select to authenticated
  using (invoker_id = (select auth.uid()) and (select public.course_role(package_id)) is not null);
create policy agent_turns_starter_read on public.agent_turns for select to authenticated
  using (exists (select 1 from public.agent_conversations c
                  where c.id = conversation_id and c.invoker_id = (select auth.uid()) and (select public.course_role(c.package_id)) is not null));

-- ---------------------------------------------------------------------------
-- 7. The sandbox's working-copy cache (phase 2 writes it).
-- ---------------------------------------------------------------------------
alter table public.agent_sandboxes add column if not exists cache_commits jsonb not null default '{}' check (jsonb_typeof(cache_commits) = 'object');

-- ---------------------------------------------------------------------------
-- 8. Realtime: the events' changes, and the conversation's Broadcast channel.
-- ---------------------------------------------------------------------------
-- May the signed-in caller read the Broadcast topic `assistant:<conversation id>`? Only its starter, with a role in
-- the course now. Anything else (another topic, a malformed id, anon) is no.
create function public.assistant_channel_readable(p_topic text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_topic ~ '^assistant:ac-[a-z0-9]{12}$', false)
     and exists (select 1 from public.agent_conversations c
                  where c.id = substr(p_topic, 11) and c.invoker_id = (select auth.uid())
                    and public.course_role(c.package_id) is not null)
$$;
revoke execute on function public.assistant_channel_readable(text) from public, anon;
grant execute on function public.assistant_channel_readable(text) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.agent_session_events, public.agent_conversations;
  end if;
end $$;

-- BEGIN realtime-assistant-policy (a test replays this block against a stand-in realtime schema)
do $$
begin
  if to_regclass('realtime.messages') is not null and to_regprocedure('realtime.topic()') is not null then
    execute $p$
      create policy "assistant conversation stream, its starter only" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and split_part((select realtime.topic()), ':', 1) = 'assistant'
          and (select public.assistant_channel_readable((select realtime.topic())))
        )
    $p$;
    -- No insert policy for the assistant topic: only the server (service role) broadcasts.
  end if;
end $$;
-- END realtime-assistant-policy

-- ---------------------------------------------------------------------------
-- 9. Needs you: unsaved changes from the assistant (the registry, packages/package-contract needs-you-kinds.ts).
-- ---------------------------------------------------------------------------
insert into public.needs_you_kinds (id, label, rank, decider, own_card)
values ('unsaved-changes', 'Unsaved changes from the assistant', 2, 'member', true)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 10. Per-turn metering.
-- ---------------------------------------------------------------------------
create index if not exists gateway_usage_job_time on public.gateway_usage (job_id, created_at);
