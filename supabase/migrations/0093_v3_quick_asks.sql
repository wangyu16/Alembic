-- 0093: Quick asks on the ledger (workspace v3, C1; ledger-v3 §4 and §11, claims L.29–L.32).
--
-- A workspace AI action (apps/web/src/lib/ai.ts) is a 'quick-ask' job paid by the person who asked, never by the
-- request: one ai_jobs row per model call, held with ledger_hold (whose §9.5 rule requires the payer's account to be
-- the actor's own), called through the gateway with a per-job key, and finished like a try run (0091 M-A): released at
-- once when the call ended normally, otherwise after the settle delay (ledger_sweep_orphans releases it then).
--
-- quick_ask_start converts the call's worst case in USD into credits at the price in force now, rounded UP to the
-- ledger's 4 decimals. No price → refused (fail closed). Service role only, search_path ''.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0091 (uses holds.release_after); before the web that calls it
-- (until then the web's asks fail closed with "isn't available on this site right now").

create function public.quick_ask_start(p_actor uuid, p_package text, p_usd numeric)
returns table (job uuid, credits numeric)
language plpgsql security definer set search_path = '' as $$
declare v_price numeric; v_credits numeric; v_acc uuid; v_job uuid;
begin
  if p_actor is null or not exists (
       select 1 from auth.users u where u.id = p_actor and (u.banned_until is null or u.banned_until <= now())) then
    raise exception 'no such person' using errcode = '42501';
  end if;
  if p_usd is null or p_usd <= 0 then raise exception 'bad estimate' using errcode = '22023'; end if;
  -- At most 4 asks running per person (§11 round 1, L2). Serialized per actor so two starts can't both pass. A job
  -- whose finish never ran stops counting after 15 minutes (its key's lifetime; no call outlives it).
  perform pg_advisory_xact_lock(hashtextextended('quick-ask:' || p_actor::text, 0));
  if (select count(*) from public.ai_jobs where invoker_id = p_actor and kind = 'quick-ask' and status = 'running'
        and created_at > now() - interval '15 minutes') >= 4 then
    raise exception 'Too many quick asks running' using errcode = '53400';
  end if;
  select usd_per_credit into v_price from public.credit_prices
   where valid_from <= now() order by valid_from desc, version desc limit 1;
  if v_price is null then raise exception 'no credit price set' using errcode = '55000'; end if;
  v_credits := ceil(p_usd / v_price * 10000) / 10000;
  v_acc := public.ledger_user_account(p_actor);
  insert into public.ai_jobs (package_id, payer_account_id, invoker_id, kind)
  values ((select id from public.packages where id = p_package), v_acc, p_actor, 'quick-ask')
  returning id into v_job;
  -- 'Not enough credit' (53400) or 'Clear the outstanding balance first' (42501): the whole call is rolled back.
  perform public.ledger_hold(p_actor, v_job, v_credits);
  return query select v_job, v_credits;
end $$;

-- End a quick ask: its keys stop working now. p_settled = the call ended normally (its 2xx answer was read, so it is
-- already charged): released at once. Otherwise (error, timeout, a thrown call) released 11 minutes later by the
-- orphan sweep, so a call still running at the gateway is charged to the hold, not to debt (as try_finish, 0091).
create function public.quick_ask_finish(p_job uuid, p_settled boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.ai_jobs where id = p_job and kind = 'quick-ask') then
    raise exception 'not a quick ask' using errcode = '22023';
  end if;
  update public.ai_jobs set status = 'done' where id = p_job and status = 'running';
  perform public.gateway_revoke_job(p_job);
  if p_settled then
    perform public.ledger_release(p_job);
  else
    update public.holds set release_after = coalesce(release_after, now() + interval '11 minutes') where job_id = p_job and status = 'open';
  end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array['quick_ask_start(uuid, text, numeric)', 'quick_ask_finish(uuid, boolean)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
