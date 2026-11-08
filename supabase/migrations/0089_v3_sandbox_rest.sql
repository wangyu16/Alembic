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
-- Audit round 1 of the rest: when this rest began (`rest_since`: a waiting request's and a running job's bounds count
-- from it, not from the last try), and jobs ended while the sandbox rested whose processes and files are cleaned
-- up when it answers again (`cleanup_pending`).
alter table public.agent_sandboxes add column if not exists rest_since timestamptz;
alter table public.agent_jobs add column if not exists cleanup_pending boolean not null default false;
