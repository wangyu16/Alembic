# v3 courses on Discover (S3) — mini-spec

**Status:** built 2026-11-13 (S3, the E4 open item "v3 courses on Discover"); migration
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
| author credit | the owner's name (as element pages and copies credit it) |
| adapted from | the course's link to its original (`course_upstreams`): title, the original's website, its owner's name |
| adapted by N courses | published, not archived copies made by other people |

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
`course_watch` leak, `course_upstreams` link) that refreshes the listing in the same transaction,
best effort: a failure to refresh never fails the Publish record or the write. Discover's pages
are cached for up to 2 minutes.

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
| DV.1 | A published, openly licensed v3 course with a built website is found by Discover's search (title, chapter, subject, description words) and counted in its facets, with the §2 fields | `apps/web/src/lib/discover-v3.sql.test.ts` "DV.1" |
| DV.2 | Not listed before a Publish, before the website is built, or with a licence that isn't open | same, "DV.2" |
| DV.3 | Only what Publish produced: the run records exactly the committed public manifest (also for an unchanged run and a run recovered from its trailer); draft chapters, statuses, repositories, unpublished edits and private files are never listed or searchable; a full rebuild projects the same | same, "DV.3"; `packages/package-ops/src/publish-job.discover.test.ts` |
| DV.4 | A later Publish updates the listing (title, chapters, updated time; first listed time kept); a published licence that isn't open takes it off | `discover-v3.sql.test.ts` "DV.4" |
| DV.5 | Archive, no recorded public copy, and an open leak take it off (search, facets and the read policy behind `/p`, the feed and the sitemaps); restore and a closed leak bring it back | same, "DV.5" |
| DV.6 | A copy names its original (title, website, owner); the original counts published, unarchived copies by other people | same, "DV.6" |
| DV.7 | Old-model and v3 listings are found side by side; an old consent row never lists a v3 course | same, "DV.7"; existing discovery suites unchanged (`loop-r2-cor`, `discovery-search`, `listing-consent`, `package-trust`, `rpc-limits`, …) |
| DV.8 | The v3 helpers are closed to the API roles; a failing projection never fails the Publish record | same, "DV.8" |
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
