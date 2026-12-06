-- 0098: the fetch proxy (workspace v3, module C6; agent-runtime-v3 §23).
--
-- The course assistant reads web pages only through the fetch proxy. Like the AI gateway (0050), every job gets its
-- own key: a random token for the server, only its sha256 stored here, bound to one agent job and good only while
-- that job runs. The key carries the job's whole fetch policy (the allowed and denied hosts and the limits), which the
-- orchestrator assembles from data: the operator's list below, the course type, the course, the course's own link
-- sources, and whatever a job definition adds. Nothing about hosts is written into the proxy.
--
-- Every attempt is logged (job, address, status, bytes, outcome); bodies never are. The log also is the rate limit:
-- `fetch_begin` counts the job's attempts of the last minute and in all, under a lock on the key row.
-- Service role only, and the proxy's own role (below), which may call only fetch_begin and fetch_end.
--
-- OWNER STEP (once, in the SQL editor, after this migration; C6 audit round 1): the proxy's role is created without a
-- login. Give it one with a password of your own and store its address for the deploy script:
--   alter role alembic_fetch_proxy with login password '<a long random password>';
-- then add to ~/alembic-testing.env (the pooler, session or transaction mode, user `alembic_fetch_proxy.<project ref>`):
--   FETCH_PROXY_DATABASE_URL=postgresql://alembic_fetch_proxy.<project ref>:<password>@<pooler host>:6543/postgres
-- apps/fetch-proxy/scripts/deploy-testing.sh refuses to run without it (never the full-privilege address).
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0097; before the worker and web that mint and pass fetch keys.

-- The operator's list: host suffixes allowed or denied for everyone (`all`), a course type (`type:oer-course@1`) or one
-- course (`course:<package id>`). Edited by the operator in SQL; read by the orchestrator when a job starts.
create table public.fetch_hosts (
  host       text not null check (host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' and length(host) <= 253),
  rule       text not null check (rule in ('allow', 'deny')),
  scope      text not null default 'all' check (scope = 'all' or scope ~ '^type:[a-z0-9-]+@[0-9]+$' or scope ~ '^course:[A-Za-z0-9_-]{1,100}$'),
  note       text not null default '' check (length(note) <= 500),
  created_at timestamptz not null default now(),
  primary key (host, rule, scope)
);
alter table public.fetch_hosts enable row level security;
revoke all on public.fetch_hosts from anon, authenticated;

-- The defaults (agent-runtime §2, C7 try mode): Wikipedia for everyone; Alembic's own family of hosts and its database
-- never (Alembic's own host is also denied in every job's policy by the orchestrator).
insert into public.fetch_hosts (host, rule, scope, note) values
  ('wikipedia.org', 'allow', 'all', 'default reference source'),
  ('orz.how', 'deny', 'all', 'Alembic''s own hosts'),
  ('supabase.co', 'deny', 'all', 'Alembic''s database')
on conflict do nothing;

alter table public.agent_jobs add column if not exists fetch_key_sealed text check (fetch_key_sealed is null or length(fetch_key_sealed) <= 400);

create table public.fetch_keys (
  key_hash   text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  job_id     text not null references public.agent_jobs (id) on delete cascade,
  policy     jsonb not null check (jsonb_typeof(policy) = 'object' and pg_column_size(policy) <= 65536),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index fetch_keys_job on public.fetch_keys (job_id);
alter table public.fetch_keys enable row level security;
revoke all on public.fetch_keys from anon, authenticated;

create table public.fetch_log (
  id         bigint generated always as identity primary key,
  job_id     text not null references public.agent_jobs (id) on delete cascade,
  url        text check (length(url) <= 2100),   -- the address once allowed; a refused one keeps only its host
  status     int,                                 -- the final HTTP status, if any
  bytes      bigint not null default 0,           -- bytes read from the network (never the body itself)
  outcome    text check (length(outcome) <= 200), -- 'ok' or why it was refused or failed
  started_at timestamptz not null default now(),
  ended_at   timestamptz
);
create index fetch_log_job on public.fetch_log (job_id, started_at desc);
alter table public.fetch_log enable row level security;
revoke all on public.fetch_log from anon, authenticated;

-- A fetch begins: the key must be live and its job running. Returns nothing for any other key (the proxy says 401).
-- Over the job's limits: `refused` = 'rate' (per minute) or 'quota' (per job), nothing logged. Else the attempt is
-- logged and its id returned with the job's policy.
create function public.fetch_begin(p_hash text)
returns table (log_id bigint, job_id text, policy jsonb, refused text)
language plpgsql security definer set search_path = '' as $$
declare
  k record;
  n_min int;
  n_all int;
  v_id bigint;
begin
  select fk.key_hash, fk.job_id, fk.policy into k
    from public.fetch_keys fk
    join public.agent_jobs j on j.id = fk.job_id and j.status = 'running'
   where fk.key_hash = p_hash and fk.revoked_at is null and fk.expires_at > now()
     for update of fk;
  if not found then return; end if;
  select count(*) filter (where l.started_at > now() - interval '1 minute'), count(*) into n_min, n_all
    from public.fetch_log l where l.job_id = k.job_id;
  if n_min >= coalesce((k.policy -> 'limits' ->> 'perMinute')::int, 20) then
    return query select null::bigint, k.job_id, k.policy, 'rate'::text; return;
  end if;
  if n_all >= coalesce((k.policy -> 'limits' ->> 'perJob')::int, 300) then
    return query select null::bigint, k.job_id, k.policy, 'quota'::text; return;
  end if;
  insert into public.fetch_log (job_id) values (k.job_id) returning id into v_id;
  return query select v_id, k.job_id, k.policy, null::text;
end $$;

create function public.fetch_end(p_id bigint, p_url text, p_status int, p_bytes bigint, p_outcome text)
returns void language sql security definer set search_path = '' as $$
  update public.fetch_log
     set url = left(p_url, 2100), status = p_status, bytes = greatest(coalesce(p_bytes, 0), 0), outcome = left(p_outcome, 200), ended_at = now()
   where id = p_id and ended_at is null;
$$;

create function public.fetch_revoke_job(p_job text)
returns void language sql security definer set search_path = '' as $$
  update public.fetch_keys set revoked_at = now() where job_id = p_job and revoked_at is null;
$$;

do $$
declare f text;
begin
  foreach f in array array['fetch_begin(text)', 'fetch_end(bigint, text, int, bigint, text)', 'fetch_revoke_job(text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- The fetch proxy's own database role (C6 audit round 1): not the service role. It can call fetch_begin and fetch_end
-- and read nothing: no table, no other function of its own (beyond what every role may already call), no membership.
-- Created without a login; the owner gives it one (above). A short statement time and a few connections at most.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'alembic_fetch_proxy') then
    create role alembic_fetch_proxy nologin noinherit nocreatedb nocreaterole noreplication connection limit 8;
  end if;
end $$;
alter role alembic_fetch_proxy set statement_timeout = '5s';
grant usage on schema public to alembic_fetch_proxy;
grant execute on function public.fetch_begin(text) to alembic_fetch_proxy;
grant execute on function public.fetch_end(bigint, text, int, bigint, text) to alembic_fetch_proxy;
