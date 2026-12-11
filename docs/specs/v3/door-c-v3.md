# Door C v3 — the rest (force-push restore, public-repo watcher, catch-up sweep)

**Status:** built 2026-11-13 (S1; module B1, gate G5 pending; round 3 redesign: one recorded line; round 4 and 5 fixes; spot-check after round 5, §13). O-DC1 decided and built 2026-11-21 (§3.1, migration 0103; audit LOW fixes §14). Design source:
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
| `line_head` | **the course's line**: the accepted current version of the working repo's `main`. The one recorded truth (G5 r3); changed only by compare-and-set (§2). |
| `public_head`, `public_seen_at` | the same for the public repo |
| `swept_at` | when the catch-up sweep last looked at the course |
| `rewrites_paused_at` | when Alembic stopped putting the course back for an hour (the per-course limit, §2, G5 r5) |
| `leak_paths`, `leak_commits`, `leak_found_at`, `leak_closed_at` | an open leak: private-space files found in the public repo, and the commits where they were seen (the first and the latest, at most 20; none when a check couldn't be finished, G5 r3 L-2) |
| `leak_removals` (migration 0103) | the removal commits Door C made in the public repo (O-DC1, §3.1), newest first, at most 100 (one per branch looked at; main's recorded last, so the last forgotten); each recorded before its branch moves |

`write_queue.held_since` (migration 0095): when a save's current wait for Door C
began (its first hold); monitoring's save-queue age counts a held save from it.

`github_events.source` (`webhook` / `sweep`): a push the sweep found is recorded
as a synthetic event (`delivery_id = sweep:<repo>:<head>`) and handled by the
same Door C code as a webhook push.

## 2. The line, and restore after a rewrite of the working repo

**One recorded truth (G5 r3, replaces the inference of rounds 1–2).** Each course
has one `line_head`, changed only by compare-and-set (`SqlQueueStore.advanceLine`):

1. **The committer builds only on the line.** Before moving the ref it reads
   `line_head` (database only: no GitHub call) under the course's lease; GitHub's
   head ≠ `line_head` → the row **holds** (every row: saves, course operations,
   forced `system` rows such as a source's pointer, Publish's drift row). The only
   exception is **Door C's own row** (an undo or a restore), which declares the
   exact head it writes over (`payload.over`) and the line it was judged against
   (`payload.line`, G5 r5): built only when the head is that and the line is still that,
   refused otherwise ("the course changed again": Door C judges anew).
   After a successful ref move the committer sets `line_head` = its newest commit,
   from the value it read. No line yet (a course from before 0094): the row goes
   ahead unless Alembic's newest finished commit is missing from the head's history
   (one call, only then), and the move sets the line. A Door C row with nothing to
   write, or one that ends refused for its own reason or failed, makes the head it
   was over the line, **only by compare-and-set from the line it was judged against**
   (G5 r5 L-A; a line that moved on since is left as it is, and no item is raised: Door
   C judged a newer head) (saves never wait for ever; the failure shows among failed
   saves), and the owner, told earlier the changes were put back or undone, gets one
   follow-up item (`force:<key>:not-written` / `undo:<head>:not-written`): the earlier
   version is kept (the snapshot named) but couldn't be written back (G5 r4 L2).
   A new course's first version is its line (`recordOwnCommit`).
   The line's write after a move is tried twice, then logged, never swallowed; a row
   found landed after a crash (recovered) moves the line to its last commit when the
   line is in its history (one call, only then), one by one and in a batch (a held
   batch's front row that was tried before is tried alone, which finds it landed)
   (G5 r4 M1).
2. **Door C judges every push to the working `main` only by "is `line_head` an
   ancestor of the new head?"** (never GitHub's `forced` flag, the recorded own
   commits or any time). Yes → an **ordinary push**: checked against the line
   (forbidden content undone, Edited elsewhere), then `line_head` = the head, or,
   when something is undone, the undo row (`over` the head) lands and its commit
   becomes the line. The head already in the line (a late or repeated event) →
   nothing, unless GitHub's head **is** that older head (`main` set back to a version
   in the line's history: one call to read the head, only on this path): a rewrite
   like any other (G5 r4 H1). The line lagging Alembic's own commit (a crash before
   the line's write): when the push's `before` is Alembic's own commit on top of the
   line, the line moves to it first and the push is judged from there, so Alembic's
   own write is never undone nor blamed on the pusher (G5 r4 M1). This look comes
   before "the head is the line" (G5 r5 L-C): `main` set back from Alembic's lagging
   commit to the line drops that commit, a rewrite like any other.
   No → a **rewrite**, handled exactly once: the version at the line is
   kept as a snapshot and put back by one row over the new head (it lands → the
   line is its commit); or, when it can't be put back (more than 200 files, the
   version at the line gone from GitHub, a tree too large to list, set aside after
   10 failures), Door C **reports** it and sets `line_head` = the new head (GitHub's
   state is accepted; the lost version stays findable by its snapshot or History
   entry). A rewrite is therefore never judged again. Rewrites accepted without
   restore — during the pause or when they can't be put back — are still checked
   against the content rules; forbidden content is undone (spot-check after r5): what
   the rewrite brought is the line's tree against the new head (`listTreeEntries`; a
   tree too large to list: GitHub's compare; the line's version gone from GitHub: what
   the push changed, when its own `before` is in its history). The undo row is judged
   against the current line, which stays where it is: the row's commit moves it by
   compare-and-set (as an ordinary push); nothing undone: the head becomes the line.
   Alembic's own pushes (the App) need nothing: the committer moved
   the line; one it couldn't (a crash between its move and that) is taken into the
   line when the line is in its history (also when the row finished meanwhile; no call
   when the line is already a newer own commit). **Door C's rows are keyed by the
   head and the line it was judged against** (G5 r5 M-A/M-B; the row records the line,
   `payload.line`): a waiting row of that judgment is found again (handling the same push
   twice: one row, one item); one that already ended while GitHub's head is still that
   head (one call, only then) gets a fresh row under the next free key (`<head>`,
   `<head>:<line>`, `<head>:<line>:<n>`; items `undo:<key>`, `force:<key>`), so a head
   that recurs against the same line after its row was superseded is undone or put back
   again; ended and GitHub's head moved on: nothing (the newer head is judged). A push on top of a rewrite whose restore hasn't landed
   (a waiting Door C restore whose head is in its history) is part of that rewrite
   (G5 r4 L1): put back with it by one row over the new head, under the first pusher's
   name and item; its ordinary page edits after the rewrite's head are kept (Edited
   elsewhere, naming its pusher); anything else it changed is put back with the rest
   and said plainly (its versions stay in History). An ordinary outside push costs one extra
   call (`isAncestor`); Alembic's own pushes none.
3. **The first look** (no `line_head`), the sweep's (§4) and a push's alike: the
   head becomes the line, unless Alembic's newest commit exists and is
   not in its history: then a rewrite, once (against that commit). Alembic's newest
   commit is the newest finished row's, unless that row was recovered late after a
   row that committed on top of it: then the one of the two that descends from the
   other (`lastOwnCommits`, one call, G5 r4 L3).
   **Deploy rule:** a rewrite the Door C before the line already reported (an
   interrupting `force:` item raised after Alembic's newest finished commit) is
   accepted at the first look: the head becomes the line, nothing is restored. On
   testing, courses with such an item are seeded this way (no data migration: the
   head is only known from GitHub, so the first look does it).

**The per-course limit** (G5 r5, the owner's bounded construct): when a course has had
more than 5 rewrites put back within an hour (a restore row each), Alembic **stops
putting it back for an hour**: each further rewrite's head is taken as the line (what
the rewrite brought still checked against the content rules, as above), the version it drops is still kept as
a snapshot while fewer than 5 were kept that hour, and the owner gets **one**
interrupting item: "Changes on GitHub keep replacing the course; Alembic stopped putting
it back" (the earlier versions are in History). An hour after the pause began, rewrites
are put back again. Undoing forbidden content in ordinary pushes is not paused.

**Saves wait meanwhile** ("waiting while changes made on GitHub are checked"; the
teacher still sees "saving"). A held cycle is not a try: the attempt is given back
and the 30 s wait never grows; the course's sweep is nudged (at most once a minute),
so the wait is a minute or two even when the webhook was lost; `held_since` lets
monitoring see the wait (G5 r3 L-1). When the row at the front is held, Door C's own
row is claimed out of order (`nextOver`), so the row that moves the line never waits
behind a held one. While a change of the course is being saved, Door C waits for it
without counting it as a failure of the push.

Putting back a rewrite:
1. **Nothing is lost:** a snapshot `snapshot/before-github-<7 hex>` (a tag) is
   made at the line, with a `course_snapshots` row named "Before changes made
   on GitHub (<date>)". Every earlier version stays reachable from it. Repeated
   handling of the same push finds the tag (422) and goes on. A tag or History
   entry of that name already at another version: `before-github-<12 hex>`.
   GitHub refusing the tag (403, or both names taken): the restore still goes
   on, the lost version is listed in History (`before-github-<40 hex>`, no tag),
   and the item says plainly it couldn't be kept as a named copy.
   A rewrite set aside after 10 failures is never let go silently: one
   interrupting item says the latest versions were replaced and couldn't be put
   back, naming the kept version, or listing the lost one in History when nothing
   was kept yet (G5 r3 L-4); its head becomes the line.
2. Every file that differs from the line is written forward again by **one**
   forced `system` row `undo:<head>` (priority 1, `over` the head): text as text, other files by
   their blob id (in the repo's history, reachable from the snapshot), files
   the push added are removed. `.github/` is never touched.
3. **One** Needs-you item (interrupting, raised before the row: a crash between
   them is redone by handling the push again), no Git words: "Changes made on GitHub
   by <pusher> replaced the course's latest versions; Alembic put them back",
   naming the snapshot. More than 200 differing files, or a tree too large to
   list: nothing is written; the item says the earlier course is kept as that
   snapshot and can be restored from History.

## 3. The public-repo watcher

A push to a course's **public** repo, to **any branch or tag** (only `main` is
recorded as the public head). Alembic's own (the App's login, or a Publish run's
recorded commit) is checked for private files only; anyone else's:

- **Leak** (§8.4 #21, §9.4): any file of the head tree in the private space
  (`inPrivateSpace`, from the package contract: by the raw first folder of the
  path, so a name the contract would refuse is still private), or any file a
  commit of the push added or changed there (each commit's file list, at most
  20 commits a push: a file one commit added and a later one removed is still
  in the history). Past 20: one listing per private folder of the commits
  under the head that touched it (100); any of the push's is looked at. GitHub
  unable to answer: the leak opens anyway with a "couldn't fully check" item (the
  private folders are what the close check looks for; the head is not recorded as
  where it was seen, so it closes once a clean version is checked, G5 r3 L-2). A
  sweep event whose listing was cut short (marked incomplete, L-3) is checked the
  same way: any commit under the head that touched a private folder counts. Door C opens a leak on the
  course, **removes the files from the public copy's current version at once** (§3.1, owner decision
  O-DC1), and raises one urgent item saying what happened, with the step-by-step procedure (the files
  were removed from the current version, but its earlier versions still hold them: remove those, with
  Alembic support's help if wanted; change anything they reveal; when the removal couldn't be done:
  delete the files too). While a leak is open,
  **Publish stops** with that reason and **website builds wait**. The site
  build also never takes a private-space file as input (defence in depth).
- **Closing a leak:** a later public push holding no private-space file
  closes it **only if** no branch or tag holds one: every branch and tag head
  is listed (one page each), and for each the head's files, each leaked file
  in its history (GitHub's commits that touched it: any means some version
  holds it), and the commits where the leak was seen (not in its history).
  Fail closed: more than 100 branches or tags, more than 20 leaked files, or a
  cut-short listing keep it open. Deleting a branch or tag of the public copy
  while a leak is open runs the same check (closes it if that was the last
  holder; says nothing new otherwise). Still held: one item says the earlier
  versions still hold it; private files found in other heads join the leak.
- **Edits to public folders** (no leak): one Edited elsewhere item naming the
  pusher and the pages, saying the changes come into the course at the next
  Publish. **Choice (recommended, recorded):** the bring-in itself stays in
  Publish's existing drift step (queue-and-jobs §5 step 4), the one place that
  knows the acknowledged public head and Alembic's own crashed runs; the
  watcher only tells the owner promptly. The alternative (bring in at push
  time) would duplicate that logic and race Publish.
- Not reverted: the design brings public edits in, it never reverts them (and
  never rewrites the public history itself; R18, §9.4). The one exception is §3.1:
  private-space files are removed from the current version (a new commit, not a rewrite).

### 3.1 Removal from the current version (owner decision O-DC1, 2026-11-21)

The design kept the public repo to Publish (R18). O-DC1 adds **one narrow exception**: when a
leak is found (private-space files in the head of the pushed branch or tag, or in a commit of
the push), Door C removes them from the public copy's current version at once, shortening the
exposure from "until the owner acts" to seconds. History is never rewritten: earlier versions
still hold the files, so **the leak stays open** and Publish and website builds stay paused as
before, until a later check finds every version clean (the close rule above, unchanged).

- **Only private-space files, by Alembic's App.** The write is `removePrivateFiles`
  (github-bridge, the only GitHub code): every path must be `inPrivateSpace` and every change
  is a deletion, checked before any network call (`NotPrivateSpaceError`, nothing written).
  The paths are those of the branch head's tree in the private space, never anything else.
  One commit per branch ("Remove private files from the public copy (Alembic)").
- **Every branch, not only main (choice, recorded).** Main is the website's branch, but GitHub
  shows every branch's files to anyone, so removing from main only would leave the same
  exposure one click away. Branches are listed one page (100; main last, so its removal is the newest recorded); more than that:
  the item says the removal couldn't be finished. **Tags are never moved**: a tag names one
  fixed earlier version, and changing it would rewrite what it names; a tag holding the file
  keeps the leak open like any earlier version.
- **Idempotent.** A branch whose head holds no private file gets nothing (handling the same push
  again, or after the removal landed, writes nothing; the item is raised once per head).
- **Never fights a person editing at that moment.** The branch moves only if its head is still
  the one the removal was built on (`commitChain`'s guarded move: re-read before, non-forced
  update). Moved meanwhile: the new head is read and checked again (their change kept; nothing
  written when it no longer holds a private file), at most 3 times; still moving: tried again
  with the push (below). After the move the head is read once more (`confirm`): neither the
  removal commit nor one built on it (a rewind raced in) → `MoveOverturnedError`, never claimed
  as removed; tried again with the push. Remaining window: a rewind after that read isn't seen
  here, but it is itself a push (webhook or sweep), checked again when it arrives.
- **Ref paths.** A branch name is escaped segment by segment in every ref path (`refPath`:
  `foo#bar`, `a%b`).
- **GitHub failing.** The client retries each call as usual. Still busy (rate limit, 5xx,
  network) or still moving: the item says "Alembic couldn't remove them from the current version
  yet; it keeps trying", and the push is handled again shortly as a wait, not a failure (no try
  used up), backing off: next try after min(2^n × 1 min, 1 h) (`github_events.removal_waits`,
  `not_before`, migration 0103); within one pass, the course's other pushes wait with it, so
  one course can't hold Door C's batch. The move's answer timing out or cut off counts as busy:
  it may have landed, and the next pass, finding the branch clean at Alembic's recorded removal
  commit, says it removed them (the files that commit deleted). GitHub refusing (a protected branch, no permission) or a tree listing cut short (not
  every file seen): the item says Alembic couldn't remove them, and the steps ask the owner to
  delete them. Handled again with another outcome, the one waiting item is replaced by the new
  text (an answered item never comes back).
- **Own-write recognition.** Each removal commit is recorded in `course_watch.leak_removals`
  **before** its branch moves, so its push, by webhook or found by the sweep (with or without a
  known pusher), is Alembic's own: checked for private files like any push, never removed
  again, no new item (the close check runs quietly: it closes the leak only if every version is
  clean). No loop.
- **Publish afterwards.** Once the leak is closed, Publish's drift step sees only private-space
  deletions since the acknowledged head; those are not projectable and never brought into the
  course (the working repo keeps its private files).

The item (no Git words) follows what Alembic actually took out: removed → "Private files were found in the public copy of this course on
GitHub (put there by X); Alembic removed them from its current version", detail: Alembic took them
out of the current version at once; its earlier versions still hold them, so anyone can still find
them there: Publish and website updates stay paused until those are gone too; steps. Nothing taken
out (only a tag holds them, a push added and deleted them itself, a person deleted them meanwhile) →
"Private files were found in earlier versions of the public copy of this course on GitHub (put there
by X)", detail: the current version doesn't hold them; same steps. Not removed →
the earlier title, saying Alembic couldn't remove them (yet), with the delete step.

## 4. The catch-up sweep

Every 60 s the worker takes a batch (below) of courses not swept for 15 minutes (oldest
first), skipping any course with an unhandled push event or a change being
saved. Per course:

- **Working repo:** 1 call (`heads/main`). The line → done. No line yet → the
  first look (§2.3): the head becomes the line (no call when Alembic's newest
  commit is the head; else 1), or a forced event (`before` = that commit; delivery
  id `sweep:<repo>:<head>:<lost>`). Otherwise (an event for the head already
  recorded → nothing) 1 call listing up to 100 commits from the head: the line
  found → the commits after it; not found → 1 call: still an ancestor (more than
  100 commits, marked incomplete) or not (forced, `before` = the line). Only
  Alembic's own commits and not forced → the line moves to the head, nothing else.
  Otherwise 1 call to GitHub's repository activity for the pusher (the build
  plan's recommended option; unknown → "someone"), and a synthetic event is
  recorded for Door C, which judges it by the line like any push. "Recorded already"
  is per head **and line** (G5 r4 H1): the same head seen again against another line
  (set back after a restore) is a new event (`sweep:<repo>:<head>:<line>`). And while a
  save waits for Door C with no Door C row there to end the wait, the head is looked at
  again whatever was recorded (`…:<line>:<n>`, G5 r5 M-B), so a held course is never
  left unlooked at.
- **Public repo:** 1 call (`heads/main`). No recorded head yet: the head is
  checked once (a synthetic event with nothing before it: the head's files are
  checked for private files, no items for edits), never trusted. Same as
  recorded (or the acknowledged public head) → done. Otherwise 1 call listing
  the commits since the recorded head (each checked for private files; a full
  page without it is marked incomplete and fails closed, G5 r3 L-3), and,
  unless it is a Publish run's commit, 1 call to the activity: the entry whose
  push ended at the head names the pusher; the App's entry means Alembic's.

Batch: `sweepBatch(n) = clamp(ceil(n / 15), 10, 500)` courses a pass for `n`
courses, so each is looked at about every 15 minutes, but at most **5 courses of
one installation** a pass. Budget per installation: 2 calls a course when
nothing changed (at most 10 a minute, 600 an hour), at most ~7 when something
did (35 a minute, ~2,100 an hour), well under GitHub's 5,000 an hour per
installation (`load-test-2026-11-06.md`); Door C's handling of what the sweep
found adds what any push costs. An installation with more than 75 courses has
each looked at less often than every 15 minutes; never more calls a minute.

A webhook arriving late for a push the sweep already covered is judged by the line like
any push (G5 r5 L-B: no skip by head): its head is in the line's history and GitHub's
head is elsewhere, so nothing is said twice; `main` set back to that head is a rewrite. A sweep event Door C sets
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
| DC.6 | the sweep never looks at a course with an unhandled push event or a change being saved, takes at most a batch a pass, oldest first | `door-c-watch.sql.test.ts` |
| DC.7 | a private-space file pushed to the public repo opens a leak, raises one urgent item, stops Publish, and holds website builds | `door-c-watch.sql.test.ts`, `site-build-loop` claim query in the same test |
| DC.8 | a leak closes only when the head holds no private file and the commit it was found at is gone from the history; deleting it in a new version keeps it open with an item | `door-c-watch.sql.test.ts` |
| DC.9 | public-folder edits by a person raise one item naming the pages; Alembic's own public pushes raise nothing | `door-c-watch.sql.test.ts` |
| DC.10 | a late webhook for a push the sweep already handled raises nothing new | `door-c-watch.sql.test.ts` |
| DC.11 | the website build never takes a private-space file | `publish-loop.test.ts` (`siteInput`) |
| DC.12 | `inPrivateSpace` decides by place only (unclassifiable paths are not private; a refused name under a private folder is private) | `contract-v3` test, `publish-loop.test.ts` |
| DC.13 | (r3 wording) a head that isn't the line is never built on: every row waits, forced system rows included; only Door C's row over that exact head lands; a course being saved doesn't use up the push's tries; waiting saves use up no tries, the wait never grows, hurries the sweep and is seen by monitoring; the wait ends once Door C took the head into the line (restored, or reported); normal saves cost no extra GitHub call | `course-committer.batch.test.ts`, `course-committer.sql.test.ts`, `door-c-watch.sql.test.ts` |
| DC.14 | an undone push never comes back through a restore (the line moves past it only by its undo's commit) | `door-c-watch.sql.test.ts` |
| DC.15 | a private file in the public copy before the first sweep is found | `door-c-watch.sql.test.ts` |
| DC.16 | a private file only in an earlier commit of a push is found, also past the 20th (fail closed when GitHub can't say) | `door-c-watch.sql.test.ts`, `contract-v3` test |
| DC.17 | a leak stays open while any version reachable from a branch or tag holds the file | `door-c-watch.sql.test.ts` |
| DC.18 | every branch and tag of the public copy is watched and checked before a leak closes; deleting the last holder closes it | `door-c-watch.sql.test.ts` |
| DC.19 | a push creating the branch is never recorded unchecked | `door-c-watch.sql.test.ts` |
| DC.20 | the sweep names the push that made the head (the App's means Alembic's) | `door-c-watch.sql.test.ts` |
| DC.21 | the sweep scales with the courses, at most 5 of one installation a pass | `door-c-watch.sql.test.ts` |
| DC.22 | (r3 wording) a rewrite is judged only by the line: a push GitHub doesn't call forced, lost webhooks (the sweep), and the first look all find a dropped line, keep it and put it back; an ordinary push costs one extra call | `door-c-watch.sql.test.ts` |
| DC.23 | the snapshot's name never collides; GitHub refusing it still restores and lists the lost version in History, saying so plainly; a rewrite set aside is never let go silently and always names the lost version | `door-c-watch.sql.test.ts` |
| DC.24 | `line_head` changes only by compare-and-set; it follows every move of the committer (one by one, a batch: once); a new course's first version is its line | `course-committer.batch.test.ts`, `course-committer.sql.test.ts` |
| DC.25 | a held row at the front never keeps Door C's own row waiting behind it (claimed out of order); a Door C row over another head is refused; one with nothing to write, or ending refused/failed, makes its head the line | `course-committer.batch.test.ts`, `course-committer.sql.test.ts`, `door-c-watch.sql.test.ts` |
| DC.26 | a rewrite that can't be put back (too many files, the line gone from GitHub) is reported once and taken as the line: later ordinary pushes are checked as ordinary, never judged a rewrite or restored over | `door-c-watch.sql.test.ts` |
| DC.27 | the first look accepts a rewrite the earlier Door C already reported (deploy rule) | `door-c-watch.sql.test.ts` |
| DC.28 | `main` set back to an older version in the line's history (webhook or sweep, also the same head again after a restore) is a rewrite: kept, put back, waiting saves land; a late event for a head in the line adds nothing | `door-c-watch.sql.test.ts` |
| DC.29 | the line lagging Alembic's own commit never undoes it nor blames the next pusher; Alembic's own push and a recovered row take the line in (one by one and in a batch); a failed line write is tried again and logged | `door-c-watch.sql.test.ts`, `course-committer.batch.test.ts` |
| DC.30 | a push on top of a rewrite before its restore lands is that rewrite's: one item naming the first pusher, the later page edits kept and named as their pusher's | `door-c-watch.sql.test.ts` |
| DC.31 | Door C's row ending refused or failed: one follow-up item, the earlier version kept (named) but not written back | `door-c-watch.sql.test.ts` |
| DC.32 | the first look compares with Alembic's newest commit on the branch (a recovered row finished late is older) | `door-c-watch.sql.test.ts` |
| DC.33 | Door C's rows are keyed by head and judged line: a head recurring against the same line after its row ended (undo or restore, by webhook or sweep) gets a fresh row and the waiting save lands; the sweep looks again while a save waits with no Door C row | `door-c-watch.sql.test.ts` |
| DC.34 | more than 5 rewrites put back in an hour: one plain item, GitHub's head taken as the line, snapshots bounded, put back again after the hour | `door-c-watch.sql.test.ts` |
| DC.35 | Door C's row ending without writing moves the line only from the line it was judged against; one judged against an older line is never built | `door-c-watch.sql.test.ts`, `course-committer.batch.test.ts` |
| DC.36 | a late webhook is judged by the line, never skipped by head (`main` set back to a head a sweep event listed is restored) | `door-c-watch.sql.test.ts` |
| DC.37 | `main` set back from Alembic's lagging own commit to the line keeps and puts back that commit | `door-c-watch.sql.test.ts` |
| DC.38 | a push on top of a rewrite keeps only pages the rewrite left as at the line; others are put back and listed | `door-c-watch.sql.test.ts` |
| DC.39 | a rewrite taken without restore (the pause, can't be put back) is checked against the line's tree; forbidden content undone by a row judged against the current line, never superseded by Door C's own line move | `door-c-watch.sql.test.ts` |
| DC.40 | (O-DC1) a leak is removed from the current version by one commit of Alembic's App deleting exactly the head's private-space files (nothing else changed); the removal write refuses any path outside the private space before any call; the leak stays open, the item says the files were removed and earlier versions still hold them, no Git words | `door-c-watch.sql.test.ts`, `github-bridge/remove-private.test.ts` |
| DC.41 | (O-DC1) idempotent and no loop: the same push handled again writes nothing and raises nothing; the removal's own push (webhook, or found by the sweep without a pusher) is recognised, raises nothing, writes nothing; nothing taken out (tag only, added and deleted in the push) never says Alembic removed them; up to 100 removal commits kept, main's newest | `door-c-watch.sql.test.ts` |
| DC.42 | (O-DC1) every branch holding private files is cleaned, not only main; tags are never moved and keep the leak open | `door-c-watch.sql.test.ts` |
| DC.43 | (O-DC1) a person's push at the same moment is never written over: the moved head is re-read and checked, their change kept; nothing written when it no longer holds a private file; a rewind right after the move is reported as still trying, checked again; branch names escaped per segment in ref paths | `door-c-watch.sql.test.ts` |
| DC.44 | (O-DC1) GitHub busy: the item says not removed yet, the push is handled again (no try used up), backing off min(2^n min, 1 h) and holding back only its own course, and the item then says removed; the move timing out is busy, then said removed; GitHub refusing: the item says it couldn't be removed and asks the owner to delete them | `door-c-watch.sql.test.ts` |

## 6. Decisions taken here

- **Snapshot before restore** (§2): the design says "history is never lost";
  a snapshot tag at the lost head keeps every earlier version reachable and
  gives the owner a plain-words name in History. No merge commits, no new
  write path: the restore is an ordinary forced `system` row.
- **Pusher for sweep-found pushes:** the repository activity record (the build
  plan's recommended option), never the commit's author; never Alembic's App
  (an Alembic save on top of a missed push would otherwise hide it).
- **One recorded line** (G5 r3): `line_head` by compare-and-set, instead of
  inferring the accepted version from own commits, recorded heads, times and
  flags; a rewrite is handled once and never re-detected.
- **First sweep is a baseline**, not a replay (no duplicate items after deploy),
  except when the head dropped Alembic's newest commit (G5 r2 L-B): that is a
  rewrite, once. Deploy rule (§2.3): one the earlier Door C reported is accepted;
  one nobody reported, of a course Alembic hasn't saved since, is restored at the
  first look.
- **Leak by place only**; fingerprint matching left to Coursewerk.
- **Public edits reported, brought in at Publish** (§3).
- **O-DC1 (owner, 2026-11-21):** leaked private files removed from every branch's current version
  at once (§3.1); tags and history untouched, the leak stays open until history is clean.

## 7. Left for the owner / later

- ~~**O-DC1:** should Alembic remove a leaked private file from the public copy's
  current version at once?~~ **Decided 2026-11-21 (owner): yes**, built as §3.1
  (claims DC.40–DC.44, migration 0103).
- An operator alert for an open leak (a monitoring sign) is not added; the
  owner's item says to ask Alembic support. An operator **close** action for a
  leak (G5 r3 L-2, "if cheap"): not added (needs an admin action and page); a
  "couldn't fully check" leak now closes by itself once a clean version is
  checked.
- Known limit (G5 r5, left as is): `ownNewer` orders Alembic's own commits by queue
  sequence, not by branch order; a wrong answer only skips taking an own push into the
  line, which the next push's own-`before` look, the sweep or a recovered row heals.
- GitHub behaviours to confirm with a test account (O16): the repository
  activity API answering an App installation token, and the forced flag on a
  push from the web editor.

## 8. Round entry — G5 round 1 (2026-11-13)

Audit of `131982c`; probes `/tmp/doorc-audit/src/lib/probe.test.ts`. Each
finding became a test of the correct behaviour (failing before the fix).

| Finding | Fix | Claim |
|---|---|---|
| H1 (high) a save landing on the rewritten head hid the lost version | restore target skips own commits descending from the pushed head (fallback: recorded head); the committer waits on a head off Alembic's line until Door C handled it (`lineAnchors`, `WAITING_FOR_DOOR_C`); a course being saved is a transient wait for Door C; the sweep reports the rewrite under an own save | DC.13 |
| L1 second snapshot (at the restore commit) on redelivery | same as H1 (a) | DC.3 |
| M1 a leak closed while an earlier version held the file | close only when no branch/tag head holds a private file, no leaked file is in any ref's history, no seen commit reachable; the introducing commits recorded | DC.17 |
| M2 a private file only in an intermediate commit | each pushed commit's file list (at most 20); sweep events list the commits | DC.16 |
| M3 refused names under `private/` were not private | `inPrivateSpace` by raw first segment (also the site build's `siteInput`) | DC.12 |
| M4 leaks before the first sweep never found | the public baseline is a checked event | DC.15 |
| M5 an undone push back through a restore | no recorded head while another undo waits, or when an undone head is in its history without its undo's commit | DC.14 |
| M6 other public branches and tags unwatched | every pushed ref of the public repo checked; all refs checked before closing | DC.18 |
| L2 branch-creation pushes recorded unchecked | not recorded (the sweep takes the head) | DC.19 |
| L3 sweep attribution | the activity entry ending at the head; the App's means Alembic's | DC.20 |
| L4 fixed sweep batch | scaled batch, 5 per installation a pass, bound stated in §4 | DC.21 |

Migration 0094 unchanged (not applied anywhere). New GitHub calls:
`listBranches`, `getCommitFiles` (github-bridge, tested in `commits.test.ts`).

## 9. Round entry — G5 round 2 (2026-11-13)

Audit of `21eb19d`; probes `/tmp/doorc-audit2/src/doorc-probe.test.ts`,
`committer-probe.test.ts`. Root principle: a rewrite is judged against
Alembic's own line (is its last own commit an ancestor of the new head?),
never only Door C's recorded head or GitHub's `forced` flag. Each finding
became a test of the correct behaviour (failing before the fix).

| Finding | Fix | Claim |
|---|---|---|
| H-A (high) lost webhooks: the sweep measured against a stale recorded head, missed the rewrite, the hold was released | `offOwnLine`: Door C takes the restore path for any non-App push to `main` that drops Alembic's last own commit; the sweep computes `forced` against the line too (`before` = the dropped commit) | DC.22 |
| L-B first look at a rewritten head recorded as a silent baseline | a forced sweep event instead | DC.22 |
| M-A a rewrite that couldn't be handled (snapshot name taken) was set aside and the hold released, nothing kept | collision-proof name (`<12 hex>`); refused tag → restore anyway, lost version listed in History, plain item; set-aside rewrite → its own item naming the kept version | DC.23 |
| M-B a private file past the 20th commit of a push never found | per private folder, the commits under the head that touched it; fail closed | DC.16 |
| M-C held cycles counted as attempts (first ordinary error afterwards failed the save) and grew the back-off | `QueueStore.hold`: attempt given back, 30 s wait | DC.13 |
| L-A the line compared the push's received time: an own commit finished after the rewrite arrived held saves for ever | `working_handled_at` (0094, edited in place) compared instead | DC.13 |
| L-C a hold could last up to 15 min when the webhook was lost | `hold` nudges the course's sweep (at most once a minute) | DC.13 |
| L-D deleting the last public branch/tag holding a private file left the leak open | a delete runs the close check | DC.18 |

Normal saves: the same GitHub calls with and without the line (T2a, now a
test). The auditor's PE and T1 probes still print the old numbers only because
their fakes predate the fix (exact-path `listCommits`; a queue without
`hold`); the repo tests use GitHub's folder matching and a queue with `hold`.
Migration 0094 edited in place (not applied anywhere): `working_handled_at`.

Round 2's L-A (`working_handled_at`) and the line anchors it fed are replaced by §2 (G5 r3).

## 10. Round entry — G5 round 3 (redesign), 2026-11-13

Audit of `c99e5cf`; probes `/tmp/doorc-audit3/src/lib/probe.test.ts` (PA, PB, PC,
PD). Three rounds found HIGH defects from one root: the accepted version was
inferred from several sources. **Redesign:** one `line_head` per course, changed
only by compare-and-set (§2). Removed: `lineAnchors`, `restoreTarget`, `ownLine`,
`offOwnLine`, `newestOwnCommit`, `recentOwnCommits`, the sweep's `own_newer`, the
working head/seen/handled columns and times, the exemption of forced system rows,
the sweep's "rewrite under an own save" step (the committer can no longer build
there). Kept: snapshot naming fallbacks (M-A), leak checks, attribution, scaling.

| Finding | Fix | Claim |
|---|---|---|
| H-1 (high) after a rewrite reported but not put back (>200 files, the line gone), every later push was a rewrite (PA, PB); same at deploy | the rewrite is accepted as the line once reported; the push's own changes still checked; deploy rule for earlier reports | DC.26, DC.27 |
| H-2 (high) a forced system row landed on an unhandled rewrite and hid it (PC) | every row holds off the line; only Door C's row `over` the exact head; it is claimed out of order behind a held row | DC.13, DC.25 |
| L-1 monitoring couldn't see a held save | `write_queue.held_since` (0095), counted in the save-queue age | DC.13, `monitoring.sql.test.ts` |
| L-2 a "couldn't fully check" leak could never close | the head is not recorded as where it was seen | DC.16 |
| L-3 the sweep's public listing stopped at 100 without failing closed | marked incomplete; any commit under the head touching a private folder counts | DC.16 |
| L-4 a rewrite set aside before anything was kept got the generic item | the lost version (the line) is attached whenever a rewrite was found | DC.23 |

Earlier probes as repo tests: r1 H1 and r3 PC (`door-c-watch` DC.13/DC.25), r2 H-A,
L-B, M-A (DC.22, DC.23), M-C and T2a (`course-committer.batch` DC.13). Migrations:
0094 edited in place (not applied anywhere: `line_head` replaces the working
columns; `leak_commits` may be empty); **0095** new (0090–0093 are applied on
testing): `write_queue.held_since` and `monitor_signals`.

## 11. Round entry — G5 round 4, 2026-11-13

Audit of `c82f597`; probes `/tmp/doorc-audit4/src/lib/probe.test.ts` (K1–K3, C1, C2,
PA′, PB′, PD′, R2; output `out1.txt`). Each finding became a repo test of the correct
behaviour (failing before the fix).

| Finding | Fix | Claim |
|---|---|---|
| H1 (high) `main` set back to an older head in the line's history was skipped as "already in the line": saves waited for ever, the last save gone with no snapshot (K1, K2 by the sweep, K3 the rewritten head pushed again after a restore) | on that path GitHub's head is read (one call): it is the pushed head → a rewrite against the line; else a late event. A rewrite's row/item key adds the dropped line when a row of the head's key already ended; the sweep's "recorded already" is per head and line | DC.28 |
| M1 the line lagged Alembic's own commit (a recovered row finished without moving it; the batch held it; the line write's failure swallowed), and Door C then undid Alembic's own write and blamed the next pusher (C1, C2) | a recovered row moves the line (CAS, line in its history); a held batch's front row tried before is tried alone; the line write retried, then logged; Door C takes a push's own `before` into the line first when it is Alembic's commit on top of the line; Alembic's own push moves the line also when its row finished (no call when the line is a newer own commit) | DC.29 |
| L1 a second push on a rewritten head before the restore landed was a new rewrite blamed on its pusher, its new page undone (R2) | attributed to the waiting restore's rewrite; its ordinary page edits after the rewrite's head kept (Edited elsewhere); anything else put back and said plainly | DC.30 |
| L2 the owner's item said "put back"/"undone" when Door C's row ended refused or failed | one follow-up item on the same key family (`…:not-written`), naming the snapshot | DC.31 |
| L3 the first look compared with an older own commit (the newest finished row was a late-recovered one) | `lastOwnCommits`, the descendant kept (one call, first look only) | DC.32 |

PA′, PB′ (round 3's H-1) and PD′ (costs) were already right. Normal saves: no extra
GitHub call (T2a green); the new calls are only on the rare paths named above.
Restore rows carry `payload.snapshot` (the name, for L2). Migrations 0094 and 0095
unchanged (neither applied anywhere).

## 12. Round entry — G5 round 5, 2026-11-13

Audit of `3d66fb3`; probes `/tmp/doorc-audit5/src/lib/probe.test.ts` (S1–S4; output
`out1.txt`). Guiding rule: decide by the one recorded line, never by head-only keys,
flags or times. Each finding became a repo test of the correct behaviour (failing before
the fix).

| Finding | Fix | Claim |
|---|---|---|
| M-A an undo superseded, then the same head again against the same line: `undo:<head>` had ended, `queue_insert` returned it silently, saves held for ever (S1) | Door C's rows keyed by head and judged line (`payload.line`); one of that judgment that ended while GitHub's head is still that head → a fresh row (`<head>:<line>:<n>`) | DC.33 |
| M-B rewrite heads toggled before each restore landed: `undo:<head>:<line>` ended too (S2); the sweep's per-(head, line) record then never looked again | same key rule; the sweep looks again while a save waits and no Door C row is there | DC.33 |
| (owner) bounded construct | more than 5 rewrites put back in an hour: stop for an hour, one item, head taken as the line, snapshots bounded to 5 | DC.34 |
| L-A a Door C row failed (abandons) after the line moved on set the line back to its `over` (S4) | the line moves to `over` only by compare-and-set from the judged line; a Door C row is built only while the line is still the judged one | DC.35 |
| L-B a late webhook skipped by head ("covered by sweep") hid `main` set back to that head (S3) | the skip deleted (and its index in 0094); the line rule and the H1 head read cover late events | DC.36 |
| L-C "the head is the line" returned before the own-`before` look: `main` set back from Alembic's lagging commit dropped it silently | the own-`before` look first | DC.37 |
| L-D a later page kept although the rewrite had changed it too | kept only when the rewrite left it as at the line; otherwise put back and listed in the `:later` item | DC.38 |

`ownNewer`'s queue-sequence order left as is (self-healing), noted in §7. Normal saves:
no extra GitHub call (T2a green); the new calls are only on the rare paths named above.
Migration 0094 edited in place (not applied anywhere): `course_watch.rewrites_paused_at`,
the sweep-commits index dropped. 0095 and 0096 not touched by this round.

## 13. Spot-check after round 5, 2026-11-13

Spot-check of `51bb5a1`; probes `/tmp/doorc-spot5/src/lib/probe.test.ts` (S5–S7; output
`out.txt`, after the fix `out-fix.txt`). S7 (the limit) held.

| Finding | Fix | Claim |
|---|---|---|
| H a rewrite accepted without restore (the pause; the rarer "can't put back" branches) was checked only by the push's own commits, and only when its `before` was in its history: forbidden content in the rewritten tree stayed for good (S5) | `accept()` checks the line's tree against the new head (`treeChanges`) with the content rules; one undo row judged against the current line | DC.39 |
| M `accept()` queued the undo row judged against the new head, then moved the line to it: the committer could build in between and refuse the row as superseded (S6) | the current line passed; Door C moves the line only when nothing is undone, else the row's commit moves it by compare-and-set | DC.39 |

No new GitHub call on ordinary pushes or saves; two tree listings only on the accepted-rewrite paths.
Consequences: the "can't put back" paths now also raise Edited elsewhere for what the rewrite changed (DC.4, DC.13)
and record its versions; with the line's version gone from GitHub (DC.26) the line stays on it until the undo lands (a
push arriving before that is judged as another rewrite and checked by its own commits only; the undo row is claimed first).

## 14. Round entry — O-DC1 audit (LOW only), 2026-11-21

Audit of `b57fc1a8`: six LOW findings, no HIGH or MEDIUM. Each fix has a test that failed before.
Migration 0103 edited in place (not applied anywhere).

| Finding | Fix | Claim |
|---|---|---|
| L1 the item said "Alembic removed them" whenever no branch failed, even when nothing was removed (tag-only leak; a push adding and deleting the file) | wording from `out.paths.length > 0`; neutral title otherwise | DC.41 |
| L2 `leak_removals` kept 50 though one pass may write up to 100; main recorded first, so first forgotten | cap 100 (`LEAK_REMOVALS_KEPT = REFS_PAGE`, check constraint); main processed last | DC.41 |
| L3 a branch name went into ref paths unescaped (`#`, `%`) | `refPath`: each segment `encodeURIComponent` (getRefSha, moveRef, the other ref paths) | DC.43 |
| L4 a rewind right after a successful non-forced move was claimed as removed | `confirm` re-read after the move → `MoveOverturnedError` → retrying; window after the read documented (§3.1) | DC.43 |
| L5 a move timing out (may have landed) counted as refused | timeout/abort → retrying; next pass credits Alembic's recorded removal commit at the head | DC.44 |
| L6 `RemovalPending` retried every pass with no back-off; one course could fill Door C's batch | back-off min(2^n × 1 min, 1 h) (`removal_waits`, `not_before`); the course's other pushes in the batch wait with it | DC.44 |
