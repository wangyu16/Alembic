# v3 courses on Discover (S3) — mini-spec

**Status:** built 2026-11-13, audit rounds 1 and 2 fixed (§9) (S3, the E4 open item "v3 courses on Discover"); migration
`0096_v3_discover_listing.sql` NOT applied. Frame: family `docs/SITE-TYPE-CONTRACT.md` §11
("Discovery reads only what the definition declares … It ranks nothing by content"),
`publisher-v3.md`, `element-sharing-v3.md` §5, `adapt-suggest-update-v3.md` §6 decision 3.
Alembic is mechanism here: it lists what a Publish put on the website; it judges nothing.

## 1. What was missing

Discover (`/portal`), the course pages (`/p/{id}`), the feed (`/feed/courses.jsonld`) and the
sitemaps all read one table, `discovery_courses` (search and facets through
`discovery_course_matches`; `/p`, the feed and the sitemaps through its read policy,
`discovery_course_listable`). Only the old model's projector wrote it, and only for a course with
a "List publicly" consent row, reading the course's own manifest. A v3 course has no consent row
(v3 has no List step), and its manifest in the database is the *working* one (draft chapters,
page statuses, options), which must never be shown. So no v3 course was ever listed; `/p/{id}`
answered 404 for every v3 course.

## 2. What a published v3 course contributes

All from the **public manifest its last Publish committed** (`alembic.json` in the public copy,
`PublicManifestV3`), kept on the run as `publish_runs.public_manifest`, plus the run records:

| Discover shows | From |
|---|---|
| title | public manifest `title` |
| description | `details.description` |
| licence (and the licence filter) | `license`; listed only when it is one of the open licences |
| subject facet ("discipline") | `details.subject`, trimmed and lower-cased |
| level facet | `details.level`, trimmed and lower-cased |
| who it's for | `details.audience` (shown on the course page; searched) |
| chapter list | `units[].title` in order: only the chapters on the website |
| website address | the URL the website build recorded (`results.site.url`) |
| source files link | the recorded public copy (`packages.public_repo`) |
| listed / updated | the first / latest committed Publish |
| author credit | the owner's name (as element pages and copies credit it); follows a rename of the owner |
| adapted from | the course's link to its original (`course_upstreams.upstream_id` only). While the original is listed: the title of the original's last Publish, its website, its owner's name, and they follow the original's next Publish or rename. While it isn't: "Adapted from another course", no title, website or name (never the copy's own record, which may hold the original's unpublished working title) |
| adapted by N courses | copies made by other people that are listed themselves |

Fixed for every v3 course, so nothing ranks by content: accessibility "not checked", completeness
0, no keywords or topics, 0 shared files (a v3 course's shared figures and sections are listed in
the elements tab from `shared_elements`, element-sharing §5). Search matches the title (most),
chapter titles, subject and level, then description, audience and the owner's name.

The detail ids `description`, `subject`, `level`, `audience` are the bundled course type's
(`oer-course`); any other detail is not shown. (Owner question O-S3.1.)

## 3. When it appears and disappears

A v3 course is **listed** while all of these hold (`discovery_v3_listable`):

1. it has a committed Publish, and its latest committed Publish recorded a public manifest with a
   title and an **open licence**;
2. its public copy is recorded (`packages.public_repo`);
3. its **website has been built** at least once (a run marked `site-built` with an https address);
4. it is **not archived**;
5. **no leak is open** (Door C found private-space files in the public copy: `course_watch`).

So it appears with the first Publish of an openly licensed course once its website is built, and
changes at each later Publish (a renamed course, a new chapter, a licence change). It disappears
at once on archive, when no public copy is recorded (unpublish), when a Publish makes the licence
not open, and while a leak is open (it comes back when the leak closes). A change not yet
published (a rename, a new description, a draft chapter) changes nothing on Discover.

Each of these is a database event (a run's status or manifest, `packages` archive / public copy,
`course_watch` leak, `course_upstreams` link, the owner's name in `profiles`) that refreshes the
listing in the same transaction, best effort: a failure to refresh never fails the Publish record
or the write. A refresh that fails takes the listing down (never an out-of-date one) and queues the
course in `discovery_pending`, which the background drain projects again; a full rebuild
(`discovery_rebuild`) projects every v3 course with a committed Publish. Archive, the public copy
and a leak are also checked live on every read (search, facets, the read policy), so they hold
even while a refresh waits in the queue; what only a Publish changes (title, licence, chapters,
website built) is checked when the listing is written (`discovery_courses.listed`). Discover's
pages are cached for up to 2 minutes.

Accepted windows (audit r1):
- A Publish whose job stops after the public copy is committed but before the run is marked
  committed (`markCommitted`) leaves the older listing in place until the run is recovered from its
  commit trailer by the next Publish (publisher-v3 P.11); the recovered run carries
  the public manifest it committed (DV.3), and the listing follows then. In that window the public
  copy is already newer than Discover's text; nothing private is shown.
- A refresh that cannot take the course's projector lock (another refresh of it is running) is
  queued, not waited for; the listing follows at the next drain.

Courses published before migration 0096 have runs with no public manifest: they are listed at
their next Publish.

## 4. Privacy

- Only the public manifest a Publish committed is read for the listing, never the working
  manifest, the working repository, the private space, sources, or a draft. The old projector
  can't read a v3 course either: `discovery_refresh_package` hands every v3 course to
  `discovery_refresh_v3` before anything else.
- The course page reads nothing more of a v3 course: its chapter titles stay plain text (the
  chapter links of the old model came from the working manifest).
- The owner's name is the only thing read outside the Publish records; it is already public on
  the course's shared elements and in copies' credits.
- An element row of a v3 course in the old element index (`discovery_elements`) is never public
  (`discovery_element_listable` / `discovery_element_matches` leave v3 courses out; 0096 sweeps any
  left over).
- An old "List publicly" consent row of a v3 course is never public (the `portal_registrations`
  read policy uses `discovery_consent_listable`, which leaves v3 courses out), and the old listing
  step refuses a v3 course.

## 5. Old and new listings until the cut-over

Old-model listings (consent row, old projector) and v3 listings live in the same table and are
searched, filtered, paged, fed and mapped together, by the same functions. An old consent row
never lists a v3 course. At the cut-over (A1) the old path goes with the old model.

## 6. Adapt from Discover

A v3 course's page offers "Adapt the whole course", which opens the workspace's "Adapt a published
course" with the course chosen (the same action as adapt-suggest-update §2; decision 3). The old
model's chapter-into-chapter picker is not offered for a v3 course.

## 7. Claims (bound to tests)

| Claim | Statement | Test |
|---|---|---|
| DV.1 | A published, openly licensed v3 course with a built website is found by Discover's search (title, chapter, subject, description words) and counted in its facets, with the §2 fields; the owner's credit follows a rename | `apps/web/src/lib/discover-v3.sql.test.ts` "DV.1", "audit r1 L3" |
| DV.2 | Not listed before a Publish, before the website is built, or with a licence that isn't open | same, "DV.2" |
| DV.3 | Only what Publish produced: the run records exactly the committed public manifest (also for an unchanged run and a run recovered from its trailer); draft chapters, statuses, repositories, unpublished edits and private files are never listed or searchable; a full rebuild projects the same and recreates a lost listing; an old element row of a v3 course is never public | same, "DV.3", "audit r1 M2", "audit r1 L5"; `packages/package-ops/src/publish-job.discover.test.ts` |
| DV.4 | A later Publish updates the listing (title, chapters, updated time; first listed time kept); a published licence that isn't open takes it off | `discover-v3.sql.test.ts` "DV.4" |
| DV.5 | Archive, no recorded public copy, and an open leak take it off (search, facets and the read policy behind `/p`, the feed and the sitemaps); restore and a closed leak bring it back | same, "DV.5" |
| DV.6 | A copy names its original as the original is listed (title of its last Publish, website, owner), following its changes (also after a failed refresh of the original, and its deletion), and names no title when it isn't listed; the original counts copies by other people that are listed; the lineage trigger fires only when the link changes | same, "DV.6", "audit r1 M1", "audit r1 L1", "audit r1 L4", "audit r2 M-a", "audit r2 L-b" |
| DV.7 | Old-model and v3 listings are found side by side; an old consent row never lists a v3 course and is never public for one; the old listing step refuses a v3 course | same, "DV.7", "audit r1 L6"; `apps/web/src/lib/v3-listing.test.ts`; existing discovery suites unchanged (`loop-r2-cor`, `discovery-search`, `listing-consent`, `package-trust`, `rpc-limits`, …) |
| DV.8 | The v3 helpers are closed to the API roles; a failing projection (in the write, or in the background drain) never fails the Publish record, takes the listing down and queues a retry that repairs it, keeping the drain's back-off; listings carry their `listed` flag and the latest-run lookup is indexed; a copy's refresh recounts its original only when the copy's listing comes or goes | same, "DV.8", "audit r1 M2", "audit r1 cost", "audit r2 L-a", "audit r2 M-b" |
| DV.9 | A v3 course page never reads the working manifest's chapters and offers the workspace's whole-course Adapt | `apps/web/src/lib/course-chapter-links.test.ts` "a v3 course's page" |

## 8. Owner questions

- **O-S3.1** Discover maps the course type's detail ids `description`, `subject`, `level`,
  `audience` by name. SITE-TYPE-CONTRACT §11 says Discovery reads "its details" but not which
  detail is the description or a filter. Should the type definition say it (for example a
  `discover: "description" | "filter"` mark on a detail), so another site type can be listed
  without Alembic naming its ids?
- **O-S3.2** v3 has no separate "List publicly" step: an openly licensed course is listed from its
  first Publish (Publish is the owner's explicit, confirmed act). Is an "unlisted but published"
  switch wanted (an open course with a website, kept off Discover)?

## 9. Rounds

### Round 1 (audit 2026-11-13, of f804b22) — fixed in 0096 (edited in place; not applied anywhere)

| Finding | Fix | Probe → test |
|---|---|---|
| M1 "adapted from" showed the copy's `upstream_title` (may be the original's unpublished working title; the copy can edit it) and owner | `discovery_v3_original`: title of the original's last committed public manifest, its website, its owner's name, only while the original is listed; otherwise none ("Adapted from another course"). A change of the original's listing (title, website, credit, listed or not) refreshes its copies (20 now, the rest queued) | "audit r1 M1" (2 tests) |
| M2 a v3 listing was never repaired: the rebuild skipped v3 courses; a failed refresh was silent | rebuild candidates include v3 courses with a committed Publish; `discovery_v3_refresh_failed` (from `discovery_refresh_safe`, `discovery_drain_queue`, the rebuild) deletes the listing and queues the course in `discovery_pending` | "audit r1 M2": rebuild recreates a deleted row; failed refresh → off + queued → drain repairs |
| L1 copies count included unlisted copies | count copies by others that pass `discovery_v3_listable` | "audit r1 L1" |
| L2 a crash before `markCommitted` leaves the older listing | accepted; window stated in §3 | — (DV.3 recovered-run test) |
| L3 owner credit stale after a rename | `profiles` trigger on `display_name` / `github_username`: refresh the owner's v3 listings (20 now, rest queued); copies follow through M1's cascade | "audit r1 L3" |
| L4 lineage trigger fired on every update | fires only when `package_id` / `upstream_id` change (the listing reads nothing else of the record) | "audit r1 L4" (queue probe under `alembic.discovery_cancelled`) |
| L5 old `discovery_elements` rows of v3 courses stayed public | `discovery_element_listable` / `discovery_element_matches` leave v3 courses out; one-time sweep in 0096 | "audit r1 L5" |
| L6 a leftover consent row of a v3 course became readable | `portal_registrations` read policy uses `discovery_consent_listable` (not v3); `registerPackageAction` refuses a v3 course | "audit r1 L6"; `v3-listing.test.ts` |
| Cost: search, facets and the read policy derived the whole v3 rule per row | `discovery_courses.listed` (written by the v3 projector) + live archive / public copy / leak checks; `publish_runs_committed` index (package_id, committed_at desc) where committed | "audit r1 cost"; measured below |

Cost, 10k listed courses (PGlite, best of 4, same process; auditor's data shapes; ms):

| | search '' | facets '' | search 'titration' | facets | search 'bulk course' | facets | RLS count |
|---|---|---|---|---|---|---|---|
| v2 baseline | 2158 | 342 | 1202 | 990 | 2994 | 819 | 642 |
| v3 before | 2769 | 2159 | 1902 | 1319 | 3001 | 1304 | 2879 |
| v2 baseline (2nd run) | 1221 | 243 | 685 | 479 | 1640 | 687 | 835 |
| v3 after | 1036 | 128 | 702 | 555 | 1471 | 651 | 674 |

Before: up to 6.3× (facets) and 4.5× (read policy) the v2 baseline; after: ≤ 1.16× on every
measure. The machine's noise between runs is about 2×, so each v3 row is compared with the v2 run
of the same process.

`rpc-limits` inventory: + `discovery_consent_listable` (a read-policy predicate, as
`discovery_course_listable`).

### Round 2 (audit 2026-11-13, of ec9655e) — fixed in 0096 (edited in place; not applied anywhere)

| Finding | Fix | Probe → test |
|---|---|---|
| M-a a copy kept naming its original after the original's refresh failed as it left Discover: copies were refreshed only when the original's own row changed, and the failed refresh had already deleted that row, so the drain saw "no row before, no row after" | `discovery_v3_refresh_copies` compares what each copy's listing shows (original id, title, website, owner) with what the original is now (`discovery_v3_original`) and refreshes only the copies that differ; `discovery_refresh_v3` calls it on every refresh (listed or not); `discovery_v3_refresh_failed` also recounts the course's original and queues its differing copies (all of them if comparing fails) | probe G → "audit r2 M-a" |
| M-b each copy refresh recounted its original (`discovery_v3_adaptations` over all N copies): a cascade over N copies was O(N²) | a copy's refresh recounts its original only when the copy's listing comes or goes (row listed before vs after); the failure path recounts once | probe F → "audit r2 M-b" (recount calls ≤ 2 for 40 copies; was 41) |
| L-a the background drain's failure branches (`discovery_flush_one`, `discovery_refresh_ids`) left a v3 listing as it was | each branch also calls `discovery_v3_refresh_failed` (a no-op for an old-model course); its re-queue merges into the entry without resetting the back-off. Both functions redefined verbatim in 0096 with lines marked "v3" | probe B → "audit r2 L-a" |
| L-b deleting an original left its copies naming it (`course_upstreams.upstream_id` has no foreign key) | `discovery_v3_package_delete` trigger (after delete of a v3 course): refresh its copies; best effort | probe A "delete" → "audit r2 L-b" |

Probe F (PGlite, an original renamed with N listed copies by others; 20 copies refreshed at Publish,
the rest drained; ms):

| N | publish before | drain before | publish after | drain after |
|---|---|---|---|---|
| 50 | 435 | 709 | 314 | 268 |
| 150 | 867 | 6380 | 107 | 540 |
| 300 | 2215 | 19276 | 126 | 1446 |

Grants: `discovery_on_v3_package_delete` closed to the API roles; `discovery_v3_refresh_copies`
is now `(text, boolean)`.
