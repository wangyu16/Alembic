-- Save speed (2026-12-08): the worker hears of a queued change at once instead of at its next 3-second poll.
--
-- Every insert into the write queue notifies `alembic_write_queue` with the row's course id. A trigger rather than a
-- change to queue_insert: every way into the queue is covered (queue_insert, enqueue_write, and any later function
-- that inserts directly), and queue_insert's body (0037) stays as it is. NOTIFY is sent at commit, so the worker never
-- hears of a row it can't read yet; a rolled-back insert sends nothing. Identical notifications in one transaction are
-- sent once. Additive: nothing reads the channel but the worker, and the worker's poll stays as the fallback.
--
-- The payload is the course id only (no text, no path, no person).

create or replace function public.write_queue_wake()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_notify('alembic_write_queue', new.package_id);
  return null;
end;
$$;

revoke execute on function public.write_queue_wake() from public, anon, authenticated;

drop trigger if exists write_queue_wake on public.write_queue;
create trigger write_queue_wake
  after insert on public.write_queue
  for each row execute function public.write_queue_wake();
