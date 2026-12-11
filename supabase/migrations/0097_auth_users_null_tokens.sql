-- 0097: repair accounts that the sign-in service can't list.
--
-- WHY. Admin → Users showed "0 accounts. Couldn't read the account list."
-- on testing. auth.admin.listUsers failed with "Database error finding users"
-- (500): the sign-in service (GoTrue) reads the token columns of auth.users as
-- plain strings and fails on NULL. 27 test accounts (realpg-*, e2e-*, gw-*
-- @test.invalid) had been inserted with raw SQL that left those columns NULL
-- (and created_at NULL), so one bad row hid every account.
--
-- WHAT. Set the NULL token columns to '' and a NULL created_at to now(), as the
-- sign-in service itself writes them. A no-op where every account was made by
-- the sign-in service (production). The test that inserted such rows
-- (apps/web/src/lib/realpg.concurrency.test.ts) now writes them the same way.

update auth.users set
  confirmation_token         = coalesce(confirmation_token, ''),
  recovery_token             = coalesce(recovery_token, ''),
  email_change_token_new     = coalesce(email_change_token_new, ''),
  email_change               = coalesce(email_change, ''),
  phone_change               = coalesce(phone_change, ''),
  phone_change_token         = coalesce(phone_change_token, ''),
  email_change_token_current = coalesce(email_change_token_current, ''),
  reauthentication_token     = coalesce(reauthentication_token, ''),
  created_at                 = coalesce(created_at, now()),
  updated_at                 = coalesce(updated_at, now())
where confirmation_token is null or recovery_token is null
   or email_change_token_new is null or email_change is null
   or phone_change is null or phone_change_token is null
   or email_change_token_current is null or reauthentication_token is null
   or created_at is null or updated_at is null;
