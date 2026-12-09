-- Save speed, second batch (2026-12-09; queue-and-jobs-v3 §3.1, write-path-v3 §13): fewer database round trips per
-- committer row. Measured on testing: 12–18 statements one after another at ~140 ms each per row.
--
-- Additive: two new functions, service role only. Nothing existing changes; the current worker keeps calling
-- committer_acquire / committer_next / committer_finish, and the new worker falls back to them while this migration is
-- not applied (undefined function). Apply this first, then deploy the worker.
--
-- committer_take: committer_acquire, then (when the lease is the caller's) committer_next, in one call, with the row's
-- "after an outage" mark the store read in a statement of its own. Both functions are called as they are, so their
-- rules (strict order, dependencies, stopped returns, the abandonment count, the outage mark) stay where they are.
-- A given fence that is no longer the lease's claims nothing (the caller stops: the lease was taken over or lapsed).
--
-- committer_finish_landed: committer_finish, unchanged, then in the same transaction: a retry ends a wait for Door C
-- (held_since, 0095; the store cleared it in a statement of its own), and a done row records the versions it landed in
-- doc_versions with exactly recordLandedVersion's upsert (a version the page had before moves to this commit, so open
-- editors hear of it). All of it under committer_finish's fence check: a lost lease records nothing. A failure of the
-- versions' insert never undoes the finish (self-audit M2: a landed row always finishes, as before): it is rolled back
-- alone (a savepoint) and the function answers false, and the store then records them one by one as before (an error
-- there is thrown to the worker, as it was).

create or replace function public.committer_take(p_package text, p_holder text, p_fence bigint default null)
returns table (
  o_fence bigint, o_id uuid, o_package_id text, o_kind text, o_actor_id uuid, o_invoker_id uuid, o_attempts int,
  o_abandons int, o_planned_shas text[], o_created_at timestamptz, o_payload jsonb, o_after_outage boolean
)
language plpgsql security definer set search_path = '' as $$
declare v_fence bigint; r public.write_queue; v_after boolean;
begin
  v_fence := public.committer_acquire(p_package, p_holder);
  if v_fence is null or (p_fence is not null and v_fence <> p_fence) then
    o_fence := v_fence;
    return next;
    return;
  end if;
  select * into r from public.committer_next(p_package, p_holder, v_fence) limit 1;
  o_fence := v_fence;
  if r.id is not null then
    -- As SqlQueueStore.toRow: created before the course's outage mark (compared in SQL, G2 r3 LOW).
    select coalesce(r.created_at < c.last_retry_at, false) into v_after
      from public.course_committer c where c.package_id = p_package;
    o_id := r.id; o_package_id := r.package_id; o_kind := r.kind; o_actor_id := r.actor_id; o_invoker_id := r.invoker_id;
    o_attempts := r.attempts; o_abandons := r.abandons; o_planned_shas := r.planned_shas; o_created_at := r.created_at;
    o_payload := r.payload; o_after_outage := coalesce(v_after, false);
  end if;
  return next;
end $$;

create or replace function public.committer_finish_landed(
  p_id uuid, p_holder text, p_fence bigint, p_status text,
  p_result jsonb default null, p_error text default null, p_retry_after_seconds int default null,
  p_versions jsonb default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_pkg text;
begin
  perform public.committer_finish(p_id, p_holder, p_fence, p_status, p_result, p_error, p_retry_after_seconds);
  if p_status = 'retry' then
    update public.write_queue set held_since = null where id = p_id and held_since is not null;
  end if;
  if p_status = 'done' and jsonb_typeof(p_versions) = 'array' and jsonb_array_length(p_versions) > 0 then
    select package_id into v_pkg from public.write_queue where id = p_id;
    begin
      insert into public.doc_versions (package_id, path, version, commit_sha)
      select distinct on (x->>'path', x->>'version') v_pkg, x->>'path', x->>'version', x->>'commit'
        from jsonb_array_elements(p_versions) x
       where jsonb_typeof(x->'path') = 'string' and jsonb_typeof(x->'version') = 'string' and jsonb_typeof(x->'commit') = 'string'
      on conflict (package_id, path, version) do update set commit_sha = excluded.commit_sha, recorded_at = now()
       where public.doc_versions.commit_sha is distinct from excluded.commit_sha;
    exception when others then
      return false;
    end;
  end if;
  return true;
end $$;

revoke execute on function public.committer_take(text, text, bigint) from public, anon, authenticated;
revoke execute on function public.committer_finish_landed(uuid, text, bigint, text, jsonb, text, int, jsonb) from public, anon, authenticated;
grant execute on function public.committer_take(text, text, bigint) to service_role;
grant execute on function public.committer_finish_landed(uuid, text, bigint, text, jsonb, text, int, jsonb) to service_role;
