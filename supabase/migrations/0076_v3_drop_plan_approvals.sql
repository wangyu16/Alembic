-- The course-plan approvals of 0042/0061 are retired (owner 2026-10-30: plan approval is Coursewerk's workflow;
-- Publish goes by page status). Their table named two Coursewerk folders in a CHECK; nothing reads or writes it.
-- Alembic content-logic #23.
drop function if exists public.approve_part(text, text, text);
drop table if exists public.approvals;
