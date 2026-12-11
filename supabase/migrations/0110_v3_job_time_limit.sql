-- 0110: the longest single assistant job, an operator setting (owner decision 2026-12-01: credit and time are
-- regulated only by Alembic — one meter, one rule; agent-runtime-v3 §24, ledger-v3 §4.2).
--
-- WHY. A job was killed at a fixed 30 minutes (the launch script's `timeout 1800`, the worker's maxMinutes 30 and its
-- overdue rule), too short for a whole-course check that goes chapter by chapter. The time limit becomes the
-- operator's, next to the credit ceiling: Admin → Credit → "Longest single assistant job" (minutes, 5–240, 90 while
-- none is set).
--
-- WHAT (additive).
--  * credit_settings.max_job_minutes: a row sets either setting or both (a new row is a new setting, as 0109); the
--    newest row that sets one is that one's value. max_job_credits may now be null in a row that sets only the time.
--  * max_job_credits(): unchanged in effect (newest row that sets it; 300 while none).
--  * max_job_minutes(): the newest row that sets it; 90 while none.
--  * agent_jobs.tools: its default (every command) gains `progress`, the assistant's new core command.
--  * agent_jobs.max_minutes: the limit a job started with (the launch's timeout, its keys, the overdue rule): a job
--    already running keeps its limit when the operator changes the setting. Null for jobs started before this
--    migration (the worker then uses the setting in force). Members may read it (the Assistant page says it).
--
-- READ-ONLY PRE-CHECK: none (new columns and a new function; the changed function returns what it returned).
-- DEPLOY ORDER: after 0109; before the web and worker builds that call max_job_minutes() (until then they use 90 and
-- say so in the log).

alter table public.credit_settings alter column max_job_credits drop not null;
alter table public.credit_settings add column if not exists max_job_minutes int
  check (max_job_minutes is null or (max_job_minutes >= 5 and max_job_minutes <= 240));
alter table public.credit_settings add constraint credit_settings_sets_something
  check (max_job_credits is not null or max_job_minutes is not null);

create or replace function public.max_job_credits() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select max_job_credits from public.credit_settings where valid_from <= now() and max_job_credits is not null
                    order by valid_from desc, version desc limit 1), 300::numeric)
$$;
revoke execute on function public.max_job_credits() from public, anon;
grant execute on function public.max_job_credits() to authenticated, service_role;

create function public.max_job_minutes() returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select max_job_minutes from public.credit_settings where valid_from <= now() and max_job_minutes is not null
                    order by valid_from desc, version desc limit 1), 90)
$$;
revoke execute on function public.max_job_minutes() from public, anon;
grant execute on function public.max_job_minutes() to authenticated, service_role;

alter table public.agent_jobs add column if not exists max_minutes int check (max_minutes is null or (max_minutes >= 1 and max_minutes <= 240));
grant select (max_minutes) on public.agent_jobs to authenticated;

-- The default grant is every command (package-contract AGENT_TOOL_IDS; a test keeps them equal, as 0099): now with
-- `progress` (`alembic progress "<text>"`, a core command, owner 2026-12-01). Rows already written keep theirs.
alter table public.agent_jobs alter column tools
  set default array['read', 'handin', 'figure', 'status', 'pull', 'push', 'event', 'fetch', 'changes', 'progress'];
