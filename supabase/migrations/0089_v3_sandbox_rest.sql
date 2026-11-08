-- 0089: A sandbox that is resting (its provider cooling it down, found live 2026-11-08: instabox answered every command
-- with 409 machine_cooldown for 74 minutes and the waiting job failed as "past its time limit").
--
-- The orchestrator records when the sandbox may be tried again (`resting_until`), since when it rests
-- (`rest_started_at`: running jobs' time limits are moved on by the rest when it ends) and how many tries met it still
-- resting (`rest_attempts`: bounded, with a growing pause between tries). Nothing is sent to the sandbox while it rests.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: any; the worker that uses it after.

alter table public.agent_sandboxes add column if not exists resting_until timestamptz;
alter table public.agent_sandboxes add column if not exists rest_started_at timestamptz;
alter table public.agent_sandboxes add column if not exists rest_attempts int not null default 0 check (rest_attempts >= 0);
