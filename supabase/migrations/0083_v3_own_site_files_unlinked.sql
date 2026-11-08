-- 0083: A course's own site files are never linked to an original (audit round 4 A3, 2026-11-07).
--
-- docs/specs/v3/adapt-suggest-update-v3.md §7. Copies adapted before 0436a70 linked the original's README.md, LICENSE
-- or CITATION.cff; since then a course's About page, licence files and citation are its own and never travel (F3).
-- Testing has such rows (README.md in pkg-blind-a-test-course-copy-slggjybr, LICENSE in
-- pkg-blind-a-general-chemistry-copy-4hq9lqkm). The app filters them too (ownSiteFile); this removes the links, and
-- any page-skip record of them, so no list or action can reach them.
-- The names are the oer-course site type's (its readme document, licence files and citation file).
--
-- READ-ONLY PRE-CHECK:
--   select package_id, file_key, upstream_path, local_path from public.upstream_files
--    where upstream_path in ('README.md', 'LICENSE', 'CITATION.cff') or local_path in ('README.md', 'LICENSE', 'CITATION.cff');
-- DEPLOY ORDER: any (after 0082).

delete from public.upstream_files
 where upstream_path in ('README.md', 'LICENSE', 'CITATION.cff') or local_path in ('README.md', 'LICENSE', 'CITATION.cff');
delete from public.upstream_skipped where upstream_path in ('README.md', 'LICENSE', 'CITATION.cff');
-- Items about them go obsolete on the next look (the update set changes, so its item is replaced).
