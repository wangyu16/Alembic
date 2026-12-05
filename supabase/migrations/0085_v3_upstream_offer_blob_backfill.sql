-- 0085: The offer baseline's blob for "Keep mine" answers recorded before 6139cf6 (audit round 6 G, 2026-11-07).
--
-- docs/specs/v3/adapt-suggest-update-v3.md §7. Take combines from the offer baseline (upstream_version + upstream_blob,
-- blind round 3 P2). Before 6139cf6, Keep mine moved upstream_version to the version declined but left upstream_blob
-- at the earlier version's blob, so the baseline can't be proven and Take falls back to the merge base (the app does
-- that since audit round 6 G; a declined passage is then offered again). Where the original still publishes the
-- version declined, its blob is known: this records it, so the declined passage stays declined.
-- Rows whose blob already matches, figures, and versions no longer published are untouched.
--
-- READ-ONLY PRE-CHECK:
--   select f.package_id, f.file_key, f.upstream_version, f.upstream_blob, pf.blob_sha
--     from public.upstream_files f
--     join public.course_upstreams u on u.package_id = f.package_id
--     join public.published_files pf on pf.package_id = u.upstream_id and pf.path = f.upstream_path
--    where pf.version = f.upstream_version and not f.is_binary and f.upstream_blob is distinct from pf.blob_sha;
-- DEPLOY ORDER: any (after 0083; independent of 0084). Safe to run again.

update public.upstream_files f
   set upstream_blob = pf.blob_sha
  from public.course_upstreams u
  join public.published_files pf on pf.package_id = u.upstream_id
 where u.package_id = f.package_id
   and pf.path = f.upstream_path
   and pf.version = f.upstream_version
   and not f.is_binary
   and f.upstream_blob is distinct from pf.blob_sha;
