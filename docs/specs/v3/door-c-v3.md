# Door C v3 — the rest (force-push restore, public-repo watcher, catch-up sweep)

**Status:** built 2026-11-13 (S1; module B1, gate G5 pending). Design source:
`ALEMBIC-WORKSPACE-DESIGN.md` §7.3 (Door C), §8.4 #21, §9.4 (leak procedure);
`queue-and-jobs-v3.md` §4 (undo, force-push restore). What was already live:
webhook receiver (0048), re-fetch, own-write filter, undo of forbidden content,
Edited elsewhere items, versions recorded (`apps/worker/src/door-c-loop.ts`).

Boundary: everything here is **mechanism**. A file is public or private by
**where it is** (the private space of the package contract), never by its text.
The design's "a file matching a private file or source fingerprint" (§7.3, §9.4)
is a content comparison: it is Coursewerk's (FD-09/FD-10, B5 moved), and Door C
does **not** do it.

## 1. What Door C remembers (migration 0094)

`course_watch` (one row per course, service role only):

| Column | Meaning |
|---|---|
| `working_head`, `working_seen_at` | the last working-repo head Door C finished handling (any push to `main`, Alembic's own included), and when that push was received. A push received earlier never moves it back. |
| `public_head`, `public_seen_at` | the same for the public repo |
| `swept_at` | when the catch-up sweep last looked at the course |
| `leak_paths`, `leak_commits`, `leak_found_at`, `leak_closed_at` | an open leak: private-space files found in the public repo, and the public heads where they were seen (the first and the latest, at most 20) |

`github_events.source` (`webhook` / `sweep`): a push the sweep found is recorded
as a synthetic event (`delivery_id = sweep:<repo>:<head>`) and handled by the
same Door C code as a webhook push.

## 2. Restore after a force-push to the working repo

Detected two ways: GitHub's push event says `forced`, or the sweep finds the
recorded head is no longer in the history of the head (§4) and records the
event as forced.

The **restore target** is the newest of: Alembic's own last commit
(`lastOwnCommits`, unchanged), and the recorded `working_head` when it was seen
before this push and no undo row exists for it (a head whose push was undone
is never put back). If the target is still in the history of the new head, it
is an ordinary push, checked against **the target** rather than the head it
replaced (that head may hold what was undone, or be gone from the history).

Otherwise:
1. **Nothing is lost:** a snapshot `snapshot/before-github-<7 hex>` (a tag) is
   made at the target, with a `course_snapshots` row named "Before changes made
   on GitHub (<date>)". Every earlier version stays reachable from it. Repeated
   handling of the same push finds the tag (422) and goes on.
2. Every file that differs from the target is written forward again by **one**
   forced `system` row `undo:<head>` (priority 1): text as text, other files by
   their blob id (in the repo's history, reachable from the snapshot), files
   the push added are removed. `.github/` is never touched.
3. **One** Needs-you item (interrupting), no Git words: "Changes made on GitHub
   by <pusher> replaced the course's latest versions; Alembic put them back",
   naming the snapshot. More than 200 differing files, or a tree too large to
   list: nothing is written; the item says the earlier course is kept as that
   snapshot and can be restored from History.

## 3. The public-repo watcher

A push to a course's **public** repo. Alembic's own (the App's login, or a
Publish run's recorded commit) is checked for private files only; anyone
else's:

- **Leak** (§8.4 #21, §9.4): any file of the head tree in the private space
  (`inPrivateSpace`, from the package contract). Door C opens a leak on the
  course and raises one urgent item with the step-by-step procedure (delete the
  files from the public copy and its earlier versions, with Alembic support's
  help if wanted; change anything they reveal). While a leak is open,
  **Publish stops** with that reason and **website builds wait**. The site
  build also never takes a private-space file as input (defence in depth).
- **Closing a leak:** a later public push whose head holds no private-space
  file closes it **only if** none of the heads where it was seen is still in the
  head's history (the earlier versions were removed too). Removed only from the
  current version: the leak stays open and one item says the earlier versions
  still hold it.
- **Edits to public folders** (no leak): one Edited elsewhere item naming the
  pusher and the pages, saying the changes come into the course at the next
  Publish. **Choice (recommended, recorded):** the bring-in itself stays in
  Publish's existing drift step (queue-and-jobs §5 step 4), the one place that
  knows the acknowledged public head and Alembic's own crashed runs; the
  watcher only tells the owner promptly. The alternative (bring in at push
  time) would duplicate that logic and race Publish.
- Not reverted: the design brings public edits in, it never reverts them (and
  never rewrites the public history itself; R18, §9.4).

## 4. The catch-up sweep

Every 60 s the worker takes up to 10 courses not swept for 15 minutes (oldest
first), skipping any course with an unhandled push event or a change being
saved. Per course:

- **Working repo:** 1 call (`heads/main`). Same as the recorded head → done.
  No recorded head yet → the head is recorded as the baseline (nothing before
  the first sweep is replayed: it would duplicate items). Different → 1 call
  listing up to 100 commits from the head: the recorded head found → the
  commits after it; not found → 1 call: still an ancestor (more than 100
  commits) or not (**forced**). Only Alembic's own commits and not forced →
  the head is recorded, nothing else. Otherwise 1 call to GitHub's repository
  activity for the pusher (the build plan's recommended option; unknown →
  "someone"), and a synthetic event is recorded for Door C.
- **Public repo:** 1 call (`heads/main`). Same as recorded (or, with none
  recorded, the acknowledged public head) → done. A Publish run's commit →
  recorded. Otherwise 1 call to the activity for the pusher; Alembic's App →
  recorded; anyone else → a synthetic event.

Budget: 2 calls per course per 15 minutes when nothing changed (8 an hour, of
the 5,000 an hour per owner's installation; `load-test-2026-11-06.md`), up to 5
when something did. 10 courses a minute covers 150 courses per 15 minutes; more
courses stretch the interval, never the calls per minute.

A webhook arriving late for a push the sweep already covered is skipped (its
head is among the commits a processed sweep event listed), so no item appears
twice, and it doesn't move the recorded head back. A sweep event Door C sets
aside after 10 failures is not recorded again for the same head (its delivery
id is taken), so a failing course costs at most a few calls per 15 minutes.

## 5. Claims (bound to tests)

| Claim | What | Test |
|---|---|---|
| DC.1 | a forced push dropping Alembic's last commit: one snapshot at the lost head, one forced `undo:<head>` row restoring text and other files (by blob id), files the push added removed, `.github/` untouched, one interrupting item with no Git words | `door-c-watch.sql.test.ts` |
| DC.2 | the restore target includes edits accepted from GitHub after Alembic's last commit (the recorded head), but never a head whose push was undone | `door-c-watch.sql.test.ts` |
| DC.3 | handling the same forced push twice makes one snapshot, one row, one item | `door-c-watch.sql.test.ts` |
| DC.4 | too many differing files: nothing written, the snapshot is still made and named in the item | `door-c-watch.sql.test.ts` |
| DC.5 | the sweep: an unchanged course costs one call per repo; a missed outside push becomes one sweep event Door C handles like a webhook push; a missed force-push is recorded as forced; Alembic's own commits only advance the recorded head | `door-c-watch.sql.test.ts` |
| DC.6 | the sweep never looks at a course with an unhandled push event or a change being saved, takes at most 10 courses a pass, oldest first | `door-c-watch.sql.test.ts` |
| DC.7 | a private-space file pushed to the public repo opens a leak, raises one urgent item, stops Publish, and holds website builds | `door-c-watch.sql.test.ts`, `site-build-loop` claim query in the same test |
| DC.8 | a leak closes only when the head holds no private file and the commit it was found at is gone from the history; deleting it in a new version keeps it open with an item | `door-c-watch.sql.test.ts` |
| DC.9 | public-folder edits by a person raise one item naming the pages; Alembic's own public pushes raise nothing | `door-c-watch.sql.test.ts` |
| DC.10 | a late webhook for a push the sweep already handled raises nothing new | `door-c-watch.sql.test.ts` |
| DC.11 | the website build never takes a private-space file | `publish-loop.test.ts` (`siteInput`) |
| DC.12 | `inPrivateSpace` decides by place only (unclassifiable paths are not private) | `contract-v3` test |

## 6. Decisions taken here

- **Snapshot before restore** (§2): the design says "history is never lost";
  a snapshot tag at the lost head keeps every earlier version reachable and
  gives the owner a plain-words name in History. No merge commits, no new
  write path: the restore is an ordinary forced `system` row.
- **Pusher for sweep-found pushes:** the repository activity record (the build
  plan's recommended option), never the commit's author; never Alembic's App
  (an Alembic save on top of a missed push would otherwise hide it).
- **First sweep is a baseline**, not a replay (no duplicate items after deploy).
- **Leak by place only**; fingerprint matching left to Coursewerk.
- **Public edits reported, brought in at Publish** (§3).

## 7. Left for the owner / later

- **O-DC1:** should Alembic remove a leaked private file from the public copy's
  **current** version at once (a forward change, not a history rewrite)? The
  design leaves the public repo to Publish only (R18) and the procedure to the
  owner, so Door C doesn't; doing it would shorten the exposure to seconds.
- An operator alert for an open leak (a monitoring sign) is not added; the
  owner's item says to ask Alembic support.
- GitHub behaviours to confirm with a test account (O16): the repository
  activity API answering an App installation token, and the forced flag on a
  push from the web editor.
