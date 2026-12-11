-- 0113: a kept change reaches the conversation's working copy (assistant-sessions-v3 §6 "the working copy's base moves
-- to the kept versions", §19.3 #4, §20).
--
-- WHY. Found live on testing (2026-12-07): Keep never told the sandbox's working copy, so a kept file stayed "changed
-- here" against the version the assistant first read. After an Undo in History (or a co-author's edit on top of the
-- kept file), `alembic sync` kept the file as the assistant's unsaved draft, and the next Keep silently put the kept
-- text back (reversing the Undo) or wrote over the co-author.
--
-- WHAT.
-- 1. agent_conversation_inbox.kind gains 'kept': when a conversation's Keep lands (its changeset's queue row is done,
--    or refused/failed), the server adds one item (in parts when large) for the relay: the changeset, its commit, and
--    per file the outcome and the version of what was kept (paths and hashes only, never text). The relay applies it
--    between turns; its working copy takes the kept version as its new base (a refused Keep only gives its files back
--    to the draft: no new base). `payload.key` (`<changeset id>:<part>`) is unique per conversation, so two servers
--    noticing the same landing add it once. `payload.applied` is set when the relay says it applied it.
-- 2. agent_changesets (conversation_id): the landing check reads a conversation's changesets on every inbox poll.
--
-- READ-ONLY PRE-CHECK: select distinct kind from public.agent_conversation_inbox; -- each in the 0107 list.
-- DEPLOY ORDER: after 0112; before the web build that writes 'kept' items (the old relay ignores an unknown item type;
-- the old web never writes one).

do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.agent_conversation_inbox'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) ilike '%kind%' loop
    execute format('alter table public.agent_conversation_inbox drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.agent_conversation_inbox add constraint agent_conversation_inbox_kind_check
  check (kind in ('message', 'stop', 'set_model', 'revert', 'end', 'kept'));
alter table public.agent_conversation_inbox add constraint agent_conversation_inbox_kept_key
  check (kind <> 'kept' or (payload ? 'key' and payload ? 'changesetId'));
create unique index if not exists agent_conversation_inbox_kept_once
  on public.agent_conversation_inbox (conversation_id, (payload ->> 'key')) where kind = 'kept';

create index if not exists agent_changesets_conversation on public.agent_changesets (conversation_id) where conversation_id is not null;
