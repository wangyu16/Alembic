# Hand a course to my computer and back (Door E part b) — draft 1

Status: **draft 2, 2026-11-07**: built (375dd19, migration 0084 live on testing); closed-loop round 1 fixes in
migration 0086 (not applied) and §14. Behaviour: family design `ALEMBIC-WORKSPACE-DESIGN.md` §7.5 (b) (owner approved), with §4.2 (one writer per
record), §4.5 (queued log entries), §7.6 (the version rule), §18.1 (`handouts`, `queued_log_entries`), §18.4 (Alembic
is the only log appender), and the Appendix A/B rows "Door E forks records". Door E part (a), bring-in, is
`apps/web/src/lib/bring-in.ts`; this reuses its unpacking, its checks and its limits.

## 1. States

| State | Banner (everyone in the course) | Who may act |
|---|---|---|
| `out` | **On <owner>'s computer since <weekday or date>** | owner: Download again, Bring it back, Take it back without the computer |
| `returning` | **Being brought back from <owner>'s computer** | owner: Take it back without the computer (stops the return); otherwise it finishes by itself, the worker resumes it after a crash, and it is refused after 24 hours if its changes don't go in |
| `back` | none | — (a later different bundle of the same hand-out is a late return) |
| `taken-back` | none | owner: a late return of that bundle (content only) |

At most one hand-out is `out` or `returning` per course (a unique index). "Hand to my computer" while one is `out`
gives the same bundle again (idempotent): one hand-out, one base.

## 2. Who can do what

Only the **owner** hands out, brings back and takes back (access matrix `handout`: owner Y, everyone else N; the
deputy too is N, as the design's §2 table). Every other member sees the banner and keeps editing. A non-owner's
request is refused by the server (403) whatever the page shows.

## 3. The bundle

One zip, built from the course **at the hand-out version** (the head commit recorded when the hand-out began), so
downloading again always gives the same files:

- `<course-slug>/` — the course folder: the working tree (every chapter, page, picture, course file, `alembic.json`,
  the records under `private/coursewerk/` and `provenance/coursewerk/`, the **pointer** `private/sources/<id>.json`
  of every source not removed, without the account id of whoever added it unless that is the owner (blind round G9,
  §18)), and `.alembic/handout.json` (which course and which hand-out; it lets a return find
  its hand-out). Left out: `.github/` and the template's server-only notes (as the assistant's pull).
- `<course-slug> - my sources/` — **only the source files the owner uploaded** (not removed), each under its own
  name (as uploaded; " (2)" before the extension on a clash, never the internal id). Co-authors' sources stay as pointers. This folder sits **beside** the course folder on
  purpose: zipping the course folder to bring it back never sends the sources again (they are already in Alembic,
  and they would push the zip over the limit). Sources whose files don't fit the 100 MB sources budget are listed in
  `<course-slug> - my sources/NOT INCLUDED.txt`; the owner downloads them from Sources.

**Decision (design open):** the separate sibling folder. Coursewerk has no local layout for sources yet; when it
gets one, `take from Alembic` can place them (Coursewerk's change, not Alembic's).

## 4. The lock

- **The hosted assistant pauses** (`agent_sessions.state = 'paused:handout'`, the reason agent-runtime §7 already
  defines): a new request is refused with "The course is on <owner>'s computer; the assistant waits until it comes
  back"; hand-ins and queued agent changes are refused (existing checks). One agent per course (R7).
- **Decision:** a hand-out is refused while the assistant is working on the course or has changes waiting to go in
  ("The assistant is working on this course. Let it finish (or stop it on the Assistant page), then hand it out.").
  Otherwise its work would be refused half-way and its credit spent for nothing.
- **Editing stays open** for everyone (design). Saves land as usual.
- **Publish stays allowed.** Publish reads the working repo at a pinned version and writes the public repo; it
  writes nothing under `private/coursewerk/`. The design's Publish rule 4 already covers "handed to a computer and
  edits made in Alembic meanwhile weren't checked". Course operations (chapters) stay allowed too.

## 5. Queued log entries

- While a hand-out is `out` or `returning`, every decision-log entry Alembic would append goes to
  `queued_log_entries` (`handout_queue_log_entry`, ordered by a sequence), not to `LOG.jsonl`: the chain has one
  writer, the computer.
- They are appended **after** the computer's entries when the return has landed, or at once on Take back: Alembic
  reads the log at the head (its parts), builds each record with **Coursewerk's own `nextRecord`** from the pinned
  release (no chain logic in Alembic), writes the new last part (a new `LOG.<n>.jsonl` past 3.5 MB, as Coursewerk's `site_handback` cuts) as one system
  change based on the log it read (a log changed meanwhile refuses it; the next pass tries again), and marks the
  entries appended when that change has landed. Each entry is appended exactly once: the entries are tied to the one
  queued change (`append_row`) before it runs; a refused change unties them.
- The assistant resumes only when the hand-out has ended **and** no queued entry is left.
- An entry Coursewerk's `nextRecord` refuses to write (a malformed producer's entry) is **set aside**
  (`queued_log_entries.failed_at`, with Coursewerk's reason): found one by one when a batch is refused, never appended,
  and it no longer blocks the assistant or a later hand-out. It stays in the table for diagnosis.
- **Owner flag:** Alembic writes no log entries for people's edits yet (§18.4: "until FC-16 v1, Alembic writes no
  log"; the entry format for "edits by named people" is Coursewerk's, charter D20). So today the queue is built,
  tested and wired, but has no producer: `handout_queue_log_entry` is the one call a producer makes.

## 6. Bringing it back (the return checks)

The owner chooses the zipped course folder on the course page (the upload path, limits and unzip of bring-in). It is
sent and checked at once (`?step=check`) and **nothing changes**: the page says what bringing it back would do ("12
pages changed, 3 removed, 340 records, 2 left out"), with one **Bring it back** button. Only that click claims the
return (`handback_begin`); the server keeps the checked zip for 30 minutes so it isn't sent twice (sent again
automatically if the server lost it). The kept zip is one per person and course (a new check replaces it), in a
folder of this server's own (0700, owned by its user, else a private folder of the process), at most 1 GB in all,
swept on every keep and every ten minutes; a confirming click with a zip of another hash is refused. The checks, in order, failing closed:

1. **Which hand-out:** the folder's `.alembic/handout.json`, else the course's latest hand-out. A folder of another
   course is refused ("This is the folder of another course"). A zip whose top holds neither `alembic.json` nor the
   marker (the folder around the course folder) is refused before anything is compared. Names are compared in one
   Unicode form (NFC), as computers spell accents differently.
2. **Same bundle again:** a bundle's SHA-256 is recorded per hand-out; the same bundle answers with the first
   result ("Already brought back on …") and nothing happens twice.
3. **Every file checked as a write** (bring-in's `planCourseImport`, with the course's **own** chapter list, never
   the folder's): files of chapters the course doesn't list are left out and named, as are files a course can't
   hold. `alembic.json` (settings, statuses), `private/sources/` and the **licence files** (they follow the licence
   setting) are Alembic's and never taken or removed; any other change the owner couldn't make in Alembic
   (`canWritePath`) is left out and named.
4. **The chain** (normal return only): Coursewerk's `scripts/records_check.mjs --root <returned> --extends <log at
   the hand-out>` from the **pinned job release** (§9). The earlier log is read at the hand-out commit (its parts,
   by blob id). Truncated, forked, rewritten, reordered or empty logs, or entries deleted, are refused; the owner
   reads a few plain outcomes ("Part of the course's record of decisions is missing", "… was changed on the
   computer, not only added to"), Coursewerk's own wording is kept with the return. A course handed out with no
   log and brought back with none has no chain and skips the check; one that gained a log on the computer is
   checked against an empty earlier log.
5. **Wrong folder guard:** a return that would remove more than half of the handed-out pages (at least 10) is
   refused ("This zip is missing most of the course").
6. **What lands**, each file against its **hand-out version** as base (recorded in `doc_versions` at the hand-out
   commit, so the committer's merge base is exact):
   - unchanged on the computer: nothing (no write at all);
   - content changed only on the computer: lands; changed in both places: the version rule (§7.6), combined or
     Both changed with both kept in History;
   - content deleted on the computer: deleted (edited in Alembic meanwhile: both kept, per the rule), except a part
     of a listed chapter, which is kept and named (a chapter's parts go only with the chapter);
   - **record files come from the computer**: a record changed on the computer lands on the hand-out version; a
     record that changed in Alembic meanwhile refuses the records (records are never combined; nothing in Alembic
     writes records during a hand-out, so this only happens through tampering);
   - **Decision:** a record file missing from the returned folder is **kept**, never deleted by a return, and named
     in the result (as the type-package update rule). A log part handed out and missing refuses the return (Alembic
     would otherwise keep a stale part beside the new ones).
   - **Decision:** a picture removed on the computer is **kept** and named ("remove it in Alembic if you meant to"):
     the committer removes pictures only through a person's own removal, against the version they saw.
   - **Decision:** a folder still in Coursewerk's working form (its `.coursewerk-host.json` says `imported`, i.e.
     `site_import` ran and `site_handback` didn't) is refused: "Ask Coursewerk to hand the course back, then zip the
     folder again." Its joined log would otherwise sit beside Alembic's parts.
7. **Order:** content changes first, then the other records, the log's parts last, as one chain of queued system changes (≤ 6 MB each, a log's
   parts together), each depending on the one before: if one doesn't land, none after it does ("records travel with
   their content"). History says "Brought back from <owner>'s computer".
8. When every change has landed: the hand-out becomes `back`, the queued entries are appended (§5), the assistant
   resumes. If a change was refused, the hand-out goes back to `out` with the reason shown, and the owner can bring
   it back again (what landed already lands as a no-op).

## 7. Take it back without the computer

Owner only, from the banner or the course page, one confirmation. The hand-out ends (`taken-back`); the queued
entries are appended at once; the assistant resumes. A **later return** of that bundle (or a different bundle of a
hand-out already `back`) brings **content only**: no chain check, records and log ignored, each content change
against its hand-out version, History "Edited elsewhere: brought back from <owner>'s computer after it was taken
back". A Needs-you item (Ready for your review) names the changed pages and offers the assistant to check them (the
design's "the agent re-checks what changed"; automatic jobs paid by the course are not built yet, so the owner starts
it).

## 8. The 30-day reminder

A worker schedule (hourly) raises, for a hand-out `out` for 30 days or more, a Needs-you item for the owner
("Your course has been on your computer since <date>"), Confirm = keep it there; one item per 30 days (dedupe key
`handout-reminder:<id>:<n>`), so it comes back after another 30 days. It says how to bring it back or take it back.

## 9. Running Coursewerk's check (where and how)

- The web server fetches the **pinned job release** (`assistantReleaseFor(DEFAULT_SITE_TYPE)`, the same checksum the
  job sandbox gets) from the private `assistant-releases` bucket, checks its SHA-256, unpacks it once into
  `<tmp>/alembic-coursewerk/<sha>/` (marked complete only after the whole unpack), and runs
  `node scripts/records_check.mjs` with `--root` a temporary folder holding the returned `private/coursewerk/LOG*.jsonl`
  and `--extends` a file with the log at the hand-out. The same release's `scripts/lib/records/log.mjs`
  (`nextRecord`) builds queued entries' records in a child process. Nothing of Coursewerk's chain logic is
  re-implemented in Alembic.
- No release pinned, a checksum mismatch, or a release without `records_check.mjs`: the return is refused ("The
  records can't be checked right now"), never let through unchecked.
- The child process gets a minimal environment (`PATH`, `LANG`, `TZ`, a temp `HOME`): none of the server's settings
  or secrets reach Coursewerk's scripts. The release cache is `<tmp>/alembic-coursewerk-<uid>/` (0700); a cached
  release is used only from folders this process's user owns and nobody else may write, else it is fetched,
  checked and unpacked again privately, once per process (reused after).
- The child process runs in its own temporary folder (never the server's, which holds its settings).
- **Every record, private and public** (`private/coursewerk/`, `provenance/coursewerk/`) is written for the check, not only the log, so a check that also verifies
  the records the log binds can be used without changing Alembic. **Request to Coursewerk (open):** a
  `records_check` mode that verifies the records the log binds (dispatch records, verification parts, units) besides
  the chain; until then a rewritten dispatch record or part lands unchecked (it is Coursewerk's to catch at its next
  run, where its own gate reads them). Alembic adds no record logic of its own.
- The worker uses the same code (`SUPABASE_URL` / `SUPABASE_SECRET_KEY`) for the appends it resumes.
- The runner is `@alembic/package-ops/coursewerk-release` (a subpath, never the package index: a client bundle can't
  hold child processes); the pure logic is `handout.ts`. The tar reader is the runner's own (as github-bridge's).

## 10. Sizes and limits

- The hand-out is also refused for a course over **200 MB** unpacked (checked from the listing, before reading).
- Return zip ≤ **100 MB** (the front door), ≤ **200 MB** unpacked, a file ≤ 16 MB for records, 4 MB otherwise
  (bring-in's limits). **Decision (owner flag):** at most **20,000 files** for a return (bring-in's 5,000 is too few:
  General Chemistry holds about 8,800 files, mostly records).
- The hand-out is refused when the course folder's zip would be larger than 100 MB or hold more than 20,000 files:
  a course that couldn't come back is never handed out.
- Sources budget in the bundle: 100 MB.
- Queued changes ≤ 6 MB of text each (the queue keeps text inline; as the type-package update).

## 11. Failure and crash recovery

Every step is resumable and idempotent:

| Step | Durable mark | After a crash |
|---|---|---|
| Hand out | `handouts` row + session paused + `doc_versions` (one SQL function) | "Hand to my computer" again returns the same bundle |
| Download | none (built from the hand-out commit) | download again |
| Return: received | `handbacks` row unique on (hand-out, bundle hash) | the same zip again re-runs the checks and staging |
| Return: staged | queue rows with keys `handback:<id>:<k>` | re-staging finds the same rows; the worker advances |
| Return: landing → finished | `handbacks.status`, `handouts.state` changed by guarded SQL functions | the worker's pass finishes it |
| Queued entries | `append_row` then `appended_at` | a pass checks the tied change; refused → untied and tried again |
| Take back | `handouts.state` | appends resume in the worker's pass |

Each check of a bundle is an **attempt** (`handbacks.attempt`, raised by `handback_begin`); its queued changes'
keys are `handback:<id>:<attempt>:<k>`, so a bundle brought back again after a refused change queues new changes,
never the old refused ones. Whenever a return stops (refused, failed, abandoned, timed out, taken back, or a new
attempt begins), its changes that haven't started are bounced (`handback_cancel_rows`), so nothing of a stopped
return lands later; a staging request that learns it was stopped (`handback_staged` answers false) stops what it
queued. Every queue key names its attempt, and `handback_staged` / `handback_refuse` act only on the attempt that is
live (a stopped attempt's staging can't become the next one's); a long staging touches its attempt after each picture
and each queued change. The committer bounces a return's change whose attempt is no longer checking or landing, also
one that was being written when the return stopped and came back to retry or was reclaimed (`committer_next`), so
nothing of a stopped return is written later. A new hand-out waits until the last hand-out's
queued entries are appended. A return claimed on a read-only course is refused.

A return left in `checking` for 15 minutes (the web process died mid-staging) is marked failed and its hand-out goes
back to `out`; the owner drops the same zip again.

GitHub requests: the hand-out reads the course once as one archive (`treeReader`, as `pullCourse`); a return reads
only the log parts at the hand-out commit by blob id and uploads changed pictures; the committer reads a commit
whole as one archive once it has read 50 files at it, so a return of thousands of records never reads them one by
one.

## 12. Claims and test oracles

| Claim | Oracle |
|---|---|
| H.1 only the owner hands out, takes back, brings back | `handout.sql.test.ts`: co-author and deputy refused by `handout_start`/`handout_take_back`; route 403 (`hand-back` route test) |
| H.2 one open hand-out; starting again returns it | `handout.sql.test.ts` |
| H.3 refused while a job is running or changes wait | `handout.sql.test.ts` |
| H.4 the assistant pauses and resumes only when ended and no entry is queued | `handout.sql.test.ts` (session state; `queueAssistantJob` message) |
| H.5 bundle = tree at the hand-out commit + owner's sources beside it; co-authors' sources pointers only | `handout.test.ts` (`planBundle`) |
| H.6 chain: truncated, forked, rewritten, reordered, empty, entries deleted → refused; a continued log passes | `handout-chain.test.ts` against the pinned Coursewerk checkout |
| H.7 records from the computer, content by the version rule, base = hand-out version | `handout.test.ts` (`planHandBack`), committer test with a real `drainCourse` |
| H.8 record files missing on the computer are kept and named | `handout.test.ts` |
| H.9 late return: content only, no records, no log | `handout.test.ts` |
| H.10 the same bundle twice: nothing twice | `handout.test.ts` (`runHandBack` with fakes), `handout.sql.test.ts` (unique) |
| H.11 queued entries appended in order, exactly once, across a crash and a refused change | `handout.test.ts` (`appendQueued` with fakes), `handout-chain.test.ts` (records via Coursewerk) |
| H.12 30-day reminder once per 30 days | `handout.sql.test.ts` (`handout_reminders`) |
| H.13 a return of N changed records reads ≤ 50 files one by one per commit; the hand-out commit stays cached across the return's changes (least recently used dropped) | worker `adaptive-reads.test.ts`, `adaptive-reads.audit1.test.ts` |
| H.15 nothing changes before the owner confirms the summary | `handout.test.ts` (previewHandBack), `api/hand-back` route test |
| H.16 a stopped return leaves nothing to land; each attempt has its own keys | `handout.sql.test.ts`, `handout-sql.audit1.test.ts` |
| H.14 no technical words in what the owner sees | review of the strings in `handout-panel.tsx` and the route messages |

## 13. Not built here (owner or other repos)

- Coursewerk's `take from Alembic` / `send to Alembic` commands (Coursewerk). Until then: download and drop.
- A producer of queued entries (people's edits as log entries; FC-16 v1, Coursewerk's format).
- An automatic re-check job after a late return (automatic jobs paid by the course come later).

## 14. Closed-loop round 1 (2026-11-07)

1 HIGH, 6 MEDIUM, 8 LOW, all fixed (migration 0086, code); probes adopted (`*.audit1.test.ts`).
HIGH: a course without a decision log could never come back (§6.4). MEDIUM: refused changes reused (attempts, §11);
licence files and listed chapter parts removable (§6.3, §6.6); a zip one folder too high read as "everything removed"
(§6.1); the check's child process saw the server's secrets (§9); a return stuck landing held the course for ever
(24-hour bound, take back while returning); only the log reached the check (whole records folder now; the rest is a
request to Coursewerk, §9). LOW: hand-out waits for queued entries; log last; hand-out's 200 MB limit; private
release cache; archives least-recently-used; NFC names; read-only refused at the return; plain outcomes; take-back
checks the account. UX: the summary before anything changes, one click to confirm (§6).

## 15. Closed-loop round 2 (2026-11-07)

No HIGH; 3 MEDIUM, 6 LOW, all fixed (migration 0087, code); probes adopted (`*.audit2.test.ts`). M1: staging and
refusals match the attempt; long stagings touch it. M2: the committer bounces a stopped return's change, also one
reclaimed or retried. Queued entries Coursewerk won't write are set aside (§5). LOW: the confirmed zip's hash; the kept
zips per person and course, capped and swept; their folder checked as the release cache's; public records to the
check; the child process in its own folder; one private release copy per process.

## 16. Blind round H (2026-11-08)

Block H passed on test course 1. Fixes from it:
- **Feedback after every action** (the panel keeps its message across the page's refresh): after a bring-back,
  "Brought back: 2 pages changed. “Gases” was changed in both places: choose which version to keep" with a link to
  Needs you; after a hand-out the panel shows "On your computer since today" at once; after a take-back "Taken
  back. The course stays as it is here." (during a return: "Bringing it back was stopped; what had already come in
  stays").
- **The summary names the pages by title** (collapsed past ten), never a file's path, and flags pages also changed in
  Alembic since the hand-out (one comparison of the hand-out commit with the head) as "will need your choice if the
  changes meet". Parts not removed are named by title. Changes to the course's settings file (chapters, title;
  edited or removed; cut short: refused since G9, §18) are a plain line: "Changes to the course's settings aren't brought back: make them in
  Alembic", never a refusal.
- **History and Needs you for a page changed in both places:** the return's changes carry `keptSummary` ("The version
  from <owner>'s computer is kept beside this one: choose in Needs you"), which the committer already uses as History's
  line when the incoming version is kept aside, and `fromComputer`, so the two-versions item says "The version from
  <owner>'s computer met a change made here in Alembic …". (The item names the owner's computer rather than "your
  computer": the deputy reads it too.)
- **The assistant while the course is out:** the Assistant page shows the waiting message instead of the form. A
  request is refused before any credit check, and the job is inserted only while the session isn't paused (one
  statement), so nothing is queued to run and be charged later. A job queued *before* the hand-out still waits and
  runs after the course comes back (the hand-out refuses only while one is running).
- **Late-return review item:** names the pages with links; "Let the assistant check it/them" in one click with the
  cost shown (a small job for one page, a chapter-sized one for more); "I checked it/them".
- **Phone:** the panel no longer grows past the screen (it and the file field may shrink; long lines wrap).
- **Words:** no change counts while changes go in; "Nothing changed on the computer"; the other course is named; "the
  course's review history" instead of "the course's records" (also in the queue's plain reasons, migration 0088);
  "1 unchanged line".

Not changed (recorded): the damaged-records refusal wasn't tried live (test course 1 has no records; the chain tests
cover it); a co-author's view wasn't checked (no co-author in the test courses); the adopter's silent redirect is
general site behaviour, not Door E.

## 17. Blind spot-check H2 (2026-11-08)

Passed; fixes: the zip exactly as downloaded (the course folder beside "– my sources") comes back: the one folder at
the top holding the course is used, other folders are left alone, and the summary says "Your sources folder isn't
brought back: sources stay as they are"; a zip with no course folder (or two) is refused with one plain sentence
(`courseFolderOf`, `NO_COURSE_FOLDER`). "Choose" links straight to the page's own two-versions item
(`needs-you#item-<id>`). "Your computer" for the owner and the owner's name for others, decided at display time: the
Assistant page does it; two-versions items carry `computer` and `computerOwner`, and `computerForViewer` turns the
phrase into "your computer" for the owner (Needs you's rendering is being reworked by the adapt builder, who wires
it). Left out, in plain words without paths (`plainLeftOut`). A tab coming back into view reads the course's state
again; the panel's links and toggles are at least 24 px tall; the first step reads "Sending the folder…".

## 18. Blind round G9 (2026-11-16)

- **H5, damaged records are refused, never "nothing changed".** A folder whose hand-out note (`.alembic/handout.json`)
  is present but cut short or missing which course and hand-out it is, whose settings file (`alembic.json`) is present
  but not a readable object with a title and a chapter list, or (normal return) whose changed review-history record
  (`.json` under the records folders) can't be read, is refused before anything is claimed: "Some of the course's own
  records in this folder are damaged (cut short or unreadable), so it can't be brought back:", what is damaged, and
  what to do (zip again from an undamaged copy, or download again and copy the changed pages in). A damaged note is
  no longer read as "no note" (which took the course's latest hand-out). Only whether a file can be read is looked
  at, never what it says; the log keeps Coursewerk's chain check. A settings file edited (still readable) or removed
  stays the plain note of §16. A zip itself cut short was already refused ("That file isn't a zip archive").
  Oracle: `handout.g9.test.ts`.
- **H1, the folder holds the course as the owner may see it.** `planBundle(tree, { ownerId })` leaves out the pointer
  of every removed source (anyone's) and any pointer it can't read, and drops `uploader` from pointers of sources
  another person added (the owner sees those pointers anyway, `source.see-pointer`; their account id is not theirs to
  carry away). The tags are those of the files handed out. A hand-out already `out` when this lands keeps its old
  tags: its pointers may be listed as left out on return (harmless; Alembic's own files are never taken).
  Oracle: `handout.g9.test.ts` (owner and co-author).
