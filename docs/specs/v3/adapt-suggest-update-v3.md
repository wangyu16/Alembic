# Adapt, Suggest back, Update available (v3, E4)

Design: family `docs/ALEMBIC-WORKSPACE-DESIGN.md` §8.1 #6, §8.6 #28–31, §10.1,
§6.3 (kinds), §6.6 (Course sharing), §2.2 (matrix), §5.7 (tainted content).
Alembic is mechanism only: it moves files, records who and when, and applies the
version rule. It never judges what a suggestion or an update says.

## 1. What exists (2026-11-07)

| Piece | State | Reused here |
|---|---|---|
| `package-ops/adaptation.ts`, `pull-updates.ts`, `fork*.ts`, `adapt-actions.ts`, `0009_suggestions.sql` | **Old model only** (study-guide blocks, `writeThrough`, `portal_registrations`, `parseManifest` v1/v2). A v3 course is neither a source nor a target: `getPackage` throws on schemaVersion 3. | the licence rule `canAdapt` (package-contract) |
| v3 course creation | `createCourseRepoV3`, `makeCourseRepo`, `recordNewCourse`, `planCourseImport` (bring-in, checks every file as a write) | yes: an adaptation is a new course made the same way, from the original's published files |
| v3 manifest | `adaptedFrom` dropped (SITE-TYPE-CONTRACT §12); no `upstream` field (§18.2 asks for one; FC-15 not amended) | — |
| File identity | `uid:` in the FC-18 header, written by starters; **no v3 reader**, no uid→path table; `published_files`, `doc_versions` are keyed by path | — |
| Discover for v3 courses | **None** at the time: no v3 course was projected into `discovery_courses`; `/p/<id>` 404'd for a v3 course. Only shared figures/sections (`shared_elements`, `/e/<id>`). **Built 2026-11-13 (S3): `discover-v3.md`** — listed from what Publish produced; `/p/<id>`'s Adapt opens the action of §2 | — |
| Write path | the queue (`enqueueSync`, `course-committer.ts`), the version rule (`decideFile`: base current → lands; older → combined by block or Both changed; base unknown → Both changed, nothing lost). Since A5 (2026-11-14) blocks are orz-markdown's (write-path-v3 §4.1): kinds whose type chooses `sections` combine by `##` section, kinds whose type chooses `blocks` by orz block (slides per slide); `whole` kinds stay one block. The bundled course type: study guides and practice by section, everything else whole | yes: accepting a suggestion and taking an update are ordinary syncs with a base version |
| Needs you | `0040_v3_needs_you.sql`: kinds `suggestion`, `update` exist, owner/deputy decide them; `suggestion` is used by bring-in (`from: "bring-in"`), `update` by the course type's offer (`from: "course-type"`) | yes: new `from` values `adopter`, `upstream`, `upstream-notice` |
| Assistant jobs | `agent_jobs` with sizes and holds (`JOB_SIZES`, cost shown first) | yes: "Let the assistant combine" |

**Adapting a v3 course into a new v3 course in someone else's account: not
implemented.** E4 builds it (§2), because Suggest back and Update available need
the upstream link it records.

## 2. Adapting (new)

- **Who and what:** any signed-in person with GitHub connected adapts a course
  that is v3, **published** (a committed Publish run), **not archived**, and whose
  licence allows adaptation (`canAdapt(licence, licence)`; all rights reserved or
  an unknown licence refuses, fail-closed). Entry: the workspace's New course box,
  "Adapt a published course" (the course's website or Alembic address), and
  "Adapt the whole course" on a shared element's page.
- **Copied:** the original's **published files** as they are in its public
  repository, read at its last Publish (`published_files`), with the adapting
  person's own GitHub installation (never the original owner's). Never: `private/`,
  this term's pages (`current/`), sources, the type package's records,
  `alembic.json` (rebuilt), Alembic's own files. Whether the person can make a
  course is checked before anything is read; reading stops at 150 MB; at most 3
  adaptations an hour and 10 a day per person. Every file goes through `planCourseImport` (the same checks as a course
  brought in). Every page starts as a draft. Licence: the original's.
- **Identity:** files are copied byte for byte, so each document keeps its
  header `uid` and block ids. A document's lineage key is `uid:<uid>`; a file
  without a header (a figure) is `path:<original path>`. Renames on either side
  are followed by uid.
- **Credit and link:** the first version reads "Adapted from “<title>” by <name>";
  `.alembic/upstream.json` in the new working repo records the original (id, title,
  owner name, public commit, licence, each file's key, path and version) so the
  link is rebuildable from the repository; `course_upstreams` and `upstream_files`
  hold it for queries (§5).
- **Original owner:** nothing changes in their course; their Course sharing page
  lists the copy and its owner (#28).

## 3. Suggest back (#29)

- **Who:** the owner or deputy of the adapted course. **What:** its documents
  linked to the original whose text differs from what it was based on, at a place
  that is published (`isProjectable`, not records, not server-only: the place
  decides, never the text). Text files only. Up to 20 files, a note (≤ 2000),
  confirmed. Each file carries its **base version** (the original's version the
  copy was based on) and the author.
- **Arrives** as `course_suggestions` rows; one **Suggestion received** item per
  overlapping group (suggestions sharing a file are one group; computed in SQL
  under a lock, so a group's item is replaced when it grows or shrinks). The item
  holds ids, paths and a count, never the text or the note.
- **Never agent work:** the text lives only in `course_suggestions` until
  accepted; nothing starts a job.
- **Accept** (owner/deputy of the original): queued as an ordinary sync by the
  accepter, base = the suggestion's base version, so the version rule applies
  (lands, combines by block for kinds whose type chooses `sections` or
  `blocks`, write-path-v3 §4.1, or Both changed with nothing lost). History reads
  "Suggestion from <name> accepted". **Decline** with an optional note. The
  decision is taken first under the row lock, then the change is queued; a failed
  queue reopens the suggestion.
- **Withdraw:** the author, while open. **Mute:** the owner mutes a person; their
  open and later suggestions raise no item until unmuted (they are kept, and the
  sender is not told).
- The author sees state and decision note on their Course sharing page.

## 4. Update available (#30)

- **Detection** (when the owner or deputy opens the course; database only):
  each linked file whose original's published version differs from its base.
  When the original has published since the last check, Alembic also reads its
  public `alembic.json` (licence) and follows moved files by uid (one public-tree
  read, bounded).
- **One item** per set of pending changes (`from: "upstream"`, superseded when
  the set changes). Actions, per file (all ticked by default):
  - **Take:** the original's text replaces the file (base = the file's current
    version; the adopter's own version stays in History). The new base is
    recorded only once the write has landed (until then "being taken"); a
    refused write lets the Take go and the update is offered again.
  - **Keep mine:** nothing written; the new base is recorded so it doesn't ask
    again.
  - **Let the assistant combine:** an assistant job for the ticked files, its
    size and cost shown on the button first; paid by the person. Once queued,
    the original's versions become the bases (Take isn't offered again for them).
  - Take and combine are refused unless the original's licence (as recorded and
    as published now) allows adapting and the copy's licence is one it allows.
- **Removed upstream:** "removed upstream; your copy kept", once.
- **Archived or licence changed:** a one-time notice item each
  (`from: "upstream-notice"`). An archived original refuses new suggestions.
- A licence change in the adapted course is refused unless `canAdapt` allows it
  from **both** the licence the course was adapted under and the original's
  current one: at the proposal (Needs you says why) and again in the committer.
  This is the fail-closed choice (owner decision 11: the owner may relax it to the
  current licence only).

## 5. Data (migration 0079, not applied)

`course_upstreams` (with `adopted_licence` and the last acknowledged `licence`,
licence ids only), `upstream_files` (with `taking`), `course_suggestions`,
`suggestion_mutes`;
members read their course's rows, authors read their own suggestions; every write
is a service-role function taking the actor (`suggestion_send`, `_withdraw`,
`_decide`, `_mute`, `suggestion_items_refresh`, `upstream_link_record`,
`upstream_baseline_set`, `upstream_takes_settle`, `upstream_pending`,
`course_copies`). A link lost from the database is rebuilt from
`.alembic/upstream.json` when the owner opens Course sharing.

## 6. Owner decisions (chosen, not blocking)

1. **Lineage in `.alembic/upstream.json` + tables, not the manifest.** §18.2's
   manifest `upstream` would need FC-15 amended first; the v3 schema strips
   unknown keys. Move it into `alembic.json` once FC-15 has the field.
2. **Copies keep uids and block ids** (identity shared along the lineage; ids
   stay unique within a course). The old model re-minted ids on adapt; keeping
   them is what lets the version rule combine updates and suggestions by block.
3. **Adapting needs no Discover listing** (v3 listing doesn't exist yet): any
   published, open-licence, unarchived v3 course can be adapted by its address.
   When v3 listing lands, Discover's Adapt calls the same action (done 2026-11-13: discover-v3 §6, DV.9).
4. **Licence of a copy = the original's**, fixed at adaptation; a later change
   must pass `canAdapt`.
5. **Who suggests back:** owner or deputy of the adapted course (co-authors ask them).
6. **Take combines** (since the blind re-check, R2; audit round 4 A1): the original's new
   text comes in combined with the copy's own edits by lines, from the offer baseline:
   the last version of the original the page considered, taken or declined with Keep
   mine (blind round 3 P2; suggestions keep the merge base). Only a combine without
   conflict is automatic. Where both changed the same passage, or there is no base
   while the copy has its own edits, the person chooses in "see the difference", one
   choice per conflicting passage (or the whole page), each previewed; nothing of
   theirs is overwritten unasked, and a page changed since it was previewed writes
   nothing (blind round 3 P1). After an
   assistant combine the merge base stays where it was, so its passages differ from
   both sides and the next Take asks for them. The assistant's combine stays an option.
7. **Figures:** copied on adapt; their upstream changes are listed but not taken
   or suggested (text only, for now).
8. **New pages upstream** (since the blind re-check, R1) are offered for the chapters
   the copy has (and course-wide pages), ticked, added as drafts and linked like
   adapted pages; a page at a place the copy already uses on its own is offered as a
   change to it (not ticked), unless the place holds only the empty page started for
   its chapter (then it is new and ticked, blind round 3 P3). A chapter the copy
   doesn't have is offered in one click, "Add the chapter “<original's title>” with
   its N pages": the pages are written first, then the chapter is added under that
   title at the original's own place (audit round 6 D); a repeat or retry finds the
   same rows (audit round 6 B, C). A path-keyed file (no uid) the original
   moved shows as removed plus new.
9. **Muting is silent** to the sender, and kept suggestions stay listed for the owner.
10. **The adopter is not notified** of a decision by a Needs-you item; it shows on
    their Course sharing page.
11. **A copy's licence is bound by both** the licence it was adapted under and
    the original's current one (fail-closed; may be relaxed later).

## 7. Audit rounds

**Round 1 (2026-11-07, independent auditor): no HIGH, 6 MEDIUM, 11 LOW; all fixed.**
Probes: `apps/web/src/lib/upstream.audit.test.ts`, `upstream.audit.sql.test.ts`,
`packages/package-ops/src/upstream-v3.audit.test.ts` (all pass).

| Finding | Fix | Test |
|---|---|---|
| M1 Take/combine ignored a later licence change | `licenceRefusal`: recorded and published licence must allow adapting; copy's licence must pass `canAdapt` | `upstream.test.ts` [M1]; probe "Take respects the original's licence" |
| M2 the original was read before checking the person could make a course; sizes checked after reading; no rate limit | maker first; reading stops at the limit; `adapt` rate bucket (3/h, 10/day) | `upstream.test.ts` [M2]; both probes "adapting reads the original…" |
| M3 the original was read with its owner's installation | read with the adapting person's installation (adapt) or the copy's (updates) | `upstream.test.ts` [M2], [M6, M3] |
| M4 Accept possible without seeing a too-large comparison | the whole suggested page is shown when it can't be compared | page (`suggestions/page.tsx`) |
| M5 combine left Take offered again | bases recorded once the job is queued | `upstream.test.ts` [M5] |
| M6 Take moved the bases before the write landed | `taking` + `upstream_takes_settle` from the queue's result | `upstream.sql.test.ts` [M6], `upstream.test.ts` [M6, M3] |
| L1 files ≠ paths as a set | distinct file paths must equal `p_paths` | SQL probe "files match its paths" |
| L2 the 10-open cap raced | advisory lock per person and original | (by construction) |
| L3 decide for another course | `p_expected` in `suggestion_decide`; the app reopens on mismatch | `upstream.sql.test.ts` [L3]; probe "Accept for the wrong course" |
| L4 reopened when only recording the queue id failed | reopen only when queuing threw | `upstream.test.ts` [L4] |
| L5 any text stored as the licence | licence-id check; `adopted_licence` column; unknown ids said, never stored | SQL probe "the link's licence"; `upstream.sql.test.ts` [L5] |
| L6 `current/` copied | `notCopied` refuses it | `upstream-v3.test.ts` [L6]; probe |
| L7 refused licence change silent; committer unaware | Needs you says why; `QueueStore.upstreamLicence` + `relicenceCheck` in `processCourseOp` | `course-committer.test.ts` [audit r1 L7] |
| L8 any course found by address | only v3, published, not archived | (query) |
| L9 lost link not rebuildable | `linkFromRecord` + `rebuildLink` (owner, Course sharing) | `upstream-v3.test.ts` [L9] |
| L10 raw errors; size by characters | `plain()` messages; size counted as stored JSON bytes (and `octet_length` in SQL) | `upstream.test.ts` [L4]; `upstream-v3.test.ts` [L10] |
| L11 compared only with the owner's page now | when the owner changed the page since, their changes are shown against their base too | page |

Not verified: that an installation token reads another account's public repository
(GitHub documents it for public resources; to check on testing).

**Round 2 (2026-11-07, fresh auditor): no HIGH (stop rule met); round 1 fixes
verified (the committer's licence refusal changes no other row's outcome). Final
fixes.** Probes: `apps/web/src/lib/upstream.audit2.test.ts`,
`upstream.audit2.sql.test.ts` (all pass).

| Finding | Fix | Test |
|---|---|---|
| M-A a forged `.alembic/upstream.json` could link to any course | `rebuildLink` needs a committed Publish of that original with the record's `publicSha`, and an adaptable licence; `suggestion_send` refuses an original never published | probes (both files); `upstream.sql.test.ts` [r2 M-A] |
| M-B send/withdraw could loop, keeping text | `suggest` rate bucket (10/h, 30/day) in `sendSuggestionAction`; withdraw and decline clear `files` (paths kept) | SQL probe; `upstream.sql.test.ts` [r2 M-B] |
| M-C the licence bound forgot the adopted licence | `adopted_licence` and current both bound a change (`upstreamLicences` in the committer, the proposal action; Take/combine too) | `course-committer.test.ts` [audit r1 L7]; SQL probe |
| LOW 1 Take with an unreadable published licence | refused, "try again later" | probe "M1 Take and the original's licence now" |
| LOW 2 Take recreated a file moved/removed here | skipped and said | probe "Take and the copy's own renames" |
| LOW 3 unreadable licence marked the original's Publish as seen | not advanced; checked again | `upstream.test.ts` [r2 LOW 3] |
| LOW 4 Suggestions page read without bound | 20 suggestions and 40 pages per view | page |
| LOW 5 Take of more than 50 files | split into writes of ≤ 50 files and ≤ 2 MB | `upstream.test.ts` [r2 LOW 5] |
| LOW 6 downloads after the limit; unreachable course read as "not in this course" | no new download once past the limit; the page says the course can't be reached and offers nothing | `upstream.test.ts` [M2]; page |

`SqlQueueStore.upstreamLicence` returns the adopted licence (the fixed bound);
`upstreamLicences` returns both and is what the committer uses.


**GitHub budget (2026-11-07, found live on testing).** An Adapt of General
Chemistry read every published file with its own request, and the installation
ran out of its hourly allowance. Many files are now read as ONE archive of the
tree (`manyFiles` over `treeReader`: one listing, one archive). A file is read by
its own blob id only when its archived bytes don't match `published_files.blob_sha`,
at most 300 such reads, and never more than 300 files one by one when the archive
can't be had. Past that, the person is told "can't be read right now, try again
later". Twenty files or fewer are read one by one, which is cheaper. Applies to
Adapt, Take (the original's side and the copy's), moved-file detection and the
suggest-back scan. Writing the new course's first version takes one tree request,
one commit and one branch update, plus one blob request per figure or per text over
256 KB (git trees can't hold binary content inline). Test: `upstream.test.ts`
"[2026-11-07 budget]" (a 300-file original costs ≤ 5 reads).

**Blind round A (2026-11-07, adopter/owner/co-author on testing): 2 HIGH, 5 MEDIUM, 5 LOW; fixed.**

| Finding | Fix | Test |
|---|---|---|
| H1 no way to connect GitHub from Adapt; the typed title was lost | the adapt form offers "Connect GitHub and adapt" (one click); an App already on the account connects and the copy is made at once, else GitHub's install page and back to the same form with the title kept (`alembic-adapt` cookie, 1 h); every refusal keeps the title (`t=`) | `upstream.test.ts` (pending adapt) |
| H2 Accept didn't combine edits in different places; History said "accepted" over a page without it; the preview misled | a three-way combine by lines (`combineThreeWay`, `planAccept`): base = the version the suggestion started from (carried with it, checked by hash, else this course's history), ours = the page now, theirs = the suggestion. Different places: combined and written on the page now. The same passage: both versions kept, the person chooses; History says "kept as the other version" (`keptSummary`). The Suggestions page shows exactly what Accept will produce (`planSuggestion`) | `three-way.test.ts`; `upstream.test.ts` (H2); `course-committer.test.ts` [blind A H2] |
| M1 the copy's About page was the template's technical text; no licence named | the copy gets its own site files: "About this course" in plain words (adapted from "<title>" by <name>, its licence by label, a link), its licence's files, a citation naming the person adapting. Course sharing names the licence | `upstream-v3.test.ts` [M1], `adapt-course.test.ts` |
| M2 a fresh copy offered "Update available" (the course type's, 30–150 credits), and twice in the original | a copy starts up to date with the pinned release, as a new course does; an offer of an earlier release goes once a newer one is offered (`update-offer.ts`) | `upstream-v3.test.ts` [M2] |
| M3 one item per suggestion group, file paths, at the bottom | one item "N suggestions from other teachers" (migration 0080), pages by title, ranked with the owner's own decisions | `upstream.sql.test.ts` [0080] |
| M4 no comparison before Take; "Removed upstream", all ticked | "see the difference" per page; "No longer on the original's website (your copy keeps it)" with an OK; only pages with new text start ticked | page |
| M5 Alembic's own first version reported as "Changed outside Alembic" | a push by the App's own login is Alembic's, whatever it holds (Door C asks GitHub the App's login once); a new course's first version is recorded before Door C can see the course. Items already raised in older courses stay until dismissed | worker `door-c-loop.test.ts` |
| LOW decline sent at once | "Decline…" opens the note first, then "Send the decline" | page |
| LOW typed note lost on a refusal | the confirm box is required in the form; any refusal reopens the form with the note and the ticks | page |
| LOW own note not shown in "Sent" | shown | page |
| LOW "Mute" on one's own suggestion; owner wording for co-authors | hidden; co-authors read that the owner or deputy decides | page |
| LOW "Something went wrong" while GitHub was busy | the busy page / "GitHub is busy for a moment: please try again after …" | page |

**Not changed (recorded):**
- **Assessment guides copied:** a copy takes what the original's website serves now; those guides are still public from its Nov 2 Publish and leave at its next Publish. Copying what is public is right, and Alembic has no opinion about content.
- **"No published course was found" for an unpublished course:** saying it exists would disclose a private course.
- **All rights reserved:** refused before any file is read (`upstream.test.ts`, "an all-rights-reserved original"; `upstream-v3.test.ts`).
- **Saving took 35–40 s:** during the GitHub allowance exhaustion; rechecked separately.

**Blind re-check of Block A (2026-11-07, on 0436a70): 1 HIGH confirmed fixed set; new findings fixed.**

| Finding | Fix | Test |
|---|---|---|
| R1 pages the original adds never reached a copy | `upstream_new_pages` (0081); Course sharing lists "New in the original" (ticked; added as drafts, linked like adapted pages via `upstream_link_add`, kept only if the write lands); a place the copy already uses is a change to that page; other chapters' pages listed with OK; Keep mine skips a new page until it changes (`upstream_skip`); the item counts new pages | `upstream.test.ts` (R1 ×4), `upstream.sql.test.ts` [0081], `upstream-v3.test.ts` (classifyNewPages) |
| R2 a shared passage became a generic two-version item whose choice dropped the owner's other edits | Accept asks per passage first: "Accept, keeping my version of that passage" / "Accept, taking theirs for that passage", both previewed; the owner's other edits and the suggestion's clean parts are in both results; History says which (`combineThreeWay(…, onOverlap)`). Take combines the same way (original's passage on overlap, the copy's edits elsewhere kept). An ordinary "Use the other version" item now takes the other version only where the two changes met (its common base is in the item, `baseVersion`) | `three-way.test.ts` [R2], `upstream.test.ts` (R2 ×4), `both-changed-items.test.ts` |
| R3 the course type's offer twice (co-author) | `update_offers_retire` for every member on every look (layout and Needs you), and Needs you shows at most the newest | `upstream.sql.test.ts` [R3] |
| R4 owner wording for co-authors on Suggestions | "The owner's page…", "The page after accepting", "the owner chooses" | page |
| R5 `/workspace?adapt=<unpublished>` empty | the address form's refusal; a member of that course is told it isn't published yet | page |
| LOW suggest: one changed page not ticked | all changed pages start ticked | page |
| LOW "from another teacher" for one known sender | one person's suggestions are named for them (0081) | `upstream.sql.test.ts` [LOW] |
| LOW the update item appeared only after opening Course sharing | the original's news is checked on every Needs-you look and on Course sharing, not only when the studio first loads | page |
| LOW History badges ran into the summary | real spaces | page |
| LOW adjacent edits flagged | only shared lines (or two insertions at one place) overlap | `three-way.test.ts` [LOW] |
| LOW the pending title lost via the Adapt link | prefilled from the waiting-adapt cookie | page |
| LOW slide markup in comparisons | comment lines (`<!-- … -->`) shown muted | page |

**Not changed:** the leftover Oct 28 "changed outside Alembic" items (test data); the editor's
nyml header (orz-editor); an unpublished course answers like a wrong address to non-members
(disclosing it would leak a private course).

**Audit round 3 (independent code audit of 0436a70 + a917d52): 2 HIGH, 2 MEDIUM, 5 LOW; fixed.**
Probes adopted: `packages/package-ops/src/three-way.audit3.test.ts`, `upstream-v3.audit3.test.ts`,
`apps/web/src/lib/upstream.audit3.test.ts` (all pass).

| Finding | Fix | Test |
|---|---|---|
| F1 (HIGH) the combine duplicated or dropped a line when both sides made the same edit aligned differently (repeated blank lines) | a diff3-style region merge: each side's hunks slid to their earliest equivalent place (so the same edit meets itself), hunks that overlap or touch form regions; a region becomes what both sides make it once, or is combined only when the two sides share no base line, don't insert at one place and insert no line in common; otherwise a conflict (`onOverlap` picks that region only). Feeds Accept, Take and "Use the other version" | `three-way.audit3.test.ts` F1a–d; property tests in `three-way.test.ts` (identical sides; edits in separate parts appear exactly once; an edit made on both sides never twice) |
| F2 (HIGH) + F5 (MEDIUM) "Keep mine" and the assistant's combine moved the base a suggestion and Take used, without the copy holding that text | a real per-page MERGE BASE (`merge_version`, `merge_blob`, migration 0082), separate from the offer baseline (`upstream_version`). It moves only when the copy's text takes a version in: adaptation, a Take that lands (landed or combined). Suggestions carry it with a server proof (`baseProof: "record"`) and its text; Take and Accept combine from it. A base without proof (or text matching its hash) is no base: the owner is asked page by page, never told "combined". `.alembic/upstream.json` values are hints: `upstream_merge_verify` keeps one only where the copy's own history holds that text. On a page the owner has changed since, a suggestion that shortens a passage is confirmed, not taken silently | `upstream.audit3.test.ts`; `upstream.test.ts` [audit round 3 F2] ×2; `upstream-v3.test.ts` [audit round 3 F2]; `upstream.sql.test.ts` [0082] |
| F3 (MEDIUM) the copy's own About, LICENSE, CITATION.cff came back as the original's "new pages" | a course's own site files (`ownSiteFile`: the readme document, the licence files, the citation) never travel: not copied, not offered as new pages or updates, not suggested | `upstream-v3.audit3.test.ts`; `upstream-v3.test.ts` |
| LOW mixed suggestion | a choice per page that needs one (overlap: keep mine / take theirs for that passage; no base: leave my page / take their whole page), sent with one Accept | page; `acceptSuggestion` per-page choices |
| LOW History summary when only some files were kept | per file: all kept → the kept line; some → the summary names them | `course-committer.test.ts` [audit round 3 LOW] |
| LOW "Use the other version" without a usable base | says "(the whole page)", with "see the difference" (History compare) before choosing | page |
| LOW the item was answered before its change was queued | a change that can't be queued opens the item again | `history/actions.ts` |
| LOW the waiting-adapt cookie | carries the person's id, checked on use, cleared at sign-out | `upstream.test.ts` (H1) |

Not done (optional): line-ending normalisation (a CRLF/LF change stays a whole-page change, as the audit verified);
caching `newPages`/`refreshUpstream` per original head (they read GitHub only when the original published since, or
when Course sharing lists new pages: one listing and one settings read).

**Audit round 4 (on f11180e): 1 HIGH, 2 MEDIUM, 2 LOW (+1 note); fixed.** Probes adopted:
`packages/package-ops/src/three-way.audit4.test.ts` (A1a–d and the property searches), `apps/web/src/lib/upstream.audit4.test.ts` (A1–A4); all pass.

| Finding | Fix | Test |
|---|---|---|
| A1 (HIGH) Take resolved conflicts as the original's and said "your changes are kept" | Take is automatic only without conflict; a conflict (or no base with the copy's own edits) skips the page with "needs your choice", and "see the difference" offers keep mine / take the original's for that passage (or page), both previewed, posted with the page version seen; the message says exactly what was combined and chosen. The assistant-combine sibling: its passages differ from both sides at the old merge base, so the next Take asks (no extra state) | `upstream.audit4.test.ts` A1; `upstream.test.ts` [audit round 4] ×3 |
| A1 (HIGH, merge) + A1c/d (MEDIUM) a blank-line change slid across the other side's paragraph removed or glued it | in `combineThreeWay`: a blank-line-only hunk that touches the other side's text first moves to an equivalent place clear of every other hunk (any of several blank lines); where it can't, its region takes the other side's version | `three-way.audit4.test.ts` A1a–d and properties (counts between the sides over 6000 cases; separated edits exactly once) |
| A2 (MEDIUM) Accept and Take planned on the page at click time, not the one previewed | forms post `v:<path>` / `v:<key>`; the choice is planned on that version (read back from history) and queued with it as the base, so a newer save is kept by the version rule. A choice without a known version keeps the page's passages; a whole page without it is queued against no version (both kept) | `upstream.audit4.test.ts` A2; `upstream.test.ts` |
| A3 (LOW) own site files linked before F3 could still be taken | `pendingUpdates`, Take, Keep mine, the assistant's combine and the difference skip `ownSiteFile` paths; migration 0083 removes such links | `upstream.audit4.test.ts` A3; `upstream.sql.test.ts` [0083] |
| A4 (LOW) a rebuilt link could keep unverified bases if the check failed | record and check in one statement (one transaction) | `upstream.audit4.test.ts` A4; `upstream.sql.test.ts` [0083] |
| note: "Use the other version" fell back to a whole page on a too-long page | refused in plain words, the item stays open | `history/actions.ts` |

**Audit round 5 (on 46c4bc2): no HIGH (stop rule met); 2 MEDIUM, 2 LOW and a residue; fixed.** Probes adopted:
`packages/package-ops/src/three-way.audit5.test.ts`, `apps/web/src/lib/upstream.audit5.test.ts`; all pass.

| Finding | Fix | Test |
|---|---|---|
| B1 + B2 (MEDIUM) a choice could write text never previewed (the original published again; a base read failed and the plan flipped to a whole page) | "write only what was previewed": each previewed option posts the hash of its exact text (`h:ours:<key|path>`, `h:theirs:…`); a chosen page is written only if the text recomputed at click time matches, else nothing is written for it and it asks again ("changed since you looked"). Take requires the hash for any choice. A failed base read (blob or history, at Take, at Accept, or of the page seen) is "can't be read right now, try again", never no base | `upstream.audit5.test.ts` B1a, B1b, B2; `upstream.test.ts` [audit round 5 B1] |
| B3 (LOW) a whole page queued against no version was reported as taken | counted as "kept as the other version", and the message says so | `upstream.audit5.test.ts` B3 |
| B4 (LOW) moveClear treated any two blank lines as equal | a pure insertion or deletion slides only over an exactly equal line (insertions rotate); a blank-line change with a single possible place is exact and combines as any other; only one whose place was ambiguous and every place touched the other side's text yields | `three-way.audit5.test.ts` B4 and its property searches (20 000 cases each) |
| residue "Use the other version" with a known base that reads null or doesn't match | refused with a plain message, the item stays open; never a whole-page restore | `history/actions.ts` |

**Blind round 3 (Block A, 2026-11-07): 2 HIGH, 3 MEDIUM, 2 LOW; fixed. No new migration.** The audit round 5 probes
still pass; three of its cases asserted the queueing that P1 now forbids and were changed to assert that nothing is
written (marked "Superseded by blind round 3 P1" in `upstream.audit5.test.ts`).

| Finding | Fix | Test |
|---|---|---|
| P1 (HIGH) a choice made on an older preview was queued against that version, and the sent list / History could say "accepted" or "took" though the change was kept aside | if the page's version at the click isn't the one previewed, nothing is written: "<page> changed since you looked, so nothing was written: look again and choose" (Accept reopens; Take leaves the page asking). The sent list reads the write's outcome: "accepted" only when the change landed, otherwise "being brought in", "kept beside the owner's newer version" or "couldn't be brought in"; "see what you sent" shows each page against its starting text | `upstream.test.ts` [audit round 5 B1], P1 cases; `upstream.audit5.test.ts` (superseded cases) |
| P2 (HIGH) after Keep mine, the next update offered the declined passage again as a conflict; one choice covered every passage | Take and the update preview combine from the offer baseline (`upstream_version` + `upstream_blob`); Keep mine and the assistant's combine record that blob. Suggestions keep the merge base (F2). One choice per conflicting passage (`c:<key>:<n>`), each previewed; the posted hash covers the passages shown (`previewHash`); `resolvePassages` applies the picks | `upstream.test.ts` [P2] (Keep mine then an unrelated update: no conflict, the declined paragraph doesn't return); `three-way.test.ts` [blind round 3 P2] (mixed picks); audit3–5 F2 probes |
| P3 (MEDIUM) an original's chapter couldn't be taken; a hand-added chapter's empty page blocked the original's | `addOriginalChapter`: one click, pages first (drafts, linked), then `addChapters` under the original's title, waiting for the write; pages over an empty started page are new and ticked | `upstream.test.ts` [blind round 3 P3] ×4 |
| P4 (MEDIUM) an "update available" appeared after a Take and both update items had the same title | a Take never carries the course release record or any server file (`notCopied`, unchanged; verified). The course-type offer comes from the copy's recorded release differing from the pinned one, not from the Take. The two items now have distinct titles; the type offer reads "Course checks can be brought up to date", in plain words | `update-offer.ts`; needs-you view |
| P5 (MEDIUM) wording: file names in messages and Needs you, the Suggestions heading, a garbled History label, the adapt offer, the refusal, "README.md" as a page | `pageName` (package-ops) names every page by title (a site document by its label: "About this course"); two-version items "Two versions of “<page>”" with who and when; heading "…where you both changed the same passage, you choose which to keep"; History badge "The other version, kept when two changes met"; the adapt offer names the licence; "No published course was found." | `page-name.test.ts`; `both-changed-items.test.ts` [blind round 3 P5] |
| LOW "Use the other version" had no pending state; no way to see what was sent | a pending button ("Using the other version…"); "see what you sent" in the sent list | page |

Not changed (recorded): muting stays untested live (an owner action is pending); the editor's nyml header is an
orz-editor matter; the leftover "[bot]" items are old test data.

**Audit round 6 (on 6139cf6): no HIGH (stop rule met); 2 MEDIUM, 6 LOW; fixed. Migration 0085 (to apply).** Probes adopted:
`apps/web/src/lib/upstream.audit6.test.ts` (9, one per finding) and `packages/package-ops/src/three-way.audit6.test.ts`
(property searches); all pass. Three audit6 probes asserted the buggy outcome literally and were changed to the fixed
behaviour (C2: the op's place is given; D: added at the original's place, no advice; H: the version shown is posted, a
newer one asks again); the audit round 1 "Accept for the wrong course" probe now also accepts "never decided".

| Finding | Fix | Test |
|---|---|---|
| A (MEDIUM) a new page taken over this course's own page (an empty started page included) ignored the version previewed | over an existing page, the version shown (posted by the list, `v:new:<path>`, or by "see the difference") must still be the page now; otherwise nothing is written for it and it asks again | `upstream.audit6.test.ts` A; `upstream.test.ts` [audit round 6 A] |
| B (MEDIUM) "Add the chapter" could leave pages queued and linked in a chapter the course doesn't list, never offered again | every step has a fixed key (the chapter and the original's published state): the pages' write, then the chapter op (waiting for it), then the links last. A partial run is still offered, and the retry finds the same rows (a write already done included) and finishes | `upstream.audit6.test.ts` B; `upstream.test.ts` [audit round 6 B, C] |
| C (LOW) a second click queued the chapter twice ("kinetics-2") | the op carries the chapter's place (`slugs`); already there, it adds nothing (refused as "already in the course"); a click while one runs gets the same answer; the fixed keys dedupe across servers | `upstream.audit6.test.ts` C; `chapter-parts.test.ts`, `course-ops.test.ts` [audit round 6 C] |
| D (LOW) the mismatched-place refusal advised a step that can't work | the chapter is added at the original's own place under its title; no refusal, no advice | `upstream.audit6.test.ts` D; `upstream.test.ts` [audit round 6 D] |
| E (LOW) Accept recorded "accepted" before its checks | the suggestion is read, every check made (pages as previewed, choices, hashes), and only then decided, right before it is queued; a failed queue reopens it (tried twice), and if that fails too the message says so | `upstream.audit6.test.ts` E; `upstream.test.ts` (asks first) |
| F (LOW) Accept put back a page deleted since the preview | a page seen and deleted since is "changed since you looked" | `upstream.audit6.test.ts` F |
| G (LOW) a Keep mine from before 6139cf6 (no blob for the version declined) turned passage choices into a whole page | an offer baseline that can't be proven falls back to the proven merge base (passage by passage); 0085 records the blob where the declined version is still published, so its passage stays declined | `upstream.audit6.test.ts` G; `upstream.sql.test.ts` [0085] |
| H (LOW) Keep mine declined the version current at the click | the list posts the original's version each update showed (`u:<key>`); only that is declined; a newer one is left offered with "the original changed it again since you looked". The blob recorded is only that version's (also for the assistant's combine) | `upstream.audit6.test.ts` H; `upstream.audit3.test.ts`, `upstream.test.ts` |

**Blind round 4 (Block A, on f11549c): the core passed; 1 HIGH, 4 MEDIUM, 9 LOW; fixed. No new migration.**

| Finding | Fix | Test |
|---|---|---|
| S1 (HIGH) after a Take, suggest back stopped listing pages that still carried the copy's own unsent edits | a page is suggestable when it differs from the original's text it last took in (the merge base), not from the copy's version at the Take; only what came from the original is left out | `upstream-v3.test.ts` [blind round 4 S1]; `upstream.test.ts` [blind round 4 S1] |
| S2 (MEDIUM) "That rename didn't complete" | cause: the workspace card renamed through the older manifest path, whose manifest check refuses every v3 course settings file, so it failed for every v3 course, adapted or not. A v3 course is renamed by a course operation (its own settings file; the worker re-checks the right) and the workspace's copy of the title is updated at once | `rename-course-v3.test.ts` |
| S3 (MEDIUM) a new page was added in its newest version even if the original changed it after it was shown | Take posts the original's version each listed update showed (`u:<key>`); a new page is added only in that version, and a page with new text is taken only if the original hasn't published it again since; otherwise "the original changed it again since you looked" | `upstream.test.ts` [blind round 4 S3] |
| S4 (MEDIUM) raw source shown: the header and slide markup in the preview of a page being added and in comparisons | a page being added is shown rendered; comparisons (Course sharing, Suggestions received, History, what was sent) hide the settings header and markup-only lines and name both sides in words ("struck through: your page now · highlighted: your page after taking"); passages are shown the same way | `readable-text.test.ts` |
| S5 (MEDIUM) page names re-cased from file names ("Blind a3 new chapter") | `pageName(path, chapters)` takes the chapter's title as written from the course's chapter list; used on Course sharing, Suggestions received, Needs you, History, in Take/Keep/Accept messages and in the worker's two-version items | `page-name.test.ts`, `both-changed-items.test.ts` [blind round 4 S5] |
| LOW the site's own adapt link wasn't accepted in "Find it" | `…?adapt=<course>` names that course (one level) | `upstream.test.ts` |
| LOW already-sent pages started ticked | a page sent exactly as it is now is marked "already sent as it is now" and starts unticked | `upstream.test.ts` [S1]; `upstream.sql.test.ts` |
| LOW History said "choosing page by page" | "choosing passage by passage" | |
| LOW "Two versions to choose between: Two versions of …" | the item's own title only | |
| LOW "Use the other version" compared with the page now | "see the two versions" compares the two versions that met, says what will change ("only where the two changes met") | |
| LOW all three update buttons switched to busy words | only the button pressed does (`SubmitButton name`) | |
| LOW Keep mine gave no visible confirmation | a section's messages show in that section, where the page lands | |
| LOW the success message named a page twice | one line: "you kept yours in A; you took the original's in B; you chose passage by passage in C" | `upstream.test.ts` |
| LOW "Saved on the website" in History | the badge reads "the version on the website" (this version is the one people see) | |

Not changed (recorded): Mute isn't findable on one's own suggestions (by design); live testing waits for a second teacher's
GitHub. An unpublished course's refusal without a reason is deliberate non-disclosure. Leftover file-named items are
old data (the coordinator cleans them). The original's About wording is that course's own text (content).

**Blind round 4 spot-check (on 30e1403): 1 HIGH, 2 MEDIUM, 9 LOW; fixed. No migration.**

| Finding | Fix | Test |
|---|---|---|
| T1 (HIGH) suggest back refused a page it had just listed ("hasn't changed since it was copied"), and that blocked the other pages | sending uses the list's rule (the page differs from the original's text it last took in); a page that can't go is named by its title and the others are sent ("Sent A to the owner of … Not sent: B has no change of yours to send.") | `upstream-v3.test.ts` [blind round 4 T1]; `upstream.test.ts` [blind round 4 T1] (Take kept the edit → listed → sent) |
| T2 (MEDIUM) "Take the original's text" still switched all three buttons to busy words | cause: a button with its own action never reaches the form's data with its name (Next replaces it; see the RC.21 scan), so the pressed one couldn't be told. The pressed button now marks its form when clicked | scan `form-action-buttons.scan.test.ts` |
| T3 (MEDIUM) file names and re-cased titles in Needs you and History | the lower-cased two-version title came from timing: "Add the chapter" writes its pages before the chapter is listed, so the worker named the page before its chapter existed. Needs you now names two-version items from their page and the course's chapters at display time; every other item, and History lines, say any file name in them as the page's name (`namePaths`); Door C's "changed on GitHub" items name pages when raised | `page-name.test.ts` [T3]; `door-c-loop.pusher.test.ts` [T3] |
| LOW the Take message named only some pages | every page taken is named, added pages too; "Being taken" lists pages being added | |
| LOW "Kept your versions." | "Kept your version of A" / "Kept your versions of A and B" | |
| LOW "the last 1 versions" | "the last version" | |
| LOW "touches a passage" with two passages | "touches passages" | |
| LOW an older whole-page "Use the other version" contradicted its comparison | the comparison says the whole page is replaced for those items | |
| LOW no way to start over after Find it | "Find a different course" | |
| LOW blank lines carried side labels in comparisons | a run is labelled once, at its first line with writing | |
| LOW "the page as you copied it" after a Take | "the page as it was" | |
| LOW new typing stayed "Kept on this device — not in the course yet" about 40 s after a Take landed | not a bounce: that is the normal state before the save, which goes 30 s after the last keystroke (then a few seconds for the worker); a bounce reads "will save … when back online" or "couldn't save". Unchanged | |
| T3 (added) a change with one page kept aside said "(introduction.md kept as the other version)" in its summary, on every page of the change | the summary stays the change's own; the committer records each page whose version was kept aside on its own line (`Alembic-Kept-Aside: <path>`), and only that page's History says so, plainly: "The version from your computer is kept beside this one: choose in Needs you" ("your" for the person it came from, their name for others, decided when shown). Older summaries' notes are removed everywhere and read for the page they named | `history.test.ts`, `course-committer.test.ts` [audit round 3 LOW, updated]; `kept-aside-note.test.ts` |
| layout audit: tap targets under 24 px in Needs you and the assistant | a shared `link-action` style (underlined, at least 24 px high) for Needs you's underlined links and buttons; `summary-tap` for the assistant's ready-made tasks | (coordinator re-runs the audit) |

**Final spot-check (on 4ab3131): 6 small items; fixed. No migration.**

| Finding | Fix | Test |
|---|---|---|
| 1 History and older Needs-you items said "fishdream25's computer" to its owner | hand-backs are Alembic's own changes, so their History lines carry no person; the computer's owner is whoever handed the course out (`computerOwners`, by the names texts use). Every History line and note, and every Needs-you title and detail, goes through `yourComputer` (and `computerForViewer` where the item carries its owner) when shown, old ones included | `computer-owner.test.ts`, `item-text.test.ts` |
| 2 pages marked as already sent could be sent again | a page waiting for the owner exactly as it is now isn't sent again and is named ("Nothing was sent: X is already waiting for the owner as it is now"); its line says so. Existing duplicates are left | `upstream.test.ts` [final spot-check 2] |
| 3 the History heading named only the chapter | a chapter's page is named "Introduction · Study guide" | |
| 4 a History line ran into its badge | a separator before the badge | |
| 5 adding a new page said "Your earlier versions are in History" | said only when a page had earlier versions | `upstream.test.ts` |
| 6 an older item read "alembic.json was added on GitHub by alembic-testing[bot]" | when shown: "The course settings were added on GitHub by an automated tool" (Door C already skips Alembic's own pushes and never names an automated account; the old items are test data) | `item-text.test.ts` |

**Cleanup run on testing (on 97b845a): 1 HIGH, 3 MEDIUM; fixed. No migration.**

| Finding | Fix | Test |
|---|---|---|
| K1 (HIGH) Archive from the workspace menu: a server error on every v3 course | the class: the older store's `getPackage` parses a course's settings with the older schema, which refuses every v3 course. Archive and Delete now read only the row's storage; the older store returns "not found" for a v3 course, so every older-model path (exports, staging, publishing, the older pages) refuses in plain words instead of failing. Rename was fixed in S2; Restore never read settings. The older pages already send a v3 course to its own home | `lifecycle-actions.v3.test.ts` (archive, restore, delete, rename on a v3 course; the store) |
| K2 (MEDIUM) "I checked it" on late-return review items didn't stay answered | the answer action had no case for "review" items and returned without answering; it now records "checked" (an answered item never comes back for the same pages) | `needs-you/actions.test.ts` [K2] |
| K3 (MEDIUM) "Changed outside Alembic" items could only open the course overview | decided where they sit: "Keep it as it is" (the change stays) and "See what changed" (that page's History); items without one page (several files, the course settings, reports) have "OK". Door C raises all its items as this one kind, so all are covered | `needs-you/actions.test.ts` [K3] |
| K4 (MEDIUM) "Keep it as it is" showed "Using the other version…" | named buttons (as T2): each shows its own busy words | |


**Blind round G9 (2026-11-16), A1:** "No published course was found at that address" gave no reason. The address
form now says why (`whyNotAdaptable`, `lib/adapt-refusal.ts`): a member of the course the address names reads the
actual reason (not published yet; its licence, named, doesn't allow adapting or it has no open licence; archived; an
older format); anyone else reads one plain sentence, the same whether or not a course is there (what a course needs to
be adapted, and to check the address), so a private course is still never disclosed. Oracle: `adapt-refusal.test.ts`.
The `?adapt=<course>` link on the workspace page keeps its own wording (members: "isn't published yet").
