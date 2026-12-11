-- 0114: the phase 4 attack round on conversations with the assistant (assistant-sessions-v3 §21).
--
-- WHAT (all additive; the code before it keeps working):
-- 1. One live conversation per person (M2, "box hogging"): a unique partial index on agent_conversations (invoker_id)
--    where state <> 'ended'. Before it, a person could open a conversation on every course they edit and hold the one
--    box from each in turn. The code before this migration meets the index as a unique violation on start and answers
--    "The assistant is busy …" (its existing 23505 path); the new code names the other course and offers to end it.
-- 2. Keep claims the draft with a token (L5): agent_changesets.keep_token / keep_claimed_at. Only the request that set
--    the token lands the change; a second click while it lands answers "being kept"; a claim left by a crashed request
--    is taken over after a few minutes. Not granted to `authenticated` (0107's column grant lists the readable columns).
-- 3. agent_conversation_meters (M1, flooding): the server's per-conversation counters for the relay's stream (POSTs in
--    a short window, stored-event bytes a minute and per turn, Broadcast bytes a minute) and the one open inbox long
--    poll per conversation (its token and deadline). A table of its own, outside the Realtime publication: writing
--    agent_conversations would be a Realtime signal to the panel on every batch (§19.3 #2). Server-only.
-- 4. agent_jobs read rule (Info finding): a conversation's job row (its credits set aside and spent among its columns)
--    is readable by its starter only; a request's job stays every member's, as before (§7.1: a conversation is its
--    starter's). Other members learn that the course is busy, and by whom, from the server (the panel's snapshot), never
--    from this table. The one permissive policy is replaced (a second one could only widen it).
--
-- READ-ONLY PRE-CHECK (must return no rows, else end the extra conversations first; the index would not build):
--   select invoker_id, count(*) from public.agent_conversations where state <> 'ended' and invoker_id is not null
--    group by invoker_id having count(*) > 1;
-- DEPLOY ORDER: after 0113; before or with the web build that uses keep_token and agent_conversation_meters (the new
-- build needs this migration; the old build runs unchanged with it).

-- 1. ---------------------------------------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from public.agent_conversations where state <> 'ended' and invoker_id is not null
              group by invoker_id having count(*) > 1) then
    raise exception '0114: a person has more than one live conversation; end the extra ones first (see the pre-check)';
  end if;
end $$;
create unique index if not exists agent_conversations_one_live_per_person
  on public.agent_conversations (invoker_id) where state <> 'ended';

-- 2. ---------------------------------------------------------------------------------------------------------------
alter table public.agent_changesets add column if not exists keep_token text;
alter table public.agent_changesets add column if not exists keep_claimed_at timestamptz;

-- 3. ---------------------------------------------------------------------------------------------------------------
create table if not exists public.agent_conversation_meters (
  conversation_id text primary key references public.agent_conversations (id) on delete cascade,
  -- Stream POSTs in the current short window.
  posts_at timestamptz not null default now(),
  posts integer not null default 0,
  -- Stored-event bytes and Broadcast (delta) bytes in the current minute.
  minute_at timestamptz not null default now(),
  stored_bytes bigint not null default 0,
  delta_bytes bigint not null default 0,
  -- Stored-event bytes of the turn being answered.
  turn_id text,
  turn_bytes bigint not null default 0,
  -- The one open inbox long poll: its token and the time past which it counts as gone (a server that died mid-poll).
  poll_token text,
  poll_until timestamptz
);
alter table public.agent_conversation_meters enable row level security;
revoke all on public.agent_conversation_meters from anon, authenticated;

-- 4. ---------------------------------------------------------------------------------------------------------------
drop policy if exists agent_jobs_members_read on public.agent_jobs;
drop policy if exists agent_jobs_read on public.agent_jobs;
create policy agent_jobs_read on public.agent_jobs for select to authenticated
  using (
    (select public.course_role(package_id)) is not null
    and (kind <> 'conversation' or invoker_id = (select auth.uid()))
  );
