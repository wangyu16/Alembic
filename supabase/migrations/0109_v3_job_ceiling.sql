-- 0109: one ceiling per assistant job (owner decision 2026-12-01: credit is metered and regulated only by Alembic —
-- one meter, one rule; ledger-v3 §4.2, agent-runtime-v3 §24).
--
-- WHY. A job's hold used to come from the size a type package's task named (small 40 / chapter 120 / large 300). The
-- type package no longer says anything about cost. Every assistant job (a typed request, a ready-made task, a combine,
-- a conversation) now sets aside at most one operator-set ceiling, never more than the person's free credit, and is
-- charged only what it uses.
--
-- WHAT. credit_settings: the operator's settings, versioned like credit_prices (0044): a new row is a new setting,
-- the newest in force wins, nothing is updated or deleted. max_job_credits(): the ceiling in force, 300 while no row
-- exists (the largest of the old sizes, so nothing gets smaller by this migration alone). Anyone signed in may read
-- the setting (the ask form shows it); only the service role writes (the admin page, through requireAdmin).
--
-- READ-ONLY PRE-CHECK: none (a new table and a new function). DEPLOY ORDER: before the web and worker builds that call
-- max_job_credits() (until then they fall back to 300 and say so in the log).

create table public.credit_settings (
  version          serial primary key,
  max_job_credits  numeric(14,4) not null check (max_job_credits >= 1 and max_job_credits <= 100000),
  valid_from       timestamptz not null default now(),
  set_by           uuid references public.profiles (id)
);

alter table public.credit_settings enable row level security;
revoke all on public.credit_settings from anon, authenticated;
grant select on public.credit_settings to authenticated;
create policy "anyone signed in reads credit settings" on public.credit_settings for select to authenticated using (true);
revoke all on sequence public.credit_settings_version_seq from anon, authenticated;

create function public.max_job_credits() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select max_job_credits from public.credit_settings where valid_from <= now()
                    order by valid_from desc, version desc limit 1), 300::numeric)
$$;
revoke execute on function public.max_job_credits() from public, anon;
grant execute on function public.max_job_credits() to authenticated, service_role;
