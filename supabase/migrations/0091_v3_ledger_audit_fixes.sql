-- 0091: Ledger audit fixes (workspace v3, C1; ledger-v3 "Round entry — G8 round 1").
--
-- * M2  try mode: try_finish no longer releases the hold at once; it marks it
--       for release 11 minutes later (longer than the gateway's longest call),
--       and the orphan sweep releases it then, so a call still in flight when
--       the browser gave up is charged to the hold, not to debt. A small debt
--       on a demo budget or a workshop pool no longer refuses every visitor:
--       for those accounts the balance (lots − debt) is compared with the
--       estimate.
-- * M3  month end nets the allowance's debt against what is left; a shortfall
--       becomes the course owner's debt (it was stranded on the old allowance).
-- * M4  month end returns each allowance lot to the account that funded it
--       (lot_origins), not to whoever owns the course now.
-- * L1  Stripe refund / dispute events of the same second: the larger refund
--       total wins; a reinstatement wins over a withdrawal.
-- * L2  ledger_hold / ledger_extend round the estimate UP to 4 decimals.
-- * L3  ledger_refund returns credit to the hold's own lots (reverse lot
--       order, the expired-lot rule), never as a new paid lot; hold_lots
--       records what was returned to each lot, so release and refunds never
--       put back more than the hold took from it.
-- * L4  a course with no owner no longer aborts month end: it is skipped and
--       recorded in ledger_problems (shown on /admin/credit); the run goes on.
-- * L5  ledger_extend re-reads the hold under the account lock.
--
-- Round 2 (ledger-v3 "Round entry — G8 round 2"):
-- * M-A try_finish(job, settled): a run that ended normally (every model call
--       came back, nothing can still charge) releases at once; only an
--       error, abort or timeout keeps the 11-minute settle delay.
-- * L-A ledger_refund: the part of an overrun whose debt was already paid
--       (e.g. by a later top-up) comes back as paid credit; only the rest goes
--       back to the hold's lots.
-- * L-C ledger_month_end: a course with nothing left to settle clears its
--       ledger_problems row.
--
-- Functions are the latest definitions (0039, 0043, 0044, 0045, 0051) with
-- these changes. Service role only, search_path ''.
--
-- READ-ONLY PRE-CHECK: none. DEPLOY ORDER: after 0090; the web (admin/credit)
-- may deploy before or after (it reads ledger_problems, empty until month end).
-- The web's try route calls try_finish(job, settled): deploy the web after this
-- migration (until then the old one-argument try_finish refuses the call and
-- the hold is released by the orphan sweep after an hour).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- Things the ledger couldn't do on its own and the operator should look at.
create table public.ledger_problems (
  key    text primary key,
  reason text not null,
  at     timestamptz not null default now()
);
alter table public.ledger_problems enable row level security;
revoke all on public.ledger_problems from anon, authenticated;

-- A hold released only after this time (try mode's settle delay); null = as soon as its job ends.
alter table public.holds add column release_after timestamptz;

-- What release and refunds have put back into each lot of a hold (never more than it took).
alter table public.hold_lots add column returned numeric(14,4) not null default 0 check (returned >= 0);
-- Released holds: replay release's order (reverse lot order) for what it returned.
with o as (
  select x.hold_id, x.lot_id, x.amount, greatest(0, h.drawn - h.captured) as back,
         sum(x.amount) over (partition by x.hold_id
                             order by case when l.credit_kind = 'granted' then 1 else 0 end, l.expires_at desc nulls first, l.created_at desc, x.lot_id
                             rows unbounded preceding) as cum
    from public.hold_lots x
    join public.holds h on h.id = x.hold_id and h.status = 'released'
    join public.credit_lots l on l.id = x.lot_id
)
update public.hold_lots t set returned = least(o.amount, greatest(0, o.back - (o.cum - o.amount)))
  from o where t.hold_id = o.hold_id and t.lot_id = o.lot_id;
alter table public.hold_lots add constraint hold_lots_returned_le_amount check (returned <= amount);

-- ---------------------------------------------------------------------------
-- Returning credit to a hold's lots (release, refund). Caller holds the lock.
-- ---------------------------------------------------------------------------

-- Puts p_amount back into the lots the hold drew from, latest in lot order
-- first, each at most what the hold took from it; a lot that has expired
-- meanwhile expires the returned part at once (L-6). Should more come back
-- than the lots can take (a refund of an overrun whose debt was already
-- paid), the rest becomes a paid lot: it is credit the account paid for.
create function public.ledger_return_to_lots(p_hold uuid, p_account uuid, p_job uuid, p_amount numeric, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_back numeric := p_amount; hl record; v_put numeric;
begin
  for hl in
    select x.lot_id, x.amount - x.returned as room, l.expires_at
      from public.hold_lots x join public.credit_lots l on l.id = x.lot_id
     where x.hold_id = p_hold and x.amount > x.returned
     order by case when l.credit_kind = 'granted' then 1 else 0 end, l.expires_at desc nulls first, l.created_at desc, x.lot_id
  loop
    exit when v_back <= 0;
    v_put := least(hl.room, v_back);
    update public.hold_lots set returned = returned + v_put where hold_id = p_hold and lot_id = hl.lot_id;
    if hl.expires_at is null or hl.expires_at > now() then
      update public.credit_lots set remaining = remaining + v_put where id = hl.lot_id;
    else
      insert into public.ledger_entries (account_id, kind, amount, lot_id, job_id, idempotency_key)
      values (p_account, 'expiry', v_put, hl.lot_id, p_job, 'expiry:' || p_key || ':' || hl.lot_id);
    end if;
    v_back := v_back - v_put;
  end loop;
  if v_back > 0 then
    insert into public.credit_lots (account_id, credit_kind, source, remaining) values (p_account, 'paid', p_key, v_back);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Holds (latest: 0039)
-- ---------------------------------------------------------------------------

create or replace function public.ledger_hold(p_actor uuid, p_job uuid, p_estimate numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare j public.ai_jobs; a public.ledger_accounts; v_hold uuid; v_free_margin numeric; v_margin numeric; v_got numeric;
begin
  if exists (select 1 from public.holds where job_id = p_job) then return; end if;  -- idempotent: hold:<job>
  p_estimate := ceil(p_estimate * 10000) / 10000;  -- the ledger's 4 decimals, rounded up (G8 L2)
  if p_estimate is null or p_estimate <= 0 then raise exception 'bad estimate' using errcode = '22023'; end if;
  select * into j from public.ai_jobs where id = p_job;
  if not found or j.status <> 'running' then raise exception 'no running job' using errcode = '22023'; end if;
  select * into a from public.ledger_accounts where id = j.payer_account_id for update;
  -- Payer rules (ledger §9.5).
  if a.kind = 'user' then
    if j.kind = 'deputy-draft' then
      if public.course_role_of(j.package_id, p_actor) <> 'deputy'
         or public.course_role_of(j.package_id, a.user_id) <> 'owner' then
        raise exception 'This draft may not be charged to that account' using errcode = '42501';
      end if;
    elsif a.user_id is distinct from p_actor then
      raise exception 'A job is paid by the person who asked' using errcode = '42501';
    end if;
  elsif a.kind = 'course-allowance' then
    if j.kind not in ('automatic', 'checkpoint') or a.package_id is distinct from j.package_id
       or public.course_role_of(j.package_id, p_actor) is null then
      raise exception 'The course allowance pays only automatic work of its course' using errcode = '42501';
    end if;
    if a.month < date_trunc('month', now())::date then
      raise exception 'That month''s allowance has ended' using errcode = '42501';
    end if;
    -- While the owner has debt (e.g. a disputed payment), the allowance can't be spent (ledger §9.4).
    if exists (select 1 from public.course_members m join public.ledger_accounts u on u.kind = 'user' and u.user_id = m.user_id
                where m.package_id = a.package_id and m.role = 'owner' and u.debt > 0) then
      raise exception 'The course allowance is paused until the owner''s balance is cleared' using errcode = '42501';
    end if;
  elsif a.kind in ('demo-budget', 'cohort-pool') then
    -- The demo budget and a workshop's pool (0059) pay only try mode.
    if j.kind <> 'try' then raise exception 'The demo budget pays only try mode' using errcode = '42501'; end if;
  else
    raise exception 'unsupported payer' using errcode = '22023';
  end if;
  -- A person's debt blocks them until it is cleared. The demo budget and a workshop pool are the operator's money:
  -- a small debt there only lowers what is left (the balance below is lots − debt), it doesn't refuse everybody (G8 M2).
  if a.debt > 0 and a.kind not in ('demo-budget', 'cohort-pool') then
    raise exception 'Clear the outstanding balance first' using errcode = '42501';
  end if;
  if public.ledger_balance(a.id) < p_estimate then
    raise exception 'Not enough credit' using errcode = '53400';
  end if;
  v_free_margin := greatest(0, 5 - coalesce((select sum(margin) from public.holds where account_id = a.id and status = 'open'), 0));
  v_margin := least(greatest(p_estimate * 0.10, 1), v_free_margin);
  insert into public.holds (job_id, account_id, margin) values (p_job, a.id, v_margin) returning id into v_hold;
  v_got := public.ledger_take(a.id, v_hold, p_estimate);
  update public.holds set drawn = v_got where id = v_hold;
  insert into public.ledger_entries (account_id, kind, amount, job_id, idempotency_key)
  values (a.id, 'hold', v_got, p_job, 'hold:' || p_job);
end $$;

create or replace function public.ledger_extend(p_job uuid, p_more numeric, p_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare h public.holds; v_got numeric;
begin
  if exists (select 1 from public.ledger_entries where idempotency_key = 'extend:' || p_job || ':' || p_key) then return true; end if;
  p_more := ceil(p_more * 10000) / 10000;  -- G8 L2
  select * into h from public.holds where job_id = p_job and status = 'open';
  if not found then return false; end if;
  perform 1 from public.ledger_accounts where id = h.account_id for update;
  -- Re-read under the lock: a release may have won the race (G8 L5).
  select * into h from public.holds where id = h.id;
  if h.status <> 'open' then return false; end if;
  if public.ledger_balance(h.account_id) < p_more then return false; end if;
  v_got := public.ledger_take(h.account_id, h.id, p_more);
  update public.holds set drawn = drawn + v_got where id = h.id;
  insert into public.ledger_entries (account_id, kind, amount, job_id, idempotency_key)
  values (h.account_id, 'hold', v_got, p_job, 'extend:' || p_job || ':' || p_key);
  return true;
end $$;

create or replace function public.ledger_release(p_job uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare h public.holds;
begin
  select * into h from public.holds where job_id = p_job;
  if not found or h.status = 'released' then return; end if;  -- idempotent: release:<job>
  perform 1 from public.ledger_accounts where id = h.account_id for update;
  select * into h from public.holds where id = h.id;
  if h.status = 'released' then return; end if;
  perform public.ledger_return_to_lots(h.id, h.account_id, p_job, greatest(0, h.drawn - h.captured), 'release:' || p_job);
  update public.holds set status = 'released' where id = h.id;
  insert into public.ledger_entries (account_id, kind, amount, job_id, idempotency_key)
  values (h.account_id, 'release', greatest(0, h.drawn - h.captured), p_job, 'release:' || p_job);
end $$;

-- refund (platform fault): the captured cost of one call comes back. Of its
-- overrun (the part that went to debt), what is still owed reduces debt, and
-- what was already paid (by a later lot: a top-up paid it) comes back as a
-- paid lot (G8 round 2 L-A). The rest goes back to the lots the hold drew
-- from (G8 L3: granted credit stays granted, with its expiry). `captured` is
-- never lowered, so release can't return the same credit twice.
create or replace function public.ledger_refund(p_job uuid, p_call text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare h public.holds; v_cost numeric; v_over numeric; v_owed numeric;
begin
  if exists (select 1 from public.ledger_entries where idempotency_key = 'refund:' || p_job || ':' || p_call) then return; end if;
  select amount into v_cost from public.ledger_entries where idempotency_key = 'capture:' || p_job || ':' || p_call;
  if not found then raise exception 'nothing captured for that call' using errcode = '22023'; end if;
  select * into h from public.holds where job_id = p_job;
  perform 1 from public.ledger_accounts where id = h.account_id for update;
  if exists (select 1 from public.ledger_entries where idempotency_key = 'refund:' || p_job || ':' || p_call) then return; end if;
  v_over := least(v_cost, coalesce((select amount from public.ledger_entries where idempotency_key = 'overrun:' || p_job || ':' || p_call), 0));
  v_owed := least(v_over, (select debt from public.ledger_accounts where id = h.account_id));
  update public.ledger_accounts set debt = debt - v_owed where id = h.account_id;
  if v_over - v_owed > 0 then
    insert into public.credit_lots (account_id, credit_kind, source, remaining)
    values (h.account_id, 'paid', 'refund:' || p_job || ':' || p_call, v_over - v_owed);
  end if;
  if v_cost - v_over > 0 then
    perform public.ledger_return_to_lots(h.id, h.account_id, p_job, v_cost - v_over, 'refund:' || p_job || ':' || p_call);
  end if;
  insert into public.ledger_entries (account_id, kind, amount, job_id, idempotency_key, note)
  values (h.account_id, 'refund', v_cost, p_job, 'refund:' || p_job || ':' || p_call, p_reason);
end $$;

-- ---------------------------------------------------------------------------
-- Stripe (latest: 0044): events of the same second
-- ---------------------------------------------------------------------------

-- Refunds only add up, so of two totals stamped the same second the larger is the later.
create or replace function public.ledger_payment_refunded(p_payment_intent text, p_total_cents int, p_as_of bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_total_cents < 0 then raise exception 'bad amount' using errcode = '22023'; end if;
  perform public.stripe_lock_payment(p_payment_intent);
  insert into public.stripe_payments (payment_intent, refunded_cents, as_of) values (p_payment_intent, p_total_cents, p_as_of)
  on conflict (payment_intent) do update
    set refunded_cents = excluded.refunded_cents, as_of = excluded.as_of, updated_at = now()
    where public.stripe_payments.as_of < excluded.as_of
       or (public.stripe_payments.as_of = excluded.as_of and public.stripe_payments.refunded_cents < excluded.refunded_cents);
  perform public.ledger_reconcile_payment(p_payment_intent);
end $$;

-- Funds are withdrawn before they can be reinstated, so of the two in the same second the reinstatement is the later.
create or replace function public.ledger_payment_dispute(p_payment_intent text, p_dispute text, p_amount_cents int, p_withdrawn boolean, p_as_of bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_amount_cents < 0 then raise exception 'bad amount' using errcode = '22023'; end if;
  perform public.stripe_lock_payment(p_payment_intent);
  insert into public.stripe_disputes (dispute_id, payment_intent, amount_cents, withdrawn, as_of)
  values (p_dispute, p_payment_intent, p_amount_cents, p_withdrawn, p_as_of)
  on conflict (dispute_id) do update
    set withdrawn = excluded.withdrawn, amount_cents = excluded.amount_cents, as_of = excluded.as_of, updated_at = now()
    where public.stripe_disputes.payment_intent = excluded.payment_intent
      and (public.stripe_disputes.as_of < excluded.as_of
           or (public.stripe_disputes.as_of = excluded.as_of and public.stripe_disputes.withdrawn and not excluded.withdrawn));
  perform public.ledger_reconcile_payment(p_payment_intent);
end $$;

-- ---------------------------------------------------------------------------
-- Course allowance month end (latest: 0043, 0045)
-- ---------------------------------------------------------------------------

-- Settle an ended allowance under p_key: its debt is paid from what is left,
-- each lot's rest goes back to the account that funded it (lot_origins; the
-- course owner for a lot with no recorded origin), and debt the lots can't
-- cover becomes the owner's debt. When an owner is needed and the course has
-- none, nothing changes: the course is recorded in ledger_problems and false
-- is returned (the next run tries again). Idempotent by p_key.
create function public.ledger_allowance_settle(p_acc uuid, p_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare a public.ledger_accounts; v_owner uuid; v_owner_acc uuid; v_debt numeric; v_back numeric := 0; v_paid numeric := 0;
        v_pay numeric; v_give numeric; v_to uuid; l record;
begin
  select * into a from public.ledger_accounts where id = p_acc and kind = 'course-allowance';
  if not found then return true; end if;
  select user_id into v_owner from public.course_members where package_id = a.package_id and role = 'owner' limit 1;
  if v_owner is not null then v_owner_acc := public.ledger_user_account(v_owner); end if;
  -- Lock the allowance, its funders and the owner, in a fixed order.
  perform 1 from public.ledger_accounts
   where id = p_acc or id = v_owner_acc
      or id in (select c.account_id from public.credit_lots x
                  join public.lot_origins o on o.lot_id = x.id
                  join public.credit_lots c on c.id = o.source_lot_id
                 where x.account_id = p_acc)
   order by id for update;
  if exists (select 1 from public.ledger_entries where idempotency_key = p_key) then return true; end if;
  select * into a from public.ledger_accounts where id = p_acc;
  v_debt := a.debt;
  if v_owner_acc is null
     and (v_debt > coalesce((select sum(remaining) from public.credit_lots where account_id = p_acc), 0)
          or exists (select 1 from public.credit_lots x where x.account_id = p_acc and x.remaining > 0
                       and not exists (select 1 from public.lot_origins o where o.lot_id = x.id))) then
    insert into public.ledger_problems (key, reason)
    values ('allowance:' || p_acc,
            format('Course %s has no owner, so its %s allowance can''t be settled (unused credit or an overrun of %s credits). Give the course an owner; the next month-end run finishes it.',
                   a.package_id, to_char(a.month, 'YYYY-MM'), v_debt))
    on conflict (key) do update set reason = excluded.reason, at = now();
    raise warning 'ledger month end: allowance % (course %) has no owner; skipped', p_acc, a.package_id;
    return false;
  end if;
  for l in select id, remaining from public.credit_lots where account_id = p_acc and remaining > 0 order by created_at, id loop
    v_pay := least(v_debt, l.remaining);
    v_give := l.remaining - v_pay;
    v_debt := v_debt - v_pay;
    v_paid := v_paid + v_pay;
    update public.credit_lots set remaining = 0 where id = l.id;
    if v_give > 0 then
      v_to := coalesce((select c.account_id from public.lot_origins o join public.credit_lots c on c.id = o.source_lot_id
                         where o.lot_id = l.id order by c.created_at limit 1), v_owner_acc);
      perform public.ledger_new_lot(v_to, 'paid', p_key || ':' || l.id, v_give, null, 'transfer-in', p_key || ':in:' || l.id);
      v_back := v_back + v_give;
    end if;
  end loop;
  insert into public.ledger_entries (account_id, kind, amount, idempotency_key) values (p_acc, 'transfer-out', v_back, p_key);
  if v_paid > 0 then
    insert into public.ledger_entries (account_id, kind, amount, idempotency_key) values (p_acc, 'debt-paid', v_paid, p_key || ':debt');
  end if;
  if v_debt > 0 then
    -- The overrun the allowance can't cover is the owner's (it was spent on the owner's course).
    update public.ledger_accounts set debt = debt + v_debt where id = v_owner_acc;
    insert into public.ledger_entries (account_id, kind, amount, idempotency_key, note)
    values (p_acc, 'transfer-in', v_debt, p_key || ':debt-out', 'overrun moved to the course owner');
    insert into public.ledger_entries (account_id, kind, amount, idempotency_key, note)
    values (v_owner_acc, 'overrun', v_debt, p_key || ':debt-in', 'the course allowance''s overrun');
  end if;
  update public.ledger_accounts set debt = 0 where id = p_acc;
  delete from public.ledger_problems where key = 'allowance:' || p_acc;
  return true;
end $$;

create or replace function public.ledger_allowance_return(p_package text, p_month date)
returns void language plpgsql security definer set search_path = '' as $$
declare v_acc uuid;
begin
  p_month := date_trunc('month', p_month)::date;  -- one key per month, whatever day is passed
  select id into v_acc from public.ledger_accounts where kind = 'course-allowance' and package_id = p_package and month = p_month;
  if v_acc is null then return; end if;
  perform public.ledger_allowance_settle(v_acc, 'return:' || p_package || ':' || p_month);
end $$;

create or replace function public.ledger_month_end()
returns int language plpgsql security definer set search_path = '' as $$
declare a record; v_key text; n int := 0;
begin
  for a in
    select id, package_id, month from public.ledger_accounts
     where kind = 'course-allowance' and month < date_trunc('month', now())::date
     order by id
  loop
    -- One course's trouble never stops the others (G8 L4).
    begin
      v_key := 'return:' || a.package_id || ':' || a.month;
      if not exists (select 1 from public.ledger_entries where idempotency_key = v_key) then
        if public.ledger_allowance_settle(a.id, v_key) then n := n + 1; end if;
        continue;
      end if;
      -- Late credit or late usage on an ended allowance (§9.7): settled the same way.
      if coalesce((select sum(remaining) from public.credit_lots where account_id = a.id), 0) <= 0
         and (select debt from public.ledger_accounts where id = a.id) <= 0 then
        delete from public.ledger_problems where key = 'allowance:' || a.id;  -- nothing left: an old problem is moot (G8 round 2 L-C)
        continue;
      end if;
      v_key := 'late-return:' || a.id || ':' || (select count(*) from public.ledger_entries where account_id = a.id and kind = 'transfer-out');
      if public.ledger_allowance_settle(a.id, v_key) then n := n + 1; end if;
    exception when others then
      insert into public.ledger_problems (key, reason)
      values ('allowance:' || a.id, format('Month end failed for course %s (%s): %s', a.package_id, to_char(a.month, 'YYYY-MM'), sqlerrm))
      on conflict (key) do update set reason = excluded.reason, at = now();
      raise warning 'ledger month end: allowance % failed: %', a.id, sqlerrm;
    end;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Try mode and the orphan sweep (latest: 0051, 0045)
-- ---------------------------------------------------------------------------

-- End a demo run: the job's keys stop working now. p_settled = the run ended
-- normally (the route saw every model call come back, so nothing can still
-- charge): the hold is released at once (G8 round 2 M-A). Otherwise (error,
-- abort, timeout; the default) it is released 11 minutes later (the gateway's
-- longest call is 10), by the orphan sweep, so a call still running when the
-- browser gave up is charged to the hold (G8 M2).
drop function public.try_finish(uuid);
create function public.try_finish(p_job uuid, p_settled boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.try_runs where job_id = p_job) then raise exception 'not a demo run' using errcode = '22023'; end if;
  update public.ai_jobs set status = 'done' where id = p_job and status = 'running';
  perform public.gateway_revoke_job(p_job);
  if p_settled then
    perform public.ledger_release(p_job);
  else
    update public.holds set release_after = coalesce(release_after, now() + interval '11 minutes') where job_id = p_job and status = 'open';
  end if;
end $$;

create or replace function public.ledger_sweep_orphans(p_idle interval default interval '1 hour')
returns int language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  for r in
    select h.job_id, j.status
      from public.holds h join public.ai_jobs j on j.id = h.job_id
     where h.status = 'open'
       and (h.release_after is null or h.release_after <= now())
       and (j.status in ('done', 'cancelled')
            or (j.status = 'running'
                and greatest(j.created_at, coalesce((select max(e.created_at) from public.ledger_entries e where e.job_id = h.job_id), j.created_at))
                    < now() - p_idle))
  loop
    if r.status = 'running' then
      update public.ai_jobs set status = 'cancelled' where id = r.job_id and status = 'running';
    end if;
    perform public.ledger_release(r.job_id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'ledger_return_to_lots(uuid, uuid, uuid, numeric, text)', 'ledger_allowance_settle(uuid, text)',
    'ledger_hold(uuid, uuid, numeric)', 'ledger_extend(uuid, numeric, text)', 'ledger_release(uuid)',
    'ledger_refund(uuid, text, text)', 'ledger_payment_refunded(text, int, bigint)',
    'ledger_payment_dispute(text, text, int, boolean, bigint)', 'ledger_allowance_return(text, date)',
    'ledger_month_end()', 'try_finish(uuid, boolean)', 'ledger_sweep_orphans(interval)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
