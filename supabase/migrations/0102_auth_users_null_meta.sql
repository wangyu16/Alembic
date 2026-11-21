-- 0102: finish what 0097 started — accounts the sign-in service can't list.
--
-- WHY. After 0097, Admin → Users on testing still showed "Database error finding users". The sign-in service (GoTrue)
-- also reads raw_app_meta_data and raw_user_meta_data as JSON objects and fails on NULL; 27 test accounts inserted
-- with raw SQL by old tests had both NULL (found 2026-11-21 with a read-only count on auth.users).
--
-- WHAT. Set NULL metadata to '{}', as the sign-in service itself writes it. A no-op where every account was made by
-- the sign-in service (production).

update auth.users set
  raw_app_meta_data  = coalesce(raw_app_meta_data,  '{}'::jsonb),
  raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
where raw_app_meta_data is null or raw_user_meta_data is null;
