-- 0111: the course's private files (owner request 2026-12-03): any kind of file in a course's Private tab, kept under
-- private/files/ in the course's private working repo (never published), and the operator's "Largest private file".
--
-- WHY. The Private tab takes any file (PDF, Word, Excel, PowerPoint, data, archives …). Its bytes go straight to
-- GitHub as a blob (never into this database or a storage bucket); the upload ledger (course_blobs, 0064) records each
-- one so the committer accepts the blob, as for figures. The ledger only knew picture kinds; a private file is "file".
-- The largest file is an operator setting next to the assistant's (Admin → Credit): 25 MB while none is set, at most
-- 95 MB (GitHub refuses a file over 100 MB).
--
-- WHAT (additive).
--  * course_blobs.kind: also 'file' (a private file, any bytes). Existing rows unchanged.
--  * credit_settings.max_private_file_mb: a row may set it alone (a new row is a new setting, as 0109/0110); the
--    newest row that sets it is in force. The "sets something" check now counts it.
--  * max_private_file_mb(): the newest row that sets it; 25 while none.
--
-- READ-ONLY PRE-CHECK: none (a wider check, a new column, a new function).
-- DEPLOY ORDER: after 0110; before the web and worker builds that call max_private_file_mb() (until then they use 25
-- and say so in the log; an upload before this migration is refused by the ledger's old check and the person is told
-- to try again later — nothing is half-kept).

alter table public.course_blobs drop constraint if exists course_blobs_kind_check;
alter table public.course_blobs add constraint course_blobs_kind_check
  check (kind in ('png', 'jpeg', 'gif', 'webp', 'svg', 'file'));

alter table public.credit_settings add column if not exists max_private_file_mb int
  check (max_private_file_mb is null or (max_private_file_mb >= 1 and max_private_file_mb <= 95));
alter table public.credit_settings drop constraint if exists credit_settings_sets_something;
alter table public.credit_settings add constraint credit_settings_sets_something
  check (max_job_credits is not null or max_job_minutes is not null or max_private_file_mb is not null);

create function public.max_private_file_mb() returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select max_private_file_mb from public.credit_settings where valid_from <= now() and max_private_file_mb is not null
                    order by valid_from desc, version desc limit 1), 25)
$$;
revoke execute on function public.max_private_file_mb() from public, anon;
grant execute on function public.max_private_file_mb() to authenticated, service_role;
