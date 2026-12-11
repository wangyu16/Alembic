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

-- The sign-in service also loads each account's identities and reads their created_at / updated_at as required
-- times; the same 27 test accounts' GitHub identities had both NULL (second read-only count, 2026-11-21).
update auth.identities set
  created_at = coalesce(created_at, now()),
  updated_at = coalesce(updated_at, now())
where created_at is null or updated_at is null;

-- The same test accounts' metadata was double-encoded: a JSON *string* holding the object text, which the sign-in
-- service can't read as an object ("cannot unmarshal string into models.JSONMap", Supabase auth log, 2026-11-21).
update auth.users set raw_user_meta_data = (raw_user_meta_data #>> '{}')::jsonb where jsonb_typeof(raw_user_meta_data) = 'string';
update auth.users set raw_app_meta_data = (raw_app_meta_data #>> '{}')::jsonb where jsonb_typeof(raw_app_meta_data) = 'string';
update auth.identities set identity_data = (identity_data #>> '{}')::jsonb where jsonb_typeof(identity_data) = 'string';
