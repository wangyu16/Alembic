**Where things stand (2026-12-27).** This block is the current summary; the dated entries below it are history (their "not deployed" notes were true when written).
- **Production:** Alembic v3 at https://alembic.orz.how since the switch on 2026-11-25, on a self-hosted VM (`yu-oracle1`: web, worker, AI gateway, fetch proxy, nightly backup, behind a Cloudflare tunnel). **Testing:** https://alembic-test.orz.how (`manyu-oracle1`). Database: Supabase, one project each; migrations through `0116` applied on both. Deploy with `apps/{web,worker,gateway,fetch-proxy}/scripts/deploy-{testing,production}.sh` (and `apps/backup/scripts/deploy-production.sh`); see [Deployment.md](Deployment.md). Vercel and Fly are no longer used; the Vercel project and the Fly app `alembic-worker` have been deleted.
- **Live on production:** course map steps 1–5 (course home with Settings below its cards, course pages under Course, earlier semesters as a public archive, This semester as a catalogue); assistant conversations (`ALEMBIC_ASSISTANT_CONVERSATIONS` on); the file drive for Private files; the Guide pages; the page-header keep fix. **On testing only:** the semester item editors (`ALEMBIC_TERM_FORMS`).
- **Rule:** only Private is private; everything else is public. The public `alembic.json` that Publish writes never names any repository (`PublicManifestV3Schema` omits `privateRepo`/`publicRepo`; `toPublicManifest`).
- **Legacy data (cleaned 2026-12-27):** five public course repositories published by the pre-v3 Alembic carried `privateRepo`/`publicRepo` in their `alembic.json`; both fields were removed (the names remain in those repositories' git history). One more, in another account (`manyu26/advanced-social-psychology-yxgmiabl-oer`), still has them: its owner must remove them. Current Publish never writes them.

**Page editor: a page keeps its header (2026-12-11, a screenshot run's report: "replacing whole pages briefly removed the hidden header from six demo pages"; on `phase5/workspace-v3`, uncommitted, not deployed, no migration).** ✅ code + tests. **Production is affected** (same editor, same write path). **Root cause:** the `{{nyml}}` header (kind, title, uid, theme…) is part of the editor's text, only folded to one "Document settings" line; select-all covers it by design of the editor (orz-markdown 2.7.1 `wholeInput`/guard: a whole-text replace from select-all is allowed), so select-all + type, paste or delete replaced it; `ensureUid` is never called by Alembic; and the write path took any text: the version rule's rule 1 lands the incoming text as sent and the committer passes no format check (`validate` unset). A page saved so lost its title (course pages' and semester items' titles live in the header), theme, carrier settings and uid (lineage of an adapted course follows files by uid; the published file's `#orz-meta` identity); status, History, sharing and Needs you go by path and were not broken. **Fixed in the write path** (every door: the editor, a device's kept text, a restore, the assistant's changeset): `keepPageHeader` (package-ops `page-header.ts`) in the course committer before the version rule: a `.md` page the course holds with a header gets it back at the top when the incoming text has none; an incoming header is kept (a title/theme change is an edit) except its uid, which is always the page's own (another page's pasted uid, or one edited by hand, is put back; a page without a uid gets none). Body byte for byte the incoming one (block ids untouched, rule 7). Not for Door C (`outside`) or Alembic's own `system` rows. A text written so is reported `combined`, never `landed` (which means "exactly the text sent": the editor would adopt a version the course doesn't hold, the worker would record it unread). **Editor:** after such a save the open page brings the course's text in at once (`onWritten` → catch-up) and takes the course's header over what is on screen, typing since kept (`remote-version.ts` `headerKept`; the block merge alone saw a whole-text replace as a conflict and the next save made a Needs you item). **Tests:** package-ops `page-header.test.ts` (12: select-all type/paste, delete all, another page's text with its header, uid edited/removed, header pasted mid-text, BOM + CR LF, page without uid, untouched cases, slides, idempotent), `course-committer.test.ts` "a page keeps its header" (8: sync, delete all, other page's uid, assistant changeset, restore of a headerless version, meets a co-author's change, replay, ordinary save still `landed`); web `orz-editor/header-kept.test.ts` (4, open editor over the harness, which now applies `keepPageHeader` as the committer: screen gets the header back, no Needs you, next save lands; typing while the save is on its way). Runs: package-ops full 1594 ✅ / 1 ✗ (`agent-relay` AS.23 timing under load, passes alone), web editor/own-landing/term-form/doc/device-save/offline 339 ✅, worker 127 ✅, typecheck ✅ (package-ops, web, worker), web build ✅. **Left:** pages already saved without their header (the six demo pages on testing, if not restored) are not repaired by this (the course holds no header to keep): restore an earlier version in History; the editor itself still lets select-all cover the folded header (an orz-markdown change, family-level, would keep it out of the editable text: not done here); a headerless save that also meets a co-author's change and goes on top says "the other version stays on top" (the server can't match the sent text) though the person's text, header kept, is on top.

**Guide pages brought up to date with the product (2026-12-10; owner: "guide last", features settled; of `30307c54` on testing and production; on `phase5/workspace-v3`, uncommitted, not deployed, no migration).** ✅ code + tests (guide scan, jsx-text-spacing, ui-response, typecheck, web build; the full web suite passes apart from three timing tests under load — discovery-agreement, loop-r4b-scale, two-editors.bv12 — which pass alone). **Rewritten:** Courses and chapters → **Courses, chapters and Settings** (`/guide/courses`: the rule "Only Private is private; everything else is public", the course list on the left and its marks, the bar and ⋯ menu as built, the course home and its cards, Settings' five tabs incl. the description from the course map's Summary and the licence, Course → ✎ Add a course page, the Chapters page, the generated chapter list); **Publishing** (what Publish puts out, the Publish dialog: first-time ticks, held back, came out of Private / changed by, Changing / Leaving, This semester, Can't be published yet; Take it off the website now); **The assistant** (conversations: Working on, steps, Stop, follow-ups, Keep changes / Leave this file out / Discard, Undo in History, End conversation, earlier conversations Read/Continue, only you see them, budget and set-aside, More careful; ready-made and background tasks); Quick start steps 4, 9, 10; Fast path; Writing (different paragraphs combine, same paragraph → Needs you; Pictures & media); History (History & snapshots in ⋯, the course-wide History, Undo this assistant change, Bring them back); Working together (roles, Needs you's assistant items); Computer (Settings → On your computer); Sharing, GitHub, Offline, Help, Try, Coming later (licence and private pages are here now: removed). **Added:** `/guide/files` **Private, files and pictures** (Pages/Exams/Files, moving a page into and out of Private, the small drive, between Private and public, Pictures & media) and `/guide/semester` **This semester** (items from `COMMON_TERM_ITEMS`, switch on/off, own pages, files, terms: current/upcoming/earlier archive, Move to Private and back). Semester item forms (`ALEMBIC_TERM_FORMS`, testing only) are not described. Course-type words stay read from the definition (`derivedDetail`, `chapterListDoc` in `_components/course-type.tsx`). **Test:** `guide.scan.test.ts` "names no retired place or control" (Course options, course overview, outline, Course-wide files, Assets, home.md, Sources page, Private tab, Edit chapters, Ask about the whole course, the old icon buttons). **Screenshots:** `course.webp` (old overview) and `publish.webp` (old Publish page, "not for the website", no dialog) removed from the pages — ✅ retaken 2026-12-11 on testing from a throwaway course "General Chemistry (demo)" (archived after): `course.webp` (1100×800, course home with the course list pinned) back in Quick start step 4; `publish.webp` (1100×800, the Publish dialog with first-time ticks and one held back) back in Quick start step 10 and Publishing → Publishing; `history.webp` (with View this version) and `doc-study.webp` (current bar) retaken; the owner's name shown as "Dr. Rivera" in history/publish (DOM text swapped before the shot); these four were taken interactively, so `scripts/guide-screenshots.mjs` should not be rerun for them; `new-course.webp`, `site.webp`, `try.webp` still match.

**File drive: polish pass after the second browser check (2026-12-10, of `c2e4d9eb` on testing; file-drive-v3 §5 "Polish"; on `phase5/workspace-v3`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ browser re-check on testing. (1) A folder moved on its own is named as the folder in the outcome and History ("Moved the folder “Week 1” to Private → Files as “Week 1 (2)” (3 files)"), never the one file inside it. (2) "Moved…/Renamed…/Deleted…" is said only once the list shows it: a landed change waits for the page's next reading of the files (`settle`, by the files' path+version signature; ≤ 10 s, then said and the page read once more); the busy words and the server's "…the list follows" line stay until then, the selection kept (cleared with the outcome). (3) Stale messages: the new folder's "is open: add files…" goes once a file is in it; an upload's line shows only in its own folder (errors never carry into another, also after New folder); the outcome line clears on the next upload, selection change (a box, Select all, Clear) or folder change. (4) Wording: ask-first "Keep it where it is"/"Keep them where they are" (server `ask.keep`); "Delete the folder “Empty” and its 1 file?"; a rename's outcome no longer repeats "Its ending stays…"; "Before the rename" for a file renamed in its folder ("Before the move" only when it changed folders, `beforeWhat`); folders by their real path ("to Week 2 / Week 1", "Deleted 2 files from Week 2"), the place named only for its root or between places ("from Private → Files · Week 2 to Pictures & media · gases"); This semester's item folders by the item's title ("This semester (Fall 2026) · Assignments", `folderLabels`), never the id; a public delete's note it/them right. (5) Move to… shows every destination that would refuse as disabled with its reason (`moveChoices`): files a place doesn't take (the place's own `refuses`, handed per file by the server as `refusals`), the term's root ("Choose one of its items"), folders into item folders, too deep, the folder itself/inside it, where they are now. (6) Focus returns to the opening button by key (`data-return-focus`, `focus-return.ts`) after Cancel/Keep or confirm of Delete and the make-public question (a Delete asked of the server first was disabled as the dialog opened); while it is busy it is waited for, once gone the selection bar (where the outcome is), never taken from where the person put it. Esc in Rename only closes it (the browser check's cleared selection came from its own script clicking the boxes while the dialog was open; asserted that closing never touches the selection). (7) Versions / Before the move: own row, `min-h-6` (44 px with a finger); a folder row's name no longer shrinks to nothing beside a long status (390). (8) Rename's obvious refusals (empty, forbidden or invisible characters, leading dot, "..", another ending, its name already, a name taken in the listing, letter case aside) are said as typed and on Rename without a round trip (`renameProblem`, the server's own words; the server checks again). (9) Bring them back no longer says "moved or renamed since": a file added again with the same content "is in the course again already", one under another name "is in the course already as “…”" (`alreadyWords`, plan `alreadyAs`). **Tests:** web `file-drive-polish.test.ts` (19, one block per finding incl. adversarial: refusing targets, focus never stolen, taken names), `file-drive-server.test.ts` (+4: folder of one file, keep words + item title, plural delete, re-upload not "moved"), `file-drive.test.ts`/`file-drive-defects.test.ts` updated; package-contract `file-drive.test.ts` 23 ✅. Runs: web touched 6 files 87 ✅ incl. `ui-response` + a11y-audit/a11y-auto/private-files/upload-area-label ✅, typecheck ✅ (web, package-contract), web build ✅.

**File drive: fixes after the browser check (2026-12-10, of `25153169` on testing; file-drive-v3 §5; on `phase5/workspace-v3` after `2b99b46a`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ browser re-check on testing. **Root causes:** (1) drop on an empty folder went to the row above: dragging selected the dragged row, the selection bar appeared and pushed the list down under the pointer; now dragging never changes the selection and the target is the `data-drop` element under the pointer at the drop (a file row is no target for rows: nothing moves). (2) "Deleted files" was read from the upload ledger's old paths (a renamed or moved file's upload name was "deleted"; a move out of Private counted; a file moved into a folder and deleted with it was missed); now from the course's own delete rows (`deletesOfRow`/`deletedList`: no text, no blob, no `movedFrom`, outcome not a move; compacted rows handled), minus files whose bytes are in the course under another name; History's Restore of a removed file refuses when the same bytes are in the course elsewhere (`neverTwice`). (4) The upload's "(2)" check counted every path the ledger saw in the last hour; now the tree as the queued changes leave it (`queued-paths`: adds take, moves and deletes free), also for term files; Pictures & media's "a different file has that name" checks the tree before refusing. (5) The upload called `router.refresh()` before the file landed and nothing re-read after (Pictures & media never; Private only via the 3 s `RefreshWhile`); now the drive lists a sent file at once as "Adding…" and watches its queue row (`use-landing.ts`, status only, members' columns) and reads the page once when it lands; drive changes that come back pending, Replace, and the move/rename outcome too. (6) The refusal's reason is in `result.reason` and `landed()` read only `last_error`, hence "the course didn't take it"; the intermittent refusals came from planning on the tree while an earlier move/upload was still queued (its row then refused "moved or deleted meanwhile"); the 36–38 s came from the action's `revalidatePath(layout)` re-rendering the whole section page inside the answer plus the client's own refresh after it, on top of the wait. Now: the reason said in words (`plainRefusal`), the op waits (≤ 12 s) for earlier file changes to land before planning, no `revalidatePath` in the action, the queue looked at every 350 ms, the source-register read alongside the wait; `file-drive-server.test.ts` counts calls (an unlinked rename: 3 GitHub calls, no page read; a linked one: the pages read once per version). **Also:** History's "Deleted N files" line has **Bring them back / Bring it back** (one restore change; owner, deputy or whoever may add files there; a name taken now gets "(2)" via the committer's new `restoreFrom`, allowed only in the same folder with the same ending, never across Private/public; a file already in the course under another name is left as it is; a deleted folder comes back whole); a file's History says "Back to the files" (to its folder) and "the current version", never "the document"/"the current text"; History names files by their own names (`namePaths` only re-names `.md` pages and never inside “…”); rename keeps the ending when left out ("beta" → "beta.txt"), refusing only another ending; a folder moved onto a taken name becomes "Week 1 (2)" (no refusal, never merged); stale messages (the rename refusal lives in its dialog only, cleared on open/close; the outcome clears on a folder change; upload lines go once listed, failures have Dismiss); the open folder is in the address (`?folder=`, Back goes up a level, a deep link builds the steps); Move to… opens with nothing chosen; "1 file here"; one "links updated"; the ask-first dialog says "Will become public:"/"Will become private:" with it/them right; an item folder with no files says "no files yet" (only a folder made on this device says it is kept there); focus returns to the opener (or the list) after a dialog; Delete is refused before the confirm dialog when a page uses the file (Pictures & media at once from its usage, other places by a server check, `check: true`, nothing queued); the sort is kept per place (localStorage); file links ≥ 24 px tall. **Tests:** package-contract `file-drive.test.ts` (23: folder "(2)", ending kept, Bring back plan incl. adversarial), package-ops `course-committer.test.ts` (`restoreFrom` adversarial: other folder, other kind, Private→public, not its blob, traversal) and `page-name.test.ts`; web `file-drive-server.test.ts` (19: reason, waits for earlier changes, call counts, wording, folder "(2)", delete check, pending key, Bring back incl. moves never brought back and roles), `file-drive-defects.test.ts` (18, one per defect class), `private-file-store.names.test.ts` (3). Runs: package-contract 636 ✅, package-ops 1572 ✅, web touched 11 files 107 ✅ + item-text/needs-you/push-sw/history-waiting ✅, `ui-response` ✅, typecheck ✅, web build ✅.

**File drive: Private → Files, Pictures & media and This semester's item files as one small cloud drive (owner request 2026-12-10; design `specs/v3/file-drive-v3.md`, DecisionLog 2026-12-10; on `phase5/workspace-v3` after `8fb875b7`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ browser check on testing (390/768/1280 + layout audit, drag and drop, touch). **Operations (only these):** upload (Add files + drop on the list or a folder; several; per-file progress; the limit shown; refusals per file in words), New folder (kept on this device until a file is in it: no marker files), open + breadcrumb path, select (box, select all, shift range) with a selection bar, move (drag rows onto a folder or a crumb; **Move to…** folder picker does everything by keyboard/touch), rename (file keeps its ending; folder moves its files), delete (asks; History keeps every version), download (one file; a selection as a zip streamed by the server, ≤ 500 files / 200 MB, `/api/drive/<course>/zip`; single files `/api/drive/<course>/file/…`), sort (name/date/size) and filter (names, and a picture's description, across the place). The Assistant… menu (file tasks) and Source marks stay on private files and folders; Replace stays on private files. **Mechanism:** pure plans in package-contract `file-drive.ts` (names ≤ 120 chars, no `/ \ : * ? " < > | %`, `..`, control chars or leading dot; ≤ 6 folder levels; ≤ 500 files per operation; a move gives "name (2)", a rename to a taken name and a folder onto a folder of its name are refused; never into itself; a picture's `.about.json` travels with it); the server (`lib/file-drive-server.ts`, `(studio)/drive-actions.ts`) plans again at the head and sends **ONE change** (moves by blob `movedFrom`+`baseBlob`, deletes by the version seen, linking pages' rewritten text via `retargetLinks`, moved pages' own links via `rewriteLinksForMove`) with one History line ("Moved 5 files to Exams/2025"); `enqueueSync` now takes up to 1000 entries when ≤ 50 carry bytes (`MAX_SYNC_TREE_ENTRIES`); the committer's kind rule lets a move between two kept-as-is kinds (private/term `file` ↔ picture) pass only when the bytes pass the new kind's check (text never changes kind, the ending never changes). **Places:** Private → Files (nested ≤ 6; the one-level rule lifted in the upload's folder path, `isPrivateFilePlace`, `filesScopePath`; `sourceMarks`: a folder source covers its subfolders, as Coursewerk reads it), Pictures & media (public, previews kept, Describe opens the existing description dialog; the private pages' pictures as their own Private place below for people who may see Private), This semester's item files (folders = items, one level, the item binding; an item's other files and loose files listed as before). **Rules:** between Private and a public place only by Move to…, asked first and naming what becomes public/private (owner/deputy; the Publish dialog's "came out of Private" reads the same move record); a file a public page uses is refused into Private, naming the pages; a file any page uses is never deleted (pages named); a page this person can't change → refused, named; a folder holding pages Alembic edits can't be deleted here. Old single-file actions (`movePrivateFileAction`, `deletePrivateFileAction`, `planPrivateMove`) and `term-file-upload.tsx` removed. **Tests:** package-contract `file-drive.test.ts` (21, incl. traversal, folder into itself, depth, 500 bound, cross-place kinds, term item folders), `sources-register.test.ts` (nested folders); package-ops `course-committer.test.ts` "file drive" (batch as one commit + one line, 500 moves one commit, picture bytes checked on a kind change, co-author can't move out of Private), `sync-entry.test.ts` (bounds); web `file-drive.test.ts` (places, kinds, link decisions incl. public pages into Private, History lines, download paths, view: rows/filter/sort/range/selection/targets/new folders), `file-drive-server.test.ts` (one queued change per op over a fake course, links followed, ask-first, refusals, roles, traversal), `private-files.test.ts` + `upload-area-label.test.tsx` updated, `ui-response.test.ts` passes. Runs: package-contract 634 ✅ (one source-scan test needs > 5 s under load; passes alone), package-ops touched 367 ✅, web full suite 2479 ✅ / 6 ✗ none in touched code (five PGlite migration/scale `*.sql.test.ts`, which fail alone too and test only the database migrations, untouched here, and `two-editors.bv12` D2, which fails on a different random seed each run, also alone; its harness uses only the version rule and the device scheduler), typecheck ✅ (all workspaces), web build ✅. **Left:** browser check; guide pages ("guide last"); History is by path (a moved file's earlier versions are at its old place, linked "Before the move" for private uploads).

**Editor: two tabs after a conflict, neighbouring paragraphs (BV12, 2026-12-10; write-path-v3 §4.1 "Inside a section" and §14; on `phase5/workspace-v3` after `5cd956e7`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ live re-check on testing. Both defects are on production's code too (6953f808): the same replay fails there and on 5cd956e7 (D1 5/5 and D2 in all three orders), so neither is a regression of bab7913e…5cd956e7 (50d55e9a's ~30 s re-reads only widened D2's window). **D1 root cause:** study guides combined by whole `##` section (by design since A5), so two people's edits of neighbouring paragraphs in one section were "the same passage". **Fixed:** a section both changed in place is combined inside, construct by construct (each paragraph, list, table, heading; `sections`/`blocks` md and paged, not slides); the same paragraph/list/table, or an insertion next to the other's edit, still keeps both. **D2 root cause:** the page took live versions as their text came in: its own version at once (echo or the save's answer), the other tab's after a slow read, so the older version, announced first, was merged over the newer one; the screen showed the other text with "saved on top", and its next save put it back. **Fixed:** `LiveOrder` (a version is taken only while none announced after it is in; one read while this tab's save was adopted is asked again against that save's commit); the other version on top (H-5) now comes back as `kept`: the page shows the course's text, says this text is kept in Needs you, and saves on from it. **Save words:** no 50–80 ms "Saved to the course" after Save mine or a link's own Save (`keptNow`; words passed before paint). Tests: `version-rule.inside.test.ts` (IN.1–IN.3, 400-pair property), `two-editors.bv12.test.ts` (two `openLiveEditor`s, 20 seeds × 10 rounds alternating/simultaneous with late out-of-order reads; conflict display invariant for a study guide and a Schedule table, all orders; other on top; combined), `live-read`, `device-status`, `own-landed.sql`. package-ops 1564 ✅, web editor/term-form/own-landed/ui-response ✅, typecheck ✅, web build ✅. Not covered: two changes to different items of one list (or rows of one table) still keep both versions on the server; the tab whose text went to Needs you because the other was saved later on top shows the course's text with no line of its own (as before).

**This semester forms: concurrency fixes after the live re-check (2026-12-10; course-map-v3 §5 "As built (concurrency fixes after the live re-check)"; on `phase5/workspace-v3` after `50d55e9a`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ live re-check on testing with `ALEMBIC_TERM_FORMS=1`. **Switch:** the forms now need **`ALEMBIC_TERM_FORMS=1`** (web, with v3 courses; off = these pages open in the page editor as before the forms); ⬜ set it on testing only. **F2 root cause (r5):** a term page combined as `whole` (one block), so two saves of different fields made at the same time (B's still in the queue when A saved: A's base was honest) were "both changed" and the open editor's whole page went on top with B's older When. **Fixed:** form pages (`current/<term>/<kind>.md`, five kinds) combine one block per top-level construct (version-rule `constructs`, orz-markdown `unit: 'block'`); office hours and links write each field/link as its own paragraph (the lists of before still open and are rewritten at the next real change); tables stay one block (simultaneous table edits keep both versions, never silently). The editor: never claims a base it wasn't in step with (`honestBase`); after a save the course combined it brings the newest version in before sending more (`onWritten` → `catchUp`, merged from the sent text); a version that leaves the screen as it is moves the waiting text to it; its merge of a co-author's version is line by line (same change counted once; two additions at one place a conflict, never doubled). **F1:** a form change that can't be made now waits ("Waiting to save…"), goes in once the version is in, then saves; Save now makes waiting changes first; never dropped. **F3:** never "Saved to the course" while a change waits or a field holds untaken text; "… saved on this device" clears when sent; the Needs-you line only for a save kept beside another version. **F4:** same field changed meanwhile: "Someone else changed When meanwhile: your text is still here. Save yours to replace theirs, or Discard yours." Tests: rounds r1–r7 through two `openLiveEditor`s with the form queue, property tests over random two-tab interleavings, version-rule, merge, queue, gate. Typecheck, web build ✅. Note: courses on testing whose office hours / links are still in the list shape conflict once (both tabs rewriting the list) until their first form save.

**This semester editors: hands-on fixes (2026-12-09; course-map-v3 §5 "As built (editor fixes after the hands-on check)"; on `phase5/workspace-v3` after `bab7913e`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ browser check on testing. **HIGH data fix:** a second tab's form showed an older value and its next change of another field put it back. Root cause: the editor dropped a live version it couldn't read at once (and a background tab missed updates), so the form's change was made to the older text and, a term page being one block, went on top of the co-author's; and a focused field kept its own draft and took its `was` when left. Now: the form is drawn only from the editor's text; a field keeps only what was typed + its start value (`FieldSession`); each op changes only its own field/entry in the editor's current text, found where it is now (`findEntry`), refused if that field changed; live versions are read again for ~30 s (`live-read.ts`, `readLiveVersionAction`), the form waits while one is on its way, and the tab catches up when shown/online. UI: bottom toast for outcomes/Undo, focus after move/remove, link address errors on the row (aria-invalid), Enter adds a link, link title is the link, chip ≥ 24 px, wider tables with aligned names, capitalised/quoted row names, Markdown preview of announcements, date reset after posting, Assignments description. Tests: two-tab sequence through the editor harness (`openLiveEditor`), op-changes-only-its-field property test, adversarial entry finding, `readLive`, form render checks; `actions.version.test.ts` now mocks `own-landed` (it couldn't load). Web typecheck, touched + ui-response + editor tests pass; web build passes.

**This semester: dedicated editors for the common items (2026-12-09; owner approved; course-map-v3 §5 "As built (dedicated editors)"; on `phase5/workspace-v3` after `6953f808`, uncommitted, not deployed, no migration).** ✅ code + tests; ⬜ not yet shown on testing (browser check at 390/768/1280 + layout audit still to do). Announcements (dated list: post, edit, remove with Undo, newest first by date), Schedule and Assignments (tables: rows added/moved/removed, cells edited in place), Office hours (Who, When, Where, How to book) and Links (title + address) open as forms; Syllabus, own pages and Past exams keep the page editor. **The file stays plain orz-markdown** in one documented shape per kind, defined once in package-contract `site-type/term-forms.ts` (pure parse/serialize; `readTermForm` returns null for any text not exactly in the shape, so hand- or assistant-edited pages open as text with one line and are never rewritten; a blank page or an untouched old starter opens as the empty form). **One write path:** the form is a view inside the page's own `EmbeddedEditor` (new `view`, `onText`, `onSaveWords`; handle `getText`/`typeText`/`saveNow`): each change is read from the editor's current text and typed into it, so save/sync, versions, History, conflict rules and live updates are the page editor's. "Edit as text" / "Use the form" switch views. Starters of office hours and announcements now write their shape (TERM_STARTERS from `TERM_FORM_STARTERS`); the front page's latest announcement skips the date line. The page editor's save harness moved to `lib/orz-editor/own-landing.harness.ts` and is shared by its tests and the forms' write-path tests. Tests: `term-forms.test.ts` (round trips both ways over 400 generated values per kind, 22 non-shape texts, starters), `term-form-ops.test.ts` (changes keep all else exactly, stale entries refused, not-shape never written, saved through the editor's harness incl. a concurrent co-author save), `term-item-form.test.tsx` (open as form / as text, ≥44 px targets), `front-page.test.ts`; ui-response passes. package-contract 609, package-ops (term/semester/front-page/course-ops/publish) 243, web touched 61; typecheck contract/ops/web/worker; web build passes. Not built: a schedule topic linked to a chapter by slug.

**Save speed, second batch (2026-12-09; owner-approved; on `phase5/workspace-v3` after `6953f808`, uncommitted, not deployed; migration 0116).** ✅ code + tests (claims SP.6–SP.9; spec first: queue-and-jobs-v3 §3.1, write-path-v3 §13 "Second batch"; one self-audit round). (1) **Trailer scan skipped when it can't find anything:** the GitHub adapter declares `landedByPlanOnly` (it never flags a commit as Alembic's), so a row without planned commits (`planned_shas` empty) is not scanned, before deciding nor before the move (`scanNeeded`); proof: Invariant P (an attempt's commits reach the branch only after `committer_record_planned` appended them under its current claim; every later claim reads them or makes the record fail) — stale holder, crash between move and finish, retries, two workers, a person's push meanwhile; rows with planned commits scanned as before (100, then the direct question). (2) **Head's tree remembered across passes** per repository (`courseTrees`; `getBranchHead(…, knownTree)`): after Alembic's own commit only the ref is read. (3) **Undo/Restore** read the settings with their text (and no history scans: they read it twice). (4) **Database:** migration 0116 `committer_take` (acquire + next + the outage mark in one call) and `committer_finish_landed` (finish + held_since on retry + the row's `doc_versions`, one transaction, same fence); `nextInBatch`/`nextOver` return the outage mark with the claim; `recordPlannedIfCurrent` (the fenced record is the gate: no separate claim checks); `claimsCurrent` (one statement per batch); the lease renewed only when less than the next step needs is left (`Lease`, monotonic, row deadline + 5 s / 30 s; only for a store declaring `leaseMs`), restating A3; the role read alongside the head and texts. The store falls back to the separate calls without 0116 (42883). Expected: one-file save GitHub 9 → 7 (8 after another writer's commit), Undo/Restore 10 → 7, database 20 → 11 statements (≈ 9 sequential): a committer row ≈ 3–3.5 s instead of ~5.5 s. **Self-audit** (one independent read-only round): no HIGH; fixed M1 (lease renewed before a one-by-one row's record; the worker's read-back of a combined text waits ≤ 10 s before the finish), M2 (a failed version insert never undoes a landed row's finish: savepoint, then one by one), LOW wording in §3.1, and a pre-existing batch issue (a batch decided again kept re-deciding a row found landed with only the last 100 commits; now it keeps its result). Open, predates: worker holder name uniqueness (LOW-5). **Pending (owner):** apply 0116 on testing then production, deploy the worker (and web), measure with the `[slow]` lines; commit.

**Save speed, low-risk batch (2026-12-08; owner-approved; `40e5dd89`, live on testing and production at `6953f808`, migration 0115 applied on both).** ✅ code + tests (claims SP.2–SP.5, AS.54). Measured on testing: Save 13–19 s, Keep in another tab ~32 s. (1) **Keep isn't held by its own person's saves:** `someoneTyping(…, { exceptActor })`; Keep (and `promotePending` for a pending Keep, `conversation_id` set) excludes the invoker's own sync rows (their open page is held by the kept event, §22.5 #5); another person's typing still holds it; `promotePending` also runs on the 2 s quick pass (`promoteOnly`, one pass at a time). (2) **GitHub per save:** the committer keeps one installation token source per installation+repo across passes (`courseTokens`, like the web's `clientForCourse`); the head's tree is remembered by the working-repo adapter and passed to `buildChain`/`commitChain` (no second GET of the head commit); a pass reads a file at a commit once (`readOnceAtCommit`: the base text is usually the head's page); a row's current texts, base texts and settings are read together (`prefetchTexts`), the tree and settings together; the trailer scan is unchanged. A one-file save: 9 GitHub requests once the token is kept (was ~13), 5 sequential round trips fewer. (3) **Wake:** migration 0115 adds an AFTER INSERT trigger on `write_queue` that sends `pg_notify('alembic_write_queue', package_id)` (every way in, at commit); the background worker LISTENs on one connection of its own (`queue-wake.ts`: session pooler 5432; ping every 60 s through the main pool, re-opened when unheard in 15 s; growing pause on failure) and runs a committer pass at once; the 3 s poll stays; passes never overlap (`oneAtATime`, a wake during a pass runs one more after it). (4) **Client confirm:** `GET /workspace/[packageId]/sync?id=&path=&have=` waits server-side (≤ 10 s, every 250 ms) and answers status + own version together (`lib/own-landed.ts`; GitHub only for a Both-changed check not in `doc_versions` or past a co-author's commit); the editor uses it (`waitLanded`) instead of the 600 ms/1 s polls and `ownLandedVersionAction` (kept as fallback, now via the same helper and lazy `courseRepo`); its own latest save's Realtime echo is taken without `readVersionAction` (`ownEcho`: only while no one else's version came in since it was sent; the §22.7 echo rule decides as before). (5) **`[slow]` lines:** per committer row over 2 s (token, each GitHub request by kind, DB statements and total, version record) and in the save route. Expected: Save ≈ 4–7 s instead of 13–19 s (wake −0–3 s, GitHub −1.5–2.5 s, confirm −2–3 s); Keep from another tab ≈ a few seconds instead of ~32 s. Measured after, with the `[slow]` lines: ~5.5 s per committer row (GitHub 9–10 sequential calls 3.2–3.6 s, database 12–18 sequential statements 1.7–2.9 s): the second batch above.

**Assistant sessions: third blind check fixes (2026-12-08; assistant-sessions-v3 §22.6; on `phase5/workspace-v3` after `3e1bf899`, uncommitted, not deployed, no migration).** ✅ code + tests (claims AS.51, AS.52, AS.P13). (1) **Undo reaches open editors (data):** a landing that brings back a version the page had (any restore, an Undo, a revert on GitHub) now moves that `doc_versions` row to the new commit (`recordLandedVersion`, committer + Door C), so Realtime sends an UPDATE and the editor (listening to INSERT and UPDATE) takes it; root cause: `on conflict do nothing` wrote nothing for a version already known, so no event. A stale editor's save is combined over the Undo or kept as both (never silent), and the editor says "both kept" when its text went on top. (2) **The assistant hears of an Undo:** a note for the live conversation (or the one continuing it) with the next message, paths and a name only; the recap tells each change with the reply it came after. (3) End stays "Ending…" until the ended state shows. (4) Every panel control ≥ 44 px on a phone (`components/tap.ts`). (5) Sending marks the reply running at once (Back right after Send keeps the dot on desktop). (6) The panel and its opening placeholder open at the newest line. (7) A failed step mid-reply reads "trying another way…", failing only if the reply ends without recovering; said once. (8) Each reply line keeps its own conversation total. (9) Enter while sending queues the message. (10) An undone Keep's notice says "Undone in History". **Pending:** deploy worker + web; re-check on testing; commit.

**Assistant sessions: second blind educator check fixes (2026-12-08; assistant-sessions-v3 §22.5; `3e1bf899`, on testing, no migration).** ✅ code + tests (claims AS.50, AS.P12). (1) **Continue keeps the whole conversation:** the recap tells every turn within 3,600 characters (older ones more briefly, the start never dropped) and always ends with "What happened to the changes you made (paths only)": kept (History), kept then undone, both kept, on its way, refused, left out, discarded, still unsaved (from the Keeps' queue rows and Undo restores, the revert items, now with `why`, and a discarded draft's paths, now kept); Continue records `scope.continues`, so a continuation's recap counts the chain. (2) **Replies render Markdown** safely: `renderChatMarkdown` (@alembic/renderer, orz-markdown's own parse, an allowlist of plain elements, raw HTML as text, http(s)/mailto links with noopener, no image loaded), rendered on the server for each stored text block; the streaming tail stays plain. (3) **Steps:** a failed step the reply recovered from reads "A step didn't work; it tried another way." (the course type's check keeps its own words); other commands named by kind (the relay sends only look/arrange/check) → "Looking through the course" etc.; "Working…" retired for "Working on it", old rows too. (4) **Credits:** "Your balance: 30,936 credits, 200 of them set aside for this conversation (what it doesn't use comes back)" (opening never seems to take 200; after End the same figure until the hold is back); "1 credit = $0.01 of AI use" from the operator's price; "This reply: under 0.1 credit · this conversation: 10 of 200 credits"; the credit page names each task's course and kind, a finished one with its end time. (5) **Editor beside a Keep:** an open editor on a kept page takes no typing until the kept version arrives by its live update ("Bringing in the assistant's change you kept…"; after 45 s Reload / Type here anyway). (6) **Phone tray:** open on a single file, diff up to 55 dvh, compact toolbar, sticky Keep bar, wrapping lines, 44 px toggles. (7) A sent follow-up shows at once, "Will be sent after this reply". (8) The Assistant button shows a working dot while a reply runs (panel closed: `GET …/:id/state` every 5 s); reopening/reloading shows the tab's cached transcript under the skeleton at once; the snapshot is read alongside the page. (9) "More careful" explained in a visible line. (10) An ended conversation continued by the current one says "Continued in the current conversation". **Pending:** deploy web + worker (the relay's command kinds reach the box at the next prepare); re-check on testing; commit.

**Assistant sessions: blind educator check fixes (2026-12-08; assistant-sessions-v3 §22; on `phase5/workspace-v3` after `f0d99037`, uncommitted, not deployed, no migration).** ✅ code + tests (claims AS.46–AS.49, AS.P11; each new server/relay/gateway test fails on the old code). Diagnosed read-only on testing (DB + logs; the check ran during a gateway-container network outage). (1) **Failing AI service → one plain line within seconds**, never the harness's "API Error: 500 … check your inference gateway (host)": harness `CLAUDE_CODE_MAX_RETRIES=2` (2.1.288's default is 10, verified in its binary); web pass-through and gateway answer an unreachable gateway/upstream at once with 503 (`api_error`); the relay drops the harness's API-error line, bounds the model's silence (45 s after a message, a tool result or a retry → interrupt) and ends the turn as `unreachable`; the server says "The assistant couldn't reach the AI service just now. Nothing was charged for this reply. Try again in a minute." (the middle sentence only when true) and never stores the harness's text. (2) **Holds:** not the outage and not End (jobs ended within 13 s): the 11-minute settle by design; a conversation's hold now comes back 60 s after its job ended (its processes already killed; a pending cleanup keeps 11 min; a late charge is an overrun, never lost); archiving ends the live conversation at the next pass. The credit page said "still running" because it read `agent_jobs.ai_job_id` through the member's client (not granted since 0072: refused): now read on the server for the person's own account; conversations read "open" / "ended — comes back within about 2 minutes". (3) **Continue worked on the server but showed nothing:** the new conversation now carries the earlier one's name ("Continues “…”", "· continued" in the list); a Continue during the pre-warm waits for it instead of being dropped; refusals said beside the button; Continue in the read view. (4) **Stop with a queued follow-up:** its turn is taken back (deleted) and returned to the box unsent; one already handed out stays sent and is not returned. (5) Stop line mentions changes only when there are some, stop-sign icon; one list of earlier conversations; Pin "Keep the assistant beside the page"; skeleton while opening. (6) No balance on per-reply cost lines; the balance now once in the state line. **Pending:** deploy web + worker + gateway (the new relay reaches the box at its next prepare); re-check on testing (§22.3); commit.

**Assistant sessions: phase 4 attack round fixed (assistant-sessions-v3 §21; on `phase5/workspace-v3` after `ec754035`, uncommitted, not deployed, ⬜ migration `0114_v3_assistant_attack4.sql` NOT applied).** ✅ code + tests (claims AS.40–AS.45; each new test fails on the old code). **H1:** drafts with Coursewerk records (log appends, whole records files) are listed in the tray as "the course type's records", their diff opens, and Keep lands them through the committer (one rule, `agentMayWrite` = the hand-in's `isRecordsPath || canWritePath`, at Keep, tray, files and diff; Undo skips records). **M1:** per-conversation server bounds (`agent_conversation_meters`): stream POSTs ≤ 25/5 s incl. delta-only, stored lines ≤ 1 MiB/min and ≤ 8 MiB/reply, Broadcast ≤ 2 MiB/min, 429 + Retry-After; draft ≤ 120 hand-ins/h and ≤ 10 MB; one open inbox long poll (a second: 429 at once). Relay: waits Retry-After on the inbox too, sets files aside at most every 30 s mid-reply (always before the end line). **M2:** one live conversation per person (0114 index); an unused pre-warm elsewhere is ended, otherwise "You have a conversation … open in <course>; end it first" with Open it / End it and start here; a pre-warm never takes the box from waiting work. **L1** cleanup exit code read, kept pending and retried; **L2** proposals bounded at fold and Keep, listed in the tray; **L3** reverts only the draft's files, split, never `{}`; **L4** Leave out/Discard 409 during a reply; **L5** Keep claimed by token. **Info:** a conversation's `agent_jobs` row (credits) readable only by its starter (row rule; the Earlier list reads others' conversations on the server). **Pending:** apply 0114 after 0113 (read-only pre-check in its header), then deploy web + worker (the relay/sync scripts go to the box at the next prepare); commit.

**Assistant sessions: live re-check on testing (2026-12-07 night; assistant-sessions-v3 §20.7; Alembic `7e798e6f` + two uncommitted fixes, deployed to testing only; production untouched).** ✅ All eight checks pass on testing: Keep → Undo → edit → Keep never brings the undone text back; a co-author's editor save after a Keep survives the next Keep; Keep mid-turn is applied after the turn; a relay restart with a Keep pending applies it once and resumes the harness; Leave out / Discard revert exactly the draft's files; a first reply costs 10.7 credits (was 21.9, no classifier call; `--permission-mode default`); step words for `alembic` commands; Ready only after the last text. Latency: first text (no tool) 5.7–6.2 s (was 7.1), text chunks every ≈ 0.75 s (was 1.3), Stop → Ready 4.7 s; the panel's 1.8 s events read is still the floor for rows. **Fixed (uncommitted, tests fail on the old code):** (1) prepare was 75,798 bytes, over instabox's 64 KiB exec limit, so on `7e798e6f` no agent job (background or conversation) could start; `sync.mjs`/`relay.mjs` now go in gzip + base64 (33,783 bytes; AS.31, AS.31b), deployed to testing's worker; (2) History never said "Undone" (`queue_insert` stores `restore:undo:…`, the check looked for `undo:…`; AS.P7c through `queue_insert`), deployed to testing's web. Spent 48.6 credits of the testing balance. Owner decision: background jobs keep `auto` permission mode for now. ⬜ Commit the two fixes; deploy them with the next production release (the prepare fix is a blocker for any deploy of `7e798e6f`).

**Assistant sessions: the first live run's open problems fixed (assistant-sessions-v3 §20; on `phase5/workspace-v3` after `3b2daf5d`, not deployed, ⬜ migration `0113_v3_assistant_kept.sql` NOT applied).** ✅ code + tests (claims AS.34–AS.39, AS.P9). (1) **A kept change no longer comes back after an Undo** (data safety, design change): when a Keep's changeset is finished by the committer the server adds a `kept` inbox item (paths, outcomes, hashes; once; read before the next message); the relay applies it between turns, before any revert (`sync.mjs kept`: the kept version becomes the base, a file still as kept is clean, one changed again is a draft over the kept version; combined → the course's copy if unchanged; both-changed/refused → no new base, a refused Keep's files back to the draft), tells Alembic (`?applied=`), and until then the server moves draft entries made over the old version onto the kept one; the next `sync` looks at every kept file (an Undo cancels out in a tree diff). The relay's state file now also keeps unapplied Keeps and a pending revert across a restart; Discard reverts exactly the draft's files. (2) **Archived courses:** no conversation starts ("This course is archived: the assistant can't change it."), the panel says so in place of the composer. (3) **Round trips:** stream batch = one read → Broadcast (before any write) → one insert; agent auth one query; one query per inbox look; handing out a turn one statement (not measured live). (4) **The ≈ 48.6k-token call** was Claude Code's auto-mode safety classifier (no `--permission-mode` → `auto`; a step outside the grant was classified, ≈ 35k-token prompt, and sometimes allowed past the grant): the conversation's harness now runs with `--permission-mode default`. ⬜ Owner: background jobs' launch has the same issue (not changed). (5) **UI:** every `alembic` command has step words (also after `cd … &&`); "Ready" only once the end event and the text have arrived (5 s bound for a stopped reply); History offers Undo once ("Undoing…"/"Undone"). **Pending:** apply 0113 after 0112, deploy to testing, re-run the live checks of §20.6.

**Assistant sessions: first live run on testing (2026-12-07; assistant-sessions-v3 §19; Alembic `d68dc8c8` on alembic-test, testing's own box; production untouched).** 🔄 Worked end to end in the panel: warm-up from a suspended box (wake, prepare, pull, the course cache made as root and reused), questions, an edit with steps streaming, a follow-up while working, Stop mid-reply (G-1 estimate charged), Keep → queue → commit → History → Undo, More careful (Opus), End, Continue with a recap, the idle windows (2 min when someone waits, 10 min 13 s after the panel closed otherwise); per-reply credits equal the ledger's captures. Measured (§9 column): open → Ready 33–36 s cold / 15–19 s awake; keypress → first step 8–12 s, first text 7–16 s; deltas in ≈ 1.3 s chunks; Stop → Ready 4.3 s; Keep → commit 8.7 s. **Found and fixed (uncommitted, tests fail on the old code):** Leave out / Discard / Keep-with-files-left-out / a second hand-in into a draft always failed (the compare-and-set's `$n::timestamptz` loses microseconds through postgres.js → `$n::text::timestamptz`, AS.4e2); the relay's long poll wrote `relay_seen_at` every ~0.8 s, a Realtime signal each time (once per poll now, AS.3a0); Continue was never offered after the panel's pre-warm (offered beside an unused conversation, which takes the recap; AS.P7). **Open (fixed in code since, entry above, §20):** a kept change comes back in the next draft after an Undo (Keep never moves the working copy's base; design change needed, §19.3 #4); conversations start on archived courses; Alembic's own hops (1.3–2.1 s per web request) dominate latency; one ≈ 48.6k-token uncached call per harness process (12.2 credits) unexplained. Spent 72.7 credits of the owner's testing balance (≈ $0.73 at the $0.01/credit list rate; no grant needed); pre-warmed conversations nobody wrote in cost 0.

**Assistant sessions, phase 3: the panel (assistant-sessions-v3 §18; on `phase5/workspace-v3`, not deployed, no new migration; needs 0107/0108 and phase 2's relay to be useful).** ✅ code + tests (claims AS.P1–AS.P8 in `docs/claims/assistant-panel.toml`), local only. Behind **`ALEMBIC_ASSISTANT_CONVERSATIONS=1`** (web; off = the one-shot Assistant exactly as before, and the person endpoints answer 503). The conversation in the studio's side panel (slide-over, pinned, the phone's Assistant tab) and on the Assistant page: pre-warm on open; the state (Getting ready / Ready / Working / Waiting its turn / Resting / Ended) and running credits; streamed replies (Realtime rows as a signal to read by cursor, so a reconnect catches up; Broadcast deltas; 2 s poll when Realtime is down); visible steps; Stop; a follow-up while it works (sent after this reply); the changed-files tray with Changes/Before/After, Leave this file out, Keep changes, Discard; per-reply credits and the budget (Raise to 400); More careful; End; the ended list with Read and Continue (a recap, ≤ 3,600 characters, no file text). Needs you: the `unsaved-changes` card (Keep / Look at them / Discard) and a content-free "The assistant has a question for you" item when the panel is closed. History: "Undo this assistant change" beside a version a conversation's Keep made. Ready-made tasks, background requests and the Earlier list keep working (a conversation is listed as one, never as a request). Small endpoint changes: `GET …/conversations?packageId=`, `GET …/:id/events?after=`, `continueFrom`, the question item from `seen`/`messages`/`/api/agent/stream`, `undoAssistantChange` returns `byPath`. **Not built:** "Tell me when it starts" (push), the page preview's "Changed · not saved" outlines. **Pending:** phase 2's relay; apply 0107/0108 on testing; set the switch on testing only; layout audit at 390/1024/1440 and a live run in phase 4.

**Assistant sessions, phase 2: the sandbox side, code (assistant-sessions-v3 §17; on `phase5/workspace-v3`, not deployed, no migration, no `apps/web` change; nothing run on a box).** ✅ code + tests (claims AS.14–AS.33 in `docs/claims/assistant-sessions.toml`), local only. **`relay.mjs`** (`packages/package-ops/src/agent-relay.ts`, shipped as a string like `sync.mjs`, installed at prepare): starts the harness at once in its own process group (pre-warm); inbox long poll by cursor (saved in `.relay-state.json`, resumed after a relay restart, which kills the old harness's group and resumes the session); one message in flight; Stop = the interrupt control line (unanswered in 10 s → group killed, turn stopped, `--resume`); `set_model` and revert between turns; stream-json → the closed event list in bounded batches (≤ 40 events, ≤ 200 deltas, ≤ 400 KiB, ≤ 4/s, ≤ 500 stored/min, 429 waited out); a crash → the group killed, the turn an error, `--resume` (5 restarts / 10 min, then exit); SIGTERM → the group killed. The relay never reads a course file and never sends a tool's input or output: a step carries a course path or one of a few known command names; a failed step reads "didn't work" except a course type's check (its first line). **`sync.mjs`**: `alembic sync` (merge rule: unchanged → the course's version; the assistant's unsaved change kept with its base; equal → adopted; links never followed; no usable commit → the whole archive by the same rule), the relay's `draft` (changed files into `POST /api/agent/draft` after each writing step and before the turn's end; paths and line counts only) and `revert` (Leave out / Discard), `pull --base`, `push` in a conversation sets aside without waiting or pulling again; `alembic sync` in the helper. **Warm-up**: the working copy `course/` from the course's root-owned, course-private, read-only cache (`/opt/alembic/courses/<user>/<commit>`, recorded in `agent_sandboxes.cache_commits`) + `sync`, else one pull; the cache refreshed by root when the head moved. **G-3 install**: prepare installs `@anthropic-ai/claude-code@2.1.288` with npm when the box has another version or none (never fails prepare; retried at most hourly); this moves background jobs to the pin too (design §17.3 item 7). Tests: the relay as a process against a stand-in harness speaking phase 0's line shapes (streaming, tools, follow-up, Stop mid-tool/mid-text, unanswered Stop, crash → `--resume`, SIGTERM, revert, `set_model`, cursor resume, 429, malformed/oversized lines, the adversarial set) and an opt-in run against the real `claude` (2.1.337 locally) with the phase 0 stub (`ALEMBIC_RELAY_REAL_HARNESS=1`, passed). ⬜ **Needs the box** (testing, owner's go-ahead): the phase 0 measurements (tunnel, Realtime, wake/prepare/pull/cache/`sync` timings on General Chemistry, cooldowns while held), the launch and cache scripts as root for real, the npm install on the box, the relay's sweep under `hidepid=2`, a live conversation end to end through the gateway (Stop with G-1), and the pinned 2.1.288 with the relay (run the opt-in test on a laptop with 2.1.288 first).

**Course map v3, closed-loop round 3: fixes (2026-12-07; course-map-v3 §9 round 3; on `phase5/workspace-v3` after 83b81f4b, not deployed, no database migration).** 🔄 code + tests; not yet shown on testing. 4 findings (M1, L1–L3), all fixed, each with a test that fails on the old code (tags `R3.*`). A page's move, a term's move and a term copy rewrite an address only where orz-markdown reads one (never a footnote, code span, fenced block, math, or text that only looks like a reference definition; unused definitions still follow; the private-link check stays broad); character references need their `;` and a link's query/anchor is copied back as written; with "an edit returns to draft" on, an edit sets a term page read as completed by the one-time rule back to draft (the rule written first); the rule's flag is set only on a sure, non-empty read of the public copy (a failed read never sets it). Tests: package-contract 570, package-ops 1479, worker 120, renderer 95, web 2158 (299 files; full suite); typecheck all workspaces; web build passes. Two web tests changed claim (a size with a title, `=300x "A"`, and a definition right after a paragraph line are text to orz-markdown, so a move leaves them).

**Course map v3, closed-loop round 2: fixes (2026-12-07; course-map-v3 §9 round 2 and §5 "as built, round 2"; on `phase5/workspace-v3` after e20e9e5e, not deployed, no database migration).** 🔄 code + tests; not yet shown on testing. 8 findings (M1–M3, L1–L5), all fixed, each with a test that fails on the old code (tags `R2.*`). Switching an item on marks only its own page completed (never over withdrawn; drafts in its folder stay off and are named; the catalogue marks them for off items too); `files/<id>/` of a non-item never publishes and a loose term file publishes only when it is a picture a published on item's page shows (Publish and the Publish page read those pages; older terms' figures keep working); includes `{{md|markdown|md-include …}}` and CSS `url()` in styles are links for the private-link check, moves, copies and the kept-figure scan; the rewrite reads entities, escapes and reference definitions in quotes/lists/next line (corpus test); a pre-step-4 public term is left alone by a removal-only Publish; a term back from Private lands before the current term; `addTerm` refuses `{{`/`}}`; pages of items switched on under step 4 read as completed until the first term operation writes them (`options.termPagesStatus`); the "Back where it was" label for an item's folder is correct. Tests: package-contract 570, package-ops 1425, worker 120, renderer 94, web 2146 (298 files; full suite); typecheck all workspaces; web build passes.

**Course map v3, closed-loop round 1: fixes (2026-12-07; course-map-v3 §9 round 1 and §5 "as built, round 1"; on `phase5/workspace-v3` after f2463a0a, not deployed, no database migration).** 🔄 code + tests; not yet shown on testing. An adversarial audit's 19 findings (privacy/publish P-M1…P-L6, ops/data O-H1…O-L5): 18 fixed, each with a test that fails on the old code (checked by reverting the sources; tests tagged `R1.*`), 1 dismissed (O-L4: a rename and the generated chapter list are not content edits for "edit returns to draft"). **Publishing:** a term after the current one is **upcoming** and never public (`termStanding`; the panel, Go to, the catalogue and the Publish dialog list it apart); **term pages keep a status**: switching an item on or adding an own page marks its pages completed, and a draft inside an on item (an older term's draft never published, e.g. `past-exams/exam2-key.md`; a page set back to draft) keeps its last published version or stays out until marked completed (catalogue: "Draft: the website keeps the last published version" + Mark completed; the page's status control while its item is on); files deeper under `current/` outside a term-shaped folder never publish; a kept draft keeps only figures deleted from the whole course (never under `private/` or `current/`, never moved into Private); a removal-only Publish prunes the public manifest (pages, term items, chapters); "Earlier semesters" is linked only to the archive Alembic generates. **Private-link check (V6)** reads links from orz-markdown's token stream joined with the text as written (`package-ops/link-scan.ts`, `@alembic/renderer` `linkAddresses`): titles in any quotes, `<…>` with spaces, unquoted `src`/`href`, character references, backslashes, folder links; the page/term-move rewrite and the kept-figure scan use the same reading. **Moves:** a term item's page moved into Private switches its item off in the same commit (`followTermItems`); out of Private never lands on a stored item's id and says "switched off until you switch it on"; a whole term's move rewrites other pages' links (`followers`; into Private only private pages, public linkers named in the confirmation); a `privateTerms` record comes back only from the folders Alembic made (the confirmation lists the files); **Forget this term…** (`forgetPrivateTerm`) for a record whose folders are gone. **Terms:** slugs fold accents, never end in "-", get -2/-3 instead of a refusal (CJK titles: "term"); a term started from another rewrites its copies' links and reads only the copied pages (no 300-file cut); an older term with more than 60 items and a course with more than 200 own pages are clamped with plain words, never "not a valid course". **Titles:** no two braces side by side in any title writer (`x{{span.red t}}}` stays text), U+200C/U+200D kept; a rename also renames a first `# heading` equal to the old title. **Hand-in:** `setStatus` on `current/…` refused. **Publish dialog:** "This semester on the website" lists the items that are on with their pages and marks drafts inside them. Tests: package-contract 564, package-ops 1383, worker 120, web 2144 (298 files; full suite); typecheck all workspaces; web build passes.

**This semester: item titles in their pages; a term in Private stays pages and can come back (owner decisions 2026-12-07; course-map-v3 §5 as-built note; on `phase5/workspace-v3`, not deployed, no database migration).** 🔄 code + tests; not yet shown on testing. **1. One title, one home for term items** (as own course pages): alembic.json `terms[].items` written as `{ id, kind, on }` (schema: `title` optional; an old stored title still read, only as a fallback when the page has no header title or doesn't exist yet, then the common kind's name, then the id's: `termItemDisplayTitle`). `termItemsOf`/`termsWithItems`/`forPublish` and the add-on's `outline` take `titleOf`; the panel, This semester's catalogue and Go to read it through `lib/course-page-titles.ts` (now also `current/<term>/<id>.md`, once per version; `CourseContext.pageTitles`), the Publish dialog from the pages at the head, the public manifest (so the website's menu, front page, template semester block and archive) from the text Publish sends (`withTermTitles` in `assembleByFile`). Rename edits the header (adds one; unreadable page refused; a page-less item keeps the title as its stored fallback); switch/rename/move/remove read the item's page at the head (`TERM_ITEM_OPS`), so remove's `was` compares the header title and outcome lines name it. **2. A term in Private stays pages:** `moveTermToPrivate` moves its `*.md` pages, as text with links written for the new place, to the type's private pages' place in a folder per term (`<privatePagesFolder>/semesters/<slug>/`, Coursewerk `private/instructor/semesters/<slug>/`), and its other files by blob to `private/files/semesters/<slug>/` (each file keeps its kind; "-2" when either place or a record has the name; `privateTermPlaces`, `privateTermFileTo`); recorded in alembic.json `privateTerms: [{ place, slug, title, items, pages, files, at }]` (working manifest only; the public schema refuses it; chosen over the queue's result rows because the repository is the source of truth and the database a rebuildable projection). New op **`moveTermOutOfPrivate { place }`** (owner/deputy; in `TERM_OPS`, so the committer's role check and the hand-in refusal apply): every file in the record's two folders back to `current/<slug>/` (links written back), the term back at its old place in the list as an earlier term, items in their order, **all switched off** (owner to confirm: nothing kept in Private becomes public without being switched on), record removed; refused when a term uses the slug or files are in its folder, when nothing is left, or a second time. The committer reads both folders by blob plus their pages' texts (≤ 2000 files, else refused). Link rewriting moved to package-ops `link-rewrite.ts` (`rewriteLinksForMove`, `retargetLinks`, `relativeHref`; web `page-move.ts` re-exports). **UI:** This semester → Terms lists "In Private (never published)" with **Move back out of Private…** (confirmation, `AskFirst` with a non-danger variant), or why it can't come back; the Move to Private confirmation says pages go to Private → Pages; rename's note says it is the page's own title. **Tests:** package-contract `semester.test.ts` +3 (TS.21: page titles in the public manifest, stale/stored fallbacks; places and "-2"; records with traversal/non-private folders/bad ids dropped and refused by the schema, never in the public manifest); package-ops `semester-ops.test.ts` 17 → 26 (TS.14 rewritten: pages to `private/instructor/semesters/…` as text with links rewritten, PDF by blob, record; TS.19: header beats stale stored title, title edits reflected, new items stored without title, rename adds a header and drops the stale title, unreadable page refused, page-less item keeps a fallback, remove/switch by header title, committer reads the header, Publish carries the published header and follows an edit; TS.20: move out and back round trip in the committer with every file restored exactly (links too, an edit made in Private kept), items/order/place restored all off, second request refused; slug taken / files in place / nothing left refused; co-author/stranger refused; hand-in refused; parser refusals; Publish never sends a term in Private, its files, name or record); web `studio-outline.test.ts` +1 (TS.22: panel/Go to labels from headers, stale ignored). Runs: package-contract 548/548 (incl. profile-boundary); package-ops 1341/1341 (incl. publisher/publish, committer, semester); worker 117/117 (incl. site-build.real); web touched 8 files 53/53 incl. ui-response + 13 related files 99/99; typecheck clean (contract, ops, worker, web); web production build passes. **Left:** show on testing; Private → Files lists a moved term's files two folders deep under "semesters" (its folder model is one level); guide pages ("guide last").

**One course map, step 4: This semester as a catalogue (course-map-v3 §5, §7; owner requirements 2026-12-06; on `phase5/workspace-v3`, not deployed, no database migration).** 🔄 code + tests; not yet shown on testing. **Model** (package-contract `site-type/semester.ts`, pure; the course-website add-on's, its row in `addons.ts`): alembic.json `terms[]` gains `items: [{ id, kind, title, on }]` (additive; schema: unique ids, a common item's id = its kind, `files` reserved, ≤ 60); kinds announcements, syllabus, schedule, assignments, office-hours, links, past-exams (takes files), page; an item's page is `current/<term>/<id>.md`, its uploads `current/<term>/files/<id>/<name>` (`termPlace`, `isTermFilePath`, `termFileName`: one level, PDF/Office/OpenDocument/text/CSV/ZIP/pictures/sound/video, no HTML/JS/SVG, ≤ 10 MB). **Migration on read:** a term without `items` is read from its folder (`termItemsOf`: each `<id>.md` page and each folder of pages an item, common kinds by name, alphabetical; on when already public or, current term only, completed: no change on the website); the first term operation writes every term's items (the committer reads the public copy's paths: `QueueStore.publishedPaths`, `SqlQueueStore` from `published_files`); no file moves. **Operations** (package-ops `course-ops.ts` `TERM_OPS`, owner/deputy, one commit each at the head; committer refuses others "only the owner or deputy changes This semester"; the assistant's hand-in refuses them): `addTerm` (copies items' titles/kinds/order/pages, all off, never uploads), `setCurrentTerm`, `renameTerm`, `setTermItem` (a common item joins with its page started), `addTermItem` (own page, starts on), `renameTermItem`, `moveTermItem` (by neighbour), `removeTermItem` (page, folder, files), `moveTermToPrivate` (folder moved by blob to `private/files/semesters/<slug>/`, term off the list; never the current term). Uploads: `/api/term-files/<course>/upload` → `storeTermFile` (ledger kind "file"; the committer takes such a blob only at a term file place). **Publish:** `forPublish` (items written out in memory, an on item's pages "completed", stored term statuses ignored) in `publishPlan` and the job; `allowsPublish` = `termPathPublishes` (items on, current and earlier terms, website on; loose pictures with the term, loose pages never); term files go out by blob, never read; the public manifest names only terms/items on and in the public copy (`publicTerms`). **Website** (worker, orz-site 0.5 unchanged): menu (`courseNav`) = this term's on items in order after the own pages, then "Earlier semesters"; generated front page lists them and links the archive; a template's semester block gets them plus "Earlier semesters"; the archive `current/earlier-semesters.md` is generated (`termArchiveText`, never over a course file). **Studio:** `s/semester` is the catalogue (`?term=` for an earlier term; ↑/↓, Switch on/off, Rename, Remove…, Your own page, Files for students with the Public upload area, Terms: Open, Make current, Rename, Move to Private…, Start term from any term), outcome lines from the committer's summary (UI-3), refresh while queued (UI-4); panel: current term's items (on "Public", off muted) + folded "Earlier semesters"; Go to: items, earlier items, "Earlier semesters"; a term item's page shows On/Off instead of the status control; Publish dialog names term items and lists This semester's changes with who (`termChangesSince`). A page moved out of Private into This semester lands as an own page, off. Superseded `addTermAction`/`setCurrentTermAction` removed from `course/actions.ts`. **Tests:** package-contract `semester.test.ts` (17: ids/names/paths never leave the folder incl. `..`, `//`, backslashes; schema refusals; legacy layout read with no file lost; earlier legacy term off unless public; publish rule; public manifest; website lists) + `addons.test.ts` updated; package-ops `semester-ops.test.ts` (17: switch/add/rename/move/remove idempotent and by neighbour; start from a term off without files; move to Private by blob, -2, stale tree and renamed term refused, current refused; migration written by the first op; committer refuses co-author/stranger for 5 term ops; hand-in refuses 6; Publish: off items and their files never, a term moved to Private never (nor its files, nor its name), earlier terms with items on published, plan agrees, legacy layout as before) + `course-ops.test.ts`/`publish-job.test.ts` updated; worker `semester-site.test.ts` (5); web `semester-view.test.ts` (6) + course-panel/goto-places/upload-area-label tests updated. Runs: package-contract 545/545 (incl. profile-boundary scan); package-ops 1332/1332 (incl. publisher/publish, committer); worker 117/117 (incl. site-build.real, front-page, course-pages-site); web full suite 2136 passed (+1 expected fail, 7 skipped), touched tests incl. ui-response 56/56; typecheck clean (contract, ops, worker, web); web production build passes. **Left:** dedicated editors per common kind (dated list, table, fields) — items open in the ordinary page editor with a documented Markdown form; guide pages ("guide last"); show on testing. **Owner choices:** own pages start on; legacy pages named like a common item are adopted as it; a draft page public under the old rule starts on (its newer text goes out at the next Publish, listed as changing); ~~term item titles live in the manifest (the page header follows a rename); a term moved to Private goes to Private → Files → semesters/<slug>/ and leaves the term list (no way back yet)~~ (both changed 2026-12-07, entry above: titles in the pages, a term in Private stays pages and can come back); the panel reads older terms without the public copy (a draft-but-public page shows off there until the first term operation).

**One course map, step 3: one fact, one home (course-map-v3 §3, §4.1, §4.2, §7; family SITE-TYPE-CONTRACT draft 21; on `phase5/workspace-v3`, not deployed, no migration).** 🔄 code + tests; not yet shown on testing; inert until Coursewerk's site type 1.0.0-dev.11 is released and vendored (the vendored dev.10 declares neither field: today's behaviour, tested). **Schema** (package-contract `site-type/schema.ts`, JSON Schema regenerated): `details[].from: { doc, heading }` (a site md document not under `private/`; no `url` detail) and `documents[].generated: { heading, line }` (one site md document; `line` names `{slug}` once, may use `{n}` and `{title}`, nothing else, no comment/fence/heading); working `alembic.json` `detailSources: { <id>: "typed" | "from" }` (never public; `toPublicManifest` takes Publish's details). **§4.2 generated block** (pure `site-type/generated-block.ts`): `findGeneratedRegion` (exactly one well-formed `<!-- generated: chapters -->` … `<!-- /generated -->` pair inside the heading's section, code fences ignored, anything marker-like elsewhere = malformed), `regenerate` (only the region's lines; CRLF kept; titles escaped as plain text; lines keyed by slug so block ids stay with their chapter; `replaced` when the region differs from what the chapters before gave), `adoptGeneratedBlock` (first time: wrap the section's first list, or add the heading and list; heading twice/broken markers refused). The five chapter operations write it in their own commit (`applyCourseOp` `ctx.generatedDoc`, read at the head by the committer; `CHAPTER_OPS`); broken markers leave the page as it is and the operation goes through; a course map without markers is never touched; status unchanged. Row result `generated: { doc, path, label, outcome: written | repair, why?, replaced? }` → worker `generatedItem`/`raiseGenerated`: Needs you "The course map's chapter list needs repairing" (`problem`) or "Edits inside the course map's chapter list were replaced" (`review`), one per commit; the Chapters outcome line says what happened to the list. New course operation `refreshGeneratedBlock` (owner/deputy): Chapters shows "Bring the course map's chapter list up to date" / "Add the chapter list to the course map" with the section before and after (`s/chapters/chapter-list-offer.tsx`), or says plainly why it can't be kept up to date; starting the course map (and course creation, for a required one) fills the markers. **§4.1 derived detail** (pure `site-type/derived-detail.ts`: `sectionPlainText`, `cutAtWord`, `derivedValue`): at Publish `publicDetailsOf` (package-ops `publisher.ts`) takes a switched detail from the course map going out as it is now (completed; never a draft, held, private-linking or unpublished one), else keeps what the public copy holds (read from its `alembic.json` only then), else the typed text; results record `derived: page | kept | typed`. New course operation `setDetailSource` (owner/deputy). Settings → Details: a switched detail is read-only ("Comes from the course map → “Summary”; edit it there", Open, "Type it here instead"); otherwise the offer with what the Summary would give (`course/derived-details.tsx`, `lib/derived-details-view.ts`); the Publish page offers the switch when the course map going out has a Summary, and its dialog says when the description changes or stays (course map a draft); the front page preview and "details changed since the last Publish" follow the same rule. The assistant's hand-in can't propose either new operation. **About this course:** Alembic names nothing; Coursewerk's new About starter (dev.11) says what belongs there. **Deviation for the owner:** edits inside the list are detected by comparing with the chapters before the change, not a stored hash (DecisionLog 2026-12-06); markers are accepted anywhere in the heading's section. **Tests:** package-contract `generated-block.test.ts` (33: malformed/duplicated/nested/reversed/outside/fenced markers, heading twice, byte-for-byte outside incl. CRLF, escaping also through orz-markdown's renderer, block ids, idempotence, edits noticed, first-time wrap/add/refuse) and `derived-detail.test.ts` (24: plain text, fences, comments, truncation, schema refusals, `detailSources` never public); package-ops `one-fact-one-home.test.ts` (29, fixture definition = dev.10 + the two fields: chapter ops write the list in the same commit, broken/missing markers untouched, refresh, setDetailSource, committer one commit + refusals, hand-in refusals, Publish from the published version only: typed ignored, draft/held never, missing Summary keeps the last value, truncation, private never); worker `committer-loop.generated.test.ts` (3); web `derived-details-view.test.ts` (4). Runs: package-contract 528/528 (incl. profile-boundary scan, bundle check); package-ops 1315/1315 (incl. publisher/publish, committer, course ops); worker committer-loop + site-build.real + front-page + course-pages-site + publish-loop 51/51; web full suite 2123 passed / 7 failed under load (a web build ran beside it: 4 PGlite SQL timing/migration tests, a scale timing test, discovery-agreement and manifest-writers scan), all 7 pass alone; ui-response and the touched web tests pass (`details-outcome.test.ts` CD.7 wiring regex widened for the read-only derived detail); typecheck clean (contract, ops, worker, web); `pnpm build` (web) passes. **Left:** release Coursewerk v1.4.1 (owner's OK; tag + push), then vendor it: `npx tsx scripts/type-packages.ts vendor ../coursewerk/site-type --repo orz-coursewerk --tag v1.4.1 --commit <short sha>`, `npx tsx scripts/type-packages.ts bundle`, `… check`, and `site-type.test.ts`'s tag `v1.4.1`; show on testing; Guide pages ("guide last").

**Settings joins the course name; own course pages: one title, one home; links follow a moved page (owner requests 2026-12-06; course-map-v3 §2, §7 notes; on `phase5/workspace-v3`, not deployed, no migration).** 🔄 code + tests; not yet shown on testing. **A. Settings on the course home:** the panel's standalone Settings entry is gone (also from Go to: its course home entry is now "Course home and settings", found by the settings words); the course name's hint says "The course home and its settings". The course home shows Settings (heading "Settings", `id="settings"`, the same five tabs) below the Website / Pages completed / Waiting for you cards, as a shared component (`course/course-settings.tsx`; only the open tab's data read, in its own Suspense so the cards never wait on it; a Settings action's outcome line shows inside Settings). `settingsHref(id, tab?, part?)` → `/course[?tab=…]#settings`; every Settings action returns to `/course?tab=…&m=…#settings` (`settingsReturnHref`); `/s/settings[?tab=][&m=]` redirects to `/course?tab=…` (no hash, so a bookmark's `#front-page`/`#course-details`/`#page-themes`/`#on-my-computer` survives and the home opens that tab, `course/legacy-redirect.tsx`; with no hash it scrolls to Settings); `?o=1` and the old overview hashes land there too; `s/settings/hash-tab.tsx` deleted; "settings" is no longer a `Section`. **B1. One title, one home:** a course page's title lives only in its header. alembic.json `pages` keeps the order only (`["pages/<slug>.md", …]`; old `{ path, title }` entries still read, title ignored; schema takes both). Lists read the header: the studio once per version (`lib/course-page-titles.ts`, blob-cached like Go to's index; the panel's outline and every section page), Publish from the text it publishes (public manifest `pages: [{ path, title }]`, the website's nav and generated front page read those: `publicCoursePages`). `coursePageTitleOf` (header title, else first top heading outside fences), `courseOrderOf`, `coursePagesInOrder(listed, paths, titleOf)` (package-contract). Rename edits the header only (adds one to a page without; refused when the page can't be read); move/remove name the page by its header (the committer reads it; remove's `was` guard compares the header title). **B2.** A move into `pages/` (out of Private) adds the page at the list's end in the same commit; a move out of it or a deletion drops it (`followCoursePages`, in the committer's `followStatus`). **B4. Links follow a moved page:** the move's existing per-version link scan (`othersLinks`, now always run) gives `linkFollowers` (`lib/page-move.ts`): into Private, private pages' links to it are rewritten and public pages that link to it are not (named on the confirmation: "their links will stop working on the website … a public page that links into Private can't be published"); out of Private, every page's links follow; pages the mover can't change are named. `retargetLinks` rewrites only links to moved files (anchors/queries kept, other addresses untouched); each rewritten page goes in the same sync row with its base version (`recordDocVersion`), so a concurrent edit is combined by the version rule. **B3 (owner decision 2026-12-06), worker side done, waits on the orz-site 0.5.0 publish:** orz-site 0.5.0 (prepared `orz-site@d3d8fc9`, green stamp, not on npm) adds `index.data.pages: [{ title, href }]`, a "Course pages" group after About in every template. The worker passes it: `siteFrontPage` adds the public manifest's published own pages in order (`frontCoursePages`: titles via `plainLine`, hrefs = text paths); `inProcessBuilder` gives it only to an orz-site ≥ 0.5 (`knowsFrontPagePages(VERSION)` from `orz-site`'s main entry; `withoutFrontPages` otherwise, since 0.4 refuses the key and that would drop the whole template), and pages orz-site refuses are dropped, never the template. With the pinned 0.4.0 nothing changes. Tests: worker `front-page.test.ts` FP.7 (+3), `site-build.real.test.ts` FP.7 (+2, adapts to the installed orz-site; also run against the local 0.5.0 via a temporary alias: listed, escaped, never a chapter kind). **To switch on:** after `orz-site@0.5.0` is on npm, `orz-site` 0.4.0 → 0.5.0 in `apps/worker/package.json` (and `apps/web/package.json`), `pnpm install` (lockfile), redeploy the worker. Not done: the Settings → Look → Front page live preview (`apps/web/src/lib/front-page-preview.ts`, package-ops `frontPageSiteConfig`) doesn't pass pages yet. **Tests:** package-contract `course-pages.test.ts` (rewritten for paths-only lists + CP.3a stale title ignored / title edits reflected, CP.3b title from text, CP.3c the list follows moves, CP.5 public titles from pages); package-ops `course-pages-ops.test.ts` (+4: stale stored title ignored by move/remove, editor title edit seen, rename adds a header, unreadable page refused), `publish-course-pages.test.ts` (+1: public titles from headers), `course-committer.batch.test.ts` (+3 CP.15: move out of Private joins the list in the same commit, into Private leaves it, unrelated move leaves settings untouched); web `page-move.test.ts` (+4 CP.16: only links to the moved page change with anchors/queries kept, depths and root-absolute, public linkers into Private never rewritten, out of Private all follow / not-yours named), `studio-outline.test.ts` (header titles, stale ignored), course-sections / goto-places / course-panel / details-outcome / front-page-outcome tests updated. Runs: package-contract 471/471; package-ops 1285 (1284 + 2 files that time out only under load pass alone, 29/29); worker front-page + site-build.real + course-pages-site 27/27; web full suite 2124 passed / 2 failed (both PGlite migration-upgrade tests in `loop-r2-sec.sql.test.ts` timing out at 180 s under load; untouched by this work), touched files incl. ui-response 53/53; typecheck clean (contract, ops, worker, web); web production build passes. **Risks:** with Settings → Editing "an edit returns a completed page to draft" on, a page whose links were rewritten by a move returns to draft (the committer counts it an edit); switching a Settings tab now re-renders the whole course home (its cards' reads included); a title edited in the editor shows in the panel at the next page load (the panel is read per load).

**Own course pages: Course → ✎ Add a course page (owner decision 2026-12-06; course-map-v3 §2/§7 "as built" notes; on `phase5/workspace-v3`, not deployed, no migration).** 🔄 code + tests; not yet shown on testing. **Place:** `pages/<slug>.md` (`packages/package-contract/src/site-type/course-pages.ts`, pure): an Alembic-owned public folder in every course, registered beside the add-ons' folders (`ALEMBIC_FOLDERS` read by `profileFromDefinition`; `pages/` added to `ALEMBIC_PATHS`, so a course type placing it is refused); path class `project-file` (owner/deputy, `edit.course-files`); slug from the title (`privatePageSlug`, ≤ 60, "-2", "-3" … when taken), title in the header. **Order and titles:** alembic.json `pages: [{ path, title }]` (manifest schema, strict, ≤ 200, unique, path `^pages/<slug>.md$`); listed entries whose file exists, then unlisted files in `pages/` by name (`coursePagesInOrder`). **Course operations** (package-ops `course-ops.ts`, one commit each, at the head): `addCoursePage` (page + list), `renameCoursePage` (list title + header title via `editHeader`; the committer reads the page at the head), `moveCoursePage` (next to a page by path; already there = refused, nothing written), `removeCoursePage` (file + list + status; `was` guards a renamed page). Refused for co-authors/others by the committer ("only the owner or deputy changes the course's own pages"); the assistant's hand-in can't propose them. **UI:** Course section page: Start buttons for missing type pages kept; a title field + **Add** (`SubmitButton`; waits up to 12 s for the operation, then opens the new page in the editor, else an outcome line); own pages listed after the type's must-haves with **Rename** (in place), **↑/↓** and **Remove…** (confirmation dialog) (`course/course-page-controls.tsx`, actions in `course/actions.ts`, `lib/course-op.ts` `courseOpLanded`); the "Your course type has no place yet…" text is gone. Panel / Go to: own pages in the Course section in their order by title (`studio-outline.ts` `own`, `course-panel.ts`). **Publish:** `pages/*.md` is a publish candidate (unit `course`) and follows the statuses (draft never, completed up and listed, withdrawn leaves); the public manifest carries `pages` filtered to those in the public copy (`toPublicManifest(…, publishedPages)`); the website lists them after the type's course pages in the navigation and on the generated front page (worker `courseNav`, `courseIndexText`, titles escaped). **Out of Private:** "A course page (listed under Course)" (`pages/<slug>.md`, plain `.md` only) offered after "back where it was", the default when the origin is unknown (`lib/page-move.ts`). **Tests:** package-contract `course-pages.test.ts` (10: traversal titles, collisions, place/class/roles, type can't place `pages/`, manifest schema, order, idempotent move, public manifest filter) + `site-type.test.ts` updated; package-ops `course-pages-ops.test.ts` (15: add/rename/move/remove, collisions at the head, stale entries, 200 cap, path refusals, committer one-commit and non-editors refused, hand-in refused) and `publish-course-pages.test.ts` (4: draft own page never published nor named in the public manifest, held one not named); worker `course-pages-site.test.ts` (4); web `studio-outline.test.ts` (+1), `page-move.test.ts` (+1, one updated). Runs: package-contract 467/467, package-ops 1277/1277, worker front-page + site-build.real + new 27/27, web ui-response/course-panel/related 24/24 + lib 28/28; typecheck clean (contract, ops, worker, web); profile-boundary scan passes; web production build passes. **Left:** ~~a page moved out of Private into `pages/` is listed by its file name until renamed~~ and ~~an own page's header title edited in the editor doesn't change the list's title~~ (both fixed 2026-12-06, entry above: one title, one home); the orz-site front-page *templates* (Settings → Look) don't show own pages (the simple front page and the navigation do); family SITE-TYPE-CONTRACT §4 should list `pages/` among Alembic's own paths (family doc, not changed here); Guide pages ("guide last").

**One course map, step 2b: Settings, History, moves into and out of Private (course-map-v3 draft 4 §2, §3, §5, V5–V7, §6 step 2; on `phase5/workspace-v3`, not deployed, no migration).** 🔄 code + tests; not yet shown on testing. **Settings** (`/s/settings`, heading "Settings") in five tabs (`?tab=`, `lib/course-sections.ts` `SETTINGS_TABS`/`settingsHref`/`settingsTabForHash`): **Details & licence** (the title: rename by the course operation, owner or deputy; the type's details; the **licence**: owner only, the type's `licences.choices`, for an adapted course only what the original's allow with the reason (`lib/settings-view.ts` `licenceChoices` + `relicenceCheck`), `setLicenseAction` → `setLicense`, takes effect at the next Publish, History by its commit, its outcome line), **Look** (page themes; Front page), **Website** (semester pages on/off; a course with an old `home.md` is told it is kept, unlisted and unpublished, with a link to copy from it), **Editing**, **On your computer**; others see read-only words. Old anchors (`#course-details`, `#front-page`, `#page-themes`, `#on-my-computer` …, also via 2a's redirects) open their tab (`s/settings/hash-tab.tsx`); every Settings action returns to its tab. **`home.md` retired:** the course-website add-on's `retired` list + `addonRetired` (package-contract): never published (`allowsPublish` false, so `publishCandidate`/`fileFate` leave it out and a public one leaves at the next Publish), never listed (panel, This semester, section pages), no longer started when semester pages go on, never read into the generated front page (`courseIndexText` and the add-on's `front()` lost `home`; the template front page's "Welcome" link gone); the file stays and opens by its address. **History & snapshots** (`/s/history`): snapshots as before + the course-wide History (`lib/course-history.ts` pure, `lib/course-history-server.ts`; github-bridge `listCommitsWithFiles`, commits' files cached by sha): newest first, 30 a page with Older/Newer, when, who (Alembic's trailers on its own commits, else "edited on GitHub"), the line, the pages touched (named, each linking to its own History; course settings as one entry); private pages only for people with `edit.private` (others: private files dropped, private-only changes gone, mixed changes get a neutral line). **Moves (V6):** a page's status menu has **Move to Private…**; a private page's bar has **Move out of Private…** (owner/deputy); both open `/workspace/[id]/move/<path>` (pure `lib/page-move.ts`, server plan `lib/page-move-server.ts`, actions `move/actions.ts`): the course type's own pages are refused with a plain reason (also by the committer); into Private goes to the type's private pages place; out of Private offers back where it came from (when its move is recorded) and This semester (while semester pages are on); the pictures only that page links to (every other page read by path, each version once; any unreadable page keeps them where they are) are offered, pre-ticked, and moved in the same commit to the type's figures place for the new page (`assets.private` going in; see the spec's §7 note: not Private → Files, which are downloads only and a move keeps a file's kind); the page's relative links are rewritten for its new place (`rewriteLinksForMove`); a page public now offers **Take it off the website now** (owner/deputy: a removal-only Publish of its old places once the move has landed). The action makes the plan again (pictures move only if still used by that page alone). **Committer:** a text file's move may carry its new text (`movedFrom` + `text`, same version rule on `baseBlob`); a move of a type document into private/ is refused; each move's `movedFrom` is kept in the row's result (results are never compacted). A save from an editor still open at the old place doesn't recreate the page (test); the doc page at an old address opens the page where it went. **Publish dialog:** "came out of Private" marks (`publish-marks.ts` `cameOutSince` → pure `cameOutOfPrivate`, from the moves since the last committed Publish; Alembic has no copy operation yet); first-time pages offer "Move to Private…" (not the type's own pages). **Public labels (V7):** `components/upload-area-label.tsx`: "Public" + "Anyone can download this from your course’s public GitHub repository once it is published." on Pictures & media and Past exams (public); "Private: never published." on Private → Files and Exams (the editor's figure upload is inside the in-file editor: no Alembic area; Pictures & media has no upload area of its own). **Go to (⌘K)** lists the course home and the section pages (`lib/goto-places.ts`; This semester only while it is on). **Left:** the Guide pages (still mention the home page and Course options; "guide last"); a place for a course-wide page of one's own (✅ done: own course pages, entry above); the first view of a History page costs about 31 GitHub reads (then cached).

**One course map, step 2a: the panel is the only map (course-map-v3 draft 4 §2, §6 step 2; the agreed mock-up; on `phase5/workspace-v3`, not deployed, no migration).** 🔄 code + tests; not yet shown on testing. **Panel** (`(studio)/course-panel.tsx`, model `lib/course-panel.ts`, data `lib/studio-outline.ts` `outlineFrom`): the course's name (course home), then Course · Chapters · This semester (only while the course website is on; today's term pages) · Pictures & media · **Private** (highlighted box, "Only Private is private; everything else is public.", Pages / Exams / Files with counts) · Settings; every heading opens its section page, every page opens in the editor. The course type's must-haves are always listed (course-wide documents: listed ones first, then planning; every unit part per chapter); a missing one is dashed "not started" and opens the section page that starts it; a chapter's extra pages from before are marked "extra"; chapters fold with must-haves done/total; ✎ Add at the end of Course and Chapters; marks ● completed ○ draft dashed ○ not started, eye-off with "public, not listed" (tooltip + accessible name in the panel, written out in the legend and on section pages), lock for Private. Pin/close, Go to (⌘K), the phone drawer and tabs, offline, side panels kept; the device copy keeps no private counts unless private pages are kept. **Section pages** (`/workspace/[id]/s/…`, shared reader `lib/course-section-data.ts`, `[slow]` stopwatch on each): `course` (course-wide pages, what each is from the type's groups, Start for missing ones), `chapters` (the overview's chapter management moved here: add, rename, move, remove, bring back; Add sits between the list and Removed chapters), `chapters/[slug]` (the type's pages with marks, Start, "Start every missing page", extra pages), `semester` (today's term content), `private` (the rule; Pages, Exams, Files), `private/pages|exams|files` (today's Private tab pieces, one per page: `PrivatePanel show=`), `settings` (today's Course options unchanged + Work on it on your computer; step 2b builds Settings), `history` (snapshots; step 2b adds the course-wide History). Pictures & media is the assets page (renamed, Public label). Every action now returns to the section it came from. **Course home** (`/course`): website status (published when, pages going up / coming off at the next Publish via `publishPlan`), Publish…, completion (completed must-haves ÷ all), what waits in Needs you, the rule banner; the overview's tabs, cards, chapter cards and tool panels are gone (`course-tools.tsx`, `files-tabs.tsx` removed). Old addresses land on their sections (`#options`, `#course-details`, `#front-page`, `#page-themes`, `#on-my-computer` → Settings; `#snapshots` → History; `#chapters`/`#add-chapters`/`#removed-chapters`/`?c=1` → Chapters; `#private` → Private; `#this-semester` → This semester; `?o=1` → Settings; `#panel=` stays the studio's). ⋯: Course home, People, Course sharing, History & snapshots. **Left for 2b:** Settings' own page (tabs, licence, Look → Front page taking over from `home.md`), course-wide History, the Guide pages (still describe the overview; "guide last"); a place for other course-wide pages (the course type has none, so Course's ✎ Add only starts missing type documents).

**One course map, step 1: the visibility rule (course-map-v3 draft 4 §1 V1–V7, §6.1; family SITE-TYPE-CONTRACT draft 19; on `phase5/workspace-v3`, not deployed; needs migration 0112).** 🔄 code + tests; not yet shown on testing. **`website: false` = public, not listed:** Publish now puts completed planning pages in the public copy; the website never lists them (`courseNav`, the generated front page and its contents leave them out, also when a type has no `unitLinks`); the public manifest's chapter list counts only listed pages (unchanged). `isOnWebsite` now means "listed" (alias `isListed`). Everything under `private/` stays impossible to publish (guards unchanged). **One rule set:** `fileFate` / `publishCandidate` / `publishPlan` (package-ops `publisher.ts`) decide every file for the job (`assembleByFile`) and the Publish page and the front page preview (which apply the add-ons' rules too). **First-time files and holding back (V5):** the Publish page's **Publish…** opens a confirmation listing first-time files (each ticked, grouped "on the website" / "public, not listed"), changing, leaving, and pages that can't go; unticked = held back (request `hold` + `shown`; a first-time file the dialog didn't show is held too); the run records `held`, `linksPrivate` and `visibility: 2` in `publish_runs.results` (nothing else stores holds). Until a committed run carries `visibility: 2`, only planning pages start ticked. A request without the dialog (older client, script) holds first-time planning pages (the old rule). "Changed by the assistant / someone else" marks come from the save queue's per-file outcomes since the last committed run (`lib/publish-marks.ts`). **Links to private (V6):** a completed page linking under `private/` (link, image, src/href, reference) isn't published (kept at its published version if it has one; reason recorded); path detection only. **Removal-only Publish (V5):** request `removeOnly` deletes only named paths public now; adds/changes nothing, keeps the public manifest and front page, never sets `visibility: 2`; owner/deputy; offered as **Take it off the website now** on a withdrawn, still-public page (status menu) and in the dialog's leaving list. **Migration 0112:** `request_publish` keeps `hold`, `shown`, `visibility`, `removeOnly` (validated; removal merges with a queued removal, leaves a queued full Publish). **Labels:** "public · not listed" replaces "private: not for the website" (status control, course page, guides); the Private group/tab says "Only Private is private; everything else is public." Not in this step yet: "Move to Private" in the dialog, "came out of Private" marks, moves by document id and the stale-editor refusal, persistent Public labels on upload areas (V7), the assistant's status changes in the changed-by marks.

**Sources the teacher registers; the Sources page retired (owner 2026-12-05, family SITE-TYPE-CONTRACT draft 18; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. **Schema:** top-level `sources: { registry }` (strict; a `.json` file under `records.private`, refused otherwise or without `records`); JSON Schema regenerated. **Scope `files`:** `TaskScope` gains `{ kind: "files", path }` (a private file, or `private/files/<folder>/` with its slash; `filesScopePath` refuses `..`, other places, deeper folders); line exactly `Scope: files <path>`, read back by `taskScopeOf`; `fileTasksFor`; `startFilesTaskAction` (answers in place, no redirect) checks the path's shape and that it is at the head; chapter/course unchanged; the assistant panel's ready-made tasks leave files-only tasks out; a files job's hand-in replaces only the questions it asks again (`questionsReplaced`). **Private → Files:** when the type declares `sources`, each file and folder has its file tasks (one form: "Starting…", the outcome and Open Assistant under it), and **Source** / **Source (folder)** marks from the register read at the head (`registeredSourcePaths`, `sourceMarks`; missing or invalid: no marks; gone paths listed as missing). The vendored oer-course@1 declares no `sources` yet, so nothing shows until Coursewerk ships it. **Sources page retired:** gone from the ⋯ menu; `/sources` says "Sources moved to Private → Files" and offers the person's own leftover rows **Move my sources to Private → Files** (`lib/move-sources.ts`: files via `storePrivateFile` into `private/files/Sources/`, links and books onto the private page "Links and books" via the write path, then rows marked removed, stored files kept; idempotent: same-version files and page entries already there are skipped, the page change has a key made from its content; a file over "Largest private file" stays listed with Download). `path-hygiene.ts` now holds `normalizePath` (re-exported from `contract-v3`, so the site-type modules can use it without an import cycle). The agent guide says sources are the course type's (it may read the register). Guide pages no longer name the Sources page.

**Private files in folders (owner request 2026-12-05; on `phase5/workspace-v3`, not deployed).** ✅ code + tests (claim PF.9). A folder is a tag: `private/files/<folder>/<name>`, one level, Unsorted = directly in `private/files/`; helpers `privateFolderName` / `privateFilePath(folder, name)` / `privateFileFolder` / `resolvePrivateFolder` (package-contract). Upload chooses a folder (existing ones, Unsorted, or New folder… with starter names Textbooks / Articles / My documents / Exams while none exist); **Move to…** (owner, deputy) is the committer's existing move (`movedFrom`); the download route is now `file/[...path]` (old Unsorted addresses unchanged). The Private tab groups files in collapsible folders (folders by name, Unsorted last; open/closed remembered per course in this browser; default: open up to 5 files, closed above, the only group always open). History is by path: versions before a move stay at the old place ("Before the move" link). Spec: package-contract-v3 §11.7 Folders.

**The Private tab: new private pages and files of any kind (owner request 2026-12-03; on `phase5/workspace-v3`, not deployed, ⬜ migration `0111_v3_private_files.sql` NOT applied).** ✅ code + tests (claims PF.1–PF.8 in `docs/claims/v3-foundations.toml`; `scripts/claims-check.mjs` reads the PF tags) + layout audit. Spec: package-contract-v3 §3 and §11.7; DecisionLog 2026-12-03. (1) **New private page** in the Private tab: the kind (Page, Slides, Printable page: the site-type schema's page formats, `privatePageKinds`) and a title → `private/instructor/<slug>.md|.slides.md|.paged.md` (the type's first `private` place with `who: editor`; a type with none: `private/files/`), header and title only, a taken name gets `-2`; through the sync queue; the editor opens once it has landed (up to 15 s, else "being started"). (2) **Files of any kind** under `private/files/<name>` (Alembic's own place, in `ALEMBIC_PATHS` beside `private/sources/`): drop or Choose files, several at once, sent one after another with progress; names made safe (`privateFileName`, last part only, NFC, no control/format characters or `% / \ < > : " | ? *`, no leading dots, ≤120 bytes) and "name (2).ext" when taken (letter case ignored; files added in the last hour count). `fileKind` is `"file"` there for every non-text kind (text kinds stay text; `.md` opens in the editor; `.csv/.json/.txt` are listed and downloaded: no editor for them). Bytes: `POST /api/private-files/<course>/upload` (under /api, past the middleware's 10 MB buffer; same-site, `edit.private`, size checked on the declared length and while streaming) → GitHub blob in the private working repo → `course_blobs` row kind `file` → queued blob reference; the committer accepts a blob at `private/files/` only when the ledger has it as `file`, and a `file` row nowhere else (`course-committer.ts`); nothing in Postgres or a bucket. **Download** `GET /api/private-files/<course>/file/<name>`: members with `edit.private` only (else 404), `attachment`, `nosniff`, `default-src 'none'; sandbox`, `private, no-store`, `.html/.svg/.js…` as octet-stream; the course-file route and the editor's preview addresses never serve one. **Replace** (blob with `baseBlob`; changed meanwhile → both kept), **Versions** (History; Restore up to the limit), **Delete** (owner/deputy, asks first, by blob), **Deleted files** (ledger rows no longer in the course → History to bring back). (3) **Largest private file:** Admin → Credit (`credit_settings.max_private_file_mb`, `max_private_file_mb()`, 0111; 25 MB default, 1–95); refused with both sizes said, in the browser before sending and on the server; Door C undoes a pushed private file over it. (4) **Never out:** not projectable (Publish), not in Adapt, not handed out to a computer nor taken back ("private files stay in Alembic"), not kept offline (pages among them only with instructor-only pages on), not in the assistant's pull; brought in with a course they stay private. Readers of a whole tree (assistant pull, hand-out, the worker's batched reads) now skip them while unpacking the archive (`treeReader({ skip })`, `readTarGzKeeping`), so large private files never make a course too large to read in one archive. **Coursewerk** must accept `private/files/**` (any name, any kind) without flagging it (its organization check doesn't look under `private/` today). Layout audit (harness rendering the real `FilesTabs` + `PrivatePanel` with the built CSS; 1440/1024/390; full, empty, co-author, long names, light; uploads several at once, refused, renamed, too big; replace; drop; delete question): see screenshots `/tmp/ui-audit/private-*.png`.

**Course overview: the course's files in one box with tabs; "Instructor only" is now "Private" (owner request 2026-12-03; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests (FT-1–FT-3) + layout audit. Course-wide files, Private and This semester (only while semester pages are on, as before) are now one box with three tabs, where Course-wide files was (above Chapters); Course-wide files is selected at the start (`course/files-tabs.tsx`). WAI-ARIA tabs: `role=tablist/tab/tabpanel`, `aria-selected`, `aria-controls`/`aria-labelledby`, only the selected tab in the Tab order, Left/Right (wrapping) and Home/End move and select, Tab then goes to the panel; the box is named by a hidden "Course files" heading. Each tab says its count ("Private (1)"; This semester counts the page links in its panel: home page, term pages, exams); an empty tab stays and says so ("No course-wide files yet.", "No private pages yet.", "No pages for this term yet."; no current term: what to do). Every panel stays in the page while hidden (a half-typed form keeps its text). Address: `#course-wide`, `#private`, `#this-semester` (also `#course-wide-files`, `#instructor-only`, `#semester`) select a tab at load and on a link in the page, and bring the box into view; choosing a tab puts its name in the address unless the address names something else (an open course tool). Term actions (add term, make current, start a term page or exam page) now come back with `#this-semester`, so their outcome is shown with the tab selected. Everything each section showed is kept (links, counts, ✓ marks, starters, Add page, Make current, New term, Exams); test ids kept inside the panels (`course-wide-files`, `instructor-only`, `this-semester`); new `course-files`, `tab-*`, `tabpanel-*`. Each panel has one short line on what it holds; the term heading is "Current term: …" (the tab says This semester); the inputs that had only a placeholder now have names. Tabs: copper underline for the selected one, 44 px tall on phones and touch screens (40 px with a mouse), the count under the name on a phone so the three fit at 320–390 px. **Rename:** "Instructor only" → "Private" in the overview, the Exams line ("private, never published"), the assets list's tag and the guide (courses, coming later); `courseOutline().instructor` → `.private`. Layout audit (harness rendering the real `FilesTabs` and `SubmitButton` with the built CSS, 1440/1024/390 plus 360/320: full, empty, no current term, co-author, long names, light theme, New term open; keyboard, deep links, hashchange, tap; 24 px everywhere, 44 px tabs on a phone): 0 findings after fixes (the tab names wrapped unevenly on a phone); screenshots `/tmp/ui-audit/files-tabs-*.png`.

**Coursewerk v1.3.1 pinned; a busy press after a deploy offers Reload (2026-12-04; on `phase5/workspace-v3`, no migration).** ✅ The job release `coursewerk-1.3.1` (sha256 e9467b6a…, 9,243,335 bytes, in testing storage) replaces 1.3.0: a one-chapter Quick check about three times faster (measured locally on General Chemistry with no AI and no network, 5.9 → 1.8 min; same findings). `SubmitButton`: a press still busy after 12 s asks `/api/app-version`; on a new build it says "Alembic was updated while this page was open" with Reload (owner 2026-12-03: a Start stayed "Starting…" on a page opened before the production deploy while the job ran and finished). **Side panel (`ad0e8f03`):** Start, Ask and Stop send `panel=1` and refresh the course's layout instead of redirecting (the double redirect kept the button "Starting…" about a minute after the server answered in 3.5 s; tests PN-1a–c). **Slow-step log (`878fa278`):** `lib/slow-log.ts` logs the course home, the assistant panel and the Start action when ≥ 3 s. **Live on production 2026-12-04 at `ad0e8f03`** (release copied byte for byte; testing: a one-chapter Quick check in 3 min 18 s).

**Scoped hand-ins keep other chapters' questions; the job is told its deadline (owner-approved fixes 2026-12-03, for Coursewerk v1.3.0; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests (agent-runtime-v3 §26). (1) **Scoped hand-ins:** a job started on one chapter (`Scope: chapter <slug> (<title>)` in its request, `taskScopeOf`) now replaces, in the asker's open Needs-you digests, only the unanswered questions asked again (same id), about that chapter alone, or about no chapter (course-wide); questions that name any other chapter stay, answered questions always stay. A question's chapters come from its own course paths (`refs`, grouped places' `ref`) through the course type's layout (`chapterSlugOf`); `packages/package-ops/src/digest-scope.ts`. Replaced questions leave `payload.questions` and are listed in `payload.replaced` (`{id, by}`); a digest with nothing unanswered left is `superseded`. A whole-course or unscoped job supersedes every open digest, as before. Tests SQ-1–SQ-6. (2) **Deadline:** `ALEMBIC_JOB_DEADLINE` (ISO 8601 UTC) in the course user's `~/.alembic-env` = recorded start + recorded limit (`max_minutes`) − 3 minutes (`JOB_DEADLINE_MARGIN_MINUTES`; before both the harness `timeout` and the overdue stop at limit + 5); conversations: start + warm limit + one turn − 3. Tests DL-1–DL-4, JT-5. **Pending:** vendor Coursewerk v1.3.0 (coordinator); deploy with the rest of `phase5/workspace-v3`.

**Job time limit, the metered figure, task scopes and progress lines (owner decisions 2026-12-01; on `phase5/workspace-v3`, not deployed, ⬜ migration `0110_v3_job_time_limit.sql` NOT applied).** ✅ code + tests (claims OM.3–OM.7 in `docs/claims/one-meter.toml`; agent-runtime-v3 §25, extension-seams-v3 §2/§3/§5). (1) **Longest single assistant job:** Admin → Credit, next to the credit ceiling (`credit_settings.max_job_minutes`, `max_job_minutes()`; 5–240 minutes, default 90; a row may set only the time, newest row that sets each wins). Replaces the fixed 30 minutes: the worker no longer passes `maxMinutes: 30`; a job starts with the limit in force and records it (`agent_jobs.max_minutes`): launch `timeout`, gateway/fetch keys (limit + 10), overdue rule (limit + 5); lowering it never cuts a running job short. Conversations keep their own rules, each capped by it (`conversationLimitsUnder`). Credit page and the running job say the limit. (2) **0-credits display:** a job (66 calls, 30.02 credits on testing) showed 0. `spent_credits` was written once, at settle, from the hold's captured amount at that moment and never corrected; calls recorded but still waiting for their charge (gateway charge failed, 5-minute retry) were missed and later charged after the release as overruns into debt. Now settle charges the job's pending calls first, then writes the meter's sum (`gateway_usage`) for every end (done, failed, stopped, past its time); the Assistant page reads the meter (`lib/job-meter.ts`): "N credits used so far" / "N credits so far (settling)" / "N credits" (so rows already settled at 0 show their use). Testing's rows were not read (no DB in this session), so the exact path that job took is unconfirmed. (3) **Task scopes:** a site type's task may declare `scopes` (`chapter`, `course`; absent: whole course only; unknown ids accepted, not offered). The ready-made task starter offers "The whole course" / "One chapter: [picker]" (from a chapter's page that chapter is picked); the server checks the scope and the chapter; the job's request carries `Scope: chapter <slug> (<title>)` or `Scope: the whole course` (only for tasks that declare `scopes`; others unchanged). (4) **Whole-course reminder** before starting such a task on the whole course, with Start / Cancel (the owner's text). (5) **Progress lines:** `alembic progress "<text>"` (core command) → `POST /api/agent/progress` (running job only; plain, one line, ≤ 200 chars; 12/min, 500/job) → a `progress` event with `line: true`; the Assistant page shows the growing list for the running and the just-finished job (4 s refresh; job lines readable by course members, a conversation's only by its starter). Guide (assistant page: scopes, reminder, progress, time limit, metered figure). **Pending:** apply 0110 after 0109 on testing, then production, before the web/worker deploy (the migration guard refuses otherwise); Coursewerk's tasks declare `scopes` and post `alembic progress` lines (its parallel work); family SITE-TYPE-CONTRACT tasks section to document `scopes` and the scope line.

**One meter, one rule: one ceiling per assistant job, and a realistic per-call bound (owner decision 2026-12-01; on `phase5/workspace-v3`, not deployed, ⬜ migration `0109_v3_job_ceiling.sql` NOT applied).** ✅ code + tests (claims OM.1–OM.2 in `docs/claims/one-meter.toml`). Found on production: a "Quick check (publishable now)" ready-made task ran with its size's 40-credit hold and stopped after 39 turns and 23.9 credits, refused a call bounded at 17.6 credits whose real cost was about 1. (1) **One ceiling:** Admin → Credit → **Largest single assistant job** (`credit_settings`, `max_job_credits()`; default 300). Every assistant job (typed request, ready-made task, combining updates, the hand-back check, a conversation) sets aside that or the person's free credit when lower (whole credits), never more; under 5 free nothing starts. A conversation's default is min(200, ceiling), its raise stops at the ceiling; the orchestrator lowers a waiting job's hold to the ceiling at start. `packages/package-ops/src/job-credit.ts`; `queueAssistantJob` decides the hold itself (callers pass none). (2) **Sizes retired:** `TASK_SIZES`/`taskSize`/`combineSize` and the web's `sizes.ts` removed; a site type's task `size` is optional and ignored (old releases keep loading). (3) **One line** wherever a job starts (ask form, ready-made tasks, Needs you's update offer and hand-back check, sharing's combine): "You pay only for what it uses, up to N credits; you can stop it at any time." The size picker and its "usually …" texts are gone. (4) **Gateway bound** (`apps/gateway/src/bound.ts`, agent-runtime-v3 §24): input tokens = the smallest of the byte bound, `count_tokens` (+2 %, kept per identical request, retried with the call's betas) and the job's previous call (exact prompt + bytes added, the prefix compared by hash); priced at the rates the request can trigger (tier by N; cache-write rate only with markers, 1-hour only when asked; a verified cached prefix at the read rate, 4 minutes, 15 blocks). Production case now ≈ 3 credits. Residual: a rare Anthropic cache miss can overrun one call (charged exactly; ledger L.5). (5) Guide (assistant page, credit page) and specs (ledger-v3 §4.2 + L.33/L.34, agent-runtime-v3 §24, extension-seams-v3 §2, assistant-sessions-v3 §8). **Pending:** apply 0109 before the web/worker deploy (they fall back to 300 without it); Coursewerk drops `size` from its tasks (no Alembic change needed); family SITE-TYPE-CONTRACT tasks section to say `size` is retired.

**Migration guard on every deploy script (2026-11-30; on `phase5/workspace-v3`, nothing run against testing or production, no migration).** ✅ code + tests. Found 2026-11-30: a testing worker deploy went out with code needing 0107/0108 before they were applied; the worker crash-looped on "column j.kind does not exist" and saving stopped until rolled back. Now every deploy script (`apps/{web,worker,gateway,fetch-proxy}/scripts/deploy-testing.sh` and `deploy-production.sh`, `apps/backup/scripts/deploy-production.sh`: the backup calls `backup_record`, 0101) calls `migration_guard` (`ops/testing/guard.sh`, `ops/production/guard.sh`) after its own checks and before anything is built or sent, dry run included: `ops/check-migrations.ts` → `apps/backup/src/migration-guard.ts` runs ONE read-only query (`select version from supabase_migrations.schema_migrations`, read-only transaction) on `DATABASE_URL_POOLER` taken from the environment the guard loaded (never on a command line, never printed; read errors by code only) and refuses unless every file in `supabase/migrations` is recorded as the owner records them (version = the number, first file's name when numbers repeat). The refusal lists the missing files in order and the SQL-editor form per version (`begin;` file `insert into supabase_migrations.schema_migrations (version, name) values ('NNNN','name'); commit;`), and writes the same with the files' text in it to `$TMPDIR/alembic-pending-migrations-<target>.sql` (mode 600). Narrow escape `--allow-pending-migrations=NNNN[,…]`: exactly those versions may wait, meant for a `DEPLOY ORDER: CODE FIRST` migration (the refusal points such a file at it); no blanket skip. The testing scripts gained `--dry-run` (guard + migration check, then stop). Test fixture `ALEMBIC_MIGRATIONS_RECORDED` (tests only, refused from either env file). The production guard's existing rules are unchanged. Tests: `migration-guard.test.ts` (logic, PGlite with a fake `schema_migrations` incl. applying the ready-to-paste SQL, CLI, static check that each of the 9 deploy scripts calls the guard once before any build/send and before the dry-run branch), `production-guard.test.ts` (every production and testing deploy script refused against fixtures, dry and real; the escape; the fixture never from an env file), `production-rootless.test.ts` (unchanged deploys pass with every version recorded). Runbook §Deploying: migrations first. ⬜ Owner: from now on a deploy to either target refuses until every migration in the repo is recorded there; `<script> --dry-run` shows what is missing and the SQL to apply it.

**Assistant sessions, phase 1: durable logic (owner answers 2026-11-29; G-1 and G-3 approved 2026-11-30; on `phase5/workspace-v3`, not deployed, ⬜ migrations `0107_v3_assistant_conversations.sql` and `0108_v3_gateway_usage_estimated.sql` NOT applied).** ✅ code + tests (claims AS.1–AS.12 in `docs/claims/assistant-sessions.toml`; `scripts/claims-check.mjs` reads the AS tags), built and tested locally only (PGlite, stand-in sandbox, stub upstream; no box, no testing/production database, no real API call). Design: `docs/specs/v3/assistant-sessions-v3.md` §16 (what was built, 15 deviations, what phase 2/3 do). **A conversation** is one long `agent_jobs` row (kind `conversation`, task the fixed text "Conversation with the assistant") with turns (`agent_turns`), a relay inbox (`agent_conversation_inbox`, by cursor: message, stop, set_model, revert, end) and events (`agent_session_events.conversation_id/turn_id`, new kinds). **Privacy (owner Q6):** conversations, turns, their events and the Broadcast topic `assistant:<id>` are readable only by the starter while they hold a role (one replaced read policy on events, a trigger filling `conversation_id` for any line of a conversation's job, `assistant_channel_readable` + a `realtime.messages` select policy, no insert policy); `agent_changesets` is a column grant without `pending_payload`/`pending_paths` (the assistant page reads only job_id/status/queue_row_id) and hides conversation changesets from everyone but their starter. **Lifecycle (orchestrator):** warm-up holds the budget (200 credits), keys for 160 min, the relay launch (no task on stdin), the harness pin checked (G-3: `ASSISTANT_HARNESS_VERSION = "2.1.288"` in `packages/ai-assist`; conversations only, recorded for all jobs; a mismatch = plain refusal + setup problem `assistant_harness`); ends: 10 idle minutes (2 when someone waits; 2 for an unused warm-up whose panel is gone), the 2 h warm limit (60 min when someone waits; a turn in progress finishes first), lost role, relay exit, person's End, hand-out; rest = state `resting`, clocks moved on at wake; turns past 30 min are stopped, a Stop the relay doesn't answer in 60 s ends the turn. Worker: a 2 s quick pass while a conversation waits and the box is free; passes never overlap in one worker. **Endpoints:** agent `GET /api/agent/inbox` (long poll ≤ 25 s), `POST /api/agent/stream` (closed kinds, ≤ 40 events/batch, 600/min, step lines from a fixed verb map, tool inputs never stored, deltas broadcast never stored), `POST /api/agent/draft` (and `changesets` inside a conversation) → the draft; person `POST /api/assistant/conversations`, `…/:id/{messages,stop,keep,discard,end,budget,careful,seen}`, `GET …/:id/{diff,files}`. **Drafts:** one rolling draft per conversation (hand-in checks on arrival, first base kept, 600 updates/h, 250 files); Keep (all, or leaving files out, which the relay reverts) = one changeset through `landFiles` → queue → committer, idempotent per draft id (status `keeping`); Discard; an ended conversation's draft = one `unsaved-changes` Needs-you item for the starter (no names), purged after 7 days; Undo this assistant change = one restore row per landed file (data; button in phase 3). **Metering:** a turn's credits = its AI calls up to the next turn's start (a stopped call's estimate included, "about"); budget reached → "Reached this conversation's budget." with Raise to 400 (ledger_extend, once per target). **G-1 (gateway):** a client's Stop cancels upstream at once, frees the lock (the next call waits ≤ 5 s for the usage write instead of 429), charges the exact input + the output read (ASCII ÷3, non-ASCII by UTF-8 bytes, ≥ 1 token per delta, thinking by time × 250 tok/s, +20 % +32, ≤ max_tokens) once, recorded `estimated`; a Stop before message_start reads on ≤ 3 s for the exact input. **Sandbox scripts** (`agent-conversation-scripts.ts`, unit-tested; run on a box in phase 2): stream-json harness argv with `--permission-prompts none` and `--model`, quiet env incl. `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1`, `DISABLE_AUTOUPDATER=1`, `SHELL=/bin/bash`, no rc files, `setsid`, process-group SIGKILL, Stop only by the interrupt control line. **Also (found live on testing 2026-11-30):** a course whose session was bound to a now-retired box stranded every new job ("Starting…", nothing logged); the orchestrator now treats a retired or unknown box as unbound, moves the course to the current box when its next job or conversation starts (logged, and said to the person), and ends work left running on a retired box in plain words (claim AS.13). **Self-audit round 1:** 0 HIGH; B-M1 (ASCII-dense output undercharged on a deliberate Stop) fixed with Anthropic's own count of the text read, else a token per ASCII character; B-L1 (a hung usage write never journaled) and B-L2 (a stalled reader) fixed; A-L1 (Realtime DELETE events show cascaded ids, never content) accepted (design §16.3). **Left:** phase 2 (relay.mjs, `alembic sync`, course cache, draft-mode helper: code built 2026-12-07, entry above; box measurements on testing's own box `m_agrbrtcdqaxwh5up7y6tvfqpdy` with the owner's go-ahead) and phase 3 (panel, Needs-you cards, History's Undo button; built 2026-12-07, entry above). ⬜ Owner: apply 0107 and 0108 on testing (any order after 0106), then production; decide the hand-out-while-warm question (design §16.2 item 4).

**Home page and workspace, four owner adjustments (2026-11-28; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests + layout audit. (1) **Workspace:** Your courses first; **New course** (create, bring in, adapt) is now a closed disclosure below them (`data-testid="new-course"`, a Lucide plus and chevron, the whole header a 44 px target). It starts open when the person has no course yet, when any workspace notice is shown (every `NOTICE` belongs to it: making a course, connecting or checking GitHub, including the return from GitHub `?connected=`), and when adapting (`?adapt`, `?adaptm`, `?find`); a draft kept across the trip to GitHub opens it from the browser (`new-course-draft.tsx`). `new-course-open.ts` + test (also: every notice the workspace actions send back is one the page knows). Guide (start, fast path, courses) says where New course is. (2) **Home wording:** "Alembic does the rest, so there is nothing technical to learn" → "You write in Markdown, plain text with a few simple marks, and Alembic takes care of saving, versions and publishing. There’s a little to learn at first; the guide and the try-it page get you going in an afternoon." (no other page made the claim). (3) **Home actions:** one primary (Sign in with GitHub / Open your workspace, same targets), then one row of three secondary actions with Lucide icons and a line each: Browse courses (compass, "See what others publish"), Try it (circle-play, "No account needed"; only where try mode exists), Read the guide (book-open, "How everything works"); stacked full width on a phone; the guide's Try-it page names the new label. (4) **Openness and credit:** the home paragraph now says Alembic is open (free to use; published courses can be shared openly to read, cite and adapt), the assistant uses AI which costs real money so it needs credit, the team grants credit to collaborators for now (grant support, awards, workshops), buying is planned, everything else stays free; the guide (assistant, coming later) and the AI credit page say the same. Layout audit (harness with the real home and workspace components and the built CSS, 1440/1024/390: home signed out/in/without try mode, workspace with courses/no course/notice/adapt/opened, keyboard focus, light theme; 24 px everywhere, 44 px for the new targets on a phone): 0 findings after one fix (icons top-aligned in New course's header); screenshots `/tmp/ui-audit/home-*.png`, `/tmp/ui-audit/workspace-*.png`.

**Front page (owner decisions 2026-11-28; orz-site 0.4 `index.template`/`blocks`/`data`/`credit`, FC-20; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests (claims FP.1–FP.7) + layout audit. **Course options → Front page** (owner/deputy): four template thumbnails (schematic SVGs after the approved concept `output/front-page-concepts/`) or **Default** (the simple list, as before); the blocks in order with an on/off switch and move up/down (the title fixed first); Chapters' "Pages listed" from the course type's website unit documents (`unitLinks`; default the first two: study guide + slides; the title opens the first ticked); About says "(shown once the About page is published)" until that page is completed or on the website. **Live preview** beside it, drawn in the browser by orz-site's own `buildSite` (its main entry is the browser core, loaded lazily when the panel is shown: ~365 KB + its fonts ~420 KB gzipped) with the config from `frontPageSiteConfig` — the same function the website build uses — over the facts the next Publish would put up (`frontPagePreviewAction`: the files that would be on the website, the About page/citation/announcements texts, the owner's About you, today's date); the pages behind the links are header-only stand-ins read by stand-in carriers (the front page reads only their path, title and theme; the real browser carriers are ~1.3 MB each); computer/phone width toggle (phone first on a phone). **Save** = one `setFrontPage` course operation: `alembic.json` `options.frontPage = { template, blocks }` (schema `FrontPageOptionSchema`, ids/options this build doesn't know kept), History "Front page: Cards template; Chapters list study guides and slides"; refused from the assistant's hand-in and proposals (Course options only, like themes). **Publish** records the choice with the run (`publish_runs.results.frontPage`; options are never public) and offers a Publish when only it changed ("Publish will update the website's front page."). **Website build:** the worker passes orz-site `index.template/blocks/data` from the run's choice and the course's facts (`siteFrontPage` → `frontPageSiteConfig`: title, subtitle/level/term details when the type declares them (term else the current term's title), description, About page + opening while published, instructor from the owner's About you (no name → GitHub name), This semester (the add-on's home page + current term pages), latest announcement (block on), licence by the type's words + its file, citation from CITATION.cff else built from author/year/title/site address, adapt → `https://alembic.orz.how/p/<id>` for an open licence, updated = publish date, chapters = the units with their published pages), every text fitted to orz-site's rules; with a template Alembic's own index stays out and the pages' bars link home to orz-site's front page. A front page orz-site refuses falls back to the simple list (never stops the website; Publish says so). **`credit` = "Made with Alembic" → https://alembic.orz.how (orz logo) on EVERY course** (also over a course's own settings); the simple list Alembic writes ends with the same line. An orz-site before 0.4 never gets the keys. Guide: courses (Course options → Front page), publish (the credit line). Layout audit (harness with the real client components, 1440/1024/390, six states + interactions; 24 px everywhere, 44 px on a phone): 0 findings; screenshots `/tmp/ui-audit/frontpage-*.png`. **Pending:** (1) orz-site 0.4.0 is not on npm yet: developed and tested against a local copy of `../orz-site` (0.4.0, `034e0eb`); `apps/web` and `apps/worker` pin `orz-site` 0.3.0 (the preview and the build then fall back: no template keys) until the pin to 0.4.0 lands. (2) Course number (`subtitle`) and `term` details: the course type's, so a Coursewerk change (its `site-type/site-type.json` `details`); Alembic shows and passes them once the vendored definition declares them.

**Chapters panel, owner adjustments (2026-11-27, after 4513f7cf; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests (claim CH.8) + layout audit. (1) The panel's order is now Add chapters first, then the chapters in order (rename / move / remove), then Removed chapters. (2) The panel has no "Chapters" title of its own; it is named by the page's Chapters heading right above (`aria-labelledby`, new `Tool.labelledBy` in `course-tools.tsx`); Add chapters and Removed chapters are h3 under it. (3) **Bring it back restores the old place:** `restoreChapter`'s snapshot now carries the chapter's place at the version before the removal (`place: { after, index }`, read by the committer's `chapterAt`: the chapter before it by place name, and its index), and the chapter comes back right after that chapter if it is still there, first if it was first, else at its old index clamped to the list, else (a snapshot with no place) at the end. History's line says where: "Brought back chapter “Gases” as chapter 3 (with its 5 pages)" / "… at the end: its old place is gone". The Needs-you restore path benefits too. Confirmation, Removed chapters note and the guide (courses) say where it comes back. Layout audit at 1440/1024/390 (as before, plus: the panel's accessible name is "Chapters", no own title, Add chapters first and Removed chapters last; keyboard as before; screenshots `/tmp/ui-audit/chapters-*.png`): 0 findings.

**Chapters managed from the course overview (owner decision 2026-11-27; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests (claims CH.1–CH.7 in `docs/claims/v3-foundations.toml`; `scripts/claims-check.mjs` reads the CH tags) + layout audit. The Chapters heading's button is now **Edit chapters** (Lucide `square-pen`, same size/stroke as the other tools; `#chapters`, also `#add-chapters`, `#removed-chapters`) and opens the **Chapters** panel: every chapter in order with Rename (in place: 1–200 characters after spaces are collapsed, not empty, not the same; Esc/Cancel leaves it), Move up / Move down and Remove…, then **Removed chapters** (Bring it back) and the existing Add chapters (`course/chapter-list.tsx`). Owner/deputy only, as the committer's own `edit.course-files` check; co-authors see no button. Each action is ONE queued course operation (`queueCourseOp`, key `courseop:chapters:<nonce>:<verb>:<slug>`, one nonce per rendering: a double click is one row) with the panel's outcome line (on its way / "Waiting: changes made to the course on GitHub are checked first…" / History's line + where it shows / "Nothing was changed: <reason>") for ten minutes; while any chapter operation is on its way the buttons wait, then focus returns to the button used. **Durable changes (package-ops `course-ops.ts`):** `moveChapter` takes `before`/`after` (the neighbour's place name; the overview never sends a position the course may no longer have; a neighbour gone meanwhile refuses it); `removeChapter` takes `was` (the title the person saw: a chapter renamed or replaced at that place meanwhile is refused); a rename to the same title and a move to where it is are refused (no empty commit); History's lines: "Renamed chapter 3 to “…” (was “…”)", "Moved “…” up to chapter 2", "Removed chapter 3, “…”, and its 5 pages", "Brought back chapter “…” and its 5 pages (at the end)". **Fixed:** `removeChapter` left its pages' statuses in the settings, so a new chapter added at the same place started its pages *completed* (they would have gone up at the next Publish as starters); the statuses now go with the files and `restoreChapter` brings them back (the committer's `chapterAt` reads them from the version before the removal). **What Remove does (found and stated in the confirmation):** the chapter's entry and its part pages (the type's unit documents: planning and website pages alike) are deleted in one change; pages on the website stay there until the next Publish, which takes them off (Publish counts deleted published files); other pages in the chapter's own folders (`unitFolders`) and the pictures its pages use are NOT removed (the former then show under Course-wide files); typing that arrives in a removed page is kept (both-changed edit-vs-delete) and Needs you offers the owner/deputy to bring the chapter back; during a hand-out, that chapter's pages in the returned folder are left out and named. **Bring it back** was reachable only from such a Needs-you item; now Removed chapters lists every done removal not listed again or restored since (from the queue rows, which keep `op` and `result.base` for ever), and Bring it back queues `restoreChapter` from that base (keyed by the removal; at the end of the list, pages with their statuses). The last chapter may be removed (the type definition and schema require none). **Publish:** a rename or move of a published chapter now offers a Publish ("Publish will update the chapters' titles and order on the website."; `chaptersChangedSincePublish` against the last run's `public_manifest.units`); before, "Nothing new to put up" blocked it and the website's chapter list and Previous/Next (`courseIndexText`, `courseNav`: from the public settings' units, unless the course keeps its own `orz-site.json`/index) would not have followed. **Also fixed:** the overview's theme and details outcome lines never showed (they looked for `theme:%`/`details:%`, but `queue_insert` stores `courseop:theme:…`); the overview's chapter cards overflowed a phone with an unbroken long title. History's message for a removed chapter's page now points to Removed chapters. Guide: courses (Adding, renaming, moving and removing chapters), fast path, coming later (licence only now), together (roles), history (snapshots), guide nav. Layout audit (the panel's markup with the real client components and the built CSS at 1440/1024/390: open, deep links, rename, rename with a 140-character title, the remove question (long title, course on a computer, only chapter), tooltips, busy, outcome, refused, removed list, message, co-author; keyboard: Enter opens, Esc leaves a rename and returns focus, Esc closes the question without closing the panel, Keep it focused, first Up/last Down disabled; screenshots `/tmp/ui-audit/chapters-*.png`): 0 findings after fixes (phone targets under 44 px in the rename row, the question and Bring it back; Esc in the question closed the panel; the long-title overflow). Not done: drag-and-drop (buttons only); a course-level History page (rename/move change only the settings file, so their lines are the change's own record and the panel's outcome line, not any page's History).

**Course overview rearranged: course-wide tools beside the title (owner request 2026-11-27; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + layout audit. Course options, Work on it on your computer and Snapshots were panels at the bottom of the overview; now they are icon buttons beside the course title (Lucide `settings-2`, `laptop`, `history`; the app's existing icon set), and **Add chapters** is a button (`list-plus`) beside a new **Chapters** heading. One pattern for all four (`course/course-tools.tsx`): a disclosure button (`aria-expanded`/`aria-controls`, its name as `aria-label`, a tooltip on hover and keyboard focus kept inside the screen, Esc hides it; 44×44 px on phones and touch screens, 36 px with a mouse; open state: edge, raised background, accent icon) opening its panel in the page right under its buttons, one at a time, with a close button and Esc (not while typing). Panels stay in the page while closed (a hand-out upload in progress or a half-typed form keeps its state). The address opens one and says which is open: `#options` (also `#course-options`, `#course-details`, `#page-themes`), `#on-my-computer` (the hand-out banner's and the assistant's existing links), `#snapshots`, `#add-chapters`; the "no details yet" line links `?o=1#course-details`. While the course is on the owner's computer the laptop button carries a dot and its name says so. Who sees each is unchanged (options and Add chapters: owner and deputy; on my computer: owner; Snapshots: everyone in the course). Order now: header and tools, notices, the three cards, Course-wide files (open), Instructor only, This semester, Chapters (chapter titles are now h3 under it). Nothing removed: outcome lines, confirmations and data-testids (`course-options`, `course-details`, `details-outcome`, `theme-outcome`, `handout-panel`, `snapshots`, `add-chapters`) are the same; new: `tool-*`, `tool-panel-*`, `course-tools`, `chapters-head`, `instructor-only`. No rename/move/remove chapter controls exist in the v3 overview (the course operations `renameChapter`/`moveChapter`/`removeChapter` exist, used only through the assistant's proposals), so the chapters button opens Add chapters only. Guide: courses (overview list, Adding chapters, Course options), computer, history (snapshots), fast path, GitHub. Layout audit (the overview's markup with the real client components and the built CSS, at 1440/1024/390, closed, each panel clicked open, tooltips, deep links, the handed-out state, a long title, a co-author; screenshots `/tmp/ui-audit/overview-*.png`): 0 findings after fixes (buttons wrapped under the title on a phone; 44 px buttons touched the role line).

**Course details in Course options (owner finding 2026-11-26; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests (claims CD.1–CD.8 in `docs/claims/v3-foundations.toml`; `scripts/claims-check.mjs` reads the CD tags). A v3 course had no place to fill in its details, so Discover (0096 `discovery_refresh_v3` reads the public settings' `details`) showed no description. Now Course options (owner or deputy) opens with **Course details**: one field per detail the course's SITE TYPE DEFINITION declares (`details`: id, label, line/text/url, max; `detailFields`, Alembic names none), pre-filled from `alembic.json`, the text kind as a multi-line area, each with a live "n / max characters" count. **Save details** → `saveCourseDetailsAction`: owner/deputy check, the server-side check against the definition (`checkCourseDetails`: the bound in characters after line endings are made plain, https for a web address, no control/direction characters, never cut silently), only the fields that differ from what the form was filled with (a concurrent change to another detail is never overwritten), then ONE `setCourseDetails` course operation (the worker re-checks the role; one commit of `alembic.json` alone; unknown details and options kept; a change that changes nothing is refused, no empty commit). History's line names them by the type's labels: "Course details updated (description, who it's for)" (a rename now reads "Renamed the course to “…”"). Under the button: "Shows on Discover after your next Publish."; the last save's line shows under the section for ten minutes. While every detail is empty, the overview says so with a link that opens Course options. **Discover updates at Publish, not at once:** Discover, `/p/{id}` (from `discovery_courses`, projected from the run's `public_manifest`) and the website's front page (the public `alembic.json`) all read the details Publish put up — one source; no second path around Publish. The Publish page now compares the working title and details with the last run's `public_manifest` and offers a Publish when only they changed ("Publish will update the course's details on Discover, its public page and its website."); before, "Nothing new to put up" blocked it. The website's front page keeps a description's paragraphs (each as text: a leading `#`, `-`, `1.` is escaped). Guide: courses (Course options → Course details) and sharing (where details are filled in, when Discover shows them). Self-audit: who edits (owner/deputy at the action and in the worker; assistant proposals still need the owner's approval), limits (the definition's per field, the schema's 10 000), public/private (details are the course's public description and go public at Publish by design; `toPublicManifest` carries details but never options/status/add-on data/repositories, tested); output is escaped on the website and rendered as text on Discover and `/p/{id}`. Left: a value already over its limit (e.g. imported) is kept until it is edited.

**Discover's course cards name the owner and show the description (owner request 2026-11-26; on `phase5/workspace-v3`, not deployed, ⬜ migration `0106_discovery_course_owners.sql` NOT applied).** ✅ code + tests (claims PD.8–PD.9 in `docs/claims/v3-foundations.toml`). Each course card on Discover (the course list and its search results; no other page shows course cards) says "By Yu Wang · Associate Professor · University of Louisiana at Lafayette": the course OWNER's display name (else the GitHub name, never an email address), then their title and affiliation when filled in (0105), on one line cut with an ellipsis (the whole line on hover). Under it, the course's description from the listing (as before, the same field `/p/{id}` shows), now clamped to three lines with no toggle (the full text is on the course page); none, nothing. New `discovery_course_owners(ids text[])` (0106): the same rule as 0105's `discovery_course_owner` (listed courses only, owner only, never a co-author), name/title/affiliation only (no bio or web page), at most 50 ids a call (Discover's largest page; 51 is refused, tested), anon/authenticated/service_role grants as 0105. A separate function rather than the listing: owner text in `discovery_courses` would need a profiles trigger (0105 chose a change showing at once) and would change `discovery_search_courses`' return type. One call per results page, cached with the page (`cachedSearch`, same 120 s bound); before 0106 is applied, or if the call fails, the cards credit the course as before (instructor, else the publisher's account name). Guide → Discover, sharing and adapting says what a card shows. Layout audit (`docs/blind-critique/tools/layout-audit.mjs` at 1440/1024/390 on a static render of the cards with the built CSS: long name, long title and affiliation, no description, unbroken words): 0 findings. ⬜ Owner: apply 0106 on testing (after 0105), then production.

**Three owner adjustments: profile details, course-wide files first, a course theme per kind of page (2026-11-26; on `phase5/workspace-v3`, not deployed, ⬜ migration `0105_profile_details.sql` NOT applied).** ✅ code + tests (claims PD.1–PD.7, TH.1–TH.7 in `docs/claims/v3-foundations.toml`; `scripts/claims-check.mjs` now reads the PD/TH tags). (1) **Profile details:** `profiles` gets optional `title` (≤100), `affiliation` (≤200), `bio` (≤500, line breaks kept), `website` (https, ≤300), with CHECKs and a column grant (a person sets only their own, as `display_name`); fellow members read them through `course_member_profiles` (recreated with the columns), anyone reads a LISTED course's owner through the new `discovery_course_owner(id)` (owner only, no co-authors, no other column). Settings → "About you" (server-side cleaning `lib/profile-details.ts`); shown on the People page and as "About the author" on `/p/{id}`; never in published files. (2) **Course overview:** "Course-wide files" moved above the chapters and open; guide's overview list updated. (3) **Course theme per kind of page:** Course options → Themes (owner/deputy): one theme per document kind of the course's type (kinds from the site type definition, `pagesOfKind`; themes and swatches from the installed editors' `THEMES`/`themeSwatch`, `lib/carrier-themes.ts`). Apply (confirmation names the page count and, when the option is on, that completed pages it changes become drafts) queues the course operation `applyTheme`: the committer reads every page of that kind at the head (8 at a time, bound 500 pages) and rewrites only the header's `theme` with the kit's header writer (`orz-markdown/carrier` `editHeader`, body byte-equality guard), pages with their own theme too, one already on it untouched, in ONE commit with `alembic.json` `options.themes[kind]` (additive, private) and the draft-again statuses; its line in words ("Theme “Orchard” for every study guide page: 17 pages now use it; 2 were already on it") is the commit's and shows under Course options. New pages of that kind start with it (added chapters, started parts, restored chapters' missing parts); a themed starter still counts as not started (`isStartingText`, upstream Take). The assistant's hand-in and proposals can't apply themes. Version rule 3b (write-path-v3 §4): when only a page's settings changed meanwhile and the incoming save kept them, the incoming body lands under the current settings (an editor open during Apply loses nothing; plan files too, instead of "both changed"). Measured: 200 pages = 1 commit of 201 files, each page read once. Independent self-audit round 1 (0 HIGH, 4 MEDIUM, 8 LOW), fixed: open plan pages became "both changed" (M2 → rule 3b), upstream's empty-page test ignored themes (M3), reads all at once and bound 1000 (M4 → 8 at a time, 500), outcome line lost on recovery (L1), `who: fixed` kinds (L3), theme ids vs the operation's form (L5), proposals guard (L6), wording (L7). M1 (owner 2026-11-26): `options` now keeps options this build doesn't know and writes them back unchanged (known ones still checked strictly; claim TH.8; forward-compatibility.md guardrail 6), so no build refuses a course for an option it doesn't know — though a build from before this change still refuses `options.themes`. Left: pages in a chapter's own folders (`unitFolders`) are not a kind and keep their theme (L2); a part started while an Apply is still queued starts without it (L4). ⬜ Owner: apply 0105 on testing, then production.

**A1: the cut-over reset of the production database, keeping accounts (2026-11-24; on `phase5/workspace-v3`, nothing run against testing or production, no new migration).** ✅ code + tests. `apps/backup/src/a1-reset.ts` (one SQL program in one transaction: checks → kept rows saved → every object in `public` dropped → 0001…0035 → kept rows back → 0036…the newest, recorded as testing records them → a profile for any account without one → verify; any failure commits nothing), runner `ops/production/a1-reset.ts` (`--dry-run`, `--trial`, the reset with `--confirm <ref>`, `--fingerprint`; address only from `A1_DATABASE_URL`; names and counts, never values), rehearsal hook `restore-drill.sh --then a1-reset` (psql in the throwaway container on a restored backup; marker table `a1_rehearsal.marker`). Kept: `auth.*` untouched (0097/0102 repair old rows), `profiles` (every column), `admin_bootstrap_logins`, `admin_audit`; courses and all other old data stay in the final kept dump (DecisionLog 2026-11-24 "A1 keeps accounts"). Refuses: wrong/testing address, no `--confirm`, a v3 database or v3 migration records (second run), an old schema differing from the 0001-0035 build unless its fingerprint is accepted, an extension or foreign-owned object in `public`, an unknown dependent outside `public`. Tests: `a1-reset.sql.test.ts` (PGlite: result = fresh build of all migrations by full fingerprint, accounts identical, repairs, refusals, atomicity, trial), `e2e/a1-local.sh` (Postgres 17: the real drill with `--then a1-reset`, then the runner itself; PASSED). Runbook §The switch → §The A1 reset (rehearsal, testing's fingerprint, the switch commands). Independent audit round 1 (0 HIGH, 3 MEDIUM, 7 LOW), fixed: after a failed reset the runner checks the state on a new connection instead of reading the error text (M1); the trial is pinned to testing's fingerprint, `--trial --lines` prints production's would-be lines for a diff (M2); the rehearsal's limit stated (superuser in the container: data path, not Supabase's permissions) and a pre-window `--trial` recommended (M3); pg_cron jobs and other sessions listed in the dry run, the auth stall noted (L4); CLI-style migration records only listed (L5); bootstrap logins restored exactly (L6); `--accept-old-schema` taken from production's own dry run (L7); wording "no change to the schema, data, roles or jobs" (L8); the drill never prints psql's non-ERROR lines (L9); permissions-v3 §7 amended, DecisionLog lists all four dependents (L10). ⬜ Owner: run the rehearsal on today's backup (`db/20261124T200924Z.dump.age`, `--on-vm --then a1-reset`); read-only facts still wanted (production's `schema_migrations`, row counts, testing's fingerprint).

**Write queue retention: finished rows keep a small stub, not their texts (2026-11-24; on `phase5/workspace-v3`, not deployed, ⬜ migration `0104_v3_write_queue_retention.sql` NOT applied).** ✅ code + tests (claims QR.1–QR.4). Found on testing (owner's read-only query 2026-11-24): the project at 641 MB on the 500 MB free plan, `write_queue` 591 MB, almost all TOAST of finished rows' `payload` (done change sets 236 rows / 550 MB). Reader inventory (spec `docs/specs/v3/queue-and-jobs-v3.md` §10): no finished payload is ever replayed (only open rows are claimed; a finished row never reopens); idempotency, dependencies, History, Door C's own commits, Publish, hand-backs, suggestions, the assistant's report and monitoring read only status/result/idem_key/planned_shas; the payload fields still read on finished rows are Door C's `line` (doorCKey), a course operation's `op` (removeChapter lookup), a save's paths (the page's "saved at" fallback) and its text's sha256 (the open editor's own landed version). Migration 0104: `write_queue.compacted_at`; CHECK: a compacted row stays finished; `write_queue_stub` (≤ 2 KB kept whole and marked; else small top-level values, `op`, sync/restore `files: [{path, version}]`, `compacted: {v, at, bytes, whole, files}`); `write_queue_compact(p_limit 25, done 3 days, refused/bounced 14, failed kept whole, ~32 MB stored per call)`: oldest first, only the rows taken locked (`for update skip locked`), never a row an open row depends on, twice = once. Worker schedule `queue-compact` (every 10 min, ≤ 4 calls per run, a failed call retried with half the rows, logs rows and MB). `ownLandedVersion` answers from the kept sha256; the committer refuses (and never batches) a compacted payload. `result` stays whole (every key still read). ⬜ Deploy (testing, then production at the switch): apply 0104, deploy the worker, wait for the backlog to clear (~2 h on testing), then the owner runs `vacuum full public.write_queue;` and `analyze public.write_queue;` each on its own in the SQL editor (runbook `docs/runbooks/production.md` §Database size; a read-only project: same section). Self-audit (independent pass): byte budget per call and no lock on the probe row added; failed rows kept whole because §2.4/§2.6 promise their text back (not built; owner decision to give them days later); restore rows keep paths; CHECK added NOT VALID then validated. ⬜ Not built: the download of a failed row's text that §2.4 promises.

**Production on a shared machine: rootless mode for the production tooling (2026-11-24; on `phase5/workspace-v3`, nothing run against production, no migration).** ✅ code + tests. Owner decision 2026-11-24: production runs on `yu-oracle1`, shared with the owner's other services, as the user `alembic` (no sudo, not in `docker`) with **its own rootless Docker** (systemd `--user`). New env setting `VM_DOCKER=rootless|system` (default `system`, the earlier sudo mode for a VM of its own): only from the env file, read-only, never sent to a service; `DOCKER_HOST`/`DOCKER_CONTEXT`/`DOCKER_CONFIG`/`XDG_RUNTIME_DIR` refused in the env file. The VM-side guard (`remote_guard`, first in every remote command) also checks the VM's new `.docker-mode` marker against `VM_DOCKER` and, rootless, that the user isn't root nor in docker/sudo/admin/wheel/lxd, can't write `/var/run/docker.sock`, and that the daemon at `unix:///run/user/<uid>/docker.sock` (set there only) answers and is rootless; it defines `dk`/`sctl`/`jctl`/`own`/`CUSER` per mode. `bootstrap-vm.sh` rootless: read-only checks of the owner's root steps (linger, subuid/subgid, cgroup v2 + cpu/memory/pids delegation, AppArmor profile for rootlesskit, the binaries, user D-Bus) with the missing step named, `dockerd-rootless-setuptool.sh install`, `systemctl --user enable --now docker`, log rotation in `daemon.json`, host loopback closed to containers (drop-in), rootless + memory/CPU-limit support checked; never sudo. Every service capped (web 512m +256m swap, worker 640m +256m, gateway 160m, fetch proxy 160m with `FETCH_PROXY_MEMORY_MB=64`/2 reads/heap 96, tunnel 96m, backup 384m; CPU shares; json-file logs 10m×3; `restart: unless-stopped`); gateway and backup run as `0:0` under rootless (= `alembic` on the host, so the journal is `alembic`'s and readable by the backup; the gateway's `sudo chown` replaced by `own`); the backup's timer and service are user units with `DOCKER_HOST=unix://%t/docker.sock`; keep-now and the drill's `--on-vm` use production's daemon; the drill's throwaway Postgres has no password on its command line (`trust`, it has no network) and a 768m cap. Verified: the bootstrap's read-only prerequisite checks run on the real VM as `alembic` (all present), the full compose file parsed by the VM's `docker compose config`, the rootless prelude on the VM (user checks pass; refuses because no daemon is up yet). Tests: `apps/backup/src/production-rootless.test.ts` (34, incl. the gateway/fetch-proxy/backup/keep-now deploys run against a fake VM) + `production-guard.test.ts` updated; `@alembic/backup` 138 green; shellcheck clean (incl. the bootstrap's VM script). Runbook §Shared machine; plan §Owner checklist. **Self-audit round (same day, fixed):** HIGH: the nightly `pg_dump` had the database owner's password on its command line (world-readable in `/proc` on a shared machine) → the address without it, the password in `PGPASSWORD` (`pgConnection`, tested); MED: the subordinate id range must also start at 100000, overlap no other user's range and cover no account's uid; the fetch proxy runs as `nobody` (65534); the bootstrap probes that containers can't reach the host's 127.0.0.1 (10.0.2.2); the metadata address 169.254.169.254 documented with an optional root iptables step; LOW: root-equivalent groups incus-admin/libvirt/disk added; system mode refuses a user with its own rootless Docker; remote steps `set -e` with `quiet` (no silent half deploys), tunnel start failure named. Known and documented: web and worker still run as root in the user namespace (= `alembic`), a follow-up after a check on testing; the web build's explicit environment is on `env -i`'s command line on the Mac (pre-existing, single-user Mac). ⬜ Owner: `VM_HOST=yu-oracle1`, `VM_USER=alembic`, `VM_DOCKER=rootless` in `~/alembic-production.env`; optional `systemctl set-property user-1002.slice MemoryMax=2300M CPUWeight=80`; then the bootstrap once the tunnel token is in.

**Onto the course-navigation family wave: orz-markdown 2.10.0, orz-*(-browser) 1.4.0, orz-site 0.3.0 (2026-11-22; on `phase5/workspace-v3`, pinned; live on testing 2026-11-23 at `1e1824d0`, no migration; checked on the republished GenChem test course: home, study-guide and slides pages carry the bar, Previous/Next in course order, desktop and phone).** ✅ code + tests. Dependencies: `apps/web` orz-mdhtml/slides/paged-browser `^1.4.0` (devDep orz-slides 1.4.0); `apps/worker` orz-markdown 2.10.0, orz-mdhtml/slides/paged 1.4.0, orz-site 0.3.0; `packages/renderer`, `package-contract`, `package-ops` orz-markdown `^2.10.0` (themes re-vendored); `packages/generators` and the course-repo template unchanged (as before). The offline worker's pinned CodeMirror moves to `orz-markdown@2.10.0` (same sha384 integrity, checked against the installed file, `CODEMIRROR6_INTEGRITY` and the CDN). **Course navigation bar live in the build (K1.56):** with orz-site 0.3.0 and the 1.4.0 carriers, every page of a course carries Alembic's course nav as `siteNav` in `#orz-shell` (title → home, Previous / Next in the course's order; md and slides pages), and a course's own `"nav": null` gives none — real-substrate tests in `site-build.real.test.ts`, no stand-ins; takes effect on the next worker deploy (then republish a test course to see the bar). **Editor types (family D-143 fixed in 1.4.0):** `lib/orz-editor/kit.ts` drops its own stop-gap declarations — `OrzHooks`/`OrzEditor` are now the packages' `EditorHooks`/`Editor`, and `SaveStatus`/`SaveTone`/`RevealTarget` are re-exported from them; call sites call `applyEdits`/`flash`/`refreshSaveStatus`/`setWords` directly (the pins' floor is 1.4.0). Only `OrzKit` (Alembic's view of the three modules) stays Alembic's own. **D-154 `words.status`:** not adopted. The reader-copy fix is in the carrier app itself (published pages need nothing from Alembic); try mode keeps its `hooks.saveStatus` ("Not kept", neutral dot, also while edited) — `words.status` only applies without that hook and would make the edited state amber "Unsaved changes"-style, so it is no smaller or clearer than the hook. Revisit only if try mode's words change. Also: `site-type.test.ts` K1.21 (a child `npx tsx` check, ~4 s idle) gets a 60 s timeout — it timed out at vitest's 5 s default under a full `--maxWorkers=2` run.

**Course navigation bar on the website (2026-11-21; on `phase5/workspace-v3`, live on testing 2026-11-23 with the family wave, no migration).** ✅ code + tests (claim K1.56). Owner approval 2026-11-21 (family notes/REQUEST-orz-site-nav.md, "all as recommended"). `siteInputFiles` computes `courseNav(manifest, paths)` from the site type definition (FD-10: units in the course's order × `unitLinks` documents that are published, then the front page's site documents; labels "{unit} · {document}"; title = the course's; home = `index.md`); `siteConfig` sends it as orz-site's `nav` only when the installed orz-site knows the key (0.3) and the course's own settings set none (a course's own `"nav": null` opts out); `inProcessBuilder` builds without it on `nav-unsupported` or a nav config finding (never a failed website). The job carries `nav` to the child. With today's orz-site 0.2 nothing changes (real site-build tests pass). Next: after orz-markdown 2.10.0 → carriers 1.4.0 → orz-site 0.3.0, pin them + lockfile, add the real-substrate test, redeploy the worker.

**Production tooling for the S6 minimal-cost plan (2026-11-21, owner-approved plan draft 2; on `phase5/workspace-v3`, nothing run against production, migration 0101).** ✅ code + tests. Runbook `docs/runbooks/production.md`. `ops/production/guard.sh` (sourced by every production script: refuses until the owner fills in `PRODUCTION_REF`; the env file must be mode 600, never mention the testing ref or site, have `SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_URL` exactly the production project, every database address naming it, a `VM_HOST` that isn't the testing VM, not the testing SSH key; every remote command checks the VM's `~/alembic-production/.production-ref` marker; `--dry-run` everywhere, env files listed by name only) and `ops/production/bootstrap-vm.sh` (Docker, marker, base compose: web + Cloudflare tunnel). `apps/{web,worker,gateway,fetch-proxy}/scripts/deploy-production.sh` beside the unchanged testing ones (web.env written whole from the env file, fetch proxy only its own role's address, gateway journal volume). New `apps/backup` (`@alembic/backup`): nightly `pg_dump --format=custom` in a small container (node 22 + PostgreSQL client) by a systemd timer, encrypted with age (`age-encryption`, standard format), uploaded to the backups R2 bucket with the gateway journal, retention 30 daily + 12 monthly done by the job (never `keep/`), recorded by `backup_record`; `scripts/restore-drill.sh` (Mac: download, decrypt, throwaway Postgres with no network, local Docker or `--on-vm`, row counts + newest migration, PASSED/FAILED). Migration `0101_v3_backup_runs.sql` (⬜ NOT applied; any time before the first backup; old web/worker ignore it): `backup_runs`, `backup_record`, `monitor_signals` + `backup_age_s`/`backup_last_bytes`/`backup_last_error`; "Backup age" on `/admin/health` (amber > 26 h or a failed latest try, red > 50 h; "never backed up" red only with `ALEMBIC_BACKUPS_EXPECTED=1`, which the production scripts set; testing shows "not set up on this server"). Proven end to end locally (`apps/backup/e2e/run-local.sh`: Postgres 17 with all 117 migrations, MinIO for R2, throwaway age key: backup → retention → record → `age -d` → restore drill PASSED). Plan updated: AI on the owner's Anthropic credit (Console limit just under $400/month), a second free instabox account at the switch. ⬜ Owner: fill in `PRODUCTION_REF`, create the resources (plan §Owner checklist), `~/alembic-production.env`, the age key pair. **Audit round 1 fixed (2026-11-21):** the gateway runs as the VM user (journal readable by the backup; testing too, `gateway-data` handed over) and a journal-copy failure is a warning, not a failed run (H1); guard settings and functions read-only, env files with non-assignment lines or guard variables refused, re-checked after reading (M1); testing's R2/instabox/GitHub App/Resend/Supabase secret values refused (M2); testing scripts share `ops/testing/guard.sh` (every DB address must name testing in user/host, production ref refused) (M3); runbook: cut-over order, `keep-now.sh` (`backup.ts --keep`), pre-0101 backups stored but not recorded, old VM stopped before the new worker, rollback rehearsal (M4); drill requires users/profiles rows and no public/auth table errors (M5); `ssh -G` host comparison, wider testing-setup check on bootstrap, drill `--on-vm` guard first, stale work folders removed, post-upload failures recorded as warnings, upload checksums (Content-MD5, ETag, SHA-256 metadata), anon JWT ref check + explicit web build env (no `.env.local`), refs parsed from DB user/host only, optional storage bucket copy (L1–L8).

**Onto the reader-copy family wave: orz-markdown 2.9.0, orz-*(-browser) 1.3.0, orz-site 0.2.0 (2026-11-21; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. Dependencies: `apps/web` orz-mdhtml/slides/paged-browser `^1.3.0` (devDep orz-slides 1.3.0); `apps/worker` orz-markdown 2.9.0, orz-mdhtml/slides/paged 1.3.0, orz-site 0.2.0; `packages/renderer`, `package-contract`, `package-ops` orz-markdown `^2.9.0` (themes re-vendored); `packages/generators` and the course-repo template unchanged (as before). The offline worker's pinned CodeMirror moves to `orz-markdown@2.9.0` (same integrity, checked against the CDN). **Reader notice live:** with orz-site 0.2.0 every built page carries `readerCopy` with the student words (real-substrate test in `site-build.real.test.ts`, claim K1.55); takes effect on the next worker deploy. **Editor words (FC-19 2.9.0, family D-144/D-149):** try mode gives its editor `setWords({ save: "Download a copy", saved: "Download started." })` (`lib/try/notice.ts` `TRY_WORDS`); the shadow-root workaround `lib/try/save-label.ts` is gone. The workspace editor sets `saved: "Saved to the course"` (`device-status.ts` `EDITOR_WORDS`): the toast after Save now is Alembic's own words, never the plain "Saved." (the save hook still resolves only once the course has the text). `lib/orz-editor/kit.ts` keeps its own 2.7 declarations (`saveStatus`, `foldHeader`, `reveal`, `refreshSaveStatus`): the 1.3.0 packages' `index.d.ts` still lacks them (family D-143 open; they now declare `setWords`).

**Reader notice on published pages (2026-11-17; on `phase5/workspace-v3`, not deployed, no migration; waits on upstream releases).** ✅ code + tests (claim K1.55). Owner decision: a published course page keeps its pencil ("Edit and more"), and a student who opens the editor is told at once "You’re editing your own copy. Changes can’t be saved to this website — use “Download a copy” to keep them.", with Save reading "Download a copy". `siteConfig` sets orz-site's `readerCopy` with those words (also over a course's own setting) only when the installed orz-site knows the key; the in-process builder rebuilds without it if a carrier can't carry it (`reader-copy-unsupported`), so a website never fails over the notice. Inert until the family wave is released and pinned: orz-markdown 2.9.0 → carriers 1.3.0 → orz-site 0.2.0 (family `notes/REQUEST-reader-edit-notice.md`); then pin them (lockfile) and redeploy the worker. After kit 2.9.0, try mode can drop `apps/web/src/lib/try/save-label.ts` for `editor.setWords({ save })` (D-149) and use `words.saved` for the offline toast (D-144).

**Needs you: grouped question, family FC-16 v1 §3 (2026-11-17; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. A digest question with choices may carry `group: { v: 1, places (1–25), more }`: `parseDigest` checks it (a non-v1 group is dropped, a malformed v1 group refuses the hand-in, unknown fields dropped; `HANDIN_LIMITS` groupPlaces/placeText/placeDetail). One card: the choices answer all places ("For all N places:"), a folded list of the places offers "Same as all" or another choice per listed place; the answer carries `exceptions` (listed places only, a choice other than the answer), exceptions without an answer for all are said, not dropped (`needChoice`); Accept all sends none; catch-up returns `exceptions`. Counts as one question (`needsYouCount`). Audit fixes 2026-11-19: `group.fallback` (a line of the detail, the places in words for a host without the list) is checked by `parseDigest` and left out of the detail Needs you shows (`shownDetail`, L-1); Accept all leaves a grouped question with an exception set open and says so (`keptOpen`, `keptOpenLine`, L-3). Spec: agent-runtime-v3 §22.

**G9 critic 3 fix: course creation failures and the template check (2026-11-17; on `phase5/workspace-v3`, not deployed, migration 0100).** ✅ code + tests. A new teacher on testing got "The course couldn't be created" six times: the course template repository was private, so other accounts' installations get 404 on generate. Now a 404/403 on the template (`isTemplateUnreachable`, `apps/web/src/lib/course-make-failure.ts`) tells the teacher "Alembic couldn't start your course because of a setup problem on our side. We've been told; please try again later." and records a setup problem (`setup_problems`, `setup_problem_record/resolve`, migration 0100) that `monitor_signals` reports as the red "Setup problems" signal (health page + operator email); other failures keep a plain reason (GitHub busy / unreachable, access lost → Connect GitHub, App limited to some projects → All repositories, name clash → another title), for New course, Adapt and Bring in. The configured template repositories are checked as public templates (anonymous GET: `private=false`, `is_template=true`; `publicTemplateState` in github-bridge) at the first /api/health call after start and every 6 h, and whenever /admin/health is opened (at most once a minute); a passing check or a course made resolves it. Workspace: "GitHub connected as <login>" with Check (installation active / paused / gone, a new one found and recorded) or "GitHub: not connected yet. Your first course connects it." Notices use `?notice=` (no "v3") and leave the address once shown (`history.replaceState`), adapt messages included. **Deploy order:** 0100 before the web.

**G9 critic 2 fix: GitHub App installed directly on GitHub (2026-11-16; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. A teacher who installed the App on GitHub themselves (never through Alembic's install round-trip) was treated as not connected and sent to GitHub's install page. Now, with no installation recorded, Alembic asks GitHub as the App (`findInstallationForAccount` in github-bridge: the sign-in logins first, then the App's installation list) for the installation of the person's own account, matched by their GitHub id from the sign-in identity (an installation under their login with another account id, or an organization's, is refused), and records it as the install callback does: on the workspace page (a brief "not installed" answer is kept 30 s; a button press asks afresh) and on Create/Adapt. The New course box says "First we connect your GitHub account, where your course is kept" and its button "Connect GitHub and create" only when a connection is really needed. A recorded installation GitHub no longer has or has paused (`installationState`) is forgotten, with a plain message and Connect GitHub. Try mode: signed-in people are offered "Make a course" (the workspace).

**G9 re-check fixes (2026-11-16; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. Assistant report reads a queued change through its write-queue row (the registry copied the outcome only while the assistant polled), so it turns to "all saved" after landing, also under Earlier reports after a reload; a refused change is said as not in. More closes after the theme switch (menu choice read from the click's path; Chrome check `apps/web/e2e/more-menu`). Publish: a run that kept a draft says which page stayed as published and why; while a change is saving, the line says Publish waits (no stale counts); drafts counted as the overview counts them, whole-course pages named apart. Bring-in left-out note in plain words (paths under a details toggle). Try demo: the editor's button reads "Download a copy".

**G9 blind run, UX fixes (2026-11-16; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. New course: Create connects GitHub in the same press, the form is kept in the browser across the GitHub round-trip and the course is created on the way back (quick-start guide updated). Discover cards credit the author and label subject/level; no literal "#" before page headings. Home: one primary action (Sign in with GitHub, or Open your workspace when signed in) and a plain line about the GitHub account. Needs you: an answered item and the bar count update at once. Assistant report says from the live changes whether they are still on the way or all saved. Assets: Esc closes while saving; "Saving…" shown until the description lands (also after a reload). Source downloads keep their file extension (original name kept as R2 object metadata; type as fallback). History: one back link; More closes after the theme switch; the page's hidden heading is its name. Start the update says "Getting ready…" at once. Bring-in always lands on the course overview. Outline unit progress counts website pages, as the overview does. AI credit: "Ask for credit"; the start-every-document tick box is one line with a hint. ⬜ Website chapter navigation needs orz-site + carriers: request in the family root `notes/REQUEST-orz-site-nav.md`.

**Extension seams audit round 1 (2026-11-16; on `phase5/workspace-v3`, not deployed).** ✅ code + tests; ⬜ migration 0099 (edited in place: `agent_jobs.tools`, `needs_you_kinds.own_card`, `packages_type_unchanged` trigger, `fetch_begin` grant check, add-on `task_id`s) still NOT applied. Spec `docs/specs/v3/extension-seams-v3.md` §10. M1 Door C judges by the course's recorded type when no manifest was fetched; M2 a job's grant is recorded (`agent_jobs.tools`, default every command incl. `fetch`) and a fetch key is minted, opened and accepted only when `fetch` is granted (route 403 otherwise); M3 add-on task ids `<add-on>:<task>`; L1 the owner can't change a course's type through `packages.manifest`; L2 an add-on of an unknown major is off; L3 data kinds and items with `choices` answer only `{choice}`, at most 6 choices; L4 import reads Coursewerk's `oer-course` as `oer-course@1` (one alias table), other unknown keys refused naming the expected key; L5 helper byte-identical with no grant.

**Extension seams part 2 (2026-11-16; on `phase5/workspace-v3`, not deployed, no migration).** ✅ code + tests. Spec `docs/specs/v3/extension-seams-v3.md` §5–§9 (claims ES-11…ES-16). Each course follows its own type (`profileFor`/`siteTypeOf(manifest)`; unknown type refused in plain words, never the default; no type: the default), threaded through course ops, import/bring-in/adapt, Publish, Door C, the committer, hand-back, the assistant (orchestrator, hand-in, pull), handouts, site builder, studio and course pages; remaining no-course uses of `activeProfile`/`DEFAULT_SITE_TYPE` pinned by `course-type-scan.test.ts` (page names still default where callers pass no course: display only). Add-on registry `ADDONS` (course website first; places, publish filter, outline, starters, front page, switch-on); manifest `addons` `[{id, major}]` written only on an add-on change, old id lists read; `addonData` kept on every write (16 KB each, never public). Reserved (contract draft 15): task `tools`, `rules` (refused while declared), add-on `tasks`/`tools`/`rules`. One `AGENT_COMMANDS` table (helper, guide, allowedTools; `alembic fetch` included; grants select rows); assistant model names in `packages/ai-assist`. Fetch entry-point inventory lists `edit-actions.ts`.

**Extension seams (2026-11-16; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ migration `0099_v3_extension_seams.sql` NOT applied (after 0098; before the web and worker). Spec `docs/specs/v3/extension-seams-v3.md` (claims ES-1…ES-10). New kinds, tasks and sizes are data; unknown fails closed; existing meanings unchanged. Needs-you kinds: one registry `NEEDS_YOU_KINDS` (package-contract) and its seeded copy `needs_you_kinds` (needs_you.kind now references it instead of a CHECK list); `needs_you_answer`, the checkpoint, the email and the push read decider and rank from it; one rank order. SECURITY: a kind missing from needs_you_answer's owner/deputy list was answerable by any member; now owner/deputy (deputies are no longer offered the owner-only `method-version` in email/push). Generic card for unknown kinds or newer `payload.v` (title, detail, choices; `{choice}` checked in the action and in SQL); `payload.v` stamped. `method-version` is legacy (never raised); the course-type update offer stays kind `update`, owner and deputy (owner decision 2026-11-05; permissions-v3 amended). Jobs record `task_id`/`task_source` of a ready-made task (title no longer recovered from the request, fallback for old rows); one `TASK_SIZES` table, unknown sizes refused. Agent `EVENT_KINDS` = the database's (incl. `question`, a log line only); a newer kind is kept as `progress` with `payload.kind`. ledger-v3 §4.1: `ai_jobs.kind` is a billing class, never a task kind.

**The fetch proxy, C6 (2026-11-16; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ migration `0098_v3_fetch_proxy.sql` NOT applied (after 0097; before the web, worker and proxy). Spec `docs/specs/v3/agent-runtime-v3.md` §23 (claims C6.1–C6.7). New service `apps/fetch-proxy` (GET only, per-job key checked in the database, the job's policy stored with its key, every hop's addresses checked and the connection pinned to the checked address, redirects re-checked, size/time/silence/type limits, rate and quota per job, log without bodies). The policy is data: `fetch_hosts` (operator; scopes all / type / course; Wikipedia allowed by default), the course's AI-allowed link sources per asker, job hosts for later add-ons, `ALEMBIC_FETCH_LIMITS`. Wiring: the orchestrator mints and seals a fetch key beside the gateway key and revokes it at the end; `alembic fetch <url>` in the one tool and its guide; `GET /api/agent/fetch` passes the job's key to `FETCH_PROXY_URL`. No sandbox or VM network change (the sandbox already reaches the Alembic host). Audit round 1 fixed (§23: linear HTML-to-text with the deadline inside, link sources pinned to their pages, credentials in addresses refused, addresses judged by range, the proxy's own database role `alembic_fetch_proxy`, a memory budget tied to the container; claim C6.8). ⬜ Deploy: apply 0098, then the owner gives `alembic_fetch_proxy` a login and password in the SQL editor and stores its pooler address as `FETCH_PROXY_DATABASE_URL` in ~/alembic-testing.env (0098's OWNER STEP; the script refuses without it), then `apps/fetch-proxy/scripts/deploy-testing.sh` (adds the compose service and `FETCH_PROXY_URL` to web.env), then the worker and web. ⬜ `fetch_log` retention. Test harness: the PGlite `auth.users` stub gained the sign-in service's token columns (0097 failed there).

**Blocks from orz-markdown, A5 / S2 (2026-11-14; on `phase5/workspace-v3`, not deployed).** ✅ code + tests; no migration. Spec `docs/specs/v3/write-path-v3.md` §4.1 (claims A5.1–A5.6). orz-markdown ^2.8.0 (`package-ops`, `package-contract`, `renderer`; worker pinned 2.8.0; vendored themes regenerated). The version rule now splits with orz-markdown's `splitBlocks` and compares blocks by the fingerprint of their canonical form, writing each side's own bytes; the merged text is re-split and a boundary change or a doubled id is Both changed. `sections` keeps its meaning (`##` sections, now the parser's); a new additive `edits` value `blocks` (family SITE-TYPE-CONTRACT §5, `a094b86`) combines per orz block (slides per slide, other Markdown per `##` section); `whole` is unchanged (one block). The bundled course type now adopts `blocks` for slides (the deck, `slides/chapters/<u>/`) and the README: definition 1.0.0-dev.2 vendored from orz-coursewerk v1.0.7 (`5f4ee03`, 2026-11-17, owner approved); study guide and practice stay `sections`, plans `keep-both`. The assistant pin stays coursewerk-1.0.6 until the v1.0.7 job release is uploaded. `parseStudyGuide` takes sections and ids from `splitBlocks` (titles and tolerant marker stripping unchanged; the parser's id wins, else the marker's); a fork re-mints ids on those headings. Study guides: identical results to before on the existing fixtures. Tests: package-ops `version-rule.a5.test.ts` (incl. a 300-case never-lose-text property), `version-rule.test.ts`, `fork.r5.test.ts`; package-contract `block-source*.test.ts`. Client bundles (production build, before → after): client chunks 7.83 → 7.29 MB; no route's first-load JS grows (55 routes −0.2 to −0.8 kB, the old editor page 2.05 → 1.50 MB); `parseStudyGuide` moved to `@alembic/package-contract/block-parse`, client components use package-ops subpaths `/collections` and `/package-size`. Note: a heading of 20k unclosed `{{attrs[#` openers now costs one orz-markdown parse (~0.5 s, as rendering it does) instead of the round-5 regex's < 50 ms.

**v3 courses on Discover, S3 (2026-11-13; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ migration `0096_v3_discover_listing.sql` NOT applied (after 0094/0095; before the web/worker code that writes `publish_runs.public_manifest`). Spec `docs/specs/v3/discover-v3.md` (claims DV.1–DV.9). No v3 course was ever listed: Discover, `/p/{id}`, the feed and the sitemaps read `discovery_courses`, written only by the old projector from a "List publicly" consent row and the course's own manifest (the working one for v3). Now each Publish run records the public manifest it committed (`publish_runs.public_manifest`, with the run's intent); a v3 course is listed from that alone (title, description, licence, subject/level facets, audience, published chapters, website address, owner's name, adapted-from link, dates) while its latest Publish is openly licensed, its website has been built, it isn't archived, its public copy is recorded and no leak is open. `discovery_refresh_package` hands v3 courses to `discovery_refresh_v3` (the old projector never reads a v3 working manifest); search adds listable v3 rows; old and v3 listings coexist until the cut-over. `/p/{id}` of a v3 course: chapter titles only, "Adapt the whole course" opens the workspace's adapt. Tests: web `discover-v3.sql.test.ts` (PGlite, the real Publish job), `course-chapter-links.test.ts`; package-ops `publish-job.discover.test.ts`; existing discovery suites green. Courses published before 0096 are listed at their next Publish. Audit round 1 (2 MEDIUM, 6 LOW + cost): fixed in 0096 in place (spec §9): adapted-from from the original's listing only, repair (rebuild + queued retry, a failed refresh takes the listing down), listed copies counted, rename refreshes credit, lineage trigger narrowed, old element/consent rows of v3 courses never public, `listed` flag + run index (≤ 1.16× the v2 baseline at 10k). Owner questions O-S3.1 (which details Discover shows: the type definition or Alembic), O-S3.2 (an unlisted-but-published switch).

**Door C, the rest: force-push restore, public-repo watcher, catch-up sweep (S1 / B1, 2026-11-13; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ migrations `0094_v3_door_c_watch.sql` and `0095_v3_monitoring_held_saves.sql` NOT applied, 🔄 gate G5 (closed loop: rounds 1–5 fixed, round 3 a redesign, spec §8–§12). Spec `docs/specs/v3/door-c-v3.md` (claims DC.1–DC.38). One recorded line per course (`line_head`, compare-and-set): the committer builds only on it (every row waits off it, except Door C's own row over the exact head) and moves it after each move; Door C judges every push only by "is the line in the new head's history?", handles a rewrite once (restored, or reported and accepted as the line) (G5 r3); Door C's rows keyed by head and judged line, a fresh row when a head recurs after its row ended; more than 5 rewrites in an hour: Alembic stops putting the course back for an hour, one item (G5 r5). A force-push that drops the last saved version (GitHub's `forced` flag, or found by the sweep) first keeps the course as it was as a snapshot ("Before changes made on GitHub (date)"), then writes the latest versions forward in one row (figures by blob id; `.github/` untouched); the restore target includes edits accepted from GitHub, never a push that was undone; a forced push that kept the last version is checked against it, not the replaced head. Public repo: a private-space file (by place only) opens a leak: one urgent item with the steps, Publish stops, website builds wait, the site never takes a private-space file; closed only when the earlier versions are gone too. A person's edits to the public copy raise one item (Publish brings them in, as before). Sweep every minute, 10 courses, each every 15 min: one call per repo when nothing changed; a missed push becomes a `sweep` event handled by the same code, pusher from GitHub's activity record; late webhooks are judged by the line and add nothing (G5 r5). Deploy order: 0094, 0095, then the worker (first look accepts rewrites the earlier Door C reported). O-DC1 decided (owner, 2026-11-21) and built: a leaked private file is removed from every branch's current version at once by one commit of the App (private-space paths only, guarded move, idempotent, own removals recognised; tags and history untouched, the leak stays open until history is clean), spec §3.1, claims DC.40–DC.44, ⬜ migration `0103_v3_leak_removals.sql` NOT applied. Open: GitHub's activity API with an App token to confirm on a test account.

**Quick asks §11 audit round 1 (2026-11-13; not deployed).** ✅ code + tests, edits in place to the still-unapplied `0093` (claims L.33–L.35, L.31 wording). Asks are streamed through the gateway with one 270 s budget per action; an ask that can't finish in the time left (whole-file edits over ~23 kB, a late second call) is refused before any hold; a `max_tokens` cut-off gives a plain message; at most 4 asks running per person; balance-owed wording generic. Deployment.md/LocalSetup.md/PilotReadiness.md: any deployment serving `/edit` needs `DATABASE_URL`, `TRY_GATEWAY_URL`, a credit price and migrations through 0093 (no Gemini/LiteLLM fallback); production needs them before this branch reaches it (spec §10).

**Quick asks on the ledger (2026-11-13; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ migration `0093_v3_quick_asks.sql` NOT applied. Spec `docs/specs/v3/ledger-v3.md` §11 (claims L.29–L.32, L.16 bound). Every workspace AI action (`lib/ai.ts`) is now a `quick-ask` job paid by the asker: a hold of the call's worst case at today's price, a per-job gateway key, the call through the metered gateway, released at once when it came back normally (else the settle delay). Fails closed (no ledger, gateway, price or credit → no call); the old governor's fail-open rate limit and token budget and the Gemini/OpenAI-compatible fallback for workspace asks are removed. Out of credit: plain message + one-click "Add credit" (classic editor). Models: Sonnet 5.5 for content-generation kinds, Haiku 5.5 otherwise. Deploy order: 0093 (after 0091), then web; until then asks fail closed. Only live caller: the classic editor's AI (v2 courses); the other eight actions have no UI caller.

**Ledger audit G8 round 2 (2026-11-13; not deployed).** ✅ code + tests, edits in place to the still-unapplied `0091` (claims L.26–L.28, L.23 extended). A try run that ended normally releases its hold at once (`try_finish(job, true)`; the settle delay only after an error/abort/timeout); a refund of an already-paid overrun comes back as paid credit; the gateway journals unrecorded usage to a local file (testing VM: volume `gateway-data`) and replays it at start; month end clears a stale `ledger_problems` row. Deploy order: 0091, then web and gateway. `ledger_problems` rows are the monitoring signal `ledger` (red; monitoring round 2, 0092).

**Ledger audit G8 round 1 (2026-11-13; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ migration `0091_v3_ledger_audit_fixes.sql` NOT applied. Spec `docs/specs/v3/ledger-v3.md` (round entry, claims L.18–L.25, §10 open items). Gateway fails closed when usage can't be written (job held until recorded); try-mode holds released only after an 11-minute settle delay, small demo/pool debt no longer refuses visitors; month end nets allowance debt (shortfall to the owner), returns each lot to its funder, skips and records an ownerless course (`ledger_problems`, on /admin/credit); refunds go back to the hold's lots; same-second Stripe events; amounts rounded up at entry; extend re-checks under the lock. Open: deputy-draft opt-in (L.25, expected-failure test).

**Door F round 2: audit + hands-on re-check fixes (2026-11-12, after f280bc4; uncommitted, not deployed).** ✅ code + tests (audit 2 probes adopted; fixtures and e2e seeds now carry `sentId` like real records); ✅ browser check 23/23. M1 sign-out deletes every landed copy; M2 the unsent count includes tried sends; M3 the sign-out mark survives an answer for the sign-in being ended, and an online sign-out whose post fails signs out on the device; L1 helper frees the old build and retries on a full quota; L2 every tab clears its session notes on another window's sign-out; L3 24 px rule is min-height only. Re-check: one shared sign-out question (dialog) from every entry point, online and offline, counted from the device's store, before any "Leave site?"; iPhone/iPad always get their steps (Chrome's prompt with an iPhone identity was the cause), a failed prompt shows browser-menu steps; "Not saved yet…" for every edit while sending fails, offline Save now says offline, screen reader = visible words; storage asked when a course is first kept, note on the courses page or the offline page, courses page sends waiting changes; checkbox labels and "open the website" 24 px. Spec: offline-v3.md "Door F round 2".

**Door F round 1: audit + hands-on fixes (2026-11-12, after f2b89aa; uncommitted, not deployed).** ✅ code + tests; ✅ browser check 21/21 (two-window offline sign-out added) and the auditor's probe passing. HIGH F1 (another window kept the next person's typing as the old owner's after an offline sign-out): "can't tell" is never a yes; both editors ask `keepingSessionUser()`; the sign-out mark names the sign-in being ended; editors turn read-only at once ("Signed out: sign in to keep working…") and every Alembic window reloads into the signed-out state. MEDIUM F2: sign-out deletes kept page copies already in the course. LOWs: session notes cleared, the reload mark lifts itself, Sign out offered when courses are kept without a sign-in, Reload waits for the connection, ordered helper cache swap, typing after Reload kept, iOS in-app views told to open Safari, spec on the server session corrected (not ended offline). Hands-on: "Courses" always lists; a calm one-time storage note on the courses page; "Not saved yet: kept on this device, trying again" online, one status offline ("Kept for now" gone); sign-out asks once; signed-out menu trimmed; `alembic.recent.*` cleared (`alembic.device.user` kept, spec says why); install link steps aside for the banner; 24 px tap minimum for summaries and buttons on touch screens. Spec: offline-v3.md "Door F round 1".

**The installed app, Door F / build plan B3 (2026-11-12; on `phase5/workspace-v3`, uncommitted, not deployed).** ✅ code + tests; ✅ browser check on a local production build (13/13, `apps/web/e2e/door-f-app/check.mjs`); ⬜ real devices (Android, iPhone/iPad) and the blind items F7–F9. Spec: `docs/specs/v3/offline-v3.md` "Door F: the installed app". **Install:** manifest (id/start `/workspace`, standalone, colours, 192/512 PNG icons plain and maskable in `public/icons/`, Apple 180 + web-app tags, shortcuts "Your courses" and "Courses on this device"); Chrome reports no installability errors. "Install as an app" in the courses home's account links and the course's More menu: the browser's prompt (Chrome, Edge, Android) or short steps (iPhone/iPad; Safari 17+ on a Mac: Add to Dock); a one-time suggestion on the courses home from the third day (`lib/app-install/install.ts`, `components/app-install.tsx`). **Offline launch:** the helper is now registered and keeps the offline page from the courses home and every launch of the app, not only a course (`components/app-helpers.tsx`); a cold launch with no network lands on the offline home, now with each course's "N changes waiting" and a plain line (`lib/offline/home.ts`). **Storage:** asked again at install and first launch as the app (`ensurePersistentStorage askAgain`), a refusal said once. **Updates:** a build stamp (`next.config.ts`, `/api/app-version`); "A new version is ready. Reload / Later" only after typing pauses, never takes focus; Reload asks editors to send first and skips "Leave site?" (`lib/app-install/update.ts`; `reloadingSafely` in `send-sync.ts`, honoured by the editor). **Sign-out offline:** now works (offline page's More menu too): unsent changes counted and kept for their owner, kept courses cleared, the stored sign-in removed from the device. Owner to decide: icon artwork (the favicon's "A" for now). Web 1514 tests (+ new: install, update, home, manifest, persist, stored-session).

**Hands-on check fixes after the 2.7.1 editors (2026-11-12; on `phase5/workspace-v3`, uncommitted, not deployed).** ✅ code + tests; ✅ live check on testing (this build run locally against the testing services, owner session, test course 1, pages restored through History afterwards). **HIGH, "Two versions" of one person's own slides:** the open editor's version moved on only when its own saved text came back as a live update, a few seconds after "Saved to the course"; a Save now in between went from the version before the save that had just landed, and a whole-page kind (slides, handouts) never combines, so the course kept both. Old (since the wait-until-written of RC.13/RC.17), not the 2.7.1 kit; the study guide combines by section, so it showed only when both edits met in one section. Now the editor learns, when its save is written, the version the course holds of exactly its text (`ownLandedVersionAction`, package-ops `ownLandedVersion`: landed, or on top after both changed) and edits on from it at once (`lib/orz-editor/own-landing.ts` `sendAndConfirm`); a co-author's version brought in meanwhile is left alone. Siblings: the offline page's editor had no live updates at all (every second save there went from a stale version): same fix; text kept on this device since gets the new version too; the kept offline copy records the version (it kept the old one with the new text). Tests: `own-landing.test.ts` (slides, study guide, paged against the real version rule; the old behaviour reproduced), package-ops `own-landing.test.ts`. **Bar:** no "Saving…" or offline line beside the page's controls any more (S9; it moved the buttons ~50 px); only "Not saved to the course" (red) or "Kept for now" (browser refused storage). Offline: one compact "Offline"; Needs you, Assistant and Publish… stay in place, greyed. **Offline Save now:** finishes when the course has the text (no "Saved." toast while offline; D-144 avoided, the toast itself is still the kit's). **Go to…:** lists the open page as on screen and pages saved since the index was read (also after a reload; `lib/goto-live.ts`); headings with up to three leading spaces count; maths keeps powers and number subscripts (E = mc², H₂O). **History:** Restore says "Restoring…" at once; the page then says "Restoring…" and reads itself again until the restore is written and listed, then "Done" (or both kept). Web 1483 tests. **Audit 1 of 959f55f (no HIGH):** MEDIUM-1 a landed save re-based another tab's text kept for the same page (one record per page): now only the text this tab kept last, by this person (`rebasedKept`); LOW-2 Go to…'s session lists are per person and cleared at sign-out; LOW-3 History's waiting row is the person's own; LOW-4 the editor's newest commit never moves back to an older own save, and "stayed on top" also reads the commit when the text existed earlier; LOW-5 an online Save now that keeps failing stops after a minute ("Still sending: kept on this device"); the own-version action re-checks membership. The audit's probes adopted (`*.audit1.test.ts`); web 1489 tests.

**Onto the released editors: orz-markdown 2.7.1, orz-*-browser 1.2.0 (2026-11-12; on `phase5/workspace-v3`, uncommitted, not deployed).** ✅ code + tests. Dependencies: `apps/web` orz-mdhtml/slides/paged-browser `^1.2.0` (devDep orz-slides 1.2.0), `apps/worker` orz-markdown 2.7.1 and orz-mdhtml/slides/paged 1.2.0 (the released set; orz-site 0.1.0's ranges allow it), `packages/renderer` orz-markdown `^2.7.1` (vendored themes regenerated, `scripts/vendor-themes.mjs`); `packages/generators` stays on its 0.x carriers and orz-markdown 1.6 (the old generation path, a separate API) and the course-repo template keeps `^2.4.0` (a range, resolves to the newest). The offline worker's pinned editor script (`public/push-sw.js`) moves to orz-markdown@2.7.1's CodeMirror (integrity checked against the installed editors and the CDN). **Save words (family D-131):** the editor's status now comes from Alembic's saving through `hooks.saveStatus` (`lib/orz-editor/device-status.ts` `saveWords`): "Saved on this device" (neutral dot) through the routine wait, "Saving…", "Saved to the course" (green), "Offline: kept on this device" (amber), "Not saved to the course" (red); the editor's Save reads "Save now"; the scheduler's every status change and going off/online call `refreshSaveStatus()`. The shadow-DOM rewrite (`showKept`) and its observer are gone. S9 unchanged: the bar above the page stays quiet while all is well and the Page menu says when the page was last saved. Upstream gap: after an offline Save now the editor's own toast still says "Saved." (FC-19 gives the host no say over toasts). **Go to… (D-134):** a section calls `editor.reveal()` (the heading's range found with Go to…'s own words, `lib/headings.ts` `sectionRange`, else the editor's heading match) and then `focus()`; editors without `reveal` keep the old source-scrolling fallback; a section of the page already open no longer reloads (Go to… closes and the page shows it). **Header fold (D-130):** left on (the default): Alembic sets no caret at the start, has no header settings UI of its own (downloads edit the header on the text, not in the editor), and co-authors' header changes arrive as edits the fold follows. The `/guide` pages that describe the `{{nyml` lines and "the saving line" still read as before (guide last).

**Adapt, Suggest back, Update available, E4 (2026-11-07, design §8.6 #28–31, §10.1; on `phase5/workspace-v3`, not deployed, uncommitted).** ✅ code + tests, ⬜ migration `0079_v3_adapt_suggest.sql` NOT APPLIED anywhere. Spec `docs/specs/v3/adapt-suggest-update-v3.md` (what existed, the design, 10 owner decisions). Adapting a published v3 course into a new course of one's own was not implemented and now is: the workspace's "Adapt a published course" (by website or Alembic link; "Adapt the whole course" on a shared element's page) copies the original's published files through `planCourseImport`, credited ("Adapted from “…” by …"), its link in `.alembic/upstream.json` and `course_upstreams`/`upstream_files` (lineage by header uid). Course sharing (More menu): updates from the original (Take / Keep mine / Let the assistant combine with its cost; "removed upstream; your copy kept"; archived and licence-change notices once), Suggest back (changed published documents, note, confirmed), what was sent (withdraw), the copies of this course. Suggestions received: one Needs-you item per overlapping group (SQL, under a lock; no text in the item), Accept as the decider's own sync under the version rule credited in History, Decline with a note, Mute (owner). Tests: package-ops `upstream-v3.test.ts`, web `upstream.sql.test.ts` (PGlite), `adapt-course.test.ts`, `upstream.test.ts`. Audit round 1 (independent): no HIGH, 6 MEDIUM, 11 LOW, all fixed and probed (spec §7). Round 2 (fresh auditor): no HIGH (stop rule met); its 3 MEDIUM and 6 LOW fixed and probed. Blind round A and its re-check, and code audit rounds 3, 4 and 5 (round 5: no HIGH, stop rule met): fixed (spec §7; migrations 0080–0083 to apply on testing). Blind round 3 (P1–P5): fixed, no new migration (a page changed since the preview writes nothing; Take from the offer baseline; one choice per passage; an original's chapter in one click; pages named by title). Audit round 6 (no HIGH): fixed; migration 0085 (offer blob backfill) to apply. Blind round 4 (S1–S5 and LOWs): fixed, no migration (suggest back after a Take, v3 rename, new pages bound to the version shown, no raw source, chapter titles in page names). Spot-check fixes (T1–T3 and LOWs): suggest back sends what it lists, the pressed button alone is busy, page names in every item and History line. ⬜ Not done: ~~v3 courses on Discover (listing)~~ (built 2026-11-13, S3: `discover-v3.md`), per-file "where it's used" in the Share panel, taking figure updates, a live run on testing.

**Offline courses in the installed app, Door F stage 2 (2026-11-06, owner approved; on `phase5/workspace-v3`).** ✅ Spec `docs/specs/v3/offline-v3.md` (three independent audit rounds; round 3 no HIGH). The five most recent courses kept on the device (100 MB, asks to keep more near the limit; instructor pages only when turned on); offline, a kept course opens on `/offline` with the same editor and device saving; back online every kept change goes through the version rule as "not typed now". Every kept change records whose it is; the save route refuses a change whose owner isn't the person signed in (rounds 1–2 found mis-attribution after sign-out and through a leftover tab, both fixed). Signing out keeps unsent changes for their owner (design §7.7, owner 2026-11-06). Known limits in the spec. Web 1286 tests.

**Applying a course's waiting saves together, write batching (2026-11-06, after the load test; on `phase5/workspace-v3`).** ✅ Spec `docs/specs/v3/write-batching-v3.md` (rounds 1–5). Waiting saves of a course are built as one chain (still one commit per save, same person and trailers) and the branch moves once; reads are shared. Five independent audit rounds (fresh auditor each): round 3 and round 4 each found a HIGH in the lost/replayed-answer class that also existed in the one-by-one path (a landed save marked failed on a slow move; a replayed move meeting a push decided again on top of itself), both fixed in both paths; round 5 found no HIGH (stop rule met). Also fixed: the course-release record's waiting check read a column that doesn't exist (`committer-loop.ts`). Tests: package-ops 876, github-bridge 105, worker 55, web 1196.

**Monitoring, C9 provider-independent part (2026-11-13; on `phase5/workspace-v3`, not deployed).** ✅ code + tests (audit rounds 1 and 2 fixed 2026-11-13), ⬜ migrations `0090_v3_monitoring.sql` and `0092_v3_monitoring_release_after.sql` (after the ledger's 0091) NOT applied. Spec `docs/specs/v3/monitoring-v3.md` (claims C9.1–C9.23). Worker heartbeat + health check every 2 min (save queue, failed saves, GitHub pushes, AI charges, Publish, assistant jobs running and waiting, credit holds, ledger problems, worker age); one email to each operator (`is_admin`) when a problem begins and one when it ends (a refused address given up after 24 h); the database unreachable or refusing to record is emailed from the worker's memory; `GET /api/health` (200/503) for an outside uptime checker; operator page `/admin/health`. Owner: apply 0090 and 0092, deploy, and point an outside uptime checker at `/api/health`. Sentry stays open (provider-dependent part).

**Web push for Needs you, C8 (2026-11-05, owner approved; on `phase5/workspace-v3`, live on testing).** ✅ Spec `docs/specs/v3/web-push-v3.md`. Settings switch, service worker, migration 0078 (applied on testing), worker schedule `needs-you-push` (every 5 minutes; one per course per hour; quiet 21:00–07:00; kind and course only), the web app manifest. Checked on testing: a real Chrome profile subscribes (push address and time zone saved); a private window is told plainly that it can't. Delivered end to end 2026-11-05 22:01 UTC (a finished assistant request → one push for General Chemistry, accepted by the push service). Open: seeing it shown on the owner's phone (an iPhone needs Alembic on the home screen).

**Course type tasks and the update offer, D5/D6 (2026-11-05, owner approved; on `phase5/workspace-v3`, not yet live: needs Coursewerk's release with its update task).** ✅ code + tests. Spec `docs/specs/v3/course-type-upgrades.md` (as built), family SITE-TYPE-CONTRACT draft 14, ledger D-138. The definition may declare `tasks` (`site-type/tasks.ts`); a course records `harness` when an update job's change lands (hand-in sets it from the server's pin, the worker's `recordHarness` queues one compare-and-swap settings row) and at creation; the studio raises one Needs-you `update` item per release for the owner and deputy (*Start the update* / *Not now*); the assistant panel lists the ready-made tasks. Also: the worker's front-page test still expected the course map link that v1.0.2 removed (fixed); bring-in's account check now fails closed. Coursewerk's side: branch `site-type-tasks` (`coursewerk@ef628ff`), awaiting the owner's OK to release.

**Sources: blind round fixes (2026-11-04).** ✅ Block R passed on access rules; friction fixed in `sources-list.tsx`: in-page remove confirmation worded by kind, no sharing badge on links and books (every member sees them), a refused address stays in its field, rows stack on a phone, the two checkboxes save at once. Dismissed: names follow People's rule (display name, else the GitHub name); an expired copied download address shows the storage provider's page (60-second signed download, by design).

**Door E (b): Hand a course to my computer and back (2026-11-07, design §7.5 b; 375dd19, migration 0084 on testing).** 🔄 Live on testing; closed-loop rounds 1 and 2 fixed; blind Block H and spot-check H2 passed (2026-11-08); H2 fixes uncommitted (spec §17). Spec `docs/specs/v3/hand-out-v3.md` (decisions and owner flags in it), blind Block H in `docs/blind-critique/v3-studio-spec.md`. Owner only: the course page's "Work on it on your computer" hands it out (one zip: the course at the hand-out version, the owner's own sources beside it), the assistant pauses (`paused:handout`), every course page shows "On <name>'s computer since <day>"; Bring it back (the bring-in upload path, 100 MB, 20,000 files) checks the records with Coursewerk's own `records_check.mjs --extends` from the pinned job release, lands content by the version rule against the hand-out versions and records from the computer (content first, records last, chained queue rows), then the assistant goes on; Take it back without the computer; a later return brings page changes only, as Edited elsewhere. Queued log entries (table, tie/settle, Coursewerk's `nextRecord`) are built but have no producer yet (Alembic writes no log for people's edits until FC-16 v1). 30-day reminder and return finishing on the worker's schedules; the committer reads a commit whole after 50 reads (`apps/worker/src/adaptive-reads.ts`). Tests: package-ops `handout.test.ts`, `handout-chain.test.ts` (real Coursewerk), web `handout.sql.test.ts` (PGlite), `api/hand-back` route, worker `adaptive-reads.test.ts`. ⬜ Coursewerk's `take from Alembic`/`send to Alembic`; a live round on testing; blind Block H.

**Door E (a): Bring in a course from my computer (2026-11-04, owner request; on `phase5/workspace-v3`, deployed to testing, uncommitted for review).** ✅ The New course box's second way in (design §7.5a): a zipped course folder (at most 100 MB, the testing front door's limit) goes to `/api/bring-in`, is unpacked safely (`lib/course-zip.ts`: no way out of the folder, no links, no passwords, at most 5000 files, 200 MB unpacked, 16 MB a file, a ratio cap of 200× for a zip bomb, every entry inflated under a hard cap and checked against its CRC), checked by `planCourseImport`, and made through the one creation path (`makeCourseRepo` in package-ops, `lib/course-create.ts` shared with the New course form) with "Brought in from <name>'s computer on <date>" as the first version. Progress is streamed (sending, checking, making); a refusal lists every problem. Pages the computer marked completed (its `alembic.json` status) are only offered: a Needs-you suggestion and a note on the Overview, "Mark them completed" in one click. Tests: `course-zip.test.ts` (adversarial), `bring-in.test.ts`, `api/bring-in/route.test.ts`, package-ops `course-import`/`course-create-v3`. Live on testing: "Bring-in test" (`pkg-bring-in-test-54nqeoac`). Decision-log chain check (2026-11-15, FC-16 O6): a course whose folder holds a decision log comes in only when Coursewerk's own `records_check.mjs --root` (no `--extends`) from the pinned release passes, via `runChainCheck` as the hand-back runs it; a refusal, a log part left out, or a check that can't run makes nothing, in plain words (`bring-in.test.ts`, `handout-chain.test.ts` with real Coursewerk). Not yet live on testing. Review records too (2026-11-17, FC-16 O5): `runChainCheck` passes `--records` when the pinned release's check knows it (asked once per release by its `--help` usage line, `chainCheckChecksRecords`), so a returned or brought-in course whose review records the log binds were edited, added or are missing is refused in plain words (what's wrong, what to do); coursewerk-1.0.6 doesn't know the flag and runs as before (`coursewerk-release.records.test.ts`, fakes plus v1.0.6 and `fc16-batch` from git). Waits for Coursewerk's next release to take effect. `editsFor` now honours `unitFolders[].edits` (document > unit folder > `whole`): in the vendored type, files under `study-guide/chapters/<u>/` and `practice/chapters/<u>/` now combine by sections (`site-type/edits.test.ts`). ⬜ Not done: sources-in-the-bundle (§7.5a); Coursewerk's `send to Alembic` command.

**Workspace v3 steps 1–6 and sources on R2 (2026-11-03/04, owner requests; on `phase5/workspace-v3`, deployed to testing).** ✅ The studio shell (one bar, the page's controls in it, the outline on a rail), Go to… (⌘K) and Recent, the assistant beside the page (⌘J) with its scope chip and Needs you in the same place, the views (remembered per kind, a related page beside, Focus ⌘., Print for paged), the Overview as a course map with resume and the phone's tabs, and Assets with their descriptions (`.about.json`, family SITE-TYPE-CONTRACT draft 12; Coursewerk v1.0.1 vendored and pinned). Each step verified by blind rounds against `docs/blind-critique/v3-studio-spec.md` (rounds in `docs/blind-critique/rounds/2026-11-03-studio.md`) and a layout audit (`docs/blind-critique/tools/layout-audit.mjs`). **B4 sources on R2** ✅: the SigV4 R2 adapter, server-proxied upload (100 MB), 60-second signed opening after `source.see-file`, the server-written pointer mirror (no storage key), the Sources page, `source.remove`; checked live on testing (the VM's web env now has the R2 settings).

**Guide rewritten for workspace v3 (2026-10-29, owner request; on the branch, not deployed).** ✅ The `/guide` pages now describe only what works on the testing build, in two layers: *Start here* (`/guide/start` Quick start: your first hour; `/guide/fast-path` for experienced users) and *Everything in detail* (`courses`, `writing`, `together`, `publish`, `download`, `formats`, `try`, `coming-later`, `help`). The 0.x pages (ideas, building, anatomy, structure, permalinks, authoring, offline, share) and `guide-figures.tsx` are removed. Seven screenshots from the testing site (read-only browsing of the GenChem testing copy) are in `apps/web/public/guide/` (WebP, 288 KB total). Designed-but-not-built features (course agent, file import, figure upload in the editor, history/restore, chapter rename/move/remove, licence change, private instructor documents, downloaded-file return, installable app/offline, workshops) are on *Coming later* only. `guide.scan.test.ts` pins: every nav page exists, every `/guide…` link and image in the web app resolves, no developer or 0.x words in reader-facing text.

# Alembic Status Tracker

**Contact form with automatic sorting (2026-10-29, owner request; on `phase5/workspace-v3`, not deployed).** ✅ code + tests, ⬜ operator actions. Visitors write in at `/contact` (name, email, topic from a fixed list, message; honeypot; privacy line; `?from=` prefill; linked from the header); the server checks it, limits it per network (5/h, 20/day) and per email (3/h, 10/day) through `lib/rate-limit.ts`, and files it via the service-role `contact_submit` (backstop 30/network/day, 300/h overall). The worker's `contact-triage` schedule (every 3 min, 5 at a time) sorts new messages through `@alembic/ai-assist` (`providerFromEnv`, task `contact-triage` on the low-cost model / `AI_MODEL_FAST`) into a fixed category, urgency, one-line summary and spam flag, parsed strictly (`parseTriage`); a hard daily cap is counted in the database (`CONTACT_TRIAGE_DAILY_CAP`, default 200, never above 1000). Unsortable messages stay open and are shown unsorted. The operator reads the digest at `/admin/messages` (counts per category, grouped, Handled with note / Spam / Back to open). Claims RC.27–RC.30. **Operator actions:** apply `0062_contact_messages` before deploying the web app; give the worker `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and the AI settings (gateway or `GEMINI_API_KEY`) for sorting to run.

**GitHub App renamed (2026-10-27, owner).** "Alembic Publisher" (slug `alembic-publisher`), formerly `alembic-dev-yu`: changes in educators' repositories are signed `alembic-publisher[bot]` from now on (past changes keep the old name). `GITHUB_APP_SLUG` updated in Vercel; this commit redeploys with it.

**Blind-critique round 2026-10-26 (public surfaces, Block P) — fixes ✅ merged and deployed 2026-10-26 (`2eacfd2`…`bd16e37`, migration 0035_bc_1 applied), re-verified by a fresh blind agent (P6 FAIL → PASS; 13 PASS / 5 PARTIAL, the partials blocked by sign-in, too few listings, or owner content). **Round report: [blind-critique/rounds/2026-10-26-round-2-public.md](blind-critique/rounds/2026-10-26-round-2-public.md)** — verdicts, referee decisions, deferred findings, five owner decisions pending (demo courses, the test shared file, assessment guides in public repos vs D5, `alembic.json` naming the private repo, the dev-named bot), residue. Final pass 🔄 on branch `blindcritique/r2-final` (not merged, not deployed):**
- ✅ **H4 not-found pages without scripts.** `/p/{unknown}` and `/portal/element/{unknown}` sent 404 with an empty document (Next 16 renders a page's `notFound()` through a client error boundary — reproduced with a minimal Next app). The middleware now checks listing (the page's own anon question) on full page loads of those two routes and rewrites a definite "not listed" to the server-rendered site 404 (heading, message, Home, Discover in the HTML, status 404); in-app navigations unchecked; "listed" remembered 120 s per instance, "not listed" never; any failure falls through to the page. `lib/public-not-found.ts`. Tests: `public-not-found.test.ts`, `middleware.test.ts`, and `app/not-found.html.test.ts` (fetches real HTML; runs with `NOT_FOUND_HTML_BASE_URL` — passed against a local production build for all three not-found kinds). ⬜ After deploy: `NOT_FOUND_HTML_BASE_URL=https://alembic.orz.how pnpm --filter @alembic/web exec vitest run src/app/not-found.html.test.ts`.
- ✅ **One name: "shared file".** Discover's tab is "Shared files"; counts, the course page's list, the file page, adapt messages, the workspace paste-a-link control and the guide's visitor-facing sentences say "shared file" (was asset / element / shared element); "Assets" stays the collection name; URLs and identifiers keep "element". Discover's empty state now names the real control ("Discoverable"), not a non-existent "Share this". DecisionLog 2026-10-26 (final pass).

Round 2026-10-26 fixes (on `main`). Confirmed findings and their fixes (full typecheck + all workspace tests + web build green; `pnpm claims` unchanged from main — 200 bound, the same 21 UNBOUND, no orphan tags; the new search tests are bound to P5.A.1.r / P5.A.2.a / P5.A.2.l / P5.A.3.b):
- ✅ **P6 sign-in keeps the course.** "Sign in" on `/p/{id}`, `/portal`, `/portal/element/{id}` carries `?next=` (the adapt box, the results page, the file page); `/signin` forwards it through the GitHub round trip; `/auth/callback` accepts it only as a same-site path (`lib/safe-next.ts`: one leading "/", no "//", "/\\", "@", backslash, scheme, control characters; default `/workspace`). Closes an open redirect (`next=@evil.example`). Tests: `safe-next.test.ts` (adversarial), `auth/callback/route.test.ts`. Operator check after deploy: the Supabase redirect allow-list must accept `/auth/callback?next=…` with any query (it already did for `next=/workspace`).
- ✅ **P11 report says what happens.** The report control is a `<details>` disclosure with a plain POST form (`/portal/report` → the same server action → back to the page, outcome shown by the course; `lib/report-return.ts`), so it opens and sends with JavaScript off; with JavaScript it sends in place, and Cancel/Escape close it. It says who reads a report (the people who run Alembic, not the author), what may happen (taken off Discover), no reply, no address stored — per portal-governance.md. Database side unchanged. Tests: `report-return.test.ts`.
- ✅ **P10 past-the-end harvest pages are 404.** `/feed/courses.jsonld?page=N` and `/sitemaps/{courses,elements}-N.xml` beyond the last page answer 404, not 503 (PostgREST's 416/PGRST103 is an empty page). **P9:** shared elements now have sitemap pages too (`/sitemaps/elements-N.xml`, indexed by `/sitemap.xml`, same public read as Discover's element listing), so the machine lists agree with the visible listing. Test: `harvest-routes.test.ts`.
- ✅ **Search (P1): tiered matching** — all words → any word → a one-letter-swap typo fallback — in `supabase/migrations/0035_bc_1_search_matching.sql` (courses and elements; listability, definer, search_path, grants, signatures unchanged; two new helpers closed to the API roles). "entorpy" finds Information Entropy; "organic chemistry" no longer returns General Chemistry when an all-words course exists (it still does through the any-word fallback when none exists — e.g. on today's demo set). Tests (PGlite, fail without 0035): discovery-search / discovery-ranking / loop-r2-cor (P5.A.1.r composition extended). Spec: discovery-index.md §2 "Tiers". ⬜ **NOT APPLIED** — apply after 0034; independent of the app code (either order). Rollback: `discovery_course_matches` from 0025_loop_r1_2, `discovery_element_matches` from 0022, drop the two helpers.
- ✅ **P7 shared files.** The element page shows a real preview through the file's stable link (images, and the SVG chemical structures and plots, sized to the column with alt text; audio/video with a player) and its description — not the title again (a description that only repeats the title is not shown; "no description yet" instead). Kind ids are never shown raw: "Chemical structure", "Plot", "Video" …, falling back to the file-type registry (`lib/discovery-labels.ts`). Discover's file listing shows each file's description. Tests: `discovery-labels.test.ts`.
- ✅ **Course page "What's inside".** Each chapter links to its page on the student site (`{site}/chapters/{slug}.md.html`) when the manifest's chapters line up with the listed titles and the site is https (`lib/course-chapter-links.ts`; slugs read for an already-listed course through `cachedListedCourseChapters`, service client, one column path). The "Topics" chips are gone: they were the concept map's structural headings, and no concept map has separate topic entries (decision recorded). Test: `course-chapter-links.test.ts`.
- ✅ **One spelling: "license"** (US) across Discover filters, course pages and element pages.
- ✅ **Home (A1).** No literal "#" before the headline; the second paragraph is in educator words (versions kept, origin recorded, published as a website you own — no Git/developer/open-source framing); "Browse courses" is a primary button beside "Open your workspace". Old/new copy in DecisionLog for the owner's veto. The "#" heading motif remains on Discover, the guide and the workspace (not in this finding).
- ✅ **Not-found pages.** The site 404 offers Home and Discover and says "page or course"; `/d` message pages have a minimal header and links back (Home · Browse shared files · Discover courses); a pin that doesn't match ("@latest", a typo) says "That version link isn't available" — no "older version". Tests: `d/[docId]/route.test.ts`, `permalink-pin.test.ts`.
- ✅ **Guide (A2) and sign-in.** The Coursewerk link points at `github.com/wangyu16/orz-coursewerk` everywhere; promises softened to what exists (snapshots are named and listed, a citation file can be added; per-chapter restore from History; comparing snapshots, restoring a whole course from one, and links to a particular earlier version are "planned"); "commits"/"repositories"/"without Git"/"version control machinery" replaced with educator words. Sign-in page: "can't publish or change anything for you until you choose to connect publishing" (was "never gets access to your repositories").
- ✅ **P12 phone width and Back.** Selects are capped to their row (`select.field { max-width:100%; min-width:0 }`), so Discover fits 375px (checked with the built CSS on the round's saved Discover, course and element pages: scrollWidth 375 on all three; long citations/permalinks now wrap); the search form is keyed by the query it shows (and `autocomplete=off`), so Back/Forward shows the search and filters of the page you are on.

**Rate-limit windows (2026-10-25, P5.S.18).** CI failed P5.S.5.b just after midnight UTC: the global report cap let 30 reports through instead of 60. Cause: `rate_limit_hit` stored one row per (key, window_start), and every caller charges one key against an hourly and a daily window. In the first hour of each UTC day both windows start at midnight, so every hit counted twice and every hour+day cap was halved (reports, preview, reconcile, accessibility checks, suggestions). Fix: migration `0034_rate_limit_window_key.sql` stores the counter under `<key>#<seconds>`; regression test `rate-limit-window.sql.test.ts` fails on the old definition at any hour. Full suite 2,035 tests green.

Live view of what is done, in progress, and coming. Update this file in the
same commit as the work it tracks. Statuses: ✅ done · 🔄 partially shipped (remainder tracked in "Phase 2 deferred follow-ups") · ⬜ pending · ⏸ deferred.

**Production:** live at https://alembic.orz.how. Until the 2026-11-25 switch it ran on Vercel (project `alembic`, root `apps/web`, Node 22; Cloudflare DNS; Git auto-deploy on push to `main`) with the Fly worker; since then it runs v3 on a self-hosted VM (see "Where things stand" at the top and [Deployment.md](Deployment.md)).

> 🔴 **SECURITY — migration `0016` must be applied to production.** Found
> 2026-07-10 while designing user governance. RLS restricts rows, not columns:
> `"update own profile"` (`0001_init.sql:21`) let **any signed-in user** update
> any column of their own `profiles` row, and the anon key is in the browser by
> design. So a user could `set is_admin = true` (full `/admin` access — the
> column has existed since `0011` and `requireAdmin()` trusts it), or point
> `github_installation_id` at **another account's** GitHub App installation, at
> which point `clientForUser()` mints a token for it — commit access to someone
> else's repositories. No app code writes those columns, which is why it went
> unnoticed. `0016` revokes blanket UPDATE and re-grants only `display_name`;
> the one legitimate writer (`api/github/installed/route.ts`) moved to the
> service client. **Operator actions:** apply `0016`; ensure `SUPABASE_SECRET_KEY`
> is set on Vercel (the install callback now needs it, and fails visibly
> without it); run `supabase/tests/0016_verify_profile_grants.sql` — §3 lists
> every `is_admin` account, which is also the exposure audit.
> Design: [user-governance.md](specs/user-governance.md).

> ⚠️ **User governance (UG) — deploy order matters, in BOTH directions**
> ([user-governance.md](specs/user-governance.md) §4a). *(Subtasks are numbered
> `UG0…UG6`, not `G0…`, because `G1–G8` already names the durable editor
> guardrails below. The commit `24c1da6` predates the rename and says `G0`.)*
> **UG0 is code-before-migration** — the install callback must already use the
> service client when `0016` revokes the grant. **UG1–UG3 is
> migration-before-code** — the AI gate calls `can_use_ai()` and fails *closed*,
> so shipping it before `0017` is applied stops AI for everyone, owner included.
> Sequence: deploy UG0 → apply `0016` → apply `0017`+`0018` → deploy UG1–UG3.
>
> Disabling a user is Supabase's native ban (`auth.users.banned_until`), **not** a
> `profiles.status` column — one source of truth, nothing to drift. A JWT cannot
> be revoked, so a ban leaves a ≤1h residual window; `is_active_user()` inside
> the write RLS policies closes it with zero application call sites, which is
> also why no `requireActiveUser()` consolidation is needed. AI is off for every
> account (`ai_status='none'`) until approved; `wangyu16` is bootstrapped as
> admin + approved. Verify with `supabase/tests/0018_verify_ban_backstop.sql`.
>
> **Shipped (UG0–UG6, 2026-07-10):** migrations `0016`–`0018` applied;
> `/admin/users` (approve/withdraw the assistant, suspend/restore, audit trail in
> `admin_audit`, unpublished-course count shown before a suspension is
> confirmed); `requestAiAccessAction`; `/suspended`; the middleware ban check.
> An admin cannot suspend themselves or another admin. **Remaining operator
> action:** run `0018_verify_ban_backstop.sql` against a non-admin account —
> block `2b` must fail with *new row violates row-level security*.

**Built framework — Phases 0–7 cores complete.** Phase 7 (research ops & study readiness) core is built — M34 de-identified export, M35 admin/ops module, M36 usage dashboard + centrally-managed credits + FERPA/IRB review (M37 institution-managed mode ⏸ deferred post-pilot). Phase 6 (portal & discovery: LRMI, **cross-owner adapt + suggest-back**, searchable portal, governance) complete; Phases 2–5 cores complete. v0.1 is deployed (not yet *shipped* — 2 of 6 release criteria pending the M8.3 pilot). **Only Phase 8 (hardening & sustainability) remains** — or the pilot-readiness pass (the **scaffolding is now done**: [PilotReadiness.md](PilotReadiness.md) runbook, refreshed [Deployment.md](Deployment.md), worked [DemoContent.md](DemoContent.md), M8.1 ✅). Remaining work is operator/deployed: the **live passes** (need the AI gateway on Vercel; `SUPABASE_SECRET_KEY` + `is_admin` for `/admin`) — the AI/reconcile/adaptation flows (M18, M9.6, M20, M23, M26–M28, M31) + a structured-data-tester check for M30 — then the M8.3 pilot itself. Heavier deferrals (worker tier: PDF/foreign-import/agent-exec/one-click remediation; studio editing/local projects; M29 Zenodo DOI; M37) remain tracked below. See [LocalSetup.md](LocalSetup.md) + [GitHubAppSetup.md](GitHubAppSetup.md).

> **Current direction — self-contained editing (owner-locked, 2026-07).** Editing and viewing both live *in the files*: the workspace **hosts** the in-file editors of `.md.html` / `.slides.html` / `.paged.html` (orz-family) and **builds no editor of its own**; published pages **are** those self-contained files (thin CDN delivery — study guide ~74 KB, framework from jsDelivr, verified live 2026-07-06); every file gets a permalink. **Committed source of record (revised, 2026-07-08 — "lean-source model"):** a chapter's study guide, slides, and practice questions are each committed as lean markdown (`study-guide/`, `slides/`, `practice/` — `.md`, not `.md.html`); the self-contained `.md.html`/`.slides.html` is generated on demand, purely as the editing/viewing surface, and never itself committed. This supersedes the original plan (below, and in the specs) of `.md.html` as the committed source — the specs haven't all been updated to match yet; this line is authoritative until they are. Authoritative docs: [SteeringNote.md](SteeringNote.md), [self-contained-editing.md](specs/self-contained-editing.md), [workspace-framework.md](specs/workspace-framework.md), and the module-based [Roadmap.md](Roadmap.md) (Modules R/E/P/T/I/S/W — supersedes the phase-based plan). **Code state today:** the classic editor is **retired** (~2.2k lines removed; `/workspace/[id]` redirects to `/edit`); the local **Studio (`/studio`) is removed**, replaced by `/guide`; the workspace three-pane shell now *hosts* the in-file editors (`HostedStudyGuideEditor` for study guide + practice; `HostedSlidesEditor` for authored slide decks). The durable guardrails **G1–G8** (two-repo reference enforcement, block-ID reconcile on import, whole-package fork, single-source course metadata, AI-entitlement seam) that the earlier editor-overhaul design drove all **landed + tested**.

**Phase 5 closed-loop verification — CLOSED after round 5 (2026-10-24).** Owner ruling: round 5 is the last; no
further review round. Summary (claims registry `docs/claims/phase5.toml`, `pnpm claims`; every round's findings have a
claim, a probe that failed before and a fix of the class):
- **Round 1** (2026-10-23, deployed): claims registry; two audits — 3 HIGH, 8 MEDIUM, 9 LOW, all fixed except L2 (the
  32-bit pin hash, accepted then and closed by owner decision 1, SHA-256 pins); the integration caught 0026
  reverting a fix → the composition rule (P5.A.1.r).
- **Round 2** (2026-10-23, deployed, 0028–0029): server-owned signals, ids never reissued, a Supabase-shaped test
  database; bounded projector, dormant uids, owner-set fields, outside changes guarded (P5.B.3.f).
- **Round 3** (2026-10-24, deployed, 0030): identity as a whole-run matching; no lockout by Alembic's own commits;
  a drained, aged queue; `/d` re-verification.
- **Round 4** (2026-10-24, deployed, 0031): fork (v2, linear time, uid header), reconcile exact bytes, held-back
  changes block only their files + "Keep Alembic's version", editor saves based on what they opened, publish
  catch-up; a fair per-entry-committing drain, linear registration trigger, `/d` pins answered only with pinned bytes.
- **Owner decisions of 2026-10-24** (0032): SHA-256 pins; the automatic accessibility check, neutral when absent.
- **Round 5** (below; 0033): the final fix pass — bases from real existence, guarded 422 rebuilds in every
  repository, a held drain failure falls through, a linear fork scan, truthful "keep", a fail that sticks.

**Open, for Track C** (recorded, not fixed — none is a class (a) HIGH):
- Discovery fairness under heavy load: with ≥ 13 new multi-second entries per scheduled run, the 25 s run cannot
  give each a slice, so the newest wait one or more runs (bounded; no starvation of a single entry, r4b).
- A whole pass with a permanently failing held id advances one slice per back-off interval (≤ 1 h) until the pass
  ends and the failing ids become a scoped entry (P5.A.1.w).
- Memory for huge changed files: reconcile and the 422 rebuild hold a changed file's whole bytes (up to GitHub's
  100 MB blob limit) in memory; no streaming.
- The original publish committed binaries' base64 without an encoding flag in the store (moot since r4: the stored
  form is decided by name, P5.B.3.k/u).
- `/d`: legacy 8-hex pins on rows registered before 0027 answer 404 until an unpinned view heals the row; a pinned
  conditional request whose origin is stale answers 404 — a SHA-256-pinned `If-None-Match` could be answered 304
  without reading (possible improvement).
- Accessibility auto-check: a check skipped because the instance is busy has no retry (the next commit re-checks);
  a course with held-back outside changes stays "not checked" until they are resolved; a fail that expired under 0030
  before 0033_loop_r5_2 stays neutral until its next check; (the published site's schema.org accessibility
  now follows the server's check, P5.R.5.i).
- Editor saves: "Replace" (upload an offline-edited copy) carries no base (r4 OPEN); the block-editor fallback for
  the practice document (only when the document worker is unavailable) opens empty and its save is unchecked; a late
  acknowledgement of a timed-out hosted save can reach the file while the next save is in flight; the ms window of
  P5.B.3.m's residual; a truncated head tree still ends in a plain refusal (r3).
- "Check for outside changes": the tree fallback still reads every stored file's content to hash it (P5.S.6.d
  OPEN; a stored git-blob-sha column would remove it).
- `listing_history` cannot back-fill courses unlisted before 0030_loop_r3c_4 (research data — owner decision).
- Fork/parser: fence and H2 lines ending in a stray `\r` are not recognised (old and new code alike); the fork's
  heading rule (`/^##\s/`) is looser than the parser's (safe: it re-mints more, never less).
- A manual accessibility check does not count against the per-course `a11yAuto` bucket (its own per-user bucket).

**Phase 5 closed-loop verification — round 5, the final fix pass (2026-10-24, branch `phase5/loop-r5` on
`phase5/decisions` ef2ded8, not merged; migrations `0033_loop_r5_*` NOT applied).** One narrow audit of round 4's
changes (+ the decisions-diff audit); each finding became a claim + a probe that fails before + a fix of the class
([DecisionLog](DecisionLog.md) 2026-10-24 "Closed loop r5"). No new review round follows: the loop is closed (below).
- ✅ **HIGH (a) — an existing whitespace-only or empty concept map / assessment guide could never be saved
  (P5.B.3.p).** The editor took "is there a file" from `content.trim()` (and the edit page turned "no file" into
  ""), so such a file was opened with base "no file" and every save was refused as changed (R5-1, published and
  trial). Class fix: every editor's base is the file's real existence or a digest computed where it was read — the
  single-file documents get an `OpenedFile` (`lib/base-hash.ts`) from the page; the file editor no longer hashes its
  text; the private file editor and every collection editor use the load action's digest; the course concept map
  editor, which sent no base at all, is now based on `concepts/course.md`'s digest. (Hosted editors and the block
  editor already used server digests.)
- ✅ **MEDIUM (b) — a private-repository save rebuilt after a 422 wrote over another tab's save of the same file
  (P5.B.3.q).** The rebuild re-ran only the public synced-point guard (R5-4). Now, for every repository, the bridge
  checks that the plan's paths have the same blob ids at the new head as in the tree the first attempt was built on,
  else nothing is written; the committer never retries a refused private save (stale base → "changed since you
  opened it", otherwise "saved somewhere else at the same moment"). Different files still land; the public
  same-file case is still refused (R5-5).
- ✅ **MEDIUM (b) — a held id that kept failing stopped a whole discovery drain for good (P5.A.1.w).**
  `discovery_flush_one` returned as soon as the held retry failed, so the cursor never moved and later edits merged
  into the entry were never projected (repro `/tmp/p5r5/sql/held.test.ts`). `0033_loop_r5_1_discovery_held` records
  what is still held (one attempt, one back-off per drain) and falls through to the pass / scoped work; the pass
  reaches the course row and leaves exactly the failing ids as a scoped entry. Composition: from 0031_loop_r4b_1's
  definition, every earlier rule kept (P5.A.1.r extended).
- ✅ **LOW–MEDIUM (a) — "Keep Alembic's version" removed a file online without saying so (P5.B.3.r).** When
  Alembic has no copy (the file was added outside, or removed in Alembic) the keep deletes it; the confirmation now
  asks to *remove* it and says why, and every held-back file shows its real reason (e.g. text not saved as UTF-8,
  damaged section markers). Non-UTF-8 text (a Windows-1252 CSV) stays held back, worded truthfully: storing it as
  base64 is not consistent with the stored form, which every reader decides by the file's name.
- ✅ **LOWs.** A keep counts against the check bound like one check — refused up front at the bound, and a keep
  that went through never comes back as "checked too many times" (P5.B.3.s). An AI rewrite applied from the file
  editor now shows the applied text and is based on it; the block editor keeps its base (its sections still show
  the old text), so a later manual save is refused rather than written over the assistant's version (P5.B.3.t).
  The tree fallback reads a stored copy by its name, so a text file whose words are valid base64 is not mistaken
  for unchanged (P5.B.3.u). A clean outside change waiting behind a held-back one is refused with words that say so
  (P5.B.3.v). Hosted saves run one at a time: a save pressed again after the in-file 10 s acknowledgement wait (a
  family protocol constant) carries the base the slow first save moved forward and lands (P5.B.3.w).
- ✅ **Decisions-diff audit, LOW (b) — a failed accessibility check could be escaped by saving (P5.R.5.h).** Only
  pass/warn expire when the recorded head moves; a fail stays (badge "needs work", `fail` facet, ranked as fail, also
  on the listing row) until a newer completed check (`0033_loop_r5_2_a11y_fail_sticks`, no code change). Gap: a
  fail that already expired under 0030 stays neutral until its next check (pre-check query in the header).
- ✅ **MEDIUM (b) — the fork's fence pattern backtracked exponentially (P5.B.1.ad).** One crafted line of nested
  quote markers, spaces or tabs made `CONTAINER_FENCE` backtrack exponentially or quadratically (quote depth 26: 45 s
  per scan). Replaced by a left-to-right scan (quote markers stripped in a loop, one blank run) that a differential
  test pins to the old pattern. The regex review found the same class in three more places, all fixed: the HTML
  open-tag patterns in `fork-remint.ts` (200 KB of unclosed `<code `: 20 s), `parseStudyGuide`'s H2 pattern (6 s) and
  its tolerant block marker (53 s). Each crafted input now takes under 50 ms. Code only.
- ✅ **Decisions-diff audit, LOW (a) — the published site's accessibility metadata read the stale manifest field
  (P5.R.5.i).** It now uses the server's current check (`packages.a11y_status`); with no current check the field is
  omitted. Closes decision 2's "Open" note. Code only.
- ✅ **Decisions-diff audit, LOW (b) — "Check now" was unbounded (P5.R.5.j).** A published course's manual check
  reads every chapter through the educator's GitHub access; it now goes through a per-user bucket `a11yCheck` (10 per
  10 minutes, 60 per day, counted in Postgres), refused in plain words before any read. Code only.
- **Deploy order (round 5):** the round-5 code, `0032_decisions_1_a11y_neutral` (owner decision 2) and
  `0033_loop_r5_1_discovery_held` + `0033_loop_r5_2_a11y_fail_sticks` in any order (0033 after 0032 by file order;
  each needs 0022–0031, which production has). No new environment variable.
- **Source pins updated with the code (round 5):** P5.S.3.g (the check action's bound comes before the published
  check), P5.R.5.a (the reconcile check, shared by "keep", schedules with `userId`), P5.B.1.m/l (the test-only
  `*.testkit.ts` simulator is not web code).

**Owner decisions of 2026-10-24 (branch `phase5/decisions` on `main` 4f56f65, not merged).**
- ✅ **Decision 1 — version pins are SHA-256 (closes P5.S.L2 / round-4 security MEDIUM-2).** The `/d` pin, ETag,
  bytes-cache key, mirror check and pinned includes use `documents.content_sha256` (full 64 hex); `pinnedPermalink`
  emits only that form. Legacy 8-hex FNV pins resolve to the current version only, only when the bytes match its
  SHA-256, never `immutable`. The round-4 forge can no longer swap a pin (`permalink-forge.test.ts`). Code only, no
  migration; `source_hash` stays the registry's internal identity key ([DecisionLog](DecisionLog.md) "Owner decision
  1"). Deploy: any time.
- ✅ **Decision 2 — the accessibility badge follows an automatic check; no check is neutral (P5.R.5.a–g).** After
  every public commit (committer hook), publish and absorbed outside change, the check re-runs after the response,
  best-effort, debounced and bounded (`lib/a11y-auto.ts`, `a11y-auto-server.ts`; bucket `a11yAuto`), and records only
  while the audited head is still the recorded head. Expiry kept. Without a current check Discover shows no badge, no
  "Not checked" facet, and ranks the course neutral (accessibility term left out, rest ÷ 0.70 — migration
  **`0032_decisions_1_a11y_neutral` NOT applied**). "Check now" no longer commits into the course details. The
  publish header shows the latest result. **Deploy:** code and `0032` in either order (the UI also hides the facet
  value); `0032` needs `0022`–`0031` applied (main has them). ~~**Open:** the published site's schema.org
  accessibility still reads `manifest.accessibility`~~ ✅ loop r5 (P5.R.5.i).

**Phase 5 closed-loop verification — round 4, part B: SQL, discovery and `/d` fixes (2026-10-24, branch
`phase5/loop-r4b` on `main` 03bcb00, not merged, migrations `0031_loop_r4b_*` NOT applied).** Each finding became a
claim + a probe that fails on `03bcb00` + a fix of the class ([DecisionLog](DecisionLog.md) 2026-10-24 "Closed loop
r4, part B"). Part A (fork / reconcile / committer / editor save) runs in parallel on `phase5/loop-r4a`.
- ✅ **Security MEDIUM-1 + correctness LOW — the scheduled drain could be starved, absorbed, and held saves
  (P5.A.1.u; P5.A.1.t/s clauses bound).** The oldest entry took a drain's whole budget: a course with thousands of
  files whose owner edits its title between runs (each edit restarts its drain, its age is kept) held every
  scheduled run, so other courses' refreshes waited indefinitely (repro `/tmp/alembic-r4/r4q.test.ts`). A failing
  chunk rolled back a whole drain and absorbed every later edit of that course; and the cron drain was one
  transaction, holding every package lock / queue row it touched for up to 25 s (an owner save then waited past the
  8 s timeout). Now (`0031_loop_r4b_1`): each entry gets a slice (≤ budget/5, ≤ 2 s); entries a drain already worked
  on sort behind untouched ones (`drained_at`, round robin); each chunk is its own sub-transaction, a failing chunk is
  set aside and the rest lands, and a failing list is retried id by id; new work clears the back-off; the job runs the
  procedure `discovery_drain(25, 25 s)`, which commits after every entry. Back-off steps, "every drain", oldest-first,
  the (25, 25 s) arguments and "untouched when the lock is not taken" are now asserted.
- ✅ **Correctness MEDIUM-4 — a registration statement was quadratic in the rows it updated (P5.A.1.v).** The
  documents UPDATE trigger joined its transition tables with a nested loop (no statistics, no index): re-registering
  a 3,000-file course unchanged took 16–23 s in one statement, a 3,000-path cycle 37 s — past the 8 s timeout (repro
  `/tmp/p5r4/sql/scale.mts`). `0031_loop_r4b_2` plans that trigger with `enable_nestloop = off` (body unchanged):
  1.4–1.9 s, 154 ms per 500-row chunk, 3.1 s for the cycle under the harness.
- ✅ **Security LOW-1 (class a) — the anon-readable listing row kept "pass" after a save expired the check
  (P5.S.3.h, P5.S.17).** The r3c listing trigger was `after update of a11y_status`, which never fires for a BEFORE
  trigger's change (the expiry runs in a statement that names only `last_synced_sha`; repro
  `/tmp/alembic-r4/a11y.test.ts`). `0031_loop_r4b_3` drops the column list (the WHEN clause decides) and corrects
  stored rows; a generic catalogue test flags any `update of <col>` trigger whose column a BEFORE trigger assigns.
  Expiry semantics and the badge unchanged (owner decision pending — decided 2026-10-24, decision 2 above).
- ✅ **LOW — r3c back-fills unasserted; `listing_history` gap (P5.S.3.i, P5.S.1.h).** An upgrade test now binds both
  0030_loop_r3c_4 back-fills (checked-at head; first listing time). Documented, not closed: a course unlisted
  before 0030_loop_r3c_4 has no row to back-fill from (its next listing counts as first); research_events would
  close it but is research data — owner decision.
- ✅ **Security LOW-2 — a pinned `/d` link served bytes that were not the pinned version (P5.A.6.s).** When neither
  the origin nor the mirror hashed to the pin, the answer was the origin's other bytes (unlabelled; repro
  `/tmp/alembic-r4/pin.test.ts`). Now a 404 (`no-store`), and the row is healed. The 8-hex pin scheme is unchanged
  (owner deciding on SHA-256 pins separately). Code only.
- ✅ **Security LOW-3 — the `/d` heal could tombstone in a race and repeat failing registry reads (P5.A.6.p,
  P5.A.6.r).** The heal read the mirror's digest, then let the registration read the file again: a delete in
  between registered a null (a tombstone). Now one read; the bytes are passed explicitly. A doc whose heal failed is
  left alone for an hour (bounded gate), so anonymous views never repeat a full registry read. Code only.
- ✅ **LOW — P5.A.6.q's default cap unasserted.** Bound: by default the `/d` verification record holds ≤ 10,000.
- 🔄 **Security LOW-5 — "Check for outside changes" had no bound while its tree fallback reads every stored file
  (P5.S.6.d).** Now ≤ 10 checks / 10 min and ≤ 60 / day per user (Postgres-counted `reconcile` bucket), refused
  in plain words before any reconcile. OPEN: the tree fallback still loads every file's content to hash it — moving
  it to stored hashes is in the reconcile code part A owns this round.
- **Deploy order (round 4, part B):** code and `0031_loop_r4b_*` in either order (each file's header). After
  `0031_loop_r4b_1`, check `cron.job_run_details` for `alembic-discovery-drain` (fallback in the header).

**Phase 5 closed-loop verification — round 4, part A: fork, reconcile, committer, editor saves (2026-10-24,
branch `phase5/loop-r4a` on `main` 03bcb00, not merged; code only — no migration).** Each finding became a claim + a
probe that fails on `03bcb00` + a fix of the class ([DecisionLog](DecisionLog.md) 2026-10-24 "Closed loop r4 (part
A)"). Part B (SQL / discovery) is a parallel branch, `phase5/loop-r4b`.
- ✅ **HIGH-1 — no v2 course could be forked (P5.B.1.aa).** `forkPackage`'s final path check was v1-only, so any
  file in `assets/` or `current/` threw (probe `/tmp/p5r4/fork/p1-v2.mts`). Now dual-mode
  (`assertPathAllowedInEitherContract`; a private path is still refused by both). Siblings checked: every other
  v1-only check in package-ops is on a fixed v1-valid path (provenance, materials/adapted, study-guide, chapters).
  Test fixture: `packages/package-ops/src/__fixtures__/fork-v2/` (assets/ incl. a PNG, current/, slides/).
- ✅ **HIGH-2 — fork time was quadratic (P5.B.1.ab).** The re-mint scanned base64 binaries, and its file-link
  pattern restarted at every character of long unbroken text (40 KB base64: 4 s; the 11 MB tutorial course: 20 s;
  probes p9/p10/p12). Now only text files are read (by extension), every pattern is anchored on a literal, a file
  link is read backward from its `#blk-` fragment, inline-code matching is linear, span lookup is a binary search:
  the 11 MB course forks in ~0.2 s; bound test: 1 MB base64 + 2 MB hostile text < 1 s.
- ✅ **MEDIUM-6 — a forked orz 1.x carrier got its source's uid back on re-render (P5.B.1.ac).** The `{{nyml …
  uid:}}` source header is the uid's source of truth; `remintEmbeddedUid` now rewrites its `uid:` line too (probe
  p7-uidheader.mts).
- ✅ **MEDIUM-7 — code detection disagreed with the study-guide parser; some links were not followed (P5.B.1.z).**
  Markdown (a `.md`, or a carrier's source island) uses `parseStudyGuide`'s fence rule plus fences in lists/quotes,
  indented code and multi-line inline code; `<code>`/`<pre>` count only in HTML outside the source; a parser
  heading line is never code (so no id the publish gate counts survives a fork). Links with `?query`, a trailing
  slash, no extension, a lean `.md` name or URL-encoding follow the copy; `%40` pins are left. Deterministic in
  file order (lineage in path order; uid minter injectable). Residual: a concept-map node naming a block id shared
  by several chapters takes the first chapter's id (rule 5), whatever path the node names.
- ✅ **HIGH-3 — reconcile could store a picture as mangled text, or a large file as empty (P5.B.3.k).** Reconcile read
  every file as UTF-8 through the contents API, which inlines only ≤ 1 MB: Alembic's own PNG commit in a reconcile
  range came back as replacement-character text (R4-6), an outside change to a > 1 MB deck as "" (R4-5). Now it
  compares blob ids with the stored copy BEFORE reading (an unchanged file is never downloaded), reads exact bytes
  (the git blobs API past 1 MB), stores binaries (by name, the upload door's rule) as base64, holds back text that is
  not UTF-8, and absorbs each path by compare-and-set against the copy it read — a save landing meanwhile is kept
  (closes the r3 store-regression LOW). `SupabaseSandboxStore` compare-and-sets by `content_sha256` (the 0027
  generated column), not the content, which rode in the request URL; new `deleteFileIf`. Siblings: the bridge's
  `getFileAtRef` (chapter restore, accessibility audit) also returned "" past 1 MB — now reads whole; the restore
  decodes strictly.
- ✅ **HIGH-4 — one held-back outside change locked the course file by file (P5.B.3.l).** Every file Alembic saved
  joined the guarded range behind the held-back commit and was refused on its next save (R4-7). Now a save whose
  files are not involved commits on the head reconcile saw (the pointer still never passes the held-back change);
  only files the violations are about, or whose clean outside version is held back with them, are refused. New
  **"Keep Alembic's version"** in the "Check for outside changes" control (`keepAlembicVersionAction`): commits
  Alembic's copy of the flagged files over exactly the outside state the educator saw (a later change still
  refuses), then re-checks. The control now names only the blocked files and says the rest of the course saves; a
  private-space file in the public course is not offered (remove it where it was added).
- ✅ **MEDIUM-2/3 — a stale tab could overwrite a newer save or a just-absorbed outside fix (P5.B.3.m).** Every
  editor save (hosted study guide + slides, block editor, file editor, collection editor, an applied AI rewrite)
  sends the digest of the stored version it opened (`baseHash`; generate/load actions return it, each save returns
  the new one); `writeThrough` refuses — "This file changed since you opened it — reload to see the newer
  version", not retryable — when the stored copy moved on. The committer re-checks after reading the synced point
  and before the post-reconcile retry, so that retry is safe by construction; trial saves land by compare-and-set
  (R4-2, R4-3, R4-4). OPEN (sibling, not an editor): "Replace" (upload an offline-edited copy) carries no base,
  so it can still overwrite a save made after the download.
- ✅ **R4-1 — two tabs saving different files at the same moment: the second got a generic failure (P5.B.3.n).** A
  422 "not a fast forward" is now rebuilt on the new head once, the outside-change guard re-run.
- ✅ **MEDIUM-5 — a save made in another tab during the ~10 s publish never reached the online copy (P5.B.3.o).**
  It was a trial save (store only) after the publish snapshot. Now, once the course is recorded as published,
  every stored file that differs from the publish commits (incl. additions/deletions, both repos; not the course
  details, which `finishPublishedManifest` merges) is committed through the committer, each commit re-checking the
  store first (a newer save supersedes it). Best effort: a failure is logged; the file's next save carries it.
- ✅ **LOWs.** The single-chapter restore registers the restored file (P5.B.3.h). P5.B.1.y reworded truthfully: the
  first publish commit also writes `alembic.json` (into the new repository, before the course is published) —
  pinned by a scan to that one place.
- ✅ **Unasserted clauses bound.** P5.B.3.g (retried exactly once; refused again after reconcile; reconcile
  failure), P5.B.1.x (a > 500-row chain is ONE call — call count), P5.B.3.j (its own end-to-end test),
  P5.S.3.h (registerPackageAction sends no accessibility field — code, type and payload).
- **Deploy (round 4 part A):** code only; no migration, no new environment variable. Works with part B's
  migrations in either order.

**Phase 5 closed-loop verification — round 3, steps 4–5: correctness audit (+ the round-3 security findings)
probes and class fixes (2026-10-24, branch `phase5/loop-r3-cor` on `main` edc0d06, not merged, migrations
`0030_loop_r3c_*` NOT applied).** Each finding became a claim + a probe that fails on `edc0d06` + a fix of the class
([DecisionLog](DecisionLog.md) 2026-10-24 "Closed loop r3"). The parallel round-3 security audit's findings are
fixed here too (its later fixes build on this branch).
- ✅ **H3-1 — a uid's permalink did not follow its bytes when paths shifted, swapped or cycled in one run
  (P5.B.1.x).** Identity was resolved file by file, so a carrier whose uid's old location was still occupied (by the
  next chapter of a renumbering) was taken for a copy, and the occupant kept the location's identity: after
  inserting a chapter, ch3's permalink served ch2's bytes; a swap kept both ids in place (repros
  `/tmp/p5r3/shift.mts`, `swap.mts`). Now a run first MATCHES every live uid to the file that carries it on
  (`claimLiveUids`: the file at its old location if it still carries it; else the one file carrying it when its old
  location was deleted or given other bytes; an untouched present original keeps it — copies get fresh ids), then
  walks the ladder with those identities reserved. `documents_apply` parks every row it moves at a private temporary
  path first, so a shift/swap/cycle lands in one call under `documents_location_idx`
  (`0030_loop_r3c_1_registry_moves`), and the registry keeps every move chain in one ≤ 500-row chunk (a longer
  chain is one larger call). Kept: HIGH-A (a dormant uid never displaces) and the foreign/retired-uid rule.
  Property test: 150 random permutations/shifts/deletions of up to 10 carriers, write path then full rebuild.
- ✅ **Security HIGH-1 — a retired docId could be reclaimed by UPDATE (P5.S.16, P5.B.1.q).** The retired-id ledger
  refused a retired id on INSERT only, and the owner may update every column of its own documents rows: renaming a
  row's doc_id onto a deleted course's cited id (or a back-filled lineage target) took over its permalinks and
  adaptation count (repros `/tmp/alembic-r3/r3db.test.ts`, `r3b.test.ts`). Now one trigger function
  `refuse_identity_change` freezes every identity column for every role (documents.doc_id, packages.id,
  portal_registrations.package_id, suggestions' sender/target, sandbox_files.package_id, package_changes' package/user;
  `0030_loop_r3c_2`), and the P5.S.15 inventory treats every PK/FK column the signed-in role can update as sensitive
  by default (documents.doc_id moved from harmless to sensitive). H3-1's parking step changes path only.
- ✅ **M3-1 — a queued discovery refresh could be lost (P5.A.1.s).** A doc edit queued while a whole-package drain
  was half-way merged into the entry but kept its cursor, so the doc was never re-projected (repro
  `/tmp/p5r3/lostref.mts`); and the drain's chunks could queue into the entry being drained. Now a merge at or behind
  the cursor restarts it, and `discovery_flush_one` takes the package lock (try-only) before reading its entry
  (`0030_loop_r3c_3`).
- ✅ **M3-2 + security LOW-2 — nothing drained the queue on a schedule; no age was visible; a failing entry was
  retried on every edit-page load (P5.A.1.t).** Now: a pg_cron job `alembic-discovery-drain` (every 5 min,
  `discovery_flush_pending(25, 25 s)`, oldest first-queued first), scheduled by the migration when pg_cron is
  enabled; `discovery_pending_health()` / `discovery_pending_overdue` (service role) and an admin-page line; failures
  back off 1, 2, 4 … min (≤ 1 h) for every drain. 🔴 **OWNER ACTION:** enable pg_cron in Supabase (Database →
  Extensions) before applying `0030_loop_r3c_3`, or run the `cron.schedule(…)` line from its header afterwards.
- ✅ **Security LOW-3/4/5 — listing signals the owner could steer (P5.S.3.h, P5.S.3.i, P5.S.1.h).** The anon-readable
  listing row copied the owner-written manifest accessibility status (now the database sets it from
  `packages.a11y_status`); a "pass" survived every later save (now a check records the head it audited,
  `a11y_checked_sha`, and the status shows "not checked" once the recorded head moves); unlist + re-list refreshed
  "newly listed" (now the first listing time is kept, private `listing_history`). `0030_loop_r3c_4`; the inbox cap
  and its count race are documented, not changed (DecisionLog 2026-10-24).
- ✅ **M3-3 + security LOW-1 — `/d` re-registered from bytes that lag a save (P5.A.6.p, P5.A.6.r).** raw.githubusercontent
  serves the previous version for minutes after a commit; a `/d` view right after a save re-registered those old bytes,
  rolling the registry back (a pin on the saved version then 404'd; repro `/tmp/p5r3b/d-regress.test.ts`). And the
  service-role re-registration threw on any unknown embedded uid (`documents_foreign_doc_ids` is closed to
  service_role). Now a stale answer heals that one file from the trial mirror (`lib/permalink-heal.ts`; writes nothing
  when the row already matches it, never tombstones), through `ServiceDocumentRegistryStore` whose foreign-id check
  reads `documents` + `retired_ids` directly; a pin whose origin bytes lag is served from the mirror only when the
  mirror's bytes hash to the pin. Code only.
- ✅ **LOWs — `/d` verification record unbounded; unlabelled answer cache header (P5.A.6.q).** The record drops entries
  older than the window and holds ≤ 10,000; unlabelled answers are `private, no-store` (header = comment = test).
- ✅ **H3-2 — Alembic's own commits could lock a published course against saves, with no way out (P5.B.3.g).** Two
  tabs saving at once (or one failed pointer write) left the synced pointer behind Alembic's own commit; every later
  save of those files was then refused as "changed outside Alembic … use Check for outside changes" — a control no
  page rendered since f3ecb36 (probe `/tmp/p5r3b/cas-lockout.test.ts`). Now: the pointer advances by compare-and-set
  from the commit's parent (retried once); a refused save reconciles at once and retries when the overlapping files
  equal Alembic's stored copy, else refuses with the outside version brought in, or (held back) names the restored
  **"Check for outside changes"** control in the published-course header; reconcile absorbs and reports only real
  differences, and falls back to comparing blob SHA-1s of the head tree when GitHub's comparison can't list
  everything (`lib/repo-reader.ts`). Code only. MEDIUM-4's rule (P5.B.3.f) unchanged; its tests pass as they were.
- ✅ **LOW — compare `status` ignored (P5.B.3.j).** A "diverged"/"behind" comparison or one at GitHub's 300-file
  maximum is never trusted (`CompareIncompleteError`): the save guard refuses as unverifiable and reconcile uses the
  tree comparison.
- ✅ **L3-2 — the editor save could store a broken `alembic.json` (P5.B.1.y).** `saveFileAction` wrote it as raw text
  (invalid JSON / schema-invalid stored; every later course-details change then failed; repro
  `/tmp/p5r3a/manifest-bypass.mts`). Now the editor save refuses it in plain words and `writeThrough` refuses an
  invalid, foreign or deleted `alembic.json` before any commit (a valid whole-course upload passes); the writer scan
  resolves constants/aliases/templates; the dead `renamePackageTitle` bypass is removed.
- ✅ **M3-4 — a refused LICENSE backfill was recorded anyway, so it was never retried (P5.B.3.h).** The stored copy
  was written before the guarded commit. Now `backfillLicenseFile` commits first and records only after success
  (site publish, through `committerFor`, so it also gets H3-2's reconcile/retry); sibling fixed: the single-chapter
  restore (`restoreStudyGuideFile`) commits before writing the copy. Open: CITATION.cff never writes the stored copy
  and its error wording still names GitHub.
- ✅ **L3-1 — publishing reverted a rename made meanwhile; a half-finished publish could not be completed
  (P5.B.3.i).** The publish wrote its start-time manifest snapshot back (repro `/tmp/p5r3a/publish-race.mts`). Now
  it merges only the repository pair into the current details (`lib/publish-finish.ts`, saved online too when they
  differ) and the "already published" path finishes the manifest write + discovery flush.
- ✅ **L3-3 — fork re-mint mapped a shared block id once for all chapters and rewrote inside code (P5.B.1.z).** Now
  `fork-remint.ts`: contract block ids (`{{attrs[#blk-…]}}` in study-guide/, slides/, practice/) are re-minted per
  file; `/d/doc-SRC#blk-…` and relative `file#blk-…` links follow the copy they point into; links to uncopied or
  pinned documents are left; code fences / inline code are never rewritten; files are otherwise byte-identical.
  OPEN (owner ruling): `{#blk-…}` heading attributes are not contract ids and are copied unchanged.
- **Deploy order (round 3):** code and `0030_loop_r3c_1…4` in either order (each file's header); enable **pg_cron**
  first so `0030_loop_r3c_3` schedules the drain. No new environment variables.

**Phase 5 closed-loop verification — round 2, steps 4–5: correctness audit probes and class fixes (2026-10-23,
branch `phase5/loop-r2-cor`, built on `phase5/loop-r2-sec`, not merged, migrations `0029_loop_r2c_*` NOT applied).**
Each round-2 correctness finding became a claim + a probe that fails on `e057bde` (the security branch head) + a fix
of the class ([DecisionLog](DecisionLog.md) 2026-10-23 "Closed loop r2 (correctness)").
- ✅ **MEDIUM-2 — `/d` plain answers outlived the verification window (P5.A.6.o).** The 304 path re-verified the
  registry hash within 60 s, but a plain GET served an LRU or shared-layer copy as verified forever (repro
  `/tmp/p5r2/dstale2.mts`: a day after the file changed, warm and cold instances still served the old text under
  the old ETag). An unpinned answer now re-verifies against the current bytes at most once per 60 s per instance
  (`DocBytesCache.revalidate` hands back what it read — no second origin read); a stale registry row is served
  unlabelled, the shared-layer key is evicted (`unstable_cache` tags + `revalidateTag`) and the route re-registers
  that one file after the response (`after()`, service client, once per doc per window). Pinned answers keep the
  content-addressed cached bytes. Code only. **L-5:** P5.A.6.b's claim text now quotes the real headers.
- ✅ **MEDIUM-4 — a save could hide or revert a change made outside Alembic (P5.B.3.f).** The committer recorded
  every public commit as the synced point, even with a foreign commit in between (reconcile then never saw it), and
  a course-details save rewrote the whole `alembic.json` over an outside edit. Now the bridge
  (`createCommitOnBranch` / `commitFiles`, option `unchangedSince`) refuses — writing nothing — when the branch moved
  since the synced point and the outside change touched a file this save writes (or cannot be compared: fail closed,
  incl. GitHub's 300-file compare cap); the educator is told the course "was changed outside Alembic since your last
  save … use "Check for outside changes" first". The pointer advances (compare-and-set, `lib/synced-sha.ts`) only
  when the commit's parent IS the synced point; otherwise it stays, so reconcile still reports the outside commit
  (quarantine stays visible). Same rule for the LICENSE backfill, CITATION.cff and single-chapter restore; the
  publish baseline and reconcile stay unconditional. `syncedShaFor` throws on a read error (null would switch the
  guard off). Code only. **Residual:** after an outside commit, a later save of a file Alembic itself committed
  meanwhile is refused too (it lies after the synced point) until "Check for outside changes" runs.
- ✅ **L-3 — the publish path wrote `alembic.json` around the manifest owner (P5.B.1.w).** `mirrorManifestToSandbox`
  (`lib/github.ts`, its one caller the publish action) `putFiles`-ed the manifest: no CAS, no registration (the
  registry row went stale until a page load healed it). Removed; publish now goes through `updateManifest(store,
  null, …)` (the publish commit already carried these exact bytes). A scan test refuses any `alembic.json`
  `putFiles` outside package-ops. (Earlier Status entries naming `mirrorManifestToSandbox` are history.)
- ✅ **L-4 — offset paging under a concurrent delete (P5.B.1.p, strengthened).** `pageAll` advanced by OFFSET, so
  a row deleted between pages shifted the rest and one surviving row was skipped (a rebuild then tombstoned a live
  file). Now `pageAllKeyset`: the registry walks by `doc_id`, the trial store by `path` within each repo (private,
  then public — the old `(repo, path)` order); the walk ends on an empty page or when the remaining count is read.
  Cost: ⌈N/1000⌉ round-trips (the trial store: per repo, so 2 for a small package). Code only.
- ✅ **H-D1 — unbounded text in the projector (P5.A.1.o).** One 912 KB file description (or a course description,
  chapter list or course context) raised "string is too long for tsvector": the write survived, but every
  `discovery_rebuild()` aborted on that package. `0029_loop_r2c_1` caps every projected/indexed text (element
  description 4,000, alt text 2,000, 64 tags × 100, course title 300, description 8,000, 200 chapter titles, context
  values 200, concept map read 500 k), and the rebuild isolates each package (`discovery_rebuild_report()` lists
  failures; the rest rebuild). At the source: `0029_loop_r2c_3` CHECK constraints on `documents.description` /
  `alt_text` / `tags` (rows beyond are cut first — pre-check in the header), `REGISTRY_TEXT_LIMITS`
  (package-contract) enforced with plain wording in `setAssetMetadataAction`, and a character cap on the course
  description.
- ✅ **M-D1 — a slow projector could fail the educator's write (P5.A.1.h, strengthened).** `exception when others`
  does not catch `query_canceled`, and a package-level change re-projected every element inside the write (3,000
  elements: 3.4 s, mostly a quadratic nested-loop anti-join chosen over unanalysed rows). `0029_loop_r2c_1`: the
  stale-row delete probes the documents key per row, unchanged rows skip their tsvectors, doc-id scoping uses a
  hashed set; a change that touches no element input refreshes the course row only; a whole-package refresh of a
  live course with > 1,000 candidates refreshes the course row and queues the elements in `discovery_pending`,
  drained by `discovery_flush_package` (the owner, after the write, ≤ 1,000-element chunks, ~2 s per call) — the app
  calls it (`lib/discovery-flush.ts`) after every manifest-cache write, listing, publish, restore, rename and on the
  edit page; `query_canceled` is caught by name, queued, and turns every later refresh of that transaction into a
  queue entry. Measured (PGlite, 3,000 elements, unanalysed): rename in the write 3,597 → 49 ms (+ flush 2,118 +
  37 ms after it), description edit 2,739 → 45 ms, no-change refresh 2,929 → 256 ms, rebuild 4,055 → 572 ms,
  insert of 3,000 shared rows in one statement 2,481 → 2,387 ms.
- ✅ **L-D1 — concept map (P5.A.1.p).** A rename away by UPDATE now re-projects (the trigger watches old and new
  path); concept-map changes refresh the course row only.
- ✅ **L-D2 — concurrent refreshes (P5.A.1.q).** Per-package `pg_try_advisory_xact_lock`; the loser queues itself
  (never waits, never deadlocks); a rebuild takes none (lock-table exhaustion). Residual: the queued refresh lands
  at the next flush, not at once.
- ✅ **M-D3 — `registered_at` and the update-trigger filter: moot (P5.A.1.n).** Since `0028_loop_r2_1` the column
  cannot change on UPDATE for any role; a test proves an attempted change leaves the projection equal to a rebuild.
- ✅ **Composition (P5.A.1.r).** Every function `0029_*` redefines starts from its latest definition (`0028_1`'s
  projector, `0027`'s `documents_apply`, `0026`'s wrapper/drain, `0025_2`'s package trigger, `0022`'s concept-map
  trigger and rebuild); a test asserts the live definitions still carry r1/r1b/r2/r2c rules and every trigger.
- ✅ **HIGH-A — a dormant uid displaced a live identity (P5.B.1.s; P5.B.1.f narrowed).** A copy of a document
  (fresh id, its bytes still carrying the original's uid) re-took the original's uid on its first save after the
  original was deleted — and the copy's own permalink answered 410 (repro `uidflip`). `resolveIdentity` now adopts
  a uid that is not one of the package's LIVE identities only where it would otherwise mint a fresh id: the
  location's occupant and a hash-identified move win. Composes with the r2 retired-id ledger (a uid freed by a
  deleted package is "taken" → fresh id; `crossflip` under the harness). Sibling: `forkPackage` re-minted nothing in
  a study-guide `.md.html` carrier (it parsed the HTML as markdown) — it now re-mints the uid and every block id, in
  the source island and the rendered HTML (whole-id matches only); a study guide whose island the reader does not
  recognise (repro `forksg`) gets a fresh uid too, and cross-chapter block references now follow the new ids. Code
  only.
- ✅ **MEDIUM-1 — a registration run overwrote the owner's share/description (P5.B.1.t).** `documents_apply`'s
  upsert wrote back the values the run had read: a "Share this" or description saved meanwhile was undone (repro
  `sharerace`). `0029_loop_r2c_2_registry_apply.sql` (from 0027's definition, everything kept): on conflict with a
  LIVE row it keeps discoverable / description / tags / alt_text / registered_at and only fills a missing licence or
  lineage; a resurrected tombstone takes the run's values. The in-memory store mirrors it (`keepOwnerSet`); its
  `upsert` stays the owner's direct write.
- ✅ **MEDIUM-3 — one big statement, then N serial calls (P5.B.1.u).** A registration is written in ≤ 500-row
  `documents_apply` chunks, each with exactly the identities its rows displaced (a run that fits stays one atomic
  call); a refused chunk is split in halves (one bad row among 3,000: ≤ 25 calls instead of 3,000). Harness: worst
  statement of a 3,000-file re-registration of shared files ~1.2 s. Code only.
- ✅ **L-1 — heal reads (P5.B.1.v)** in bounded parallel (8 in flight). **L-2 — round-trip claims restated
  (P5.B.1.a/e)** as 1 + ⌈live/1000⌉ (+1 for a new uid), tested at 3,000 live rows (4, and 5 with a new uid).
- **Deploy order (round 2 combined):** see [Deployment.md](Deployment.md) "Closed loop round 2 — combined":
  pre-checks → the combined r2 code → `0028_loop_r2_1…5` → `0029_loop_r2c_1…3` in file order (`0028_4` and
  `0029_3` strictly after the code). Repro note: `/tmp/p5audit/stale.mts` (round 1) builds its store without a
  registry, so it documents the round-1 finding only (annotated in the file).

**Phase 5 closed-loop verification — round 2, steps 4–5: security audit probes and class fixes (2026-10-23,
branch `phase5/loop-r2-sec`, not merged, migrations `0028_loop_r2_*` NOT applied).** Each round-2 security finding
became a claim + a probe that fails on `d4544cc` + a fix of the class ([DecisionLog](DecisionLog.md) 2026-10-23
"Closed loop r2 (security)").
- ✅ **Improvement 1 — Supabase-shaped SQL harness (P5.S.13).** `apps/web/src/lib/discovery-pglite.ts` now lays down
  Supabase's roles (anon, authenticated, service_role BYPASSRLS, and a NON-superuser owner `supa_postgres` with
  CREATEROLE + BYPASSRLS that owns `public`, with Supabase's default privileges) and applies every migration as that
  owner, each file in a fresh session; tests run as the owner. Probe `pglite-harness.sql.test.ts`: with 0025's
  `select extensions.similarity('a','a')` removed the replay fails with 42501 (round 1's production failure), and
  the same file passes in a reused session (the fresh session is load-bearing). The replayed data directory is cached
  in `os.tmpdir()` by content hash (cold ~30 s, warm ~1 s). `track_functions` (superuser-only) is now server
  configuration set by the harness (`serverSettings`); call counts are measured as deltas inside the transaction.
- ✅ **NEW-1 — repository reads from the owner-writable manifest (P5.S.3.e).** `/d` (and so includes and element
  adaptation) fetched a published file's bytes from `manifest.publicRepo`, which the owner can PATCH: a course could
  serve another educator's repository under its own docIds and licence. `PackageRecord.repos` now carries the
  publish-recorded `public_repo` / `private_repo` (`SupabaseSandboxStore.getPackage`), and every server read/write
  goes through `lib/recorded-repo.ts`: `fetchDocBytes`, the committer (public + private), reconcile, the leak scan,
  snapshots, restore, the website, listing (`public_repo_url`/`site_url`), whole-package upload, hosted-file metadata
  and the editor header. Probes: `doc-content.recorded-repo.test.ts`, `committer.test.ts`; class:
  `recorded-repo.scan.test.ts` refuses any `publicRepo`/`privateRepo` read outside five listed files. Code only.
- ✅ **M2 residual — the a11y check audited the owner-writable mirror (P5.S.3.g).** `recheckA11yAction` now audits a
  published course's recorded public repository at its head (`lib/a11y-audit.ts`, through the educator's own GitHub
  connection; unreadable → refused, never the mirror), and only that audit is recorded as the trusted
  `a11y_status`; a trial's check updates its own manifest only. Probe `a11y-audit.test.ts`. Code only.
- ✅ **NEW-2 — forgeable recency (P5.A.1.n).** `portal_registrations.registered_at` and `documents.registered_at`
  were client-writable and projected as listed_at/updated_at (a course "registered in 2099" stayed newest).
  Migration `0028_loop_r2_1_timestamps.sql`: clamp stored future values, BEFORE triggers make both columns
  server-owned for every role, the projector clamps with `least(…, now())`, one re-projection.
- ✅ **NEW-3 — reusable ids after deletion (P5.B.1.q).** A purged package freed its docIds and its package id for
  anyone (a pinned citation could then serve someone else's bytes; a re-created package id inherited adaptations).
  Migration `0028_loop_r2_2_retired_ids.sql`: private `retired_ids` ledger fed by delete triggers (cascades
  included), back-filled from lineage and research events; inserts of a retired id refused for every role;
  `documents_foreign_doc_ids` reports retired ids as taken. App: a pin is satisfied only by a known current hash
  in `/d` and in includes (`pinSatisfied`). Siblings: **LOW-2 (P5.B.1.r)** the taken-lookup refuses a package
  the caller does not own (membership oracle closed), ≤ 500 ids.
- ✅ **NEW-4 — suggestions (P5.S.1.e).** `0028_loop_r2_3_suggestions.sql`: insert only the sender's columns and
  only `pending` with no `decided_at`; length bounds (body ≤ 20,000); ≤ 20/h per sender, ≤ 20 pending per
  sender+course, ≤ 200 pending per course (definer trigger on `rate_limit_hit`); the owner updates only status /
  decided_at. App refuses an over-long suggestion with a clear message. The sending package need not be published
  (adaptations start as trials).
- ✅ **NEW-5 — listing without the gates (P5.S.1.f)** and **LOW-1 — unlisted rows publicly readable (P5.S.1.g).**
  `0028_loop_r2_4_registrations.sql`: no API-role insert/update (owner keeps delete); read only when listable or
  by the owner. `registerPackageAction` writes through `packageTrustWriter.recordListing` (service client, owner
  verified) after its gates. **Deploy: code first.**
- ✅ **LOW-3 — definer search_path (P5.S.14).** `0028_loop_r2_5_definer_hygiene.sql` pins `search_path=''` on
  `file_portal_report(_v2)` and `rate_limit_hit`, and revokes stray update grants (research_events,
  portal_reports, rate_limit_counters). Test: every SECURITY DEFINER function has an empty search_path.
- 🔄 **LOW-4 — adaptation counts (P5.S.3.f).** A course adaptation now needs a live public file in the adapter
  (`_1`). **Open:** file-level `adapted_from`/`author` remain owner-asserted; per-user quotas not built
  (DecisionLog).
- ✅ **Improvement 2 — writable-column inventory (P5.S.15).** A test enumerates every column `authenticated` can
  insert/update and fails if any listed sensitive column (ranking, listability, recency, `/d` byte source) is
  writable without a named neutraliser, or if an unknown writable column appears.
- ✅ **LOW-5 — preview rate (P5.S.6.c)** 60 calls/min per signed-in user (`checkUserRateLimit`, shared store) and
  **M4 residual — IPv6 (P5.S.5.c)**: address-keyed limits count an IPv6 client by its /64 (`addressSubject`).
  Code only.
- **Deploy order:** see [Deployment.md](Deployment.md) "Closed loop round 2": pre-checks → r2 code → `0028_1` …
  `_5` in order (`_4` strictly after the code).

**Phase 5 closed-loop verification — round 1 integration: loops r1 + r1b merged (2026-10-23, branch
`phase5/loop-r1-integrate`, not pushed, migrations NOT applied).** `main` already carried loop r1 (security);
loop r1b (correctness/scale) is merged on top, conflicts resolved keeping both sides (the `/d` 304 is r1b's
verified-only answer with r1's cache/CDN headers; the registry store keeps r1b's `documents_apply` /
foreign-id lookup / `pageAll` and r1's Discover invalidation; the claims registry is the union by id).
Composition fixes (separate commit):

- 🔴→✅ **0026 silently reverted r1's M2 projector.** Both rounds redefined `discovery_refresh_package` from
  the same 0022 baseline; applied in file order, 0026 replaced 0025_2's version, so Discover would again have
  shown the owner-writable `manifest.accessibility` and `manifest.publicRepo` and counted throw-away trial
  adaptations (5 r1 probes failed against the merged migrations). 0026 (unapplied anywhere) now carries
  0025_2's trust rules (server `a11y_status`, recorded `public_repo`, distinct published other-educator
  adaptations) under r1b's guards and recency, and states that it requires 0025_2; listing recency follows
  the server a11y record, not the manifest field.
- ✅ **Tombstones through `documents_apply` did not invalidate the Discover cache** (r1's P5.S.8): the store's
  `apply` now calls `discoveryChanged()` when a run tombstones.
- ✅ Test seams: five r1b test files import the registry store (now reaching `server-only` via the Discover
  cache) — they mock `./discovery-cache`; r1's RPC inventory (P5.S.9) reviewed and admits 0026's
  `discovery_defer_begin/_end` (authenticated only, under the 8 s role timeout).
- ✅ **Composition probes** `apps/web/src/lib/loop-integration.sql.test.ts` (PGlite, 0001–0027 in order):
  r1b's flush runs as the owner's session under r1's grants/policies (another educator cannot write or take
  over a docId); an owner's manifest edit moves the trigger-owned `listing_changed_at`, which the owner cannot
  write; r1's service-role trust writes (publish, a11y check, archive, restore) pass r1b's triggers; the
  docId guard binds the service role too. r1b's SQL-shape conformance checks now read the live function
  definitions (pg_proc), not only 0022's text.
- Checked, nothing to change: r1b adds no research event (r1's server writer stays the only one); r1b's new
  writes to `packages` touch only `manifest` (granted); `documents_apply` is SECURITY INVOKER (RLS as the
  caller) and r1 changed no `documents` policy.

Verification (under the heavy lock): `pnpm install --frozen-lockfile`, `pnpm -r typecheck` (13 workspaces) and the web build green; vitest **154 files, 1705 tests, all passing** (`--maxWorkers=2`, one workspace at a time). `pnpm claims`: **146 claims: 124 bound, 22 UNBOUND, 0 missing** (exit 1, expected — r1 left 24 red, r1b 23, each counting the other's; P5.H.2.d stays red as the record of the superseded 0024 order, as r1 registered it).

**Combined deploy order for the round** (full text: [Deployment.md](Deployment.md) "Closed loop round 1"):
the r1 code must precede `0025_1/_2/_5`, the r1b code needs `0026`+`0027`, and `0026` needs `0025_2` — so:
(1) before: `SUPABASE_SECRET_KEY` and a non-blank `RESEARCH_EXPORT_SALT` on Vercel; `WORKER_TOKEN` on the
worker and Vercel, redeploy the worker; build the integrated web code without promoting it; run the read-only
pre-checks in the headers of `0025_loop_r1_1` and `0025_loop_r1_2` and `supabase/tests/0027_detect_cross_package_docids.sql`
(Q1–Q3; repair not run); optionally apply `0025_loop_r1_3` and `_4` early (either order with the code).
(2) one quiet window: `0025_loop_r1_1` → `_2` → (`_3`, `_4`) → `_5` → `0026_loop_r1b_discovery` →
`0027_loop_r1b_registry` (rewrites `sandbox_files` once), then promote the integrated code immediately (until
then the old code's publish/archive/restore/"List publicly" are refused and its client events dropped; saves
are unaffected). (3) after: re-run the 0027 detection, `0024_verify_report_cap.sql`, smoke-test save → `/d`
(304 on repeat), publish, archive/restore, list, accessibility check. Never apply 0026 before 0025_2, never
re-apply 0025_2 after 0026. The per-round deploy notes below are superseded by this order.

**Phase 5 closed-loop verification — round 1, step 1: claims registry (2026-10-23, branch `phase5/loop-r1`,
not merged).** The deployed Phase 5 revision (Track 0, A.1–A.4, A.6–A.7, B.1–B.3, H.1–H.2, and the owner
rulings of 2026-10-23) stated as **114 falsifiable claims** in [claims/phase5.toml](claims/phase5.toml)
(oracle per claim: invariant / conformance / scenario / probe / human). Existing tests that prove a claim
carry its id in their title (`it("[P5.A.1.b] …")` — titles only, no behaviour change; 31 test files, all
green). `pnpm claims` (`scripts/claims-check.mjs`, no deps) prints bound / UNBOUND / bound-but-missing and
exits 1 while anything is red. **Now: 90 bound, 24 UNBOUND, 0 missing (exit 1, expected).** Red by design in
this step (no new tests): the docs-drift items (0.4/0.5, ruling 1 — human/conformance), the Discover pages and
caching (A.4 404s and Adapt checks, A.6 tag cache, search rate limit), event wiring outside the helpers
(A.7f), robots.txt, the write call sites (B.1l), the upload's no-raw-URL rule (B.3d), the database report caps
(H.2c/d — tested only outside the repo), a trial file's byte-identical 404 (0.2b — only the private case is
pinned), and **ruling 2, "Share this" not offered in a trial course — not built yet**. Weak pins noted in the
registry: the one-file save test asserts ≤ 3 round-trips (measured 2), `/d`'s 1200/min and the 64 MB / 1 MB
cache limits are not asserted as numbers. The round's probes come from the auditors (next step).

**Phase 5 closed-loop verification — round 1, steps 4–5: security audit probes and class fixes (2026-10-23,
branch `phase5/loop-r1`, not merged, migrations NOT applied).** Each audit finding became a claim
(`P5.S.*` in [claims/phase5.toml](claims/phase5.toml)) and an in-repo probe that failed on the audited code,
then a fix for the whole class. Per finding (⬜ open · ✅ fixed on this branch):

- ✅ **H1** listing consent from a non-owner (P5.S.1.a–d). Migration `0025_loop_r1_1_listing_consent.sql`: registration insert/update require owning the package (`caller_owns_package`), the package owner may delete any row on it, listability/search require `r.owner_id = p.owner_id`, `owner_id` is no longer readable by anon/authenticated (column grants; it defaults to `auth.uid()` and `registerPackageAction` stops sending it), and mismatched rows are deleted (pre-check query in the header). Siblings fixed: suggestions (sender must own `from_package_id`; the inbox follows the package owner, not a registration row), `package_changes` and `ai_invocations` now require owning the named package. Probe: `apps/web/src/lib/listing-consent.sql.test.ts`. **Deploy: code first, then the migration.**

- ✅ **M1** research export not de-identified; client-inserted events (P5.S.2.a–b). Per-type `detail` allowlist (`packages/research-events/src/allowlist.ts`, exhaustive over the event enum; fail closed) applied at export (kept package/doc ids pseudonymised; URLs, repo names, logins, paths, filenames, SHAs, error text dropped) and at write time; every `research_events` insert now goes through the server-side writer (`lib/events.ts`, service client, errors swallowed; no service key → skipped). Migration `0025_loop_r1_5_research_events.sql` (not applied) drops "insert own events" and revokes insert from anon/authenticated. **Deploy order: code first, then 0025** (before 0025 client inserts still work; after, only the server writes).

- ✅ **M2** owner-writable storage / archived_at / repo / signals (P5.S.3.a–d). Migration `0025_loop_r1_2_package_trust.sql`: column grants — the API roles may insert only id/owner_id/title/manifest/review_all (a new row is always a trial) and update only title/manifest/review_all/last_synced_sha/updated_at; `storage`, `archived_at`, `public_repo`, `private_repo`, `default_branch` and the new server a11y record (`a11y_status`, `a11y_checked_at`) are written only through `lib/package-trust-writes.ts` (service client, filtered on the owner) by publish, archive/restore and the accessibility check. Discovery lists and links the publish-recorded repo (so does Adapt, which reads the listing), shows/filters/ranks on the server a11y record (no back-fill: listed courses show "not checked" until re-checked), and counts adaptations as distinct other educators with a published adapting course. `DISCOVERY_MANIFEST_FIELDS` drops `publicRepo` and `accessibility`. Probes: `package-trust.sql.test.ts`, `package-trust-writes.test.ts`. **Deploy: code first (SUPABASE_SECRET_KEY now required for publish/archive/restore), then the migration (after 0025_loop_r1_1); run its header pre-checks.** Open: the published mirror in `sandbox_files` stays owner-writable (concept-map topics and the a11y check read it).

- ✅ **M3** pinned `/d` answers cached a year at the CDN (P5.S.4.a–b). No shared cache keeps any `/d` answer longer than the 300 s takedown bound (`TAKEDOWN_BOUND_SECONDS`): pinned answers are `private` + year-long in the browser and `CDN-Cache-Control`/`Vercel-CDN-Cache-Control: max-age=300` at the CDN; live `s-maxage=240` + 60 s stale; tombstones `s-maxage=300` (spec §3, DecisionLog). Probe: `apps/web/src/lib/permalink-response.cache-bound.test.ts` (every answer kind). Sibling (integration): the course feed and sitemaps (`HARVEST_CACHE`) were `s-maxage=900, stale-while-revalidate=86400`; now 240 s + 60 s (probe `harvest-cache-bound.test.ts`).

- ✅ **M4** report caps exhaustible with junk (P5.S.5.a–b). Migration `0025_loop_r1_3_report_cap.sql`: `file_portal_report_v2` validates that the package exists and is listed (course or a shared element) before charging anything, caps per (package, reporter key) 5 / h and 10 / day — the app passes `reporterKey()`, an HMAC of the signed-in user or of the address — and charges the global 60 / h, 300 / day only for valid reports; the 0024 function now delegates to it. App: `lib/report-submit.ts` calls v2, then the 0024 function while v2 is missing. Probes: `report-cap.sql.test.ts` (also binds P5.H.2.c), `report-submit.test.ts`. **Deploy: either order.** Residual: a client rotating addresses against real listed courses can still use the global hourly cap (as before).

- ✅ **M5** unauthenticated `/api/preview` fan-out (P5.S.6.a–b). `/api/preview` now answers 401 without a session, and every `resolveWebIncludes` call is capped at 50 include fetches / 2 MB (`INCLUDE_LIMITS`); a static scan inventories the 8 entry points reaching a server fetcher and requires a session gate on each exported handler (no ungated sibling found). Probes: `apps/web/src/app/api/preview/route.test.ts`, `apps/web/src/app/include-fetch-entry-points.test.ts`.

- ✅ **L1** `/d` malformed escape → 500 (P5.S.7). The route no longer decodes the address itself; `servePermalink` decodes it after the rate limit and answers a malformed escape with the missing-doc 404. Probe: `apps/web/src/app/d/[docId]/route.test.ts` (route-level, real permalink response).

- ✅ **L3** discovery cache staleness bound (P5.S.8): comment, spec and DecisionLog now state the 120 s bound (listability re-checked only on a cache miss), and a source scan requires every listability write to call `discoveryChanged()`, which found and fixed the one gap (tombstoning a shared file did not invalidate). Integration: the scan also covers the M2 server writes (`setArchived`, `recordPublished`, `recordA11yCheck`); publishing now invalidates too.

- ✅ **L4** RPC statement timeouts (P5.S.9 ✅ — migration `0025_loop_r1_4_rpc_timeouts.sql` pins `statement_timeout` for anon (3 s) and authenticated (8 s), the roles that can execute the six anon-callable `discovery_*` functions; a function-level setting would not bound a one-statement RPC; probe `rpc-limits.sql.test.ts`; deploy: either order); `/d` query-string cache busting + view de-duplication (P5.S.10.a–b — ✅: the answer ignores the query string, and `element.viewed` is written at most once per (doc, address, hour) via `rate_limit_hit` with an in-process fallback, `lib/view-dedupe.ts`; probe `apps/web/src/app/d/[docId]/route.test.ts`); worker fails open without a token (P5.S.11 ✅ — the worker now fails closed: no/blank `WORKER_TOKEN` → `/generate` and `/health` answer 503; bearer compared in constant time; sibling fixed: a blank `RESEARCH_EXPORT_SALT` no longer yields an empty export salt).

- ✅ **Template** checkout credentials; `.git/` includes (P5.S.12.a–b): every checkout (template + repo CI) sets `persist-credentials: false`, and the template's site build reads includes through `include-guard.mjs`, which refuses any real or lexical path with a `.git` segment (any case, symlinks followed).

**Deploy order for the round (nothing applied; code and migrations are on this branch only):** (1) deploy the
loop-r1 web code with `SUPABASE_SECRET_KEY` set (publish/archive/restore and every research event now need it) and
the worker with `WORKER_TOKEN` set (it refuses requests without one); (2) run the operator pre-check queries in the
headers of `0025_loop_r1_1` and `0025_loop_r1_2`; (3) apply `0025_loop_r1_1_listing_consent` → `_2_package_trust` →
`_3_report_cap` → `_4_rpc_timeouts` → `_5_research_events`, in that order (`_3` and `_4` would also work before the
code; `_1`, `_2` and `_5` must come after it). The template change reaches each course repo on its next template update.

- ✅ **L2** 32-bit FNV pin hash forgeable — FIXED 2026-10-24 by owner decision 1: pins are the SHA-256 (`phase5/decisions`; P5.S.L2 bound).

- ✅ **Ruling 2** "Share this" hidden in a trial course (P5.R.2): the asset panel shows "Sharing is available once the course is published." instead of the Discoverable control (`canOfferShare(storage)`), and both share actions refuse to share a trial course's file.

**Phase 5 closed-loop verification — round 1, steps 4–5: correctness/scale fixes (2026-10-23, branch
`phase5/loop-r1b`, not merged, not deployed).** Ten audit findings, each a claim + a probe that failed on
`ff39af5` + a fix of the whole class ([DecisionLog](DecisionLog.md) 2026-10-23 "Closed loop r1b"). `pnpm claims`:
121 claims, 98 bound, 23 UNBOUND (all pre-existing or the security branch's), 0 missing.

| Finding | Claim | Fix | Measured |
|---|---|---|---|
| ✅ HIGH-1 stale `source_hash` | P5.B.1.m, P5.B.1.l | registration inside `writeThrough`/`updateManifest` (`PackageStore.registry`); page load compares content digests (`sandbox_files.content_sha256`); rename `movedFrom` hint; `/d` 304 only after a ≤ 60 s verification | one-file save 2 registry round-trips (unchanged); page-load check 2 content-free queries |
| ✅ HIGH-2 docId moved across packages | P5.B.1.n | uid adopted only if unused or own (one definer lookup, only for unknown uids); fork + element adapt re-mint; DB trigger refuses a `package_id` change; atomic run (`documents_apply`); memory registry keyed by docId | uid'd save 2 round-trips; new uid 3 |
| ✅ MEDIUM-3 projection rewrite cost | P5.A.1.m | 0026: fingerprint-guarded upserts, doc-scoped refresh, deferral queue (1 refresh per flush) | 333-element save: rows rewritten 333 → 1, ~230 → ~40 ms; refreshes per flush 3 → 1 |
| ✅ MEDIUM-4 publish not idempotent | P5.B.2.a/h | no `builtAt` in `build-info.json`; action-level helpers (`lib/site-publish.ts`); blob uploads ≤ 8 in flight | same course twice → 1 commit, "already up to date"; 150 → 8 concurrent |
| ✅ MEDIUM-5 rebuild loses recency | P5.A.1.i | `documents.content_changed_at`, `packages.listing_changed_at` (trigger-owned); projector derives `updated_at` | rebuild from empty: `updated_at` and quality identical |
| ✅ LOW-6 uid shapes disagreed | P5.B.1.o | one `DOC_ID_PATTERN` (`doc-[0-9a-z]{1,64}`) for registry, `/d`, cursor, builder/classifier; import refuses a malformed uid | — |
| ✅ LOW-7 paging from parsed count | P5.A.2.m | `splitPage`: next/cursor from the raw page | — |
| ✅ LOW-8 reconcile skipped `packages.manifest` | P5.B.3.e | absorbed `alembic.json` → `updateManifest` (no re-commit) → column refresh; invalid/deleted → quarantine | — |
| ✅ LOW-9 short page ended listings | P5.B.1.p | `pageAll`: exact count or empty page | — |
| ⏸ LOW-10 upload rounds | P5.B.3.b | **documented limit** (rounds = chain length, O(n²) resolves, a prev/next pair never commits) — pre-minting needs an owner decision (identity carrier for lean `.md`, or registry-before-repo) | 30-chain: 30 commits / 465 resolves; ring: 0 committed |

**Deploy (owner):** apply `0026_loop_r1b_discovery` → `0027_loop_r1b_registry` → deploy the code. 0026 is
compatible with the current code; the r1b code needs 0027. 0027 adds a stored generated column to
`sandbox_files` (one table rewrite, run in a quiet window); 0026 back-fills recency and re-projects once.
Then run the read-only checks in `supabase/tests/0027_detect_cross_package_docids.sql` (rows already moved
across packages, non-canonical ids); its repair procedure is written out but **not run**. The first workspace
visit of each package after deploy re-verifies its registry once (pre-r1b rows carry no digest). **Open:** a
pre-r1b carrier still embeds its source's uid until re-saved (harmless: it registers fresh); `/d` freshness is
per instance; concept-map edits bump course recency only through the registered `concepts/course.md`; the
two SQL-shape conformance tests scan 0022 only.

**Phase 5 Track A — discovery at scale (2026-10-23, branch `phase5/trackA-core`, not yet deployed).** Plan:
family `docs/PHASE5-ALEMBIC.md` Track A (A.1–A.4 here; A.6–A.7 on a parallel branch; A.5 after, owner Q1; A.8
waits for Track C). Spec: [discovery-index.md](specs/discovery-index.md). **Migration `0022_trackA_discovery`
must be applied before this code is deployed** (it back-fills the index itself).

- ✅ **A.1 Discovery projection.** `discovery_courses` (one row per listed course) and `discovery_elements` (one
  per shared element), derived **in the database** from the listing consent (`portal_registrations`), the
  manifest read cache, the registry and the public concept map — a rebuildable projection, never written by
  app code (Roadmap rule 3). Fields: title, description, keywords, chapter titles, concept-map topics,
  discipline/level (normalised), public course identity, licence, a11y status, chapter/element counts,
  `updated_at`, lineage (adapted from; adaptation count), plus search columns. **Fresh by triggers** on
  `portal_registrations`, `packages`, `documents` (statement-level) and the concept-map rows of
  `sandbox_files`: listing/unlisting (incl. an operator takedown), every manifest write, publish,
  archive/restore, share/unshare, asset metadata, deletes, saves, forks and element copies (the source's
  adaptation count). Best-effort: a projector error is a WARNING, never a failed save. `discovery_rebuild()`
  re-derives everything (the migration ends with it). **Boundary:** one listability predicate per scope,
  enforced by the projector, the search functions (live joins), the public read policy and CHECK
  constraints; `documents` stays owner-only. Contract side: `package-contract/src/discovery.ts` (row
  schemas, `NEVER_LISTED_SPACES`, `DISCOVERY_MANIFEST_FIELDS`, fail-closed row parsing). **Tests:** real
  Postgres via PGlite (new web devDependency `@electric-sql/pglite`; every migration applied over a Supabase
  stub): 35 projection tests (incl. the real write path: an `authenticated` owner's own RLS-scoped list/share/
  archive drives the triggers; another educator's session cannot) — each leak class (trial, archived, ARR licence, no public repo, unlisted,
  private repo, private/current space, unshared, tombstoned, trial-package share), takedown, stale-row RLS,
  no writes by `anon`/`authenticated`, freshness per trigger, best-effort, rebuild-from-empty equality — plus
  SQL ⇄ contract agreement tests. PGlite is Postgres 18 in WASM, not Supabase: it proves behaviour and SQL
  shape, not production performance. DecisionLog 2026-10-23.
- ✅ **A.2 Search in Postgres** (owner Q2). Weighted `tsvector` (A title > B keywords/chapters/topics or tags > C
  description and the rest, English stemming) + a prefix query ("titr" → Titration) + `pg_trgm` word
  similarity for typos ("chemstry"), all GIN-indexed; facet counts in SQL (courses: discipline, level,
  licence, a11y; elements: kind, artifact type = space, licence, discipline; each counted with the other
  filters applied; ≤ 50 values each); **keyset paging** on `(score, id)` with the ranking hour in the cursor
  (no OFFSET; ≤ 51 rows per call); every search re-checks listability against the live tables. Four
  `anon`-callable functions (`discovery_search_courses|elements`, `discovery_course|element_facets`); helpers
  internal. Web side: `lib/discovery-search.ts` (URL state parse/clamp, cursor codec — tampered cursors fall
  back to page one — RPC args, fail-closed row parsing). **Tests:** 28 pure (query building, cursor, no
  offset, clamping, regressed-query rows dropped) + 36 SQL (stemming, weights, prefix, typos, hostile input,
  normalised filters, facet semantics, paging walks every row once, page caps, stale rows never served for
  four course and four element cases, `anon` access, SQL shape: no OFFSET, keyset predicate, clamped limits,
  GIN indexes). Spec §2 notes the linear ranking cost (revisit at ~100k elements).
- ✅ **A.3 Ranking.** Relevance first (full-word and prefix text rank + trigram similarity), then a bounded quality
  factor `×(0.75 + 0.5 × quality)`: accessibility 0.30 (course audit; element described), open licence 0.15,
  completeness 0.20, recency 0.20 (`exp(−days/180)` against the page's hour), adaptations 0.15 (log,
  saturating at 20). Prominence, never visibility: every match stays listed. Citations: no data yet (spec §3
  leaves the slot). Formula in [discovery-index.md](specs/discovery-index.md) §3; SQL mirrored by
  `qualityScore`/`rankScore` in package-contract. **Tests:** 11 pure (weights sum to 1, each signal raises
  quality, bounds, relevance dominance) + 1 SQL ⇄ TS agreement over 1,152 input combinations + 7 SQL ordering
  tests (each signal reorders equal matches; a title match beats a much better-quality description match;
  low quality still listed).
- ✅ **A.4 Course and element pages; Discover on server search.** `/portal` is server-rendered over the index
  (`lib/discovery-search.ts` + cached reads in `lib/discovery-cache.ts`): GET search form with facet counts,
  URL state, keyset "Next page" links, works without JavaScript; cookie-less anonymous reads cached 120 s under
  the `discovery` tag, refreshed at once by `updateTag` from the educator actions that change listings
  (list/unlist, archive/restore, rename, course details, concept map, share/asset metadata, a11y check).
  **`/p/{packageId}`** (permalinks §2, now shipped): preview (outline, topics, keywords, shared elements), how
  to cite, licence, lineage (adapted from / adapted by), **Adapt with the source preselected** (pick its
  chapter and yours; `adaptFromPortalAction` now checks the source is listed *now* in the index — not the
  listing-time snapshot — and that the target chapter is the educator's own). **`/portal/element/{docId}`**:
  preview, permalink, cite, licence, lineage, "Use it in your course". Unlisted/private/trial/archived = plain
  404. **Course details** gained Subject and Level (the facets no longer rest on the "chemistry" default).
  A.6/A.7 seams used: search rate limit, `portal.searched` / `course.viewed` / `adaptation.started` (`entry`)
  events, `listListedCourses` repointed at `discovery_courses`, `COURSE_PAGES_LIVE` on (feed `@id` = course
  page, `dateModified`; sitemaps list course pages). **Removed:** `lib/shared-elements.ts` (Track 0.3's
  service-role Elements read — its leak cases are now SQL tests on the index) and the client-side
  `PortalBrowser`. Tests: citation (2), `chaptersOfManifest` (1), labels (3), feed `@id` (1), cursor page (1).
  **Open (owner):** *(a)* course adaptation still copies one chapter's sections at a time (whole-course
  fork across owners is a follow-up — `forkOwnPackageAction` is same-owner only); *(b)* the portal no longer
  has a client-side instant filter — results update on "Search" (or Enter); *(c)* a listing's
  `portal_registrations` snapshot columns are no longer read for discovery (kept, additive-only); *(d)*
  no blind-critique round has been run on the new pages yet (Track A's closing step). *(Done 2026-10-26: signed-out public round, Block P — see the top entry.)*

**Phase 5 hardening — riskless neat improvements (2026-10-23, branch `phase5/harden`, not yet deployed).**
Owner-approved small fixes from the Phase 5 surveys (family `docs/PHASE5-ALEMBIC.md`).

- ✅ **H.1 `/admin/export` is paged.** It read every `research_events` row in one query — memory grew with
  the store, and PostgREST's `max-rows` cap (1000 on Supabase) silently truncated the file. Now keyset
  `(occurred_at, id)` in batches of 1000 (`lib/research-export.ts`); each batch goes through the same
  `deidentifyEvents` and is streamed (`serializeEventBatches` in `@alembic/research-events`), byte-identical
  to the former CSV/JSON. A short page does not end the walk (only an empty one does), a non-advancing page
  is refused, the first page is read before the response (store down → 500), a later failure errors the
  stream (no silently truncated file). Tests: 12 (`research-export.test.ts`) + 2
  (`deidentify.test.ts`). The `(occurred_at, id)` index the walk uses ships in migration 0024 (below);
  without it each page is a top-N sort — correct, just slower.
- ✅ **H.2 Database-side report cap** (migration `0024_harden_report_cap`, **not applied**). The public anon
  key could insert into `portal_reports` directly, past the app's per-address limit. 0024 drops the
  "anyone can report" policy, revokes INSERT from anon/authenticated, and adds
  `file_portal_report(package, reason, reporter)` — security definer, service role only, the one insert
  path — with per-package (10 / h, 30 / day) and global (60 / h, 300 / day) caps through `rate_limit_hit`
  (0023). `reportPackageAction` keeps its per-address limit and now files through the function
  (`lib/report-submit.ts`), falling back to the session insert only on "function not found" (pre-0024);
  anonymous reporting still works (the server files it). Tests: 10 unit (`report-submit.test.ts`, incl.
  adversarial no-fallback-on-other-errors and client-controlled arguments) + 28 SQL checks in PGlite
  (migrations 0001–0024: the hole before 0024, refused direct insert/execute for anon and authenticated,
  caps, validation, idempotent re-apply, keyset predicate). Operator check:
  `supabase/tests/0024_verify_report_cap.sql`. **Deploy order:** code first, then 0024 (needs 0023 and
  `SUPABASE_SECRET_KEY`). DecisionLog 2026-10-23 (hardening).
- **Open (hardening):** *(a)* the function does not check that the package is listed (the listing source is
  moving to the discovery projection in Track A core) — the global cap bounds reports against made-up ids;
  *(b)* a flood can pause reporting for up to an hour/day (the global cap) — chosen over unbounded growth;
  *(c)* the PGlite harness lives outside the repo (no new dev dependency); the SQL checks are described above
  and the operator script covers the grants.

**Phase 5 Track A (infra) — A.6 scale infrastructure, A.7 events and harvest (2026-10-23, branch
`phase5/trackA-infra`, not yet deployed).** Plan: family `docs/PHASE5-ALEMBIC.md` Track A; the portal search
itself (A.1–A.4) is a parallel branch (`phase5/trackA-core`) and is not touched here. DecisionLog 2026-10-23.

- ✅ **A.7a Discovery event taxonomy.** `EVENT_TYPES` gains `portal.searched`, `course.viewed`,
  `element.viewed`, `adaptation.started`, `element.shared`, `element.unshared`, `portal.unregistered`,
  `portal.reported`. Their `detail` is built in ONE place, `apps/web/src/lib/discovery-events.ts`
  (no query text or filter values — only lengths, term counts and filter names; no docId, path or IP;
  closed-vocabulary tokens), and recorded after the response by `recordDiscoveryEvent`
  (`lib/record-discovery-event.ts` — **the helper the portal search and course pages call**). Anonymous
  visitors' events have no participant (`userId` optional; export column empty) and are written by the
  service client; signed-in visitors' through their own session. Fix on the way: `createEventLogger.log`
  threw on an invalid event (validation ran outside its try) — now it drops it with a warning.
  **Migration `0023_trackA_infra`** (additive, not applied): `research_events.user_id` nullable + a
  `(type, occurred_at)` index; rate-limit counters (A.6). Checked in PGlite. Tests: 9 (de-identification,
  taxonomy membership) + 3 in `research-events`.
- ✅ **A.6 `/d/{docId}` cached by source hash; rate limits.** The answer moved out of the route into
  `lib/permalink-response.ts` (the route is a thin adapter). After the rate limit and the ONE access check
  (`lib/permalink-access.ts`, unchanged): public answers carry `ETag: W/"{source_hash}"`, answer
  `If-None-Match` with **304 without reading GitHub**, pinned `@{hash}` is `immutable`, live answers are
  `public, max-age=60, s-maxage=300, stale-while-revalidate=86400` (was `max-age=60`). Bytes are cached
  per `(docId, hash)` (`lib/doc-bytes-cache.ts`: in-process LRU ≤ 64 MB, plus Next's data cache for files
  ≤ 1 MB via `lib/next-doc-bytes-layer.ts`; concurrent misses share one read) — **GitHub is read once per
  file version, not per view**. Only bytes that hash to the registry's hash are cached or labelled; when
  the repo is ahead of the registry (direct commit, reconcile not yet run) the file is served the old way
  (no ETag, `max-age=60`, uncached) — so a pin can never be cached `immutable` with another version's
  bytes. **Owner-only answers are untouched by all of it:** `private, no-store`, no ETag, no 304, no CORS,
  no server cache. 404s are now `no-store` (an owner never meets a CDN-cached 404 for their own private
  file). **Rate limits** (`lib/rate-limit.ts`, door `lib/rate-limit-server.ts`): anonymous reports 5 / 10
  min and 20 / day per address (Postgres `rate_limit_hit`, migration 0023, in-process fallback); `/d`
  1200 / min and search 120 / min per address in process; keys are an HMAC of the address (none stored);
  a 429 is `no-store` with `Retry-After`. **Pins stay on the 32-bit FNV hash** (Track B open item *c*):
  deferred to the version store R3 with reasons — DecisionLog 2026-10-23 #4. Tests: 15 adversarial
  (`permalink-response.adversarial.test.ts`: private/trial never publicly cacheable for anonymous,
  stranger or owner, with or without `If-None-Match`/`*`/pins; a hidden file's 404 byte-identical to a
  missing one's; cached-then-made-private; package back to trial; rate limit before lookup), 11 cache,
  9 rate-limit.
- ✅ **A.7b Events wired outside the portal search UI.** `/d` records `element.viewed` per public
  DOCUMENT answered by the origin (200 or 304; not per embedded figure, not CDN hits, never owner-only
  reads); anonymous reports `portal.reported` (+ the rate limit above); "share this" / asset metadata
  `element.shared` / `element.unshared` only when the flag really flips; unlisting `portal.unregistered`
  (`reason: owner`, or `archived` when archiving removed a listing); the four adapt actions
  `adaptation.started` at the attempt (fork, chapter, portal, element — the element's source package is
  not known yet and its docId is never logged). **Left for Track A core** (portal page / search / course
  pages, not touched here): `portal.searched` and `course.viewed` — call `recordDiscoveryEvent` (usage in
  its header comment) and `checkRateLimit("search", await headers())`.
- ✅ **A.7c Harvest without the portal** (goal.md §6). `/feed/courses.jsonld[?page=N]`: every listed course
  as a schema.org `DataFeed` of the SAME LRMI `LearningResource` records the published pages embed
  (`learningResource()`), 100 per page, paged by HTTP `Link` (first/prev/next/last), CORS open,
  CDN-cached 15 min + stale-while-revalidate. `/sitemap.xml` (an index → `/sitemaps/static.xml`, and
  `/sitemaps/courses-{n}.xml` per 10 000 courses) and `/robots.txt` (public pages, `/d` and the feed
  crawlable; workspace/admin/api/auth not). Reads through a cookie-less anon client
  (`lib/supabase/public.ts`), so the answers are the same for everyone. **Seams for Track A core:**
  `listListedCourses` (`lib/listed-courses.ts`) is the ONE data read — today `portal_registrations`,
  repoint it at the discovery projection (A.1); course URLs enter the sitemap only when
  `COURSE_PAGES_LIVE` is flipped in the commit that adds `/p/{packageId}` (A.4) — a sitemap may only list
  its own host, so until then course records travel in the feed, pointing at each course's Pages site.
  Tests: 6 (`listed-courses.test.ts`).
- **Open (A.6/A.7):** *(a)* "cached discover pages, revalidated on listing changes" is the portal page's
  job (A-core branch) — not done here; ~~*(b)* the report limit binds the app only~~ ✅ database-side cap,
  migration 0024 (Phase 5 hardening H.2, not applied yet); *(c)* the in-process `/d` and search limits are per server instance (soft);
  *(d)* CDN copies of a public file can outlive its turning private/trial by ≤ 5 min (`s-maxage`),
  origin answers change at once; ~~*(e)* `/admin/export` reads every research event unpaged~~ ✅ paged (Phase 5 hardening H.1); *(f)* pins on the 32-bit hash until R3;
  *(g)* migration 0023 not applied — until then anonymous discovery events are dropped and the report
  limit is per instance.

**Phase 5 Track B — GitHub bridge & Pages publishing: keep, strengthen (2026-10-23, branch `phase5/trackB`;
✅ deployed 2026-10-23 with Track 0/A/hardening: web `2a800a1` on Vercel, worker redeployed on Fly).** Plan: family `docs/PHASE5-ALEMBIC.md` Track B; B.4–B.6 wait for the orz release wave.

- ✅ **B.1 Incremental registry** (scale audit queued item 1). Writes register **only the files they touched**
  (`registerChangedFiles` in `package-ops`; web door `registerChanges` in `lib/register.ts`) — all eight write
  call sites (collection ×6, term ×2) pass their change set; reconcile registers its diff (≤ 50 paths; a
  larger foreign commit takes one full rebuild); the page-load fast path registers just the path
  difference. Populate keeps the **full** rebuild (its read stays full — hashes and uids come from bytes),
  which now resolves identity in memory against one read of the **live** rows and bulk-writes only the rows
  that changed. **Measured** (fake store billing one round-trip per call / per 1000-row page, 333-file
  package, `document-registry.batch.test.ts`): one-file save **668 → 2** round-trips and no content read;
  rename ≤ 4; unchanged rebuild **668 → 2** (zero writes); first registration of 333 files **3**.
  **Correctness fix found on the way:** the duplicate-content tiebreaker that `package-contract-v2.md` §2
  said the rebuild implemented **did not exist** — a second byte-identical file took the first one's docId
  and the two flapped on every rebuild (and the page-load path check could never settle). Now implemented in
  both paths. Tombstones stay forever (410), but no longer ride along on writes (`listLiveByPackage`, served
  by the partial location index); registry paging gained a `doc_id` tiebreak for stable pages. Rename no
  longer reads the whole package. **Migration `0021_trackB_documents_hash_idx`** (optional, additive):
  `(package_id, source_hash) where not tombstoned` for `getByContentHash`; no `adapted_from` index (no query
  uses it). DecisionLog 2026-10-23.
- ✅ **B.2 Publish robustness.** `github-bridge`: every request retries GitHub **5xx and rate limits** with
  backoff, honoring `Retry-After` and the primary-limit reset (gives up at once when GitHub asks for more
  than 60 s); 5xx / dropped connections are replayed **only for idempotent requests** (reads, ref updates
  to a fixed sha, blob/tree/commit objects) — never repo/ref/tag/Pages creation; a plain 403 (permissions)
  is never retried. **Installation-token refresh:** `installationTokenSource` reuses the one-hour token,
  mints a new one 5 min before expiry, and a 401 refreshes once and retries (`clientForInstallation` uses
  it). **Idempotent publish:** `publishToBranch` compares the new tree with the live one and makes **no
  commit** when the site is unchanged (`unchanged: true`); `createCommitOnBranch` makes no empty commits;
  a concurrently created Pages branch (422) is overwritten instead of failing. **Partial-failure report**
  (`lib/publish-report.ts`): slides and practice questions that could not be built were still silently
  dropped (only chapters were reported) — now every missing piece is named by chapter, plus figures that
  could not be copied and "already up to date"; failures say in educator words whether GitHub was busy,
  unreachable or no longer permitted, and that **the live site has not changed** (it switches over in one
  step at the end). The Pages-setup hint lost "branch"/"repo". Tests: 17 against a stateful fake GitHub
  (`robustness.test.ts`), 7 for the wording (no Git words, no GitHub text).
- ✅ **B.3 Permalinks, not raw GitHub.** `livePermalink(docId, origin?)` / `pinnedPermalink(docId, version,
  origin?)` now emit `/d/{docId}[@{version}]` and refuse a path (fail-closed); `classifyReference` knows `/d/`
  (permalinks §7 closed). The only caller — the whole-package upload's `../` fallback — **was committing raw
  `raw.githubusercontent.com` URLs into educators' documents**; it now resolves through the registry, and
  documents linking to other documents of the same upload are committed **in rounds**
  (`lib/populate-rounds.ts`, 6 tests) so each can link to the other's permalink; a cycle or a broken link is
  reported as before. **Reconcile:** the private repo is never reconciled (public-only by design); four new
  adversarial tests pin that a public reconcile cannot delete, overwrite or register anything private.
  **Open (owner):** *(a)* a never-synced package's first reconcile records the head as its baseline without
  absorbing anything (the client returns no diff for a null base; its comment promised "reconcile all" — now
  corrected); *(b)* GitHub's compare lists at most 300 files, so a larger foreign change is absorbed only in
  part; *(c)* the registry's `sourceHash` (and `/d/…@{version}` pins, served `immutable`) is a 32-bit FNV
  hash — fine for identity at course scale, weak as an immutable version pin.

**Phase 5 Track 0 — security and hygiene (2026-10-23, branch `phase5/track0`).** The first track of the
Phase 5 revision plan (family `docs/PHASE5-ALEMBIC.md`). Committed locally, **not pushed** (a push to `main`
deploys production; the owner says when).
- **0.1 D-39 — server-side Markdown can no longer read local files.** `packages/renderer` moved from
  orz-markdown `^1.6.0` to **`^2.4.0`**. Kit 1.x resolved `{{md path}}` / `{{markdown path}}` /
  `{{md-include path}}` from `process.cwd()` when no env was given, so a study guide containing
  `{{md /etc/hosts}}` or `{{md ../.env}}` rendered the server's file into the preview, the export and the
  published site. Kit 2.x makes file includes opt-in; every renderer render now goes through one function,
  `renderMarkdown` (`packages/renderer/src/markdown.ts`), with a fresh empty env (no `markdownBasePath`, no
  `readFile`). URL includes are unchanged: `prepareSources` with `allowedHosts` + the guarded fetcher
  (`apps/web/src/lib/resolve-includes.ts`). The kit ships its own types, so the ambient `orz.d.ts` is gone.
  **Themes:** `theme-css.ts` is now *generated* from the installed kit's `themes/*.css` by
  `scripts/vendor-themes.mjs` (replaces `vendor-light-theme.mjs`), and `theme-css.test.ts` fails when it
  drifts — the dark-elegant and light-academic looks follow kit 2.4 (D-45: chart/diagram tokens, inline
  images in links/lists/cells, revised theme CSS). **Worker:** `packages/generators` keeps orz-mdhtml 0.9 /
  orz-slides 0.8 / orz-paged 0.7 (kit 1.6; the port is Track C.1); both kit versions coexist under pnpm. Its
  `build*Html` entry points render in the reader's browser, but kit 1.6 is loaded in the worker process, so
  `no-file-includes.ts` re-registers the three include aliases on kit 1.6's global registry to render
  nothing (defence in depth; remove with kit 1.x). **Template build:** the public template's standalone
  site build (`templates/public-repo/.alembic/build/`) had never been committed — the root `.gitignore`'s
  `build/` swallowed it, so `GitHubAppSetup.md` pointed at a directory that only existed on the owner's
  machine. It is now committed (a `.gitignore` exception), on `orz-markdown ^2.4.0`, renders with
  `markdownBasePath` = the file's folder and `markdownIncludeRoot` = the repo (includes stay inside the
  checkout), and reads `practice/*.md` instead of the v1 `materials/worksheets/` (still listed as a
  fallback). Tests: renderer `markdown.adversarial.test.ts` (absolute, `../`, `./../` and `/etc/hosts`
  through every render entry point), generators `no-file-includes.adversarial.test.ts` (fails without the
  guard), `theme-css.test.ts`. **Operator actions:** redeploy **web and worker** (the worker's lockfile
  changed — `fly deploy` from the repo root); copy the new `.alembic/build/` into the
  `alembic-public-template` repo on GitHub (existing package repos keep their old manual-only copy).
- **0.2 S1 — a trial course's permalinks are owner-only.** `/d/{docId}` served the public-space files of
  *trial* (unpublished, sandbox) packages to anyone holding the docId, contrary to permalinks spec §3
  ("private / trial / unpublished … with owner/access checks"). The access decision now lives in one
  module, `apps/web/src/lib/permalink-access.ts`, used by the route and by server-side includes: published
  public files → anyone; private-repo files and **every file of a trial package** → the owner's own session
  only (RLS proves ownership), everyone else the same 404 as a missing doc. Owner-only answers are now sent
  `private, no-store` without CORS (private files were `public, max-age=60` before — a shared cache could
  have kept one). **Includes** (`{{md-include https://…/d/…}}`, preview and the hosted editor's include
  bridge) resolve permalinks in-process through the same check with the educator's session — so an owner's
  own trial includes keep working — and never resolve a private-repo file, even for its owner (an include
  can land in a public artifact). **Adapting a shared element** (`adaptElementAction`) refuses a trial
  package's file unless the educator owns it. Tests: `permalink-access.adversarial.test.ts` (anonymous,
  signed-in stranger, owner, no service key, includes, tombstone, malformed ids, orphan rows). *Open for the
  owner:* "Share this" is still offered in a trial course; the file becomes visible to others only once the
  course is published.
- **0.3 S2 — Discover's Elements list shows only shared public files of published, active courses.** It
  listed every `discoverable` row, including files of archived packages and of trial packages (whose
  permalinks are now owner-only). `apps/web/src/lib/shared-elements.ts` filters in the query (inner join on
  `packages`: `storage = 'github'`, `archived_at is null`; `repo = 'public'`; spaces `private`/`current`
  excluded; not tombstoned) and again over the returned rows (`isListableElement`), and reads the package
  title in the same query (one round trip instead of two). Still capped at 200, still newest first —
  search, paging and ranking are Track A. Tests: `shared-elements.adversarial.test.ts` (each leak class,
  a query that forgot its filters, the filters sent, a query error).
- **0.4 Docs drift (no orz-format changes).** [SteeringNote.md](SteeringNote.md): the "302 to Pages"
  resolution and the "`.md.html` is the source of record" passages carry dated *superseded* notes (lean
  `.md` permanent; `/d/{docId}` served by Alembic), and §5 names the real write seam. [DecisionLog.md](DecisionLog.md):
  deferred item E3 is marked resolved by the 2026-08-28 ruling. **Portkey → LiteLLM** in the operator list
  above, [Deployment.md](Deployment.md), `.env.example`, [data-handling-review.md](specs/data-handling-review.md)
  and [ai-architecture.md](specs/ai-architecture.md) (historical log entries keep their wording).
  [Deployment.md](Deployment.md): the worker is described as what it is (file generation for the in-file
  editors, §7 new: `fly deploy`, `WORKER_URL`/`WORKER_TOKEN`, redeploy on lockfile changes), the smoke test
  uses today's words (course, study guide, practice, Discover), and `SUPABASE_SECRET_KEY`'s public reads are
  named. data-handling-review records that three registry reads use the service role (resolver, Elements,
  adapt) against its "exclusively admin" invariant — Track A.1 is meant to replace them.
  [user-governance.md](specs/user-governance.md): stale `file.ts:NN` references replaced by symbol names; the
  "`orz-host-ai` bridge is not wired" line corrected (wired for study guides and slides, operations offered
  only to approved accounts). [goal.md](goal.md): the orz-markdown v1.3.1 cite. **D-33 wording:**
  "self-contained" → "self-editing" where it positions orz files (goal.md, the `/guide/ideas` and
  `/guide/offline` pages, Quickstart, SteeringNote, the self-contained-editing spec's title and table; the
  spec keeps its file name; historical log entries, code identifiers and the skills — Track C.6 — are left).
  D-32: README lists all eleven packages; the blind-critique rounds README acknowledges the partial public
  round. *Not changed — needs the owner:* `CLAUDE.md` still says Studio is "slated for removal" (it was
  removed 2026-07-04) and rule 3 names `packageOps(store, packageId)` as the write path (the seam is
  `writeThrough`/`updateManifest`, storage-and-write-paths.md); a proposed wording is with the owner.
- **0.5 Stale comments.** `hosted-carrier.ts` said a save persists the `rendered` bytes — the host decides
  (chapter documents keep only the lean source; collection documents the bytes). `validateProject`'s header
  lists check 0 (skeleton files) and the v2 `assets/` folder (its check-3 wording had already been fixed,
  so the 2026-08-28 referral below is closed). `committer.ts` no longer says callers are still being moved
  off `syncFilesToGitHub`: those helpers are gone (also closing that referral). **Left for the owner** (zero
  callers outside their own package and tests, but deliberately kept or tied to the longevity promise):
  `buildSite` (`packages/renderer/src/site.ts`, superseded by `buildCourseSite`), `extractMdHtml` /
  `extractSlides` (legacy-island readers; Track C.1 retires the island). The `mirrorManifestToSandbox`
  doc-comment referral stands: four actions still write `packages.manifest` directly, so it needs a
  write-path look, not a comment edit.

**Wave 4 / T42 — doc coherence pass (2026-08-28).** Docs-only sweep after the storage/write-path waves
(the CLAUDE.md "after each phase, run a coherence pass" rule). Corrected: the Waves-2–3 test count
(**1081**, not 1048 — re-counted at commit `851bcef`); "Implementation not started" and "Fixes not yet
applied" on the two 2026-08-28 planning entries (both were complete the same day); the pending-operator
list now carries **`0020_staging_bucket`** (owner/service-role privileges, migration-before-code, 24h
sweep). Four historical entries that described now-changed behavior got dated *superseded* pointers rather
than rewrites (the 2026-07-14 populate/pristine entry, the 2026-07-09 slides-seeding entry, the
`welcomeChapter()` seed invariant, the two `mirrorManifestToSandbox` entries). Sub-module rows updated:
**12.4** bulk upload 🔄 → ✅, **11.0e** validator gains the `severity` field + warning downgrade.
[Deployment.md](Deployment.md) gained the full migration list, the special-handling table, and the staging
bucket's TTL contract; [LocalSetup.md](LocalSetup.md) points at it. [DecisionLog.md](DecisionLog.md) gained
one entry for the four rulings made during execution (fail-loudly refusal, slots-as-shipped, validator
downgrade, plan-diff gate).
**Spec cross-check (14 specs read in full against code).** Corrected: the **committed-source format** —
`package-contract-v2` §1/§7 and `package-layout` still said `.md.html`/`.slides.html` per chapter, which
the educator-version-contract had already dropped in favor of permanent lean `.md` (code: all five slots
are `.md`); **write ordering** — `collections-framework` CF2, `package-lifecycle` (rename) and
`workspace-collections` still described store-first + trailing/best-effort commit, and
`forward-compatibility` named the `packageOps()` *object* as the seam (it has zero callers; the seam is
`writeThrough`/`updateManifest`); **the closed-set guardrail** in `forward-compatibility` still named the
v1 layers rather than the v2 spaces the code stamps; **the permalink resolver** —
`permalinks-and-registration` §3 and `self-contained-editing` §7 both specified a 302 redirect to GitHub
Pages, which the shipped resolver deliberately rejects (raw.githubusercontent serves `text/plain` +
nosniff, so a self-contained page would show as source); **the gateway** — `ai-architecture` still handed
readers a Portkey recipe as "the primary recipe" and listed BYO keys, both superseded (also fixed in
Deployment/PilotReadiness); **the category rail** in `workspace-framework`, removed in code; **slides as
derived-from-blocks** across `carriers-and-assets` §1/§3/§4, reversed on 2026-07-09; plus stale seeding
claims (`workspace-collections`, `course-structure`), two "not yet built"/"not started" status headers on
substantially-shipped specs (`self-contained-editing`, `workspace-collections`), `changeKind`/§5 marked
DORMANT in `permalinks-and-registration`, `/p/{packageId}` marked PLANNED (no such route), and
"block IDs never rewritten" corrected to "a well-formed existing id is preserved" (saves mint ids for
anonymous blocks and re-mint malformed ones). `upload-contract` H3 was missing `current/` and
`provenance/` from its recognized-space list and H8 pinned a stale orz-slides version — both corrected
against code.
**Findings referred out (not fixed here — code, not docs):**
`validateProject`'s own header comment (`packages/package-contract/src/validate.ts:163-165`) still
describes check 3 as a plain existence requirement, contradicting the warning behavior 70 lines below; and
`syncFilesToGitHub`/`syncPrivateFilesToGitHub` (`apps/web/src/lib/github.ts:124,150`) now have **zero**
callers and are dead exports; `mirrorManifestToSandbox`'s own doc comment
(`apps/web/src/lib/github.ts:174-184`) still tells the reader that *any* direct `packages.manifest` writer
MUST call it, which is true only for the one exempt path; `livePermalink()`/`pinnedPermalink()`
(`packages/package-contract/src/assets.ts`) still emit raw-GitHub URLs even though the `/d/{docId}`
resolver they were waiting on has shipped; and `forkPackage` (`packages/package-ops/src/adaptation.ts`)
still seeds `private-instructor/notes/getting-started.md`, so **fork seeds a starter file while create no
longer does** — an unintended asymmetry under "slots, not placeholders", worth an owner call.

**Published sites are self-sufficient + a branded 404 (2026-08-28, from blind acceptance testing).**
**Assets:** the publish path now republishes every asset a page references onto `gh-pages` and rewrites its
`/d/{docId}` permalinks to **relative paths** — so a published course no longer depends on the platform for
its figures, and no student request reaches us to read a chapter. Two blind agents independently found the
old behaviour, and one caught that `/guide/publish` promised the opposite. Permalinks remain what downloads
and shared elements use ([spec §4a](specs/storage-and-write-paths.md)). **Fail-closed:** a permalink
resolving into the private repo is never published beside the site — bytes withheld, link left as a
permalink, educator told. New pure `lib/site-assets.ts` (13 tests incl. the private refusal).
**404:** the site build now emits a branded `404.html`; without it GitHub Pages served **its own** error
page — GitHub branding, "check the filename case and file permissions", a link to GitHub's docs, and no way
back — to a student who mistyped a chapter URL. Typecheck + **1252 tests** + web build green.

**Scale & UX audit + first fix pass (2026-08-28).** Two read-only audits over the whole codebase for the
bug class the 333-file course exposed — full report:
[reports/scale-audit-2026-08-28.md](reports/scale-audit-2026-08-28.md). **Eleven fixed now**, including:
`/api/asset/…` read the **whole package per image request** with `no-store`, while the editor preview
re-renders on a debounce *while typing* (a chapter with 8 figures moved ~240 MB per refresh) — now one row
plus an ETag; the registry's `listByPackage` had **no pagination**, so past 1000 tombstoned rows the
path-comparison fast path could never match and the full rebuild would silently return on every page load
(*a latent regression inside the fix that removed it*); file-open, course concept map, term counting and
several existence checks all read whole packages. **Two correctness fixes matter more than the speed ones:**
publishing could **silently drop chapters and report success** (a per-chapter `catch {}` that never reached
the reported skip list — an educator could ship a course missing chapters believing it worked), and a
publish failure could show **nothing at all** (no `try/catch` on the trigger, so a timeout rejected
invisibly). Also: raw GitHub API text (`GitRPC::BadObjectState`, HTTP codes, repo paths) was appended to
educator copy across 12 call sites; `ManageDialog` had the same unreachable-action bug as the upload panel;
worker calls had no timeout. **Queued, ranked, in the report** — biggest is the registry rebuild after every
*write* (~700–1000 serialized round-trips per save). Typecheck + **1239 tests** + web build green.

**Fix — opening a document read the whole package (2026-08-28).** `loadStudyGuide` and `loadSlidesDeck`
each called `listFiles` — every file's content — to fetch ONE document, so every file open on the 333-file
course pulled ~30 MB. Both now read a single row. (This was the remaining "loading a file is slow" after
the page-load fixes.) **Publish time budget raised:** publishing generates a self-contained document per
chapter (study guide + slides + practice) and commits them — up to ~57 generations for a 19-chapter course
in one request — which the platform's default function timeout cuts off partway. `edit/page.tsx` now
declares `maxDuration = 300` (Vercel's Node ceiling), which server actions invoked from it inherit;
publishing is idempotent, so a cutoff retries cleanly. **Not yet done:** the generation loop is still
sequential — bounded parallelism is the real fix if publish is still slow or still times out, and the
publish path's release-gate bulk read is left as-is (publish-only, not per-navigation). Typecheck +
**1239 tests** + web build green.

**Fix — navigation was slow on a large course (2026-08-28, from owner test use).** With the 333-file
package open, switching chapters and opening documents took seconds. Cause: **every workspace page load
rebuilt the whole documents registry** — `syncPackageRegistry` read every file's content and then made one
database round-trip *per file*, hundreds of them serialized, before the page rendered. A read has nothing
to register (content changes come through the write paths and reconcile), so page loads now compare the
**path set** instead — two content-free queries — and rebuild only when it actually moved. Three further
whole-package content reads on the same page were narrowed: fetching ONE document (concept map /
assessment guide) read the entire package, the assets/private directory-convention probe read it again,
and `listCollection` — which only ever uses repo, path and extension — pulled every image's base64 to
build a file list. All now use `readFile`/`listPaths`. **Known remaining cost, recorded as follow-up:**
writes still trigger a full registry rebuild (13 call sites), so a save on a large course is slower than
it should be; the fix is to register only the files the write touched. Typecheck + **1239 tests** + web
build green.

**Fix — a large package made the workspace unopenable (2026-08-28, from owner test use).** After a 333-file
/ 21.8 MB course uploaded successfully to GitHub, the workspace page failed with the generic error boundary.
Cause: **the read path pulled the entire package's file CONTENT on every page load** — `store.listFiles`
returns whole file bodies, and binaries are held base64 (≈+33%), so roughly 30 MB crossed the wire twice per
load: once for the empty-state check and once inside `listChapters`, whose `readManifest` fetched every file
merely to find `alembic.json`. Small packages hid it completely. `PackageStore` gains two narrow reads —
**`listPaths`** (repo+path only, still paginated) and **`readFile`** (one row) — and the hot paths use them:
`readManifest`, `updateManifest` (which retries under CAS, so it was re-reading the whole package per
attempt), the workspace empty-state check, and the four action sites that read the manifest via
`manifestFromFiles(await listFiles(...))` (new `readManifestFromStore` helper). The CAS-interleaving
adversarial tests were re-pointed at `readFile`, so they still exercise the real race. Typecheck +
**1239 tests** + web build green. *Remaining whole-package reads are in `collection-actions` existence
checks, `site-actions` (needs content), and the exempt publish path — recorded as follow-up.*

**Fix — chunked upload died on a phantom deletion (2026-08-28, from owner test use).** A real package
upload committed 206 files, then a chunk failed with GitHub `422 GitRPC::BadObjectState` on
`POST /git/trees`. Cause: a `sha: null` tree entry deleting a path that is **absent from `base_tree`** —
GitHub rejects the whole create-tree, taking every unrelated write in that chunk with it. The deletions
came from `planPackagePopulation`, which computes them from the app's **projection** (`existingFiles`), so
it can legitimately name a placeholder the repository never received (a package published before
de-seeding, a file removed directly on GitHub, a projection built pre-schema-change). Fixed in
**`github-bridge`** — the layer that actually knows the repo — not in the planner: `createCommitOnBranch`
now lists the base tree and drops deletions for paths that aren't there (a no-op deletion by intent, so
filtering can never lose a real one), and returns the parent sha without an empty commit when nothing is
left to do. **Fail-safe:** if GitHub truncates the tree listing, absence is unprovable, so every deletion
is kept exactly as asked — a deletion can be leak remediation, and silently skipping one is far worse than
a loud 422. 4 regression tests (phantom dropped + rest still written; real deletion still applied;
truncated listing keeps everything; all-no-op makes no commit). The interrupted upload resumes from where
it stopped. Typecheck + **1239 tests** + web build green.

**Fix — the upload confirmation was unreachable (2026-08-28, from owner test use).** The populate panel is
`fixed`, so the page behind it cannot scroll to reveal it: anything past the viewport was simply
unreachable. Once the plan-diff listed a real package's files, the **"Add to my course" button fell below
the fold with no way to get to it** — upload worked, but could not be completed. The panel is now bounded
to the viewport (`max-h-[calc(100dvh-5rem)]`, dvh so mobile browser chrome counts) and scrolls its own
body, with the confirm/cancel row **sticky** so it stays reachable at any list length. Audited the other
`fixed` overlays: the selection-AI popover already computes a `maxHeight`; this was the only instance.
Typecheck + web build green. *(A blind-critique-class finding — reported by the owner exercising the real
flow, invisible to every automated gate.)*

**Wave 4 — verification (2026-08-28).** **T41 adversarial sweep:** 186 new tests across three files
attacking the new seams. Confirmed holding: commit-failure atomicity (byte-identical store snapshots),
manifest CAS under interleaving (both writers survive; bounded retries), the two-repo invariant across 30+
private-path spellings through every new door (committer never called), slot drift (table-driven, so a NEW
slot is automatically covered), populate idempotence/resume/traversal refusal, carrier fuzz (15-case
corpus), and 1200-file scale. **Seven findings; four fixed at the gate:** *F1* a change set naming one path
twice committed "present" while the projection ended "absent" — duplicate `(repo, path)` is now refused;
*F2* the public-reference guard enumerated **v1 layer dirs only**, so a public document could link at the
**v2 `private/` space** — the layout new packages actually use — and the guard skipped it; now covers both
contracts; *F3* an out-of-contract `repo` value (reachable from the untyped DB column) was projected but
never committed — a silent local-only write — now refused; *F5* a carrier truncated mid-island read as
"not a carrier", so the raw HTML envelope was stored verbatim in a `.md` — now refused with an
educator-facing message. **Three recorded, not fixed** (in StorageWritePathTasks.md): F4 rename-vs-manifest
commit failure (recoverable by retry; needs a comment fix + retry prompt), F6 `>` inside an island
attribute corrupts extraction silently, F7 `replaceFileIf` puts whole content in a PostgREST filter (URI
length risk at scale; wants the anticipated `content_sha` migration).
**T42 coherence pass:** corrected drift across ~26 docs — specs still describing store-first/best-effort
writes, `.md.html` as the committed chapter source (contradicting the shipped slot table), seeded
placeholders, the permalink 302 claim, Portkey/BYO-keys, and stale "not started" statuses; Deployment.md
now carries the migration table incl. `0020`'s owner-privilege requirement and the staging bucket's 24h
TTL. It also **corrected two errors in this tracker**: the test count was understated, and "all five
documents get click-to-insert starters" was wrong (only slides, practice, concept map do).
**Integrator follow-ups from its docs-only findings:** `forkPackage` still seeded a private starter note
(de-seeded — it was an asymmetry with `createSandboxPackage`), the dead `syncFilesToGitHub` /
`syncPrivateFilesToGitHub` exports were removed (zero callers), and the `validate.ts` / `mirrorManifestToSandbox`
doc comments were corrected to match shipped behavior. Verified: typecheck + **1235 tests** + web build green.

**Waves 2–3 complete — empty states, publish parity, resumable uploads (2026-08-28).**
**T23:** the automatic scaffolds are gone (slides first-open seeding, concept-map pre-fill, practice
starter). All five chapter documents show a "Not started yet" empty state naming what the document is for;
where an outline actually helps (slides, practice, concept map) it is offered as a **click-to-insert**
button — the old template prose, now offered rather than silently written — while the study guide and
assessment guide get the empty state without one *(precision added by T42: the entry originally implied all
five carry a starter)*. And `DocumentActionsBar` renders on empty documents, so the upload/Replace door is reachable for a
never-opened document (the UI half of C4). **T24:** the study guide is treated as a slot like the other
four — a chapter with no study-guide content is skipped from the published site *and* the preview through
one shared `slotHasContent` predicate, with the skipped chapters named back to the educator; the release
gate and the site build agree by construction. The `alembic-package` skill, `upload-contract` and
`package-layout` no longer require the per-chapter documents. **T31/T32:** the zip now uploads **straight
to the private staging bucket** via a signed URL, so the ~4.5 MB Vercel body cap that made every
image-bearing package fail is out of the path; the route takes only `{packageId, stagingPath}`, validates
the path server-side, and runs **repos-first** (commit → project). It is **idempotent and resumable**: each
run replans from current state and writes only the remainder, so an interrupted upload continues instead of
hitting the old "this course already has content" dead end — with distinct educator-facing messages for
too-large / interrupted / partial / needs-fixing / already-up-to-date. The brittle pristine gate is
replaced by a **plan-diff confirmation** (adds, overwrites, unchanged, cleared) plus an explicit
"empty this course and upload" path for genuine conflicts. Practical ceiling: 50 MB (a stated product
limit now, not a platform artifact) and ~12 chained passes of commit time. Verified: typecheck +
**1081 tests** + web build green *(re-counted 2026-08-28 by the T42 coherence pass at commit `851bcef`;
the entry originally said 1048)*; the only remaining legacy write path is the exempt publish/graduation
truth-flip — `mirrorManifestToSandbox` and the `syncFilesToGitHub`/`syncPrivateFilesToGitHub` helpers now
have **no caller outside it** (`github-actions.ts:252`; the last two are unreferenced), so the Wave-1
"delete once callers reach zero" note is superseded: they stay for the exempt path only.

**Waves 1.5 + 2 (partial) landed — one validator, empty packages, upsert replace (2026-08-28).**
**T15:** all 12 compute-and-write package-ops functions split into validate-only `prepare*` + persist, so
the write-through ordering (commit before project) holds everywhere; the block-ID/`TEXT_EXT` rules that had
been copied into **four** modules now have **one owner**; `adaptGivenBlocksInto`, `applyUpstreamUpdate` and
`applyProposedChangeSet` gained single-`putFiles` atomicity for free; and the last silent-divergence path —
`saveStudyGuideAction`, still store-first and still called by the shell — was migrated (its three
"saved here but not synced" warnings are gone; an unreachable published package now refuses). **T21:** a
newly created package is now **two files** (`alembic.json`, `LICENSE`) with an explicit first chapter in the
manifest and **no seeded prose**; `createChapter` writes no file at all. **Third slot-drift bug fixed:**
`deleteChapter` orphaned four of five chapter documents — the delete set is now slot-derived like the
rename. **T22/T21b:** Replace on a chapter document is now **create-or-replace**, so replacing a
never-opened document works (C4), any filename normalizes to the slot's canonical path with an
educator-facing note ("Saved as the slides for …", C5), and the UI vocabulary is bridged to the contract's
slots by a `Record` so a drift is a compile error. **T14b** (integrator): chapter ops return the updated
manifest; the post-op re-reads are gone. **Behavior change recorded:** a freshly created package no longer
passes the release gates — correct under "empty slots never publish", and the release-gate tests were
reframed rather than patched. Integrator also repaired 14 test fixtures that assumed the old seed (they now
author content through the real save path). Verified: typecheck + **1022 tests** + web build green.

**Wave 1 landed — every writer on the write-through seam (2026-08-28).** Four concurrent tasks migrated
**all 26 sync call sites** (chapters/manifest, editor saves, collections/import, and the
planning/asset/assessment/change/adapt/lifecycle group) off `putFiles`+best-effort-commit onto
`writeThrough`/`updateManifest`. A published package that is disconnected from GitHub now **refuses** the
write with an educator-facing reason instead of writing DB-only (intended; recorded in the spec).
**Bug fixed:** `renameChapterPageName` moved only 3 file families, orphaning four of a chapter's five
documents — the move set is now derived from `chapterSlotPaths()` so it cannot drift (7-file regression
test). **Newly atomic:** file rename (was write-new-then-delete-old across two store writes and a commit),
folder delete, batch review-accept (was marking rows accepted before a single sync), and the answer-key
accept (public item + private key now one validated change set). **Trust ordering established:** every
change-queue/provenance/permalink row is written only AFTER its commit succeeds, so a failed commit leaves
the item pending/undoable rather than falsely resolved. Remaining legacy callers are exactly the two
deferred paths (populate route → Wave 3; publish/graduation → exempt), so `mirrorManifestToSandbox` stays
until then. **Three follow-ups queued from agent findings:** T14b (widen `PackageOps` return types),
**T15** (one owner for the prepare/validate half — it is now duplicated in four modules, and ~10 package-ops
functions still project before committing), and a third slot-drift instance (`deleteChapter` orphans four
documents → T21). Verified: typecheck + **959 tests** + web build green.

**Wave 0 landed — write-through seam, committer, staging bucket, slot contract (2026-08-28).**
`writeThrough()` + `updateManifest()` (`package-ops`) are the one validated write path: validate
(dual-mode two-repo check + public-reference guard, fail-closed, before any IO) → published: commit via a
`Committer` seam FIRST, then project into the store; trial: DB only. A failed commit leaves the projection
untouched. `PackageStore.replaceFileIf` adds compare-and-swap (content equality — **no migration needed**)
so `updateManifest` retries instead of losing an update. Web side: `lib/committer.ts` (`committerFor` →
trial | github | **unavailable** — a GitHub-backed package with no client never silently degrades to
DB-only; an unknown package resolves `unavailable`, not `trial`) and `lib/staging.ts` (signed-URL helpers +
a segment-aware owner-prefix guard) over new migration **`0020_staging_bucket.sql`** (private bucket,
owner-prefix RLS incl. the `is_active_user` ban backstop, documented 24h TTL). `package-contract/slots.ts`
declares the five per-chapter slots (path builders, exact inverse classifier, publish/spine flags), every
slot path asserted against both two-repo contracts. **Two live bugs surfaced by this wave, queued as
required fixes:** (a) `renameChapterPageName` moves only 3 file families, so renaming a chapter's page name
**orphans four of its five documents** (T11 must rebuild the move list from `chapterSlotPaths()`);
(b) de-seeding must write an explicit first chapter or the implicit-chapter fallback yields a phantom
chapter (T21). Task plan also gained **T14** (13 further writer call sites the original wave missed) and
**T21b** (slot-vocabulary bridge). Verified: typecheck + **921 tests** + web build green.
**Operator action: apply `0020_staging_bucket.sql` (needs owner/service-role privileges) before the Wave-3
deploy.**

**Wave H hotfixes landed (2026-08-28)** — first execution wave of
[StorageWritePathTasks.md](StorageWritePathTasks.md), four concurrent subtasks + integrator gate:
**TH1** every manifest writer now bases its patch on the FILE manifest (new `lib/manifest-read.ts`
`manifestFromFiles`), never the stale `packages.manifest` column — theme/course-info/a11y/term actions
(+ regression test in `chapters.test.ts`); **TH2** new pure `normalizeIncomingText` (package-ops) extracts
a dual-extension carrier's embedded source at the Replace door, so picking a downloaded `.md.html` to
replace a `.md` can no longer store raw HTML as the document (10 tests; `saveCollectionFileAction` left
alone — editor-sourced only); **TH3** `SupabaseSandboxStore.listFiles` pages with `.range()` (was
silently truncating at PostgREST's 1000-row cap); **TH4** chapter ops refresh the manifest column and
`syncToGitHub` returns `synced|no-github|failed` — the silent `if (!gh) return` is gone, actions surface
"Saved in your workspace, but not to GitHub yet". **Integrator also fixed a fifth instance found by the
wave grep: `publishToGitHubAction` built the published manifest from the stale column and mirrored it back
over the file copy — publishing a trial course erased every chapter added since creation, in the first
GitHub commit.** Now based on the file manifest (column fallback only for a manifest-less package).
Verified: typecheck + 334 tests (283 package-ops / 51 web) + web build green.

**Modularized task plan (2026-08-28):** [StorageWritePathTasks.md](StorageWritePathTasks.md) — the
implementation plan decomposed into file-disjoint subtasks in sequential waves (H hotfixes ×4 → 0
contracts ×3 → 1 write-through adoption ×3 → 2 slots ×4 → 3 populate ×2 → 4 verification), each with owned
files, tests, and acceptance-item references; barrel files integrator-owned; interfaces freeze at Wave 0;
pre-execution conflict review passed (13 hotspots resolved — committer moved to Wave 0, pristine gate
untouched until Wave 3, graduation path exempt, acceptance spec freeze enforced). Ready for concurrent
subagent execution.

**Storage & write-path model recorded + plan + acceptance spec (2026-08-28):**
[specs/storage-and-write-paths.md](specs/storage-and-write-paths.md) — the three-store contract (GitHub =
only permanent store; Postgres = trial store + rebuildable projection, roles never mixed; ephemeral
surfaces + a new TTL staging bucket), the **repo-first write-through rule** (validate → commit → project →
record SHA; fail-loudly, no silent local-only writes; trial = DB-only branch), slots-not-placeholders, the
job-scoped raw-materials policy, and the **R2 verdict: skipped** with three recorded revisit triggers.
Implementation plan: [StorageWritePathPlan.md](StorageWritePathPlan.md) (Phases H hotfixes → W
write-through → S slots → P populate/staging → V verification). Acceptance:
[blind-critique/acceptance-spec.md](blind-critique/acceptance-spec.md) **frozen today, before
implementation** (user-language, blocks A–H incl. regression items for the F1/F3 findings), with the
operator guide [blind-critique/README.md](blind-critique/README.md) for the context-denied review
(blind-critique skill). ✅ **Implementation complete the same day** — Waves H→3 shipped (see the entries
above); Wave 4 remaining: **T41** adversarial sweep 🔄 (in progress), **T42** doc coherence pass ✅ (this pass),
**T43** blind-critique round ⬜ (needs an operator-prepared environment — see
[blind-critique/rounds/README.md](blind-critique/rounds/README.md)).

**Workspace issues examined (2026-08-28):** test-use reports (disappearing chapters, opaque zip-upload
failures, replace-upload failures, placeholder design) traced to root causes —
[reports/workspace-issues-2026-08-28.md](reports/workspace-issues-2026-08-28.md). Headline: **the manifest
exists as two writable copies** (sandbox `alembic.json` file vs `packages.manifest` column) with split
writers — chapter ops write only the file; theme/course-info/a11y/term actions rebuild from the stale
column and clobber both + GitHub → chapters vanish (F1, critical). Also: Vercel's ~4.5 MB function body
cap 413s real zips before `/api/populate-package` runs, failures poison the pristine gate so retries are
refused (F2); replace-not-create vs lazy doc seeding, and the replace door storing a picked `.md.html`
raw into a `.md` slot (F3, corruption); placeholder lifecycle spread across three layers (F4). Proposed:
single manifest owner (D1), slots-not-placeholders (D2), storage-first job-shaped populate (D3), loud
sync failures (D4); quick-win fix order in the report. ✅ **All four fixed the same day** (Waves H→3
above) — the report is kept as the dated root-cause record, not a to-do list; its "current behavior"
passages describe the pre-fix code.

**Worker tier decided (2026-08-28):** [specs/worker-tier.md](specs/worker-tier.md) — **platform-provided
AI key (BYO-key promise removed**; goal.md §11 amended; metering + hard per-run budget caps become
required-before-launch); Tier split firm (single-file = direct calls with designed prompts, package-level =
coursewerk as agent); **agent lane on Fly** (Sprites/Machines spike pending) running the identical harness
local coursewerk uses; queue in Postgres; per-job gateway virtual keys (sandbox never holds the master key);
coursewerk ⏸ gates surface as Inbox review items; outputs are changesets, never commits. Watch list:
Anthropic Managed Agents (re-eval at GA / ~2 quarters). **Gateway decided same day: self-hosted LiteLLM on
the owner's Oracle VPS** (Portkey superseded — PANW acquisition; operating rules in worker-tier.md §1.5;
may move to Fly later, config-only swap). Still open: harness selection (pi recommended, unconfirmed),
cost-efficient model mix (chemistry eval prerequisite). Rationale in [DecisionLog.md](DecisionLog.md).

**Educator version contract adopted (2026-08-28):** "just enough git" is now an explicit, closed
contract — [specs/educator-version-contract.md](specs/educator-version-contract.md): twelve educator verbs
(Save/Preview/Publish/Snapshot/History/Restore/Pin/Share/Adapt/**Propose a correction**/**Update from
source**/Reconcile) with Git translations, a permanent exclusion list (branch/merge/PR/commit-message/
rebase — each with an educator-facing replacement), the **two-pointer model** (working head + publish
pointer; no branches ever), the **no-merge divergence policy** (keep/take/AI-merge → forward commit), and
**docId-keyed history** (elevates the R2 registry to a version-control requirement). Consequence: the
**lean-`.md` committed source is permanent** — Roadmap R1/E3's ".md.html as committed source" target is
dropped (E3's in-file editing UX proceeds on generated surfaces). Verified against the product vision
(coverage table in the contract §8); rationale in [DecisionLog.md](DecisionLog.md) (2026-08-28). Docs-only
change (spec + DecisionLog + Roadmap amendments + this entry).

**Pilot UI/UX pass (in progress):** walkthrough to make core flows coherent and intuitive. Landed: homepage rewrite (condensed, open-package-management framing); **workspace package lifecycle** — rename (all), delete (trial, permanent), archive/restore (published; unlists from portal), and GitHub-deletion reconciliation purge ([package-lifecycle.md](specs/package-lifecycle.md), migration `0012`); **publish-flow fixes** — install→publish auto-resume + correct repo owner, idempotent repo creation, and template-init (409) retry; **editor publish header** — publishing moved to an icon-forward header cluster by the title: two explicit steps (① Save to GitHub, ② Publish web page), always-copyable public link, History dropdown (versions/restore split out), and List publicly; **whole-package snapshot + citation moved to the workspace package list** (`_components/package-snapshots.tsx`, published rows only) — the editor's "Publish & share" side group is gone, so the editor is purely authoring + the publish header ([workspace-framework.md](specs/workspace-framework.md)); portal listing left open to all educators with the `portal_eligible` admin gate removed (migration `0013` drops the column); **chapter management overhaul** — per-package unit term (chapter/module/lesson/unit/week, `manifest.unitTerm`, additive), independent **page name** (file/URL) vs **title** with a slug-rename that moves all slug-keyed files, the **chapter title rendered as the page h1** (published build + editor preview), and a switcher + **Manage** dialog (reorder/rename/page-name/delete/add) replacing the old chapter bar ([course-structure.md](specs/course-structure.md)); **History is now per-chapter** — moved out of the publish header to sit next to Save, with the version list scoped to the active chapter's file (`listCommits` path filter) and restore writing that one file forward (one chapter restores independently; no whole-repo rollback, no history rewrite). **Two follow-up fixes:** (a) restore / chapter ops / citation / initial-publish now **record the synced SHA** after their commits, so Alembic's own commits no longer trip the external-edit reconcile warning; (b) the publish header's ② is **re-runnable as "Update page"** once the site is live — saving commits source only, so the public Pages site redeploys (incl. new chapters) when ② runs again. Educator-facing "study guide" wording to be unified to "course content" when the editor is revised. **Trial-storage policy (decision):** trial packages live only in Supabase (a hint now says so in the list + editor); binary asset upload (image/PDF/audio) will be **gated to published packages** so trial content stays text-only in Postgres — no object-store tier needed ([carriers-and-assets.md](specs/carriers-and-assets.md) §5; forward constraint, no binary-upload UI yet).

**Licensing tiers + copyright attestation (2026-07-12):** the platform is free/open; a package's *license*
and its *copyright-cleanliness* are now treated as separate axes. A new **`ALL-RIGHTS-RESERVED`** license
value (`manifest.ts` `LicenseSchema` + `isOpenLicense()` predicate) means *unlicensed* — a package can be
created, published to its own site, and used for a class, but **cannot be listed on Discover**. Enforcement:
`registerPackageAction` ("List publicly") now hard-requires an **open license** + an **educator
copyright attestation** (recorded in the event log); the publish confirm and the List-publicly confirm both
carry an **attest + warn** copyright prompt (own-site publishing stays allowed — the educator's
responsibility). ARR gets a plain "all rights reserved" `LICENSE` body + rights notice (no CC deed); JSON-LD
and CITATION.cff omit the license for it; adaptation is disallowed for/into ARR. Coursewerk (the offline
authoring harness) mirrors this: license optional (ARR default when private), a near-verbatim detector, and
a `--for-discovery` gate. Verified: typecheck + 449 tests + web build. **No migration** — attestation lives
in the event log for now. Future: the AI assistant is the *metered* part (sponsored / paid
credits — *BYO-key removed 2026-08-28, see worker-tier.md*) while the platform stays free — messaging pass next, metering machinery later.

**Platform is free/open; AI is metered (messaging, 2026-07-12):** a homepage line + a Core-ideas note
declare that Alembic the platform is always free and open, while the optional **AI assistant runs on
credits** (sponsored/grant or purchased) — so the operator is never liable for every user's AI cost. Messaging
only; the metering machinery (on the existing entitlement seam) is deferred, no billing UX.

**Current-term: syllabus + miscellaneous links — durable half (2026-07-12):** two additions to a course's
current term, shown on the student site. **Syllabus** = a fixed single-document slot
`current/<term-id>/syllabus.<ext>` (contract `syllabusPath`/`isSyllabusPath`), rendered as a prominent link
at the top of "This term"; `gatherCurrentTerm` detects + publishes it. **Miscellaneous** = an
instructor-managed `{label,url}` list (`manifest.currentTermLinks`), each opening in a **new tab**
(`rel=noopener`), rendered under a "Miscellaneous" heading — distinct from the existing file-based `misc/`
section; `setTermLinksAction` persists it (URL schema-validated). Renderer `CourseTermData` gains
`syllabus` + `miscLinks`. **Durable + tested** (contract + renderer, 473 tests, web build). **Workspace UI
landed:** `current-collection-view.tsx` now has a **Syllabus** panel (add/edit/replace the fixed
`syllabus.md` slot, pulled out of "Other files") and a **Miscellaneous links** editor (`TermLinksEditor` —
label+URL rows → `setTermLinksAction`), threaded via a new `currentLinks` prop (page → studio-shell → view).
Typecheck + web build green; the workspace surface is auth-gated so it wasn't browser-verified. Also fixed
the **Create-a-package** row overflow (the long ARR license label stretched the select — now short labels +
`min-w-0`).

**Superseded design (kept for guardrail history):** the 2026-06 “editor overhaul (v2)” — a bespoke three-pane editor with per-section `.md` editing and `.md.html` *export* — was **superseded by the self-contained-editing direction above** (owner decision, 2026-07-03/04) and archived at [docs/archive/spec-workspace-editor-overhaul.md](archive/spec-workspace-editor-overhaul.md). Its durable guardrails (G1–G8) shipped; the bespoke-editor surface did **not** — the workspace hosts the in-file editors instead. The 7-category rail and chapter/publish flows it prototyped carried over into the hosting shell.

**Workspace polish (in progress).** Iterating on the hosting shell's details: the
category rail toggle is disabled at course level; chapter/category selection is
**optimistic** (nav chrome no longer lags the server round-trip); the course
description is a **Source/Preview** editor with an empty-state field template
(the per-course theme control was removed for now — **superseded 2026-07-09**:
this editor is now "Course concept map," free-form and unpublished; the
published/Discover-facing course description became a plain ≤200-word field in
the "Course details" card instead — see the 2026-07-09 entries below). In-editor AI is now a
**systematic operations registry** — [`@alembic/ai-operations`](../packages/ai-operations)
declares one typed row per AI operation (page scope, model routing, change tier,
event, entitlement, gate, and the rules skill), reconciling the five previously
unaligned catalogs; the assistant menu is a thin client over
`operationsForCategory`, and each op follows the same rules. Universal aids
(spelling/grammar, improve language, accessibility) are available on every page;
`generate-concept-map` is declared+gated on the course page (planned). Rules are
two-layer — a portable **skill** (`skills/ai-operations/<id>`) compiled into the
op's `instruction`, plus a shared **`PLATFORM_SCOPE`** guardrail composed at
runtime so the AI stays task-scoped to course-material building (not an open
chatbot). The assistant is redesigned as a copper "Assistant" popover; the course
description's standalone "Generate with AI" button was folded in as the
`draft-description` generate op (first generative action migrated to registry
dispatch) — **removed 2026-07-09** along with the button itself once the course
description became a plain manually-authored field with no drafting surface;
see the 2026-07-09 entries below. See [ai-operations.md](specs/ai-operations.md). **Selection AI (v1):**
highlight a passage in a plain-text editor → a floating "Improve selection" chip
runs a selection-capable op (spelling/grammar, language) on just the selection and
splices the reviewed result back. The hosted editors (study guide / slides) get
the same via **[orz-host-ai@1](specs/orz-host-ai.md)** (upstream, so any host can
plug in AI) — **live** for both as of orz-mdhtml@0.7.1 and orz-slides@0.6.1;
**paged** still gets it via the plain-text selection-AI path only (its in-file
editor hasn't been built, so the bridge has nothing to attach to yet). **Format-aware ops** added,
driven by the formats' upstream authoring skills: `enrich-formatting`
(orz-markdown callouts/columns/tabs/TOC — surfaces on the study-guide editor),
`suggest-slide-layout` (orz-slides layout grammar, live), `suggest-page-settings`
(orz-paged page model, planned) — educators change layout/formatting without
memorizing syntax.
**Live (orz-mdhtml@0.7.1 + orz-slides@0.6.1, worker redeployed):** the study-guide
`.md.html` editor and the slides `.slides.html` editor each gain a **page-wide AI
button** (whole-document/whole-slide ops) beside the selection chip; a **theme
picked in-file is captured on save** as that space's global default
(`manifest.theme` for study guide, `manifest.themes[space]` for slides/practice —
orz theme id; last write wins across chapters) and used for the editing surface,
published pages, and downloads — for slides specifically, the deck's own
`<!-- deck ... -->` config is the source of truth (orz-slides writes the pick
back into it on every change) and theme capture reads it straight from there
rather than a separate protocol field; and every generated `.md.html`/`.slides.html`
carries an **invisible agent guide** (how to fetch the official skill + edit
correctly) so external AI apps edit it properly. orz-paged carries the agent
guide too (held from npm until it also gets an in-file editor + the AI button +
theme-in-save).

### Pending operator actions (human-in-the-loop)

> **Superseded (note 2026-12-27):** this list is for the pre-v3 production on Vercel and Fly. The 2026-11-25 switch reset production to the v3 schema (every migration applied; through `0116` today) and Vercel and Fly have been deleted, so the items below are history. Current state: "Where things stand" at the top of this file.

These were the only things blocking full production parity with the code:

0. **Loop r1b (when merged): apply `0026_loop_r1b_discovery` then `0027_loop_r1b_registry` BEFORE deploying the r1b code**, then run `supabase/tests/0027_detect_cross_package_docids.sql` (read-only) and decide the repairs it lists (procedure inside the file). See the loop r1b entry above.
1. **Migrations pending: `0020` (required for zip upload), `0013` (optional).** Applied: **0035_bc_1** (✅ 2026-10-26, owner; blind-critique search tiers), **0032, 0033_loop_r5_1/_2, 0034** (✅ 2026-10-25, owner), **0031_loop_r4b_1–3** (✅ 2026-10-24, owner, closed loop round 4), **0030_loop_r3c_1–4** (✅ 2026-10-24, owner, closed loop round 3; pg_cron enabled, `alembic-discovery-drain` every 5 min), **0028_loop_r2_1–5, 0029_loop_r2c_1–3** (✅ 2026-10-24, owner, closed loop round 2; pre-checks all 0; `discovery_rebuild_report()` clean), **0025_loop_r1_1–5, 0026, 0027** (✅ 2026-10-23, owner, closed loop round 1; 0025_1/_2 needed `select extensions.similarity('a','a')` first on Supabase — fixed in `d35715f`), **0019, 0021, 0023, 0022, 0024** (✅ 2026-10-23, owner), 0005–0012, **0014** (documents), **0015** (portal keywords, 2026-07-09), and **0016–0018** (profile column grants + user governance + ban backstop, ✅ **applied 2026-07-10** — see the security/UG banners above). Config notes: 0007's budget stays dormant until `AI_TOKEN_BUDGET` is set; portal listing is now open to all educators (the `portal_eligible` gate + admin toggle were removed); to reach `/admin`, **flag yourself `is_admin=true`** (dashboard) and set **`SUPABASE_SECRET_KEY`** (service-role reads) — optionally `RESEARCH_EXPORT_SALT`.
2. ✅ **Done** — Vercel build command is `node ../../scripts/fetch-vendor.mjs && next build`; Plotly is vendored and the plot editor (M11b) works live.
3. **Interactive verification passes** (can't run in CI): slides render (M13), the in-file hosted editors (`.md.html`/`.slides.html`/`.paged.html` save round-trip via the worker tier), and the AI/reconcile live runs (M18 coherence agent, M9.6 draft-from-plan, M20 reconcile, M23 question generation, M26–M28 adapt/pull/suggest-back) once the AI gateway is on Vercel. Ketcher (M11) and plots (M11b) are verified live.
4. **Set the AI gateway env vars in Vercel** — the self-hosted LiteLLM gateway (decided 2026-08-28, replacing Portkey; [worker-tier.md](specs/worker-tier.md) §1.5): `AI_GATEWAY_URL=https://<litellm-host>/v1`, `AI_GATEWAY_API_KEY=<virtual key>`, `AI_MODEL_DEFAULT/FAST/STRONG` = the gateway's model names — to verify the **M18 coherence agent** live. (Local dev could not reach the earlier hosted gateway from this machine — the dev Mac's firewall blocks the `node` binary's outbound; Vercel's egress is clean.) See [ai-architecture.md](specs/ai-architecture.md).

~~**Deferred chore:** bump renderer to orz-markdown 1.1.0~~ — *superseded:* the renderer moved to 1.6 during the 2026-07 work and to **orz-markdown ^2.4.0 on 2026-10-23** (Phase 5 Track 0.1, see the entry above). `packages/generators` stays on the 0.x carriers (kit 1.6) until Track C.1.

## Phase overview (full project)

> This table tracks the **archived phase-based plan** ([docs/archive/Roadmap-2026-06.md](archive/Roadmap-2026-06.md)) under which the framework (Phases 0–7) was built. Current planning is **module-based** — see [Roadmap.md](Roadmap.md) (Modules R/E/P/T/I/S/W). Kept because the framework milestones (M0–M37) are organized by these phases.


| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Foundations & contracts | ✅ |
| 1 | Initial release: end-to-end loop (v0.1) | ✅ built + deployed (not yet *shipped* — 2 of 6 release criteria pending the M8.3 pilot) |
| 2 | Authoring depth & chemistry-first (tiers, a11y, carriers & assets: Ketcher/plots/slides/PDF, import, snapshots, gateway, local mode) | ✅ core built (M9–M17); documented deferrals → worker tier (PDF, foreign import), studio editing/projects, DOI/compare, per-institution quotas |
| 3 | Agent harness & reconciliation | ✅ core built (M18 coherence agent, M19 job seam, M20 reconciliation, M21 leakage audit + runbook); deferred: worker-tier agent execution, one-click remediation, private-repo reconcile |
| 4 | Assessment & question templates | ✅ core built (M22 contract, M23 generation, M24 answer-key/embargo, M25 LMS export); follow-ups: blueprint/embargo editor UI + early-lift. No worker tier needed |
| 5 | Adaptation ecosystem | 🔄 core built (M26 adapt & lineage, M27 pull-updates, M28 suggest-back data path); deferred: M29 Zenodo DOI, AI-assisted merge (27.3), whole-package fork, GitHub-PR materialization (28.3, external) (cross-owner adapt + suggest-back landed in Phase 6 / M31) |
| 6 | Portal & discovery | ✅ core built (M30 LRMI, M31 cross-owner adapt/suggest-back, M32 searchable portal, M33 governance scaffolding); migrations 0009/0010 applied |
| 7 | Research operations & study readiness | ✅ core built (M34 export, M35 admin, M36 usage/credits/FERPA); M37 institution-managed mode ⏸ deferred post-pilot |
| 8 | Hardening & sustainability | ⬜ |

## v0.1 sub-modules

Each sub-module is independently implementable and verifiable ("Verify by" is
its acceptance check). Sub-modules within a milestone can be parallelized
unless a dependency is noted.

### M0 — Contracts & scaffolding

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 0.1 | Monorepo scaffold (workspace, CI, 7 projects) | CI green on clean checkout | ✅ |
| 0.2 | package-contract schemas (layers, blocks, manifest, invariant) | 23 unit tests incl. adversarial leak cases | ✅ |
| 0.3 | Package contract v1 written spec | docs/specs/package-contract-v1.md reviewed, consistent with code | ✅ |
| 0.4 | orz-markdown spike (block-ID syntax, embed/extract, Agent Skill) | docs/spikes/orz-markdown-spike.md answers all spike questions; gaps listed | ✅ |

**Upstream work items in orz-markdown** (owner-fixable; from the [spike gap list](spikes/orz-markdown-spike.md)). These do not block M1–M2; deadlines noted:

| Gap | Needed by | Status |
| --- | --- | --- |
| 1. TOC vs custom heading IDs ordering bug (one-line fix) | M2 (preview with TOC) | ✅ fixed upstream in 1.1.0 — consumed (renderer on orz-markdown ^2.4.0 since 2026-10-23) |
| 2. Ship Agent Skill in the npm tarball | M3 (AI drafting) | ✅ fixed upstream in 1.1.0 — consumed (renderer on orz-markdown ^2.4.0 since 2026-10-23) |
| 3. Add ID-preservation rules to the Agent Skill | M3 (AI drafting) | ✅ fixed upstream in 1.1.0 — consumed (renderer on orz-markdown ^2.4.0 since 2026-10-23) |
| 4. Versioned embed/extract module + format-version marker | M4 (.md.html export) | ⬜ |
| 5. Attribute pass-through for plugin blocks (equations/structures) | — | ⏸ superseded by the M11.0 carrier registry (assets are addressable carrier files, not attr-tagged plugin blocks) |

### M1 — Auth & shell

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 1.1 | Supabase project + schema (users, packages, events tables) | migration applies; tables queryable | ✅ migration applied; all 4 tables live, RLS active |
| 1.2 | GitHub OAuth sign-in (identity only) | sign in/out round-trip; user row created; no repo scopes on token | ✅ live-verified: signin → callback → workspace; profile auto-created |
| 1.3 | App shell (nav, workspace layout, route structure) | authed layout renders; unauthed redirect | ✅ live-verified (unauth /workspace → 307 /signin) |
| 1.4 | Trial sandbox workspace (server-side storage, layer-aware) | create sandbox package; layers enforced in storage paths | ✅ live-verified: package created in sandbox via UI |

### M2 — Package builder & block editor

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 2.1 | Package operations API (create/read/update/save; UI-independent) | unit tests against sandbox storage; no UI imports | ✅ `@alembic/package-ops`: create + load/save study guide, PackageStore, MemoryPackageStore; 10 tests |
| 2.2 | Package creation flow (title, course context, license, concepts/objectives lists) | created package validates against contract | ✅ workspace create form (title + license); concepts/objectives lists deferred within M2 |
| 2.3 | Block editor UI (add/edit/reorder/delete heading-bounded blocks) | manual: author 5-block module; delete honors new-ID rule | ✅ live-verified: editor loads seeded blocks, edit + save round-trip |
| 2.4 | Live orz-markdown preview pane | chemistry sample renders while typing | ✅ live-verified (`/api/preview` ~15ms; chemistry + KaTeX render) |
| 2.5 | Block-ID integrity validation on every save | corrupted-ID save is rejected with educator-facing error | ✅ `saveStudyGuide` validates; duplicate-ID save rejected (unit-tested) |
| 2.6 | Research event wiring for authoring steps | events rows appear for create/edit/save with timings | ✅ `package.created` + `save.completed` with timings (live); per-block `block.edited` deferred |

### M3 — AI assist & derived artifact

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 3.1 | Server AI route + per-user rate limiting + governance log | prompt/output logged; limit enforced; key never reaches client | ✅ governed provider wrapper (rate limit via SECURITY DEFINER rpc + `ai_invocations` log); key server-only. Live verify pending migration 0002 apply |
| 3.2 | Draft-section flow (prompt/paste → draft → accept/edit/reject) | accepted draft lands as valid blocks; decision events logged | ✅ code done; Gemini provider live-verified; in-app verify pending migration 0002 |
| 3.3 | Worksheet generation from selected blocks | artifact records source block IDs + revisions | ✅ ops tested (records source block IDs + content hashes) |
| 3.4 | Stale flagging + regenerate / keep-mine | editing a source block flags the artifact; both choices work and are recorded | ✅ ops tested (hash-based staleness; regenerate/keep-mine/divergence) |
| 3.5 | ID-preservation prompt rules + post-generation validation | AI output that damages IDs is rejected automatically | ✅ strip/reattach (IDs never sent to model) + ID-preservation system prompts + marker stripping |

### M4 — Dual-extension artifact

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 4.1 | `.md.html` generator (rendered HTML + versioned embedded source) | file opens standalone in a browser | ✅ `buildMdHtml` (self-contained, `data-orz-format` marker, KaTeX CSS); download from editor + worksheet viewer |
| 4.2 | Source extraction + embedded-source hash in provenance | extract returns byte-identical Markdown; hash recorded | ✅ `extractMdHtml` byte-identical round-trip + legacy format-0; source hash embedded + logged via `export.dual-extension` event |

### M5 — GitHub bridge & two-repo flow

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 5.1 | GitHub App registration + installation flow ("Connect publishing") | App installs scoped to created repos only | ✅ live-verified: connect → install → publish |
| 5.2 | Paired repo creation from templates (public + private) | both repos created with correct layout, manifest links them | ✅ live-verified: `-oer` (public) + `-private` (private) created, manifest links them |
| 5.3 | Commit transport behind `validateCommitPlan` | adversarial private-leak attempts impossible via every API path | ✅ fetch + Git Data API; adversarial unit test + live: public repo's full history has 0 private-instructor paths |
| 5.4 | Save → readable commits; version list; restore | restore round-trip works; history readable in educator language | ✅ live-verified: publish/save commits, version list, restore round-trip (each restore = a new commit; editor reloads after restore) |
| 5.5 | Sandbox → GitHub graduation | sandbox content becomes initial commits with provenance preserved | ✅ live-verified: sandbox content published to the repo pair |

### M6 — Build, publish, preview

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 6.1 | Job queue (pg-boss on Supabase) + worker consumption | enqueued job runs in worker; status reported back | ⏸ deferred — v0.1 builds in-process on publish (orz-markdown is fast, content small; build is a callable, ready to move to the worker tier later) |
| 6.2 | Build job: static build → Pages push | live GitHub Pages URL; renderer version stamped; build config committed | ✅ live-verified: site live on GitHub Pages; renderer version in build-info; self-contained build config (orz-markdown-only script + Actions workflow) committed to the public template → present in new repos |
| 6.3 | Publish flow: Tier-3 approval screen + release gates | gates block bad packages with educator-facing reasons; approval required | ✅ release gates (license/content/IDs/separation) + Tier-3 confirm; failures shown in educator language (unit-tested) |
| 6.4 | In-app student-page preview (same renderer path as build) | preview matches published output | ✅ `/site-preview` renders `buildSite` index in an isolated iframe — same build path |

### M7 — Portal index & hardening

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 7.1 | Package registration + generated public index page | published package appears on index after gates | ✅ migration 0004 applied; gated register/unregister + public `/portal` index + nav link live |
| 7.2 | Failure recovery UX (build, GitHub API, AI provider failures) | each failure mode shows actionable educator-facing message | ✅ retryable educator-facing errors across publish/site/AI/save/restore + app error.tsx / not-found.tsx |

### M8 — Pilot & ship

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 8.1 | Demo content + educator quickstart (1 page) | a new user can follow it unaided | ✅ [Quickstart.md](Quickstart.md) + 3 worked samples across STEM: chemistry [DemoContent.md](DemoContent.md) (full loop), physics [demo/DemoContent-Physics.md](demo/DemoContent-Physics.md), biology [demo/DemoContent-Biology.md](demo/DemoContent-Biology.md) — each with sections, concept map + objectives, AI/worksheet prompts, and a private item showing the public/private boundary |
| 8.2 | Deploy at alembic.orz.how (Cloudflare DNS → Vercel) | production URL serves the app | ✅ live on Vercel (project `alembic`, root `apps/web`); https://alembic.orz.how serves (200, valid TLS); Supabase Auth + GitHub App callbacks set to production |
| 8.3 | Pilot with 1–3 chemistry educators; fix top frictions | full loop completed by a non-developer; release criteria met | ⬜ after the live-verification sweep — protocol in [PilotReadiness.md](PilotReadiness.md) |

**Pilot-readiness runbook:** [PilotReadiness.md](PilotReadiness.md) consolidates
the operator setup delta (Part A), the live-verification passes that must run
before the pilot (Part B), the M8.3 pilot protocol mapped to criteria #1 & #6
(Part C), and post-pilot triage (Part D). [Deployment.md](Deployment.md) was
refreshed in the same pass (migrations 0001–0011, gateway/admin/research env,
admin-flagging step).

## Release criteria (v0.1)

Tracked in [InitialReleasePlan.md](InitialReleasePlan.md) §4 — all six must
hold before calling v0.1 shipped. Current standing:

| # | Criterion | Status |
| --- | --- | --- |
| 1 | Non-developer completes the full loop without Git terms | ⬜ pending the pilot (M8.3) |
| 2 | Private content absent from the public repo's entire history | ✅ verified on real repos |
| 3 | Published repo builds independently with committed build config (no-lock-in) | ✅ self-contained orz-markdown build script + Pages workflow committed to the public template (new repos carry it; existing repos predate it) |
| 4 | Block IDs survive editor saves, AI rewrites, `.md.html` round-trip | ✅ |
| 5 | Research events captured for every loop step; CSV-exportable | ✅ events logged; CSV via a Supabase query/export (no dedicated UI) |
| 6 | Pilot chemist's verdict positive | ⬜ pending the pilot |

### Open items before declaring v0.1 shipped

- **Live-verification sweep** — run the Part B passes in
  [PilotReadiness.md](PilotReadiness.md) on prod (first real gateway calls, the
  AI/reconcile/adaptation/cross-owner flows, M30 structured-data check, two-repo
  invariant re-check) before the pilot.
- **M8.3 pilot** — run with 1–3 chemistry educators against criteria 1 & 6
  (the last substantive gate); protocol + success bar in
  [PilotReadiness.md](PilotReadiness.md) Part C.
- ~~**Deferred chore** — bump renderer to orz-markdown 1.1.0~~ — done and
  overtaken: the renderer is on orz-markdown ^2.4.0 (2026-10-23).

Closed recently: no-lock-in build config (criterion #3 — committed to the
public template); M7 portal (migration 0004 applied).

## Phase 2 sub-modules (v0.2–v0.3 — authoring depth & chemistry-first)

**Goal:** make the workspace genuinely good for a chemist and scale a package
from one page to a full multi-module course, while maturing the
artifact/approval/versioning machinery. The v0.1 thesis loop works; Phase 2
deepens it. Same conventions as v0.1: each sub-module has a "Verify by"
acceptance check and is independently implementable.

**Suggested sequencing & grouping** (→ = depends on):

- **v0.2 (authoring core): ✅ done** — M9 multi-chapter → M10 risk-tiered
  approvals → M14 accessibility.
- **v0.3 (carriers & assets):** **M11.0 carrier foundation** (`orz-artifacts`
  codec + kind registry; reference resolver over the public `materials` layer —
  no new layer; `validate()`) →
  M11 Ketcher `.ketcher.svg` → plot `.plot.svg` → M13 document carriers
  (`.slides.html`, `.md.pdf`) → M12 import (lossless carrier re-import + lossy
  foreign import + bulk local upload) → M15 snapshots & citation (pins asset
  permalinks) → M16 model gateway. See
  [specs/carriers-and-assets.md](specs/carriers-and-assets.md).
- **M17 local mode & entitlements** (parallel track): builds on the carrier
  single-file portability (needs M11.0); the entitlement seam is the hook future
  accounts/paid-AI/cloud-sync attach to. See [specs/local-mode.md](specs/local-mode.md).

**Cross-cutting dependencies:**
- **The carrier foundation (M11.0) gates M11/M12/M13** — one primitive
  (self-contained dual-extension file + kind registry) underlies structures,
  plots, slides, PDF, and `.md.html`. It **supersedes the old orz gap #5
  blocker** (the registry is strictly more useful than per-block attrs).
  `orz-artifacts` (orz-stack Phase B) owns the codecs; `package-contract` owns
  placement/identity. See
  [specs/carriers-and-assets.md](specs/carriers-and-assets.md) and
  [orz-stack/docs/ConsolidationPlan.md](../../orz-stack/docs/ConsolidationPlan.md).
- All AI features route through the **risk tiers (M10)**; the **execution &
  model-access design** is in [specs/ai-architecture.md](specs/ai-architecture.md);
  the **course/chapter model** in [specs/course-structure.md](specs/course-structure.md).

**Phase 2 exit criteria:** an educator builds a multi-module chemistry course
with drawn structures and plots (reused across chapters via permalinks),
generates slides + printable PDFs, imports source materials *or* uploads a
complete locally-authored project, snapshots and cites an offering, and works
with accessible, risk-tiered AI assistance under bounded, attributable cost.

### M9 — Multi-chapter courses

Course = one package = one static site with an index + many chapters (v0.1's
single chapter is the degenerate case). See [course-structure.md](specs/course-structure.md).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 9.1 | Manifest `chapters` index + contract types (ordered chapters) | old packages (no index) read as one chapter; schema versioned, migration explicit | ✅ `ChapterRef` + optional `chapters[]` (additive; absent = single chapter); slug rule; 48 contract tests |
| 9.2 | package-ops chapter CRUD + ordering (over `chapterStudyGuidePath`) | unit tests: create / list / reorder / rename / delete chapters | ✅ `chapters.ts` (list/create/rename/reorder/delete; implicit→materialized); `deleteFiles` added to store; 18 tests |
| 9.3 | renderer multi-page site (index/TOC + per-chapter pages + inter-chapter nav) | site builds N chapter pages + index; single-chapter output unchanged | ✅ `buildCourseSite` (TOC + per-chapter pages + prev/next; single = inline); `buildSite` kept; 23 tests |
| 9.4 | Editor chapter switcher wrapping the single-doc editor | author a 2-chapter course; switch/reorder; per-chapter save | ✅ ChapterBar (add/select/rename/reorder/delete); per-chapter edit+save; GitHub-backed packages sync chapter files + manifest |
| 9.5 | Course index = student-facing chapter TOC | published landing lists chapters with working links | ✅ site build + in-app preview use `buildCourseSite` (index TOC) |
| 9.6 | Concepts + objectives — the hidden planning layer (data → ops → editor → linkages) | author a concept map + objectives in the workspace; the study guide drafts from them and the coherence agent checks against them | ✅ contract schemas (`ConceptMap`/`Objectives`); package-ops `planning.ts` load/save (course/chapter, public layers, facade; 10 tests); web `PlanningPanel` (Author group) edits the map+objectives; **map→study-guide** drafting (`draftOutlineFromPlan` → Tier-2 queue); **map→coherence-agent** (objectives/concepts feed the M18 agent's coverage/ordering checks). Not rendered on the student site. Chapter-scope editor UI + objective↔block alignment recording later |

*Exit:* author and publish a 3-chapter course as one site.

### M10 — Risk-tiered approvals

Generalize the single Tier-3 publish gate into Tiers 1/2/3 (goal.md §2).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 10.1 | Tier-1 auto-apply + visible changelog + one-click undo (formatting, link repair, ID/schema housekeeping) | a tier-1 fix applies silently, shows in changelog, undoes cleanly; never changes meaning/public-private | ✅ `tidyChapterAction` auto-applies (`canAutoApply`), records undoable inverse, syncs to GitHub; "Changes & review" panel lists Tier-1 changes with Undo (restores inverse, then re-syncs) |
| 10.2 | Tier-2 batch review queue (accept / edit / reject, batchable) | drafted/restructured items queue; batch accept/reject works | ✅ AI drafts enqueue (no inline apply); queue accept/reject per item + **Accept all** (`batchAcceptReviewAction`, dedupes commits per path); accept applies by kind (draft→append block / tidy→write) |
| 10.3 | Tier-3 itemized review extended (assessments, license/attribution, suggest-back) | each tier-3 item reviewed individually with an explanation | 🔄 existing Tier-3 publish/register gates pinned by `BASE_TIER`; assessment/attribution/suggest-back item flows deferred to their feature milestones (M11/M15) |
| 10.4 | Tier policy config (tighten to "review everything"; loosening below Tier-3 impossible) | policy enforced; publish always requires explicit approval | ✅ contract: `effectiveTier`=max(base,minTier), Tier-3 pinned, never lowered (6 tests); `packages.review_all` (migration 0005); "Review all AI changes" toggle routes even tidy to the queue |
| 10.5 | Events: Tier-1 auto-applies logged as a separate category | acceptance-rate metrics reflect human decisions only | ✅ `tier1.auto-applied` / `change.undone` / `review.queued` logged distinctly from `ai.suggestion.accepted`/`rejected` (human decisions) |

*Exit:* AI changes flow through the correct tier; publish stays gated.

### M14 — Accessibility

WCAG 2.1 AA checks + status (goal.md §2). *(Completes v0.2; listed here in build order — M9 → M10 → M14.)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 14.1 | Automated a11y checks (heading order, alt text, contrast, link text) on study guide + site | failing items flagged with locations | ✅ pure `@alembic/a11y` (`auditHtml`/`auditFragments`, 33 tests) over **rendered HTML** (no 2nd markdown parser): img-alt, heading-order, empty-heading, link-text, table-header; editor "Accessibility" panel lists findings with per-block locations |
| 14.2 | Accessibility status in metadata + portal indicator | status recorded and shown on the index | ✅ `accessibility` manifest field (additive); "Re-check & record" rolls up all chapters → manifest (rebuildable projection); portal badge via `portal_registrations.accessibility_status` (migration 0006), set at register |
| 14.3 | AI remediation suggestions (Tier-2) | suggested fixes are reviewable | ✅ `suggestA11yFix` (ai-assist) drafts alt/link text → enqueued as Tier-2 `a11y-fix` in the M10 review queue; accept applies a located source rewrite (`applyA11yFix`); never auto-applied |

*Exit:* a package reports and improves its accessibility status. **Contrast** is theme-guaranteed (dark-elegant meets AA; authors don't set colors), so it isn't a per-content check.

### M11.0 — Carrier foundation (gates M11/M12/M13)

The single primitive: a self-contained dual-extension file (rendered payload +
embedded source + `kind`/`format` markers) and the **kind registry** that makes
adding the next type a registration, not a rewrite. See
[specs/carriers-and-assets.md](specs/carriers-and-assets.md).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 11.0a | Carrier codec — `embed`/`extract`/`detectVersion` per payload (SVG/HTML; PDF later); format-version markers; legacy = format 0 | round-trip + legacy fixtures pass; pure, Node + browser | ✅ new pure `@alembic/carriers` (future orz-artifacts): `embedSource`/`extractSource`/`detectFormatVersion`/`hasCarrier`; SVG `<metadata id="orz-carrier" data-orz-kind/format><![CDATA[…]]>` + HTML non-exec `<script>`; `]]>`/`</` escaping; legacy `orz-chart-meta`→format 0; 19 tests |
| 11.0b | Kind registry (`CarrierKind`: id, role, extension, payload, formatVersion) | a new kind registers without touching consumers | ✅ `registerKind`/`getKind`/`getKindByExtension` (longest-suffix)/`listKinds`/`BUILTIN_KINDS` (ketcher, plot = svg/asset; md, slides = html/document); editors bound web-side |
| 11.0c | Carrier reference resolver over the public `materials` layer (public-only refs, fail-closed) — **no new layer** (contract v1 layer set is closed; `materials` already covers diagrams/images/charts) | public docs cannot reference private files; path rules hold | ✅ contract `assertPublicReference` (throws on private layer), `classifyReference` (live/pinned/external), `livePermalink`/`pinnedPermalink` |
| 11.0d | Asset records (stable id + content hash, reusing M3 hashing) + required alt text | asset round-trips with stable id; alt text travels | ✅ contract `AssetRecordSchema` (`ast-…` id, path, kind, payload, `hashContent`, required `altText`); package-ops `listAssets`/`readAsset`/`writeAsset` over `materials/` (5 tests) |
| 11.0e | `validate(project, {knownKinds})` (pure) — one contract, two surfaces (validator == Agent Skill) | a conforming local project passes the same check the importer runs | ✅ contract `validateProject(input, {knownCarrierExtensions})` — manifest parse, path/repo rules, chapter study-guide presence, carrier-in-public-layer; collects issues, injects kinds (no registry dep). **Updated 2026-08-28:** `ValidationIssue` gained optional `severity: "error" \| "warning"` (absent = error), and a declared chapter with no study guide is now a **warning** (`ok` stays true) — under "slots, not placeholders" an unwritten chapter is a legitimate state and must not block an import |

*Exit:* ✅ an asset carrier round-trips through the codec; a registered kind is
consumed by package-ops asset ops without bespoke code (editor/importer/renderer
wiring follows in M11/M11b/M13/M12).

### M11 — Chemistry-first: structures (`.ketcher.svg`)

First asset kind on the carrier foundation. (Borrows the idea from
`vscode-ketcher`, not its untested internals.)

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 11.1 | Ketcher editor integration (draw/edit) → `.ketcher.svg` carrier | draw a structure; SVG + embedded source saved | ✅ self-hosted standalone build (`pnpm fetch:ketcher` → `apps/web/public/ketcher/`, gitignored, 96 MB, v3.12.0) in a lazy same-origin iframe (`ketcher-editor.tsx`); `saveStructureAssetAction` → `writeAsset`. **Verified live** on alembic.orz.how (draw→save→insert→preview round-trip works) |
| 11.2 | Insert by reference + intra-package search & click-insert | searchable asset picker inserts the correct reference | ✅ `StructuresPanel` (searchable asset list, Insert/Edit; Draw-new) + caret-aware `insertMarkdown`; `listAssetsAction`/`readAssetAction`. Follow-up: persist asset alt for re-insert (now empty `![]()` on re-insert) |
| 11.3 | Structure rendering in preview / site / exports (as `<img>`, inert) | structure renders in preview and the published site | ✅ preview rewrites `materials/…` refs → `GET /api/asset/[pkg]/[...path]` (store-served, public-only). Follow-up: published-site path resolution + permalink pinning with M15 |
| 11.4 | AI alt-text from structure source (chemistry-first a11y) | alt text generated then reviewed (Tier-2) | ✅ ai-assist `suggestStructureAltText` + `suggestStructureAltTextAction`; "Describe with AI" prefills an editable alt field (educator reviews before save) |

*Exit:* ✅ a chemistry section with a drawn, reusable structure publishes with alt text — verified live on alembic.orz.how. Follow-ups (non-blocking): asset alt persistence for re-insert; published-site asset path resolution (with M15 pinning).

### M11b — Plot/chart asset kind (`.plot.svg`)

Second asset kind — proves the registry generalizes (adding it touches only one
registration). Plotly spec as source. (Borrows from `orz-plot-vscode`.)

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 11b.1 | Plot editor (Plotly spec) → `.plot.svg` carrier | author a chart; SVG + embedded spec saved | ✅ `plot-editor.tsx` (lazy-loads vendored Plotly basic via `pnpm fetch:plotly` → `/vendor/`, gitignored, ~1 MB; spec textarea + live preview; `toImage` SVG → `saveAssetAction`). **Verified live** (Vercel build vendors Plotly via `fetch-vendor`; plot render works in production) |
| 11b.2 | Registered as a kind; reuses §11.2 insert/search path with no new plumbing | plot assets appear in the same picker as structures | ✅ `plot` already in `BUILTIN_KINDS`; generalized `saveAssetAction` (kind-aware path/ext) + `AssetsPanel` (Draw structure / New chart; Edit by kind) — **no new server/route/store code** (proves the registry generalizes) |
| 11b.3 | Static-SVG render on the published site (no heavy runtime) | chart renders without bundling Plotly into the site | ✅ by design — the carrier stores the rendered SVG; the site shows it via `<img>`; Plotly is authoring-only (vendored, never bundled into the site) |

*Exit:* ✅ a second asset type ships by registration + one editor — the shared pipeline (picker, save, `/api/asset`, preview) was reused unchanged. **Verified live** (Plotly vendored via the Vercel `fetch-vendor` build command; plot render works in production).

### M13 — Document carriers (`.slides.html`, `.md.pdf`)

Derived carriers on the same codec; complete the derived-artifact lifecycle.

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 13.1 | Document codecs for `.md.html`/`.slides.html` on the carrier codec; legacy = format 0 | embed/extract with format markers; old files extract | ✅ renderer `mdhtml.ts` migrated to `@alembic/carriers` (`id="orz-carrier"`, kind `md`); old `id="md-source"` reads as format 0; `slides.ts` (`buildSlidesHtml`/`extractSlides`/`slidesSourceFromBlocks`/`splitSlides`); 33 renderer tests. Design review of the extensions captured in [carriers-and-assets.md §4a](specs/carriers-and-assets.md) to feed back |
| 13.2 | `.slides.html` generation from blocks + carrier round-trip | slide deck generated; source embedded + extractable | ✅ lightweight **self-contained** deck (sections + dark-elegant + inline scroll-snap/arrow nav; no reveal.js, no CDN); `generateSlidesArtifact` (package-ops) derives one slide per section; web "Generate slides" + View/Download via `/api/asset`; round-trips |
| 13.3 | `.md.pdf` generation (worker-side, paged.js/Chromium) + carrier | PDF generated with embedded source | 🔄 **design done** ([§4a](specs/carriers-and-assets.md): worker Chromium + `source.md` attachment + inline KaTeX); interim **Print → Save as PDF** from `.md.html` shipped. Full worker pipeline deferred to the worker tier |
| 13.4 | Slides as derived artifacts (source blocks + staleness, reuse M3) | edit a source block → slide flagged stale | ✅ `slides` added to `DerivedArtifactKind`; deck recorded with source-block hashes; `listArtifacts` flags stale; regenerate is deterministic/idempotent (one deck per chapter, reuses artifact id). Test covers stale-on-edit |
| 13.5 | AI-assisted merge for stale artifacts (regenerate / merge / keep-mine complete) | merge applies block changes while preserving local edits, with review | ⬜ (slides regenerate deterministically; AI merge for hand-edited decks later) |

### M12 — Import & local-first upload

Lossless carrier re-import + lossy foreign import + bulk local-project upload.

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 12.1 | Lossless re-import of any registered carrier (`.ketcher.svg`/`.plot.svg`/`.md.html`/…) | carrier `extract()`ed → asset/document registered, no AI | ✅ package-ops `classifyImport` (asset→store under `materials/`; document→extract markdown; markdown passthrough; binary→unknown); web `importFileAction` (asset stored + synced; document/markdown → blocks appended deterministically). 5 import tests |
| 12.2 | Lossy foreign import: Word (.docx), PDF, PPTX, images → normalized | each format yields normalized content | 🔄 **deferred to the worker tier** (heavy parsers: mammoth/pdf/pptx, npm-flaky here). Text path is covered via 12.3; binary types report "coming (server-side)" |
| 12.3 | AI-assisted restructuring into blocks (Tier-2 queue) | imported doc becomes reviewable study-guide blocks | ✅ ai-assist `restructureToBlocks` (6 tests); web `restructureImportAction` → Tier-2 `import-blocks` change; accept branch appends the reviewed sections. Paste notes → reviewable study guide |
| 12.4 | Bulk local-project upload = lossless re-import over a tree, validated by `validate()` | a conforming local project uploads with zero friction | ✅ **shipped 2026-08-28 (Wave 3)** — whole-course **zip** upload into a published course: signed URL → private `staging` bucket (no request-body cap; **50 MB** product limit) → `/api/populate-package` plans against repo head + registry, gated by a **plan-diff confirmation**, then writes **repos-first** through `writeThrough`; **idempotent + resumable**, so an interrupted run continues. `validatePackageForImport` (over `validate()`) is the gate. Folder (non-zip) upload and direct-to-GitHub ingest remain deferred |
| 12.5 | Provenance + imported-markdown ID fallback (sidecar/content-hash until native IDs) | imports carry source + attribution; un-ID'd matched (contract §6 r9) | 🔄 `import.completed` event records the source; imported markdown gets block IDs minted on save (existing path). Full content-hash sidecar matching later |

*Exit (demo):* re-import a carrier (`.ketcher.svg` / `.md.html`) or Markdown losslessly, paste notes → AI-restructured reviewable sections, or upload a whole course as a zip (12.4, shipped 2026-08-28). **Foreign binaries** (.docx/.pdf/.pptx parsing, 12.2) remain designed and deferred to the worker tier.

### M15 — Snapshots & citation

Named immutable versions + citable scholarly output (goal.md §5).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 15.1 | Snapshot = Git tag via the bridge; create / list | a named snapshot is created and listed | ✅ github-bridge `getDefaultBranch`/`listTags`/`createTag`; web `createSnapshotAction` (tags the public-repo head; name→tag slug) + `listSnapshotsAction`; `SnapshotsPanel` in the Publish & share group |
| 15.2 | Restore-from / compare snapshots | "what changed between offerings" shown in educator language | 🔄 snapshots listed with a **View** link (GitHub tag page); GitHub-native compare/restore deferred (heavy; educator-language diff is future) |
| 15.3 | Citation: stable snapshot URL + version; `CITATION.cff` generation | citation metadata generated per snapshot | ✅ package-ops `generateCitationCff` (pure; SPDX license, version, author, date; 2 tests) + web `addCitationAction` commits `CITATION.cff`; each snapshot has a stable tag URL |
| 15.4 | Opt-in DOI minting (Zenodo or equivalent) | snapshot → DOI on opt-in | ⬜ deferred (external Zenodo integration; opt-in) |
| 15.5 | Adaptation/citation target snapshots (`adaptedFrom.snapshot`) | an adaptation references a snapshot, not a moving head | ✅ shipped with M26.1 — block-level `adaptedFrom.snapshot` field exists (`packages/package-contract/src/blocks.ts`); the package-level adaptation record (`AdaptationSource.snapshot`) is threaded through `adaptBlocksInto` so an adaptation pins a snapshot, not a moving head |
| 15.6 | Pin carrier-asset references to SHA permalinks on snapshot/publish (live → frozen) | a snapshot's pages reference assets at a fixed commit, not a moving branch | ✅ **by design** — a snapshot tags the *whole repo*, so `materials/…` references resolve to that tag's immutable content (content + assets frozen together). Explicit raw-permalink rewriting is optional and unneeded for repo-relative refs |

*Exit:* ✅ snapshot a published course offering (immutable tag) and cite it
(`CITATION.cff` + stable URL). Compare/restore + DOI are deferred follow-ups.

### M16 — Model gateway & task routing

Cost/scale via a gateway + per-task model selection. See [specs/ai-architecture.md](specs/ai-architecture.md).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 16.1 | Gateway provider (OpenAI-compatible: LiteLLM — chosen 2026-08-28 —, OpenRouter; Portkey originally) behind `AIProvider` | provider swap with no workflow-code change | ✅ ai-assist `GatewayProvider` (OpenAI-compatible, native fetch — works with OpenRouter/Portkey/OpenAI); `lib/ai` selects it when `AI_GATEWAY_URL`/`AI_GATEWAY_API_KEY` set, else Gemini. 49 ai-assist tests |
| 16.2 | task→model routing map (cheap/fast vs strong) | each task uses its configured model | ✅ ai-assist `modelForTask`/`DEFAULT_ROUTING` (pure); `GovernedProvider` injects the per-task model (`AI_MODEL_DEFAULT` overrides default), unless a call pins one |
| 16.3 | Budgets / quotas per user + per institution; usage attribution | quota enforced; usage attributable | 🔄 per-user **token budget** (`recent_ai_token_usage` RPC, migration 0007; `AI_TOKEN_BUDGET`/`AI_BUDGET_WINDOW_SECONDS`; `BudgetExceededError` surfaced) on top of the existing rate limit; usage attributable via `ai_invocations` (tokens already logged). Per-institution quotas + dashboards later |
| 16.4 | Governed logging via the gateway; data-handling review (FERPA/IRB) | prompts/outputs logged under governance; third-party data handling reviewed | 🔄 governed logging in place (`ai_invocations`, owner-insert-only, never in a repo); the third-party data-handling review (FERPA/IRB; what a gateway/provider may retain) is captured as an ops/compliance task in [ai-architecture.md](specs/ai-architecture.md) |

*Exit:* per-task model selection + per-user budgets live; still provider-swappable. **Migration 0007 applied; the budget activates once `AI_TOKEN_BUDGET` is set.**

### M17 — Local mode & entitlements

A light, **anonymous, local** editor (open/edit/save supported files on disk; no
account, no cloud, no AI), plus the **entitlement seam** future accounts / paid
AI / cloud sync plug into. OER content stays open; the service (platform + AI)
is the paid part. See [specs/local-mode.md](specs/local-mode.md).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 17.0 | Entitlement seam: `Capability`/`Identity`/`resolveEntitlements` (the monetization hook) | anonymous resolves to `{localFile}`; cloud user → full set; future plans add caps here only | ✅ `lib/entitlements.ts` (pure; `resolveEntitlements`/`can`/`ANONYMOUS`); studio consumes it. App-wide server enforcement + `AuthProvider` (Google) land with paid AI (M16/v3) |
| 17.1 | `PackageOps` interface + local impl over `LocalPackageStore` (File System Access) | the editor runs save/load against a local store with no server call | 🔄 v2 (local **projects**); not needed for the v1 single-file studio |
| 17.2 | Single-file studio: open/edit/save Markdown & `.md.html`; "new note"; FSA + download fallback | open a `.md.html` from disk, edit, save back (no account) | ✅ `/studio` (anonymous): New note / Open file (`.md`/`.md.html`, carrier source extracted client-side via `@alembic/carriers`) / live preview / Save `.md` (local) / Save `.md.html` (stateless `/api/render/md-html`); FSA `showSaveFilePicker` + download fallback. **Structures/plots/slides editing deferred** (their editors need a storage-agnostic save callback) |
| 17.3 | Client-capability audit (browser-clean path; Web Crypto hashing) | editing runs in the browser with no Node-only deps | 🔄 carriers codec is browser-clean (studio uses it directly); preview + `.md.html` build run server-side (orz-markdown isn't browser-safe — stateless, nothing stored). Full audit (Web Crypto hashing) with local projects (v2) |
| 17.4 | *(later)* v2 local projects, v3 paid AI + accounts, v4 cloud sync | each lands behind the entitlement resolver, no feature rewrite | ⬜ |

*Exit (v1):* ✅ a visitor opens a `.md.html` / Markdown file from disk, edits it,
and saves it back — anonymous, no cloud, no AI. Structures/plots/slides editing
in the studio + local *projects* are the next iterations. The entitlement
resolver is the single place future paid tiers attach.

## Phase 3 sub-modules (v0.4 — agent harness & repository intelligence)

**Goal:** move multi-file, repository-aware work from hand-rolled code to a
bounded agent, and absorb external edits cleanly. Per
[ai-architecture.md](specs/ai-architecture.md), the Tier-B coherence agent is the
differentiator; per [forward-compatibility.md](specs/forward-compatibility.md)
it is a *producer of reviewed changes* through `packageOps` + tiers +
`validateCommitPlan` — never a parallel write path; output is typed data.

**Posture:** the Tier-B agent is built as a **bounded, app-orchestrated agent**
over the single-call `AIProvider` (provider-swappable), not a container/CLI
coding-agent. The full container-CLI harness and full git-history-rewrite
tooling are explicitly **deferred to the worker tier**, behind the same
swappable boundaries.

### M18 — Bounded coherence agent (Tier B)

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 18.1 | `ProposedChangeSet` contract (typed agent output) + validator | round-trips; validator enforces block-ID integrity (refs exist, reorder = permutation, IDs never invented) | ✅ contract `proposals.ts` (versioned envelope; `update`/`create`/`reorder-block` ops — no destructive delete; `CoherenceFinding`; `validateProposedChangeSet`); `coherence-edit` Tier-2 change kind; append-only `agent.run.*`/`reconcile.*` events. 9 tests |
| 18.2 | Bounded coherence agent + harness boundary (ai-assist) | agent emits a schema-valid set from package context; harness swappable; ID-preservation enforced | ✅ `coherence-agent.ts`: `CoherenceHarness` interface (engine swappable), `createProviderCoherenceHarness` (strict `COHERENCE_SYSTEM` prompt, tolerant JSON parse, marker-strip, version-stamp + schema-validate), `createStubCoherenceHarness` (no-network). `coherence-agent` task routed to the strong model. 6 tests |
| 18.3 | package-ops agent read/apply surface (bound to `packageOps`) | gather context across chapters; apply an accepted set through `saveStudyGuide` only | ✅ `coherence.ts`: `gatherCoherenceContext`/`blockIdsByChapter`/`applyProposedChangeSet` (validates then applies update/create/reorder via the one validated write path; subset via `operationIndices`); wired into the `packageOps` facade. 8 tests |
| 18.4 | Thin web client: run the agent, route results into the Tier-2 queue | educator runs a whole-course review; suggestions appear as reviewable items; accept applies through `packageOps` | ✅ `agent-actions.ts` `runCoherenceAgentAction` (governed provider = rate limit + token budget; gathers context, runs the agent, queues one `coherence-edit` per op, logs `agent.run.*`); `change-actions` accept branch applies via `applyProposedChangeSet` (stale-tolerant); `CoherencePanel` in the Review group. typecheck + build green |

*Exit:* ✅ an educator requests a package-wide coherence review and reviews the
proposed edits as Tier-2 teaching-material changes. **Needs a live in-app pass**
(requires a configured AI provider; the agent core is unit-tested with a fake
provider + stub harness).

### M19 — Agent execution & gating

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 19.1 | Agent run behind the worker job interface (in-process for dev; worker-ready) | a coherence run is modeled as a job; runs in-process now, movable to the worker tier | 🔄 `AgentRunJob`/`AgentRunResult` job contract added to `apps/worker/jobs.ts` (the forward-compat seam, mirroring `BuildSiteJob`); execution stays in-process in `runCoherenceAgentAction`. Worker-tier `handleAgentRun` is a stub — moving Tier B to the container worker is deferred (same pattern as the build job) |
| 19.2 | Gating: entitlement + per-user token budget (Tier B is the expensive tier) | a run is blocked when budget is exhausted; usage attributable | 🔄 budget/rate-limit enforced via the governed provider (M16); usage attributable via `ai_invocations`. Explicit per-run quota / entitlement cap later |

### M20 — External-edit reconciliation

Absorb edits made directly in GitHub/VS Code ("foreign commits") into Alembic's
projection — or quarantine them when they break an invariant.

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 20.1 | Detect foreign commits (last-synced SHA vs remote head) | divergence detected; clean repo = no-op | ✅ `packages.last_synced_sha` (migration 0008); `lib/github` records it on every commit; github-bridge `compareCommits(base,head)` lists changed paths (9 tests) |
| 20.2 | Rebuild projection from repo content + re-validate invariants; quarantine on violation | a foreign edit that leaks a private path into the public repo, or corrupts block IDs, is **held back** (store untouched) | ✅ package-ops `reconcilePublicRepo` (network-free `RepoReader`): validates every changed path with `assertPathAllowedInRepo` + block-ID integrity, **collect-all then fail-closed** — absorb only a fully-clean changeset, else quarantine writing nothing. 11 adversarial tests (leak + dup-ID + mixed quarantine prove no partial absorb) |
| 20.3 | Reconcile-first saves (no force-push); educator-facing reconcile | save refuses to overwrite an external commit; a "Check for outside changes" surface absorbs/quarantines | ✅ save detects head≠last-synced and skips the auto-sync with a warning (local save still persists; never force-pushes — commits keep `base_tree`); `reconcilePackageAction` + `ReconcilePanel` (Review group) absorb clean changes / show quarantine violations; `reconcile.completed`/`reconcile.quarantined` events |

*Exit:* ✅ an external edit to the public repo is absorbed cleanly, and a
boundary-violating one is quarantined for review — the durable core is fully
unit-tested (no network/AI). **Needs a live pass** (edit a connected repo in
GitHub, then "Check for outside changes"). Private-repo reconciliation + a
3-way merge for same-file conflicts are future. (Migration 0008 applied.)

### M21 — Leakage remediation

Detect private content in the public repo → documented remediation procedure
(history purge + forced re-publication + incident note). See
[specs/leakage-remediation.md](specs/leakage-remediation.md).

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 21.1 | Full-tree leak detection (audit the whole public repo, not just a diff) | a private-layer/non-allowlisted path in the public repo is flagged | ✅ github-bridge `listTree` (recursive, `truncated` flag); package-ops pure `findLeakedPaths` (reuses fail-closed `assertPathAllowedInRepo`; 2 tests); web `scanPublicRepoForLeaks` + `scanForLeaksAction` + "Scan for leaks" in the Review panel; `leak.detected`/`leak.remediated` events |
| 21.2 | Remediation procedure (history rewrite + forced re-publication + incident note) | runbook is actionable; mechanism exists | ✅ [leakage-remediation.md](specs/leakage-remediation.md) runbook (contain → confirm scope → clean re-publication via `publishToBranch` parentless root commit *or* `git filter-repo` → forced re-publish → incident note → verify; secret-rotation + GitHub-cache caveats). The destructive purge is a **guarded operator step**, not one-click |
| 21.3 | One-click in-app remediation execution | confirmed in-app purge & re-publish | ⏸ deferred (too dangerous to automate for the demo; mechanism exists via `publishToBranch`, gated behind the runbook). History-walking detection + private-repo audit also deferred |

*Exit:* ✅ a leak in the public repo is detected by audit and there is an
actionable remediation procedure; commit-time validation + M20 quarantine keep
leaks from entering via Alembic. **Completes the Phase-3 core (M18–M21).**

## Phase 4 sub-modules (v0.5 — assessment & question templates)

**Goal:** the assessment-support layer with hard public/private boundaries —
instructor-defined question templates → AI-generated items → LMS export, with
answer keys and embargoed assessments that never touch the public repo.

**Prerequisites already in place:** concept/objective alignment substrate (M9.6);
Tier-3 change kinds `assessment-edit`/`answer-key`/`suggest-back` (M10, pinned at
Tier 3); the two-repo invariant + leak audit (M5/M20/M21) for answer-key safety;
release gates (M6.3) to extend. The deferred **M10.3 Tier-3 itemized assessment
review** folds into M22/M24.

**Layers (closed set — no new layer):** question templates + public-safe supports
→ the public **`assessment-support`** layer; answer keys + embargoed assessments
→ the private **`private-instructor`** layer.

**Worker-tier dependency — pinned by this plan:** M22–M24 are contract +
single-call AI + in-process work and need **no** worker tier. LMS export (M25) is
a **pure XML transformer + in-process zip** (QTI XML; Common Cartridge `.imscc` =
zip of XML + manifest) — lighter than the Chromium PDF path, so it is feasible
server-side **without** standing up the worker tier. ⇒ **Phase 4 does not force
the worker tier.** (The worker tier remains needed for PDF/foreign-import/
worker-side agent — the separate Phase 3.5 infra block.)

### M22 — Assessment & question-template contract *(durable core, pure)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 22.1 | Question-template schema (concept/objective alignment, context, difficulty, representations, parameters, misconception targets) | a template validates; references concept/objective ids | ✅ contract `assessments.ts` `QuestionTemplateSchema` + `Difficulty`/`Representation`/`TemplateParameter` |
| 22.2 | Assessment blueprint schema (selection of templates/objectives, weighting, embargo metadata) | a blueprint validates against the contract | ✅ `AssessmentBlueprintSchema` (entries: templateId/count/weight; objectiveIds; `Embargo.releaseAt`) |
| 22.3 | Question-item + answer-key records (item in `assessment-support`; key in `private-instructor`; alignment back to template/objective) | placement enforced by `assertPathAllowedInRepo`; key path is private-only | ✅ `QuestionItemSchema` (public, no answer) + `AnswerKeySchema` (private); path helpers + `assertAnswerKeyPrivate`; 8 tests (96 contract) |

### M23 — AI question generation *(Tier A — single-call, no worker tier)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 23.1 | Generate items from a template (ai-assist), respecting instructor design + alignment + misconception targets | generated item matches the template's constraints | ✅ ai-assist `generateQuestions(provider,{template,count})` — pairs public stem/choices with the PRIVATE answer/rationale; prompt forbids leaking the answer; `stubGenerateQuestions` for offline; `assessment-item` routed to the strong model. 6 tests (55 total) |
| 23.2 | Items routed through review (Tier-2 draft / Tier-3 for answer keys) + provenance to the template | each item reviewed; key generation is Tier-3 itemized | ✅ web `generateItemsAction` enqueues each item as a **Tier-3** `assessment-edit` review (with templateId provenance); surfaced in "Changes & review"; Tier-3 excluded from batch-accept (itemized only). **Needs a live pass** (AI gateway on Vercel) |

### M24 — Private-repo answer keys & embargo *(security-critical; in-process)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 24.1 | Answer keys written only to the private repo; never staged public (reuse the two-repo invariant) | adversarial test: a key can't reach the public repo via any path | ✅ package-ops `saveAnswerKey` (repo:"private", `assertAnswerKeyPrivate`); web accept writes item→public + key→private via `syncPrivateFilesToGitHub` (commit plan `repo:"private"`, `validateCommitPlan` fails closed). Adversarial test: a sentinel answer lands only in the private partition, zero public files |
| 24.2 | Embargoed assessments: auto-release date + owner-only early lift | embargo metadata gates publication; lift is Tier-3 | 🔄 contract `Embargo` + ops `isReleased()` done; the blueprint/embargo editor UI + early-lift action are a follow-up |
| 24.3 | Answer-key leakage checks in release gates (extend M6.3 + the M21 audit) | a publish carrying a key/embargoed item is blocked with an educator-facing reason | ✅ release-gates "Answer keys & embargo" check (fails if any private/answer-key path is staged public); active in the existing publish flow |

### M25 — One-way LMS export (QTI / Common Cartridge) *(pure transformer + zip)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 25.1 | QTI item/assessment XML transformer over assessment data (pure, like the renderer) | exported XML validates against QTI; round-trips key fields | ✅ package-ops `buildQti12` (QTI 1.2 `questestinterop`; MCQ → response_lid + resprocessing scoring the choice equal to the key answer; open → response_str + model-answer feedback; XML-escaped) |
| 25.2 | Common Cartridge `.imscc` packaging (manifest + XML, in-process zip) | the package imports into Canvas/Moodle | ✅ `buildCommonCartridge` (CC 1.1 `imsmanifest.xml` + QTI file) + dependency-free **stored-zip writer** (`zipStore`, hand-rolled CRC-32, verified against system `unzip`) + `exportCommonCartridge`; **no npm dep added**. 15 tests (131 package-ops) |
| 25.3 | Export excludes embargoed/answer-key content unless owner-authorized | export of a public-safe set carries no private content | ✅ web `GET …/export/lms` is owner-authenticated (= owner authorization); reads keys from the private partition, returns the `.imscc` download, logs `export.lms`; "Export to LMS (.imscc)" in the Assessments panel. Per-blueprint embargo gating lands with the blueprint UI follow-up |

*Exit:* an instructor runs a quiz cycle — template → generated questions →
export to LMS — with keys never touching the public repo.

## Phase 5 sub-modules (v0.6–v0.7 — adaptation ecosystem)

**Goal:** make reuse a two-way street — adapt/fork at every scale with lineage +
attribution + license-compatibility; pull upstream updates; suggest changes back;
deepen citation (DOI). Exit: two educators exchange improvements on a shared
package lineage without either touching Git.

**Prerequisites in place:** block identity + `adaptedFrom {packageId, blockId,
snapshot?}` on `BlockSchema` (P0); two-repo publishing (P1); external-edit
reconciliation M20 (migration 0008 applied; needs its live pass); snapshots M15 (tag =
immutable target) + `CITATION.cff` (M15.3) + stable snapshot URLs (M15.1);
`suggest-back` already a Tier-3 change kind (M10). Per the coherence pass, Phase 5
leads with the lineage contract (the deferred M15.5 `adaptedFrom.snapshot`).

**No worker tier needed** (all in-process / single-call AI). External
integrations (Zenodo DOI; GitHub PR materialization) are scoped/deferred.

### M26 — Adaptation & lineage (fork at every scale) *(durable core first)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 26.1 | Contract: package-level `adaptedFrom` (manifest) + `adaptedFrom.snapshot` (blocks, M15.5) + pure license-compatibility (`canAdapt(source,target)`) + attribution record | adapting CC-BY→CC-BY-SA allowed; NC/SA incompatibilities rejected; lineage validates | ✅ contract `adaptation.ts` `canAdapt` (CC 4.0 matrix, reasons), `AdaptationSource` (required attribution, snapshot pin); manifest `adaptedFrom` (additive); block `adaptedFrom.snapshot` already present. 7 tests |
| 26.2 | package-ops adapt ops: copy block / artifact / chapter / whole course with NEW ids + `adaptedFrom` lineage (+ `replacesId` where replacing), attribution preserved, gated on `canAdapt` | unit tests: fork a chapter → new ids, lineage + attribution recorded; license-incompatible adapt blocked | ✅ package-ops `adaptBlocksInto` (license-gated; new minted ids via `saveStudyGuide`; per-block lineage in public `provenance/adaptations.json`; throws `AdaptationNotAllowedError`) + `loadAdaptationProvenance`. 4 tests (135 package-ops). Whole-package fork (createPackage + manifest.adaptedFrom) is a thin follow-up |
| 26.3 | Thin web "Adapt" flow (adapt a block/chapter/package into the educator's workspace) | educator adapts content; new package/blocks carry lineage | ✅ `adapt-actions` (`listAdaptSourcesAction`, `adaptChapterAction` — license-gated, syncs chapter + provenance to GitHub, logs `adaptation.completed`) + `AdaptPanel` (Author group). Adapts among the educator's own packages; cross-owner/portal adaptation is a follow-up |

### M27 — Pull updates (upstream → adapter)

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 27.1 | Detect upstream changes to adapted blocks (M3-style hash drift over the lineage) | an edit to a source block surfaces an available update; clean = none | ✅ lineage (M26) now records `sourcePath` + `sourceContentHash`; package-ops `detectUpstreamUpdates` flags entries whose source hash drifted (skips legacy/removed). 4 tests (139 package-ops) |
| 27.2 | Take-update / keep-mine with recorded divergence | take applies upstream + clears flag; keep leaves content but acknowledges (clears flag) | ✅ `applyUpstreamUpdate(take|keep)` — both advance the stored hash; take replaces via `saveStudyGuide`, keep records divergence. Web `listUpstreamUpdatesAction`/`applyUpstreamUpdateAction` + AdaptPanel "Updates from upstream" (Take/Keep), syncs chapter + provenance, logs `upstream.update.applied` |
| 27.3 | AI-assisted merge for diverged blocks | merge upstream changes into the adapter's edited block, reviewed | ⬜ deferred (single-call provider merge → Tier-2 review; take/keep ship now) |

*Notes:* detection runs within the educator's own packages (same store); pulling
from a cross-owner upstream via GitHub ties to the cross-owner-adaptation
follow-up. AI-assisted merge (27.3) is the remaining slice.

### M28 — Suggest back (adapter → author)

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 28.1 | Block-level suggestion routed through the Tier-3 `suggest-back` gate (platform-mediated) | an adapter's improved block lands in the upstream author's review queue as a Tier-3 item | ✅ `listAdaptedBlocksAction` + `suggestBackAction` (uses the M26 lineage to find the upstream block; records a Tier-3 `suggest-back` change on the UPSTREAM package; logs `suggestion.sent`); AdaptPanel "Suggest your improvements back" |
| 28.2 | Author review applies the suggestion to their block | accept → the upstream block's title/body updates (id preserved), synced; reject discards | ✅ `change-actions` `suggest-back` accept branch (applies via `saveStudyGuide`, stale-tolerant); Tier-3 = itemized (excluded from batch-accept) |
| 28.3 | Optional materialization as a GitHub PR to the upstream public repo | a suggestion becomes a PR on the upstream repo | ⏸ deferred (external — needs a `createPullRequest` bridge + App PR permission on upstream) |

*Notes:* the platform-mediated path works within the educator's own packages
(same store/owner); cross-owner suggest-back (RLS-crossing insert into another
owner's queue) needs a service-mediated path — the cross-owner-ecosystem follow-up.

### M29 — Citation depth: DOI *(M15.4 — external, likely deferred)*

Opt-in **Zenodo DOI** minting on a snapshot (external API + token). `CITATION.cff`
+ stable snapshot URLs already shipped (M15.3/15.1). ⏸ pending a Zenodo account/token.

## Phase 6 sub-modules (v0.8 — portal & discovery)

**Goal:** turn the generated portal index into a real discovery hub, and close
the **cross-owner** ecosystem loop (discover a stranger's package → adapt it →
suggest back) that Phase 5 built same-owner-only. Exit (goal.md §6): a stranger
finds a package via the portal (or Google), previews it, and starts an adaptation.

**Prerequisites in place:** published packages + `/portal` index + gated
register/unregister (M7, migration 0004); accessibility badge
(`portal_registrations.accessibility_status`, M14.2); the adaptation engine
(M26–M28) — owner-agnostic at the contract/ops layer, only the RLS-crossing
plumbing is missing. **Entry prerequisite:** run the M20/M27/M28 live pass
(migration 0008 already applied) before cross-owner suggest-back/pull run against
real repos.

**Sequencing (per the post-Phase-5 coherence pass):** LRMI first (smallest, most
decoupled), then the cross-owner path (unblocks the portal's headline action),
then the search UI over it, then governance scaffolding.

### M30 — LRMI / schema.org `LearningResource` markup *(leading; decoupled)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 30.1 | Emit LRMI/schema.org `LearningResource` JSON-LD in published pages (rides `buildCourseSite`) | published pages carry valid `LearningResource` metadata (title, description, license, educational level, a11y); validates in a structured-data tester | ✅ renderer `learningResource`/`learningResourceJsonLd` (pure; license URL from contract `licenseUrl`; a11y hints only on a `pass`; `<` escaped) + `themedDocument` `headHtml` + `buildCourseSite` `meta` injects it on the index; web `site-actions` passes manifest-derived meta. 4 renderer tests. **Needs a structured-data-tester pass on a published site** |
| 30.2 | Portal index consumes the same standard metadata (no proprietary record) | the portal reads LRMI, not a bespoke format | ✅ `/portal` emits a schema.org `ItemList` of `LearningResource` (built from `portal_registrations` via the same `learningResource` builder) — the discovery hub is itself harvestable, no bespoke record |

### M31 — Cross-owner adaptation & suggest-back *(absorbed Phase-5 deferral; the real ecosystem)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 31.1 | Adapt a package you don't own (from the portal) — **public GitHub read** of a registered package → adapt into your workspace with lineage | a stranger's published package adapts in with `adaptedFrom` + attribution + license gate | ✅ groundwork `adaptGivenBlocksInto` (decouples source-read from target-write); github-bridge tokenless `fetchPublicRepoFile` (raw.githubusercontent — no RLS bypass, no token); web `adaptFromPortalAction` (gated on portal registration; reads alembic.json + first chapter; license-gated) + `listPortalAdaptSourcesAction`; AdaptPanel "From the portal (other educators)". Adapts the source's first chapter |
| 31.2 | Cross-owner suggest-back via a dedicated `suggestions` table (RLS: insert by any signed-in user targeting a registered package; select/resolve by the owner) | a suggestion from an adapter reaches a different owner's inbox; owner accepts → applies to their block | ✅ migration `0009_suggestions.sql` (RLS — consent = registration; owner-only resolve; **no service-role bypass**); `lib/suggestions`; `suggestBackAction` routes same-owner→review-queue vs cross-owner→suggestions inbox (via `getPackage` ownership check); `listIncomingSuggestionsAction`/`resolveSuggestionAction` (accept applies via `saveStudyGuide` + sync); `SuggestionsInboxPanel` (Review group). Migration 0009 applied |
| 31.3 | *(optional)* GitHub-PR materialization of a suggestion (bridge `createPullRequest`) | a suggestion can become a PR on the upstream public repo | ⏸ deferred (external) |

### M32 — Searchable portal

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 32.1 | Search + facet filters over the portal index | filter by text + discipline + license + accessibility; result count shown | ✅ `PortalBrowser` client component (search over title/description; discipline/license/accessibility facets, client-side over the small index); `/portal` page split into server (data + LRMI JSON-LD) + this browser. Quality indicators: license chip + a11y badge. **level / artifact-type / teaching-time facets need richer registration metadata** (follow-up) |
| 32.2 | Adaptation entry point wired to M31 | a listed package leads to adapting it | ✅ each result has "Visit site" / "Source" + an "Adapt →" link to the workspace, where the M31 AdaptPanel lists portal sources to adapt. (A one-click portal→adapt-with-preselected-source is a follow-up.) |

### M33 — Governance scaffolding

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 33.1 | ~~Registration limited to study participants~~ → **open to all educators** | any signed-in educator with a published, gate-passing package can list | ✅ **gate removed** (pilot UI/UX pass): `registerPackageAction` no longer checks eligibility; listing requires only GitHub-published + Tier-3 gates. The `portal_eligible` column + `/admin` toggle + `setPortalEligibleAction` were deleted (migration `0013` drops the column) |
| 33.2 | Reporting + takedown path | anyone can report a listing; operators review; takedown removes the listing | ✅ `portal_reports` table (RLS: insert by anyone, read by operators only); `reportPackageAction` + a "Report" control on portal cards; takedown = owner unlist or operator removal. Procedure in [specs/portal-governance.md](specs/portal-governance.md). In-app admin UI is Phase 7 |

*Exit:* ✅ during the grant, only participants list; the public can report; a
documented takedown path exists. **Completes the Phase-6 core (M30–M33).**
Full moderation + open registration + stewardship handoff are Phase 8.

## Phase 7 sub-modules (v0.9 — research operations & study readiness)

**Goal:** make Alembic a credible IUSE research instrument — a complete event
taxonomy, de-identified export for evaluators, centrally-managed AI credits, and
an admin/ops module. Exit (goal.md §7): onboard a participant cohort with uniform
AI access and produce clean exportable research data.

**Already in place (Phases 1–6):** a broad `research-events` taxonomy (authoring,
AI accept/reject/edit with **Tier-1 logged separately** from human decisions —
M10.5; reuse events `adaptation.completed`/`upstream.update.applied`/
`suggestion.sent`); per-user **token budget** + governed `ai_invocations` logging
(M16.3); append-only `research_events` (user-insert-only RLS; export is
admin/service-role). Remaining is export + admin + institution-level credits +
managed mode + the FERPA/IRB data-handling review (M16.4).

**No worker tier needed** (export = pure transformer; admin = read views; quotas
= logic). The org-installed-App managed mode (M37) is the external/heavier piece.

### M34 — Event taxonomy + de-identified export *(durable core first)*

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 34.1 | Confirm/extend the event taxonomy for study completeness (reuse, completeness, workload indicators) | the events needed for the study's metrics exist (or are added additively) | ✅ reviewed — broad coverage: authoring (create/edit/save w/ `durationMs` workload signal), AI accept/edit/reject with **Tier-1 logged separately** from human decisions, reuse (`adaptation.completed`/`upstream.update.applied`/`suggestion.sent`), a11y, import, agent, reconcile, leak, export. Additive if a specific study metric is missing |
| 34.2 | Pure de-identification + CSV/JSON serialization of `research_events` (stable participant pseudonym; never GitHub identity/content) | a row set exports to de-identified CSV + JSON; same user → same code; no raw user_id | ✅ research-events `deidentifyEvents` (caller injects a salted one-way `pseudonymize`, so the package stays dependency-free + the salt never lives there; drops raw user_id/package_id) + `eventsToCsv`/`eventsToJson` (RFC-4180 escaping). 5 tests (13 research-events total after M36). Download wiring lands in the M35 admin module |

### M35 — Admin / operations module

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 35.1 | Admin gate (`profiles.is_admin`) + service-role behind it | a non-admin is redirected; an admin reaches `/admin`; cross-user reads use the service role only after the gate | ✅ migration `0011` (`profiles.is_admin`); `lib/admin.requireAdmin` (checks own profile via user client, then hands out a service client); `lib/supabase/service` (service-role, server-only); "Admin" header link for admins |
| 35.2 | De-identified research export download | admin downloads CSV/JSON of de-identified events | ✅ `GET /admin/export?format=csv\|json` — service-reads `research_events`, applies the M34 `deidentifyEvents` with a salted one-way `exportPseudonymizer` (RESEARCH_EXPORT_SALT) |
| 35.3 | Status, error monitoring, consent/status flags + report review | admin sees counts + recent errors; resolves `portal_reports` | ✅ `/admin` page: package/registration/event counts, recent `error.surfaced`, open-report resolve/dismiss (the Phase-6 deferred admin UI). Participant eligibility toggle removed (listing is now open to all); demo-content management is a follow-up |

### M36 — Centrally-managed AI credits & quotas

| # | Sub-module | Verify by | Status |
| --- | --- | --- | --- |
| 36.1 | Usage visibility (admin dashboard over `ai_invocations`) | admin sees total tokens/calls, by task, top participants — never prompts/outputs | ✅ research-events pure `summarizeUsage` (totals + by-kind + by-user, token-only; 4 tests) + an "AI usage" section in `/admin` (service-reads token columns only) |
| 36.2 | Centrally-managed credits + consistent access | uniform per-user budget + gateway routing across the cohort | ✅ already delivered: per-user **token budget** (M16.3, `AI_TOKEN_BUDGET`) enforced uniformly + provider-swappable gateway/routing (M16) + governed logging. **Per-institution** grouping is a follow-up (needs an institution model) |
| 36.3 | FERPA/IRB third-party data-handling review (M16.4) | a per-deployment review record exists | ✅ [specs/data-handling-review.md](specs/data-handling-review.md) — what the AI path touches, gateway retention/region/FERPA/IRB checks, a per-deployment decision table. Mechanism built (owner-insert-only log, admin-only export, de-identified research export); the review itself is a per-deployment operator/PI action |

### M37 — Institution / workshop-managed mode *(⏸ deferred post-pilot)*

Org-installed GitHub App; bot commits authored as the educator; uniform managed
AI access for a cohort. **⏸ Deferred to post-pilot** (user decision, 2026-06-17):
heavy/external (org-level App install + bot-as-educator attribution), and best
shaped by what the pilot actually needs. Uniform managed AI for a cohort is
already covered by the per-user budget + gateway (M16/M36); the org-install piece
is the deferred part.

## Phase 2 deferred follow-ups (tracked)

Built milestones above carry ⏸/🔄 sub-rows where a slice was deliberately
parked. Consolidated here so nothing is lost (none is actively in progress):

- **Worker tier** (gates several): real `.md.pdf` generation (Chromium/paged.js,
  M13.3) and foreign-format import parsers — Word/PDF/PPTX/images (M12.2).
- **Studio carrier editing + local projects** (M17 v1.5 / v2): structure/plot/
  slide editing in `/studio` (needs storage-agnostic editor save callbacks);
  `LocalPackageStore`/`PackageOps` over a directory; the client-capability audit
  (Web Crypto hashing).
- **Snapshots depth** (M15): GitHub compare/restore (15.2), Zenodo DOI (15.4),
  `adaptedFrom.snapshot` (15.5 — lands with the adaptation phase).
- **AI gateway depth** (M16): per-institution quotas + usage dashboards (16.3);
  the third-party data-handling/FERPA review (16.4, ops — see
  [ai-architecture.md](specs/ai-architecture.md)).
- **Concepts/objectives** (M9.6): chapter-scope editor UI + objective↔block alignment recording later (course-scope ops + editor + map→study-guide + map→agent are shipped).
- **Smaller correctness follow-ups** (prose-only until now, tracked here):
  - per-chapter `.md.html`/`.md.pdf` export (today the export covers the active chapter; the no-lock-in build concatenates chapters);
  - **asset alt-text persistence** so re-inserting an existing asset isn't `![]()` (currently empty alt on re-insert — an a11y gap);
  - **Agent Skill generation** from the kind registry (`validate()` shipped; the skill doc + npm-tarball packaging, orz gaps #2/#3, remain);
  - **asset rename/move** reference-rewrite helper (see [carriers-and-assets.md §11](specs/carriers-and-assets.md));
  - published-site `materials/…` path resolution at build time.
- **Per-kind display & editing UX** revision (demo-adequate now) — see [carriers-and-assets.md §11](specs/carriers-and-assets.md).

## Log

### 2026-07-06
- **R2 verified live by the owner** — after the v1-path registration fix
  (`901a8ed`: dual-mode `spaceForFilePath`, per-file rebuild resilience,
  logged guard), a fresh package registers correctly: `documents` rows appear
  with spaces `metadata` / `study-guide` / `private`. Phase 1 (Module R core)
  is confirmed end to end in production.
- **P1 landed: the thin `/d/{docId}` permalink resolver** (`99018e9`).
  ID-based over the registry (links survive rename/move); tombstone 410;
  private = owner-only via session RLS; public GitHub platform-served with
  correct MIME (raw GitHub is internal transport only); trial served from the
  sandbox; `@{version}` pins serve when they match the current hash (older
  pins arrive with R3), immutable caching + CORS for public objects. Guard
  paths verified against dev; **owner smoke test pending: open
  `/d/<a doc_id from the documents table>` in a browser** (signed-in for
  private rows; service key enables anonymous public access).
- **P2 landed: "share this" + Discover's Elements scope** (`006c237`).
  Per-file discoverability toggle in the Assets pane (owner-only; objects
  require a description first; private/current never shareable) with
  Copy-permalink / Unshare; Discover's Elements chip is live
  (`/portal?scope=elements`), listing every explicitly shared file via the
  service client (graceful message when `SUPABASE_SECRET_KEY` is unset —
  **setting it on Vercel is what turns on anonymous permalinks + element
  search**). The start-small story now works end to end: draw a figure →
  Share this → appears on Discover → anyone opens it by permalink.
  **Owner smoke test:** share an asset from the Assets pane, see it on
  `/portal?scope=elements`, open its permalink. Next: P4 file-level
  adaptation, or E3 study-guide switchover.

### 2026-07-06
- **P4 landed: file-level object adaptation** — copy a shared object
  (structure/plot/figure) from another package into yours **by permalink**,
  carrying `adaptedFrom` lineage. Durable core (all unit-tested): `registerFile`
  gains an `adaptedFrom` input (set once at the adapting registration, then
  preserved by every projection rebuild); `adaptAssetInto` (package-ops) does a
  license-gated (`canAdapt`) **byte-for-byte** copy under `materials/adapted/`
  (dedup on name collision), writing only the public target (two-repo
  invariant). App: shared `fetchDocBytes` helper (extracted from the `/d/`
  resolver, now used by both); `registerAdaptedFile` stamps the lineage and
  returns the new docId; `adaptElementAction` (owner-gated; source must be a
  public **object** that is shared or owned; cross-owner reads via the service
  client; content-hash dedup returns the existing permalink instead of
  duplicating). Thin client: an **Adapt…** control in the Assets pane (paste a
  shared `/d/…` link → copies it in, refreshes). The copy gets its **own**
  permalink (content identity is per-package) and is itself shareable/
  re-adaptable. +9 durable tests (license block, verbatim copy, dedup,
  non-object rejection, lineage set-on-register + preserved-on-rebuild +
  distinct-docId-cross-package). Green (typecheck + full test + web build).
  **Owner smoke test:** in a package's Assets, click **Adapt…**, paste a shared
  element's permalink from Discover, confirm it appears with a new permalink and
  that a rejected (license-incompatible) source shows a clear message.
- **P4 Discover-side "Adapt into my package"** — each Discover → Elements row now
  carries an **Adapt →** control for a signed-in educator: pick one of your
  packages from a dropdown, and the shared object is copied in (reusing the same
  `adaptElementAction` durable path — source is discoverable, target is owned).
  Signed-out visitors (or those with no packages) see no control; RLS scopes the
  package list to the owner. New client `portal/element-adapt.tsx`; `ElementsList`
  fetches the session user's packages. Two entry points now cover the loop:
  permalink-paste inside the workspace Assets pane, and one-click from Discover.
  Green (typecheck + web build; Discover page renders clean in preview).
- **E3a landed: study-guide editing switches to the hosted `.md.html` in-file
  editor** (owner decision: **lean-source model** — the committed source of
  record stays markdown `study-guide/NN.md`; the self-contained `.md.html` is
  generated on demand purely as the editing surface, never committed). Flow: the
  content pane generates the chapter's `.md.html` via the worker
  (`generateEditableFile`, worker-only — the in-process fallback has no in-file
  editor), hosts it through the existing dormant `hostedCarrierModule`/
  `ModuleMount`/`orz-host-save` machinery (E1), and on save persists the
  **extracted markdown** back through `saveStudyGuideAction` (block-ID
  validation + reconcile-first GitHub sync intact). New `hosted-actions.ts`
  (`generateChapterHtmlAction` → `{editable, html}`; `hostSaveStudyGuideAction`
  → parse + delegate). The block editor (`ContentEditor`) is **kept as a
  graceful fallback** when no worker is configured or generation fails, so
  editing never breaks (e.g. local dev without `WORKER_URL`). Verified via all
  three orz builds emitting `orz-host-save` in `app.js`, so generated files
  answer the handshake. Green (typecheck + full test + web build). **Owner
  smoke test (needs the deployed worker):** open a chapter's **Study guide**,
  confirm the in-file pencil editor loads, edit a section, use the file's own
  save, and confirm the change persists (reopen the chapter).
- **E3b/E3c landed: slides + paged as hosted derived views** (owner decision:
  **derived views for now**, kept flexible). Slides (`.slides.html`) and paged
  (`.paged.html`) generate from the chapter's study guide on demand
  (`generateChapterViewAction`: slides via `slidesSourceFromBlocks`, paged via
  the chapter markdown) and mount in-shell through the same
  `hostedCarrierModule`/`ModuleMount` machinery for presenting / printing. New
  **Print / handout** category (`paged`) added to the rail (UI only — **no new
  space**; the v2 space set stays closed per rule 9). The study guide is the
  single authored source; a `HostedChapterView` `hostSave` stub returns an
  honest "edit the chapter to change this; use Download to keep a copy" message
  — **that stub is the single seam** to make slides/paged independently
  *authored* later (swap it to persist a committed per-document source; the
  generate+host rails stay identical). Uses the worker-or-fallback builder (a
  viewable file suffices; only hosted *editing* needs the protocol) — slides
  render even without a worker; paged shows a "needs the worker tier" note.
  Green (typecheck + full test + web build). **Owner smoke test:** open a
  chapter's **Slides** and **Print / handout** categories; confirm the deck /
  print view renders from the study-guide content. E3 now covers all three
  formats.
- **E3d landed (2026-07-09): Slides are now an AUTHORED document** (owner
  decision — the E3b seam above was activated).
  > **Partly superseded 2026-08-28 (Wave 2 / T23, "slots, not placeholders").**
  > The automatic first-open seeding described below is **gone**:
  > `generateSlidesHtmlAction` no longer writes a scaffold into an empty deck —
  > it reports `empty: true` and the shell shows a "Not started yet" state where
  > the educator picks a blank deck or **click-to-inserts** the starter outline.
  > The `slidesTemplate` prose survives as that offered outline, not as a
  > committed file. Everything else in this entry (authored source of record at
  > `slides/<slug>.md`, the hosted editor, the slides theme namespace) still
  > holds. Slides moved from a derived view
  to a first-class per-chapter document in the **`slides` space** (activated in
  `PACKAGE_LAYERS`; the v2 space already existed): committed source of record is
  the orz-slides deck markdown at `slides/<slug>.md` (package-ops
  `chapterSlidesPath`/`loadSlidesDeck`/`saveSlidesDeck` — deck saved verbatim
  through the validated write path; two-repo + public-reference guards still
  gate it). A new **`HostedSlidesEditor`** hosts orz-slides' in-file editor
  (`ModuleMount kind="slides"`) with a persisting `hostSaveSlidesAction`;
  `generateSlidesHtmlAction` seeds a fresh chapter's deck from a **minimal
  scaffold** (`slidesTemplate`: deck config with NO baked-in `theme:` + a
  `template=title` slide + two content slides + a `template=closing` slide,
  matching orz-slides' own `examples/demo.md` shape pared down), then it is
  authored independently — not derived from the study guide (that seed source
  was tried first, then replaced per owner direction: fresh slides should start
  minimal, not import guide content). Deck format bug fixed:
  `slidesSourceFromBlocks` (still used by the legacy renderer path) now emits
  orz-slides grammar (`<!-- slide -->` markers + `## title`) so decks render
  correctly wherever it's used. Slides carry their **own theme** (orz-slides
  theme ids in `manifest.themes.slides`, independent of the course reading
  theme — the *same last-write-wins global mechanism as the study guide*),
  captured on save (`hostSaveSlidesAction` → `setCourseThemeAction(…, "slides")`)
  and applied at generation/publish; the deck template deliberately omits a
  baked-in `theme:` so the global setting always wins. The in-file **AI
  assistant** (three universal aids + `suggest-slide-layout`) rides the
  `orz-host-ai@1` bridge, scoped to the **current slide's buffer** (per-slide,
  not whole-deck — acceptable for now per owner; a whole-deck mode is a small
  follow-up in orz-slides if wanted later). Publish only emits a chapter's
  `.slides.html` when it has an authored deck (no auto-derived fallback). The
  dead `HostedChapterView` (derived slides/paged) was removed; paged has no
  rail entry (Print/handout was deleted earlier; paged is slated to serve
  Assets/Private/Current next). Green (typecheck + full test + web build).
  **orz-slides 0.6.0 released** (npm + GitHub, 2026-07-09: `orz-host-ai@1` +
  `theme` in the save message, ported from orz-mdhtml 0.7.1 — 54/54 upstream
  tests, sample deck regenerated); `packages/generators` bumped
  `orz-slides` `^0.4.0`→`^0.6.0` and reinstalled; **Fly worker redeployed**
  (2026-07-09).
- **Bugfix: slides generate/save 500'd in production.** Root cause: the
  hosted-editor round trip (generate the editable file, then save
  `{source, rendered, theme}` back) carries the FULL self-contained document
  through a Next.js Server Action, which caps the body at 1 MB by default.
  Study guide's inline orz-mdhtml bundle (~0.84 MB, measured) stays under that;
  orz-slides' inline bundle (reveal.js + orz-markdown + themes, ~1.03 MB even
  for a near-empty deck) doesn't — every slides generate and save 500'd, while
  study guide happened to work purely by staying under the cap. Fix: set
  `experimental.serverActions.bodySizeLimit: "10mb"` in
  [next.config.ts](../apps/web/next.config.ts) for headroom as decks grow and
  orz-paged joins this path.
- **Simplified the hosted-editor save payload** (`rendered` was always dead
  weight — Alembic never persists it, the editable surface is always
  regenerated server-side from `source`): `hostSaveStudyGuideAction` and
  `hostSaveSlidesAction` now take `{source, theme?}`, not
  `{source, rendered, theme?}` — this alone shrinks a slides save from >1 MB to
  a few KB, independent of the body-size bump above (which still covers the
  one-time generate/load response). For slides specifically, theme is no
  longer a meaningfully separate concern either: the deck's own leading
  `<!-- deck ... -->` config block already states its theme, and **orz-slides'
  theme picker now rewrites that line back into the deck source on every
  pick** (`rewriteDeckTheme` in `assets/app.js`, orz-slides — previously
  `setTheme()` only set a runtime variable + DOM attribute, so a picked theme
  never reached the saved source; verified live in a real browser: pick a
  theme → the embedded `<script id="orz-deck">` island AND the open "deck
  settings" CodeMirror buffer both update immediately). `saveSlidesDeck`
  reads theme straight out of the just-saved `source`
  (`deckThemeFromSource`, `@alembic/renderer`, 4 new tests) — `payload.theme`
  is kept only as a fallback for decks saved by a pre-write-back orz-slides
  build, so nothing breaks mid-rollout. mdhtml keeps its separate `theme`
  field (its theme lives in the regenerated `<html data-theme>` shell, not in
  the extracted markdown — genuinely nothing to parse). Paged likely has the
  same inline-config shape as slides (owner: "paged does have all settings in
  source code") and could follow the same pattern once activated.
  **orz-slides 0.6.1 released** (npm + GitHub, 2026-07-09) and wired in
  (`packages/generators` bumped `^0.6.0`→`^0.6.1`, reinstalled); **Fly worker
  redeployed**. The theme picker's source write-back is now live end-to-end —
  the `payload.theme` fallback stays in place (harmless, cheap) as a safety
  net for any deck saved before this rollout.
- **Coherence audit (2026-07-09, two parallel agents) surfaced a real gap:
  authored practice questions never reached the published site.** The
  publish pipeline's "Practice" section still read from the pre-authored
  `listArtifacts()` derived-worksheet system (M13-era), whose only UI entry
  point (`ArtifactView` in studio-shell) had already gone unreachable once
  slides/practice became authored documents — so a course could have a full
  practice-questions section written in the workspace and publish with an
  **empty or absent Practice area**, silently. Same audit flagged the whole
  worksheet/derived-slides-artifact system as substantially dead code (see
  cleanup entry below), plus doc drift covered further down.
- **Public site redesign (S — course home page, 2026-07-09).** Fixed the gap
  above and rebuilt the published home page around it:
  - **Practice publish fix.** `site-actions.ts` and `/site-preview` now
    generate each chapter's `.md.html` from its authored `practice/<slug>.md`
    (present only if that chapter has one) instead of the old artifact
    system; `CoursePractice`/the flat "Practice" section is gone —
    `CourseChapter` gains `practiceHref` alongside `slidesHref`/`pagedHref`,
    matching how practice is actually authored (per chapter, not a
    course-wide list).
  - **Course-identity fields.** `manifest.courseContext` gains `instructor`
    / `courseNumber` / `department` (additive; the field existed but had
    zero UI or readers before today) + a "Course details" form in the
    course-description pane (`setCourseInfoAction`).
  - **Home page rebuilt** (`packages/renderer/src/course-site.ts`, via the
    impeccable skill, register: brand): a hero (title + instructor/course
    number/department + description) and a numbered module list per chapter
    (study guide always; slides/practice links only when that chapter
    authored one), plus a placeholder "This term" section (the `current`
    collection isn't finalized). **Revised same day, owner correction:**
    the first pass reused the vendored dark-elegant/light-academic CSS
    verbatim, reasoning the home page was "the front door to documents
    already styled that way" — but study guide/slides/practice each carry
    their *own* independently-selected theme per category (any orz-mdhtml
    theme for study guide/practice, any orz-slides theme for slides — never
    clamped to just two; confirmed by tracing `site-actions.ts` →
    `worker-client.ts` → the worker → the real `orz-mdhtml`/`orz-slides`
    packages, no coercion at any hop), so there's no single content theme
    left for the home to coherently "belong to." The home now carries
    **Alembic's own identity** (`homeCss` — the same copper-accent,
    Source-Serif-4-over-system-sans tokens as the workspace app, from
    `DESIGN.md`), a genuinely independent light + dark pair (not one of the
    orz-markdown/orz-slides built-in themes), auto-picked from the study
    guide's scheme via the existing `themeScheme()`/`hubScheme` plumbing
    (unchanged). `document.ts`'s `themedDocument` gained a `css` override
    param (additive) so a caller can supply its own full stylesheet instead
    of the vendored orz theme CSS. Verified live in both themes + empty
    state + mobile (375px) via real browser screenshots (a scratch static
    server + the Preview tools, `buildCourseSite` called directly with
    representative data) — caught and fixed a genuine overflow bug (a long
    course title clipping at narrow viewports) and a CSS-specificity miss
    that left module titles underlined against intent.
  - **`/site-preview` revived**: fixed (same practice/slides checks as
    site-actions.ts) and relinked from the workspace via a new "Preview
    site" control in the publish header (previously orphaned — no link
    anywhere reached it).
  Green (typecheck + full test + web build; 4 new `course-site` tests for
  the meta line/numbering/current-term, plus a `deckThemeFromSource`-style
  regenerated-samples check for the home page).
- **Course-home footer credits + Alembic homepage footer link (2026-07-09).**
  The published course-home footer ("Published with Alembic") now links to
  `alembic.orz.how`; a new "Powered by orz-markdown" credit links to
  `markdown.orz.how`. Both are preceded by the orz family seal — the same
  asset already used in the workspace app's own header
  (`apps/web/public/orz.svg`), inlined once as an SVG `<symbol>` and
  referenced via `<use>` from both credits (never hotlinked — the published
  page stays fully self-contained). Separately, Alembic's own homepage
  footer (`apps/web/src/app/page.tsx`) got the matching fix — its
  `orz-markdown@<version>` credit now links to `markdown.orz.how` too — and
  **`PACKAGE_SCHEMA_VERSION` bumped 1→2** (owner decision; new packages are
  now stamped `schemaVersion: 2`, so the same footer's "package schema v1"
  became "v2"). This is a **label bump only**: `spaces.ts`/`isV2Manifest`
  still aren't wired into any live write path — `package-ops` validates and
  writes through the v1 layer model (`layers.ts`) unconditionally regardless
  of `schemaVersion`; a real v2 activation (switching the write path over)
  remains a separate, larger migration. Old v1 packages are unaffected and
  keep parsing exactly as before (`SUPPORTED_SCHEMA_VERSIONS` still accepts
  both). `manifest.test.ts`'s schema-version tests updated to match (one now
  explicitly constructs a literal `schemaVersion: 1` manifest to keep testing
  real v1 backward-compat, rather than relying on the shared fixture, which
  now stamps the current default). Green (typecheck + full test + web build).
- **Footer consolidated to one icon + a dot separator, links open in a new
  tab (2026-07-09).** Course-home footer restructured from two icon+link
  pairs to a single shared orz mark (`<use href="#orz-icon"/>`, still just
  one inlined `<symbol>`) in front of both credits, separated by
  `<span class="sep">·</span>`; both links and Alembic's own homepage
  `orz-markdown` credit now carry `target="_blank" rel="noreferrer"`. Fixed a
  collateral test failure (`course-site.test.ts`'s course-meta-line
  separator check was matching the whole page, which now always contains the
  footer's own separator — rescoped to just the `<p class="course-meta">`
  substring). 44 renderer tests green.
- **Published slides were blank in production — root cause: `orz-slides` and
  `orz-slides-browser` fell out of lockstep on npm (2026-07-09).** orz-slides
  ships two packages that must publish together at the same version: the
  main package and `-browser` (the prebuilt in-browser engine, loaded from
  jsDelivr for `delivery:'cdn'` — the mode the published site uses).
  Earlier work this session bumped and published `orz-slides` to 0.6.0 then
  0.6.1, but never published a matching `orz-slides-browser` — it was still
  live at npm's old `0.4.0`, so every published `.slides.html` requested a
  nonexistent `orz-slides-browser@0.6.1/orz-slides.browser.js` (404), leaving
  the deck engine undefined. The static HTML/CSS toolbar (pencil icon) still
  rendered since it has no JS dependency, matching the reported symptom
  exactly. **Fixed**: rebuilt the bundle, bumped `browser/package.json` to
  `0.6.1`, and published `orz-slides-browser@0.6.1` to npm/jsDelivr.
  Cross-checked orz-mdhtml (the study guide's own CDN path) for the same bug
  class — false alarm on my end (wrong assumed filename,
  `orzmd.browser.js` is correct, not `orz-mdhtml.browser.js`) but confirmed
  actually healthy at the already-published `orz-mdhtml-browser@0.7.1`.
  Verified end-to-end: generated a real CDN-mode deck from the fixed
  packages and drove it through a real browser (Preview tools) — deck
  renders, edit pencil opens a working CodeMirror editor with a functional
  theme picker. **Lesson applied to orz-paged in the same audit pass**: its
  local `0.5.0` (agent-guide) bump is uncommitted-to-npm by design, not an
  oversight — the commit itself says "held from npm until page-wide AI +
  theme-in-save land here" (same as line 58's note above), and the currently
  *published* `orz-paged`/`orz-paged-browser@0.4.0` pair is in sync with
  each other and CDN-verified (200, correct file), matching
  `packages/generators`' `^0.4.0` pin — no action needed there.
- **Workspace collections + nav restructure — design approved, foundations
  landing (2026-07-09).** Full plan in
  [workspace-collections.md](specs/workspace-collections.md). Collections
  (Assets/Current/Private) become course-wide destinations with a scope
  filter (course-wide = space root; chapter-scoped = a reserved
  `chapters/<slug>/` subtree); the per-chapter category rail is replaced by a
  document switcher above a full-width editor. Design validated against
  clickable mockups before any code.
  **Two investigations corrected the plan before it was written:**
  - Nesting `chapters/<slug>/` inside a space needs **no contract change** —
    both v1 `layers.ts` and v2 `spaces.ts` classify by *first path segment
    only*. Assets/Private are unblocked today. But `current/` **is** blocked:
    it's a v2-only space, and `github-bridge`'s `validateCommitPlan` plus most
    `package-ops` writers still use the v1-only `assertPathAllowedInRepo`.
  - The **orz-family coupling is safe**: nothing in the sibling files reads
    Alembic's URL, DOM, or pane structure; generation receives only
    `{markdown,title,theme,delivery}`; the handshake is per-mount. The
    boundary is five files, none of which the restructure touches. Recorded
    hazards: `allow-same-origin` is load-bearing (orz-mdhtml renders its
    preview into a *nested* iframe); the CDN `-browser` lockstep trap affects
    only the published site; `orz-paged` is registered but mounted nowhere.
  **Found a data-loss blocker the approved design would have shipped:**
  `useUnsavedGuard` is the ONLY protection for the hosted iframes (they have
  no guard of their own, no save-on-unmount, and the host cannot command a
  save). It guards via `beforeunload` — which **does not fire on client-side
  Next navigation** — and a click interceptor matching **only `<a>` elements**.
  A `<select>`/`<button>` document switcher bypasses both: the iframe
  unmounts, `destroy()` runs, edits vanish silently. **CLOSED in P2.5**: every
  navigating control in the workspace is a real anchor, so the existing
  interceptor covers all of them; `confirmDiscard` therefore stays unused by
  the shell (adding it to an anchor would double-prompt) and remains for any
  future control that cannot be an anchor. Verified in a browser, not by
  inspection: dirty + cancel → 1 prompt, no navigation, and the optimistic
  highlight does **not** flip; dirty + accept → 1 prompt, navigates; clean →
  0 prompts.
  **Shipped so far** (each independently verifiable, separately revertible):
  - **P1.1** — a test pinning the property `assertPathAllowedInEitherContract`'s
    safety rests on but never stated: *no directory is public under one
    contract and private under the other*. Verified true today
    (`private-instructor` v1-only private, `private` v2-only private,
    `materials` v1-only public, `assets`/`current` v2-only public, the seven
    shared names public in both). Walks the layer/space keys through
    `LAYER_DIR`/`SPACE_DIR` so it pins real directory *strings*, and includes
    an anti-vacuous guard so a refactor that made the contracts disjoint can't
    let it pass trivially. Prerequisite for P1.2.
  - **P0.1** — `packages/package-contract/src/scope.ts`: `scopeForPath`,
    `chapterScopedPath`, `CHAPTER_SCOPE_DIR`. Pure, 21 tests. Load-bearing
    invariant tested: a `chapters/<slug>/` subtree whose slug is not a live
    chapter resolves to **course** scope, never a phantom chapter.
  - **P0.2** — `packages/package-ops/src/collections.ts`: `listCollection`
    (scope-annotated, deterministic order) + `collectionItemPath`
    (write-target builder). Fixed a defect found in review: the course branch
    could emit a space-escaping path (`../private-instructor/…`) while the
    chapter branch correctly threw — not exploitable (writers reject `..`) but
    a write-target builder must never hand one back. Both branches now fail
    closed, with adversarial tests.
  - **P2.1** — doc-only. `confirmDiscard` already existed and was exported (my
    premise was wrong); the blocker is **not** fixed by it. Documented why it
    exists so it isn't deleted as dead code before P2.5 wires it.
  - **P1.2** — the dual-mode validator swap, the one change touching two-repo
    invariant enforcement (rule 1). Done alone, supervised. **The call-site map
    narrowed it from the plan's guess ("most package-ops writers") to two files,
    four lines**: `github-bridge`'s `validateCommitPlan` (every commit) and
    `release-gates.ts` (both loops iterate every public file, so a `current/`
    file would have silently blocked publishing). Everything else asserts a
    *specific known v1 path* and can never see `current/`; `reconcile.ts`,
    `editor-edit.ts`, `document-registry.ts` and `validateProject` were already
    dual-mode. Not a bypass: the check still fails closed, and `commitFiles`
    still calls it first with no override. 10 adversarial tests — private paths
    rejected for public under *both* contracts (nested included), public spaces
    rejected for the private repo, traversal and unknown dirs still throw, and a
    plan smuggling one private file among valid v2 public files rejected. **Both
    "accepts v2-only public spaces" tests were verified to FAIL against the old
    v1-only code** before being accepted — a test that passes either way proves
    nothing. github-bridge 30→37 tests, package-ops 199→201.
  - **P2.3** — nav model + URL scheme. New `edit/nav.ts` (pure): `ChapterDoc` vs
    `Collection` types, spine/published split, labels, and an explicit
    `DOC_OPERATION_CATEGORY` `Record` — a missing entry is now a compile error,
    because a `doc` id that stopped mapping to a real `OperationCategory` would
    let the `orz-host-ai` handshake succeed while the in-file AI silently
    offered nothing. URLs are now `?chapter=&doc=` / `?view=course` /
    `?collection=&scope=`, with the legacy `?cat=` mapped forward for old
    bookmarks. The render switch still keys off the flat category (derived), so
    this subtask changed no UI. **Fixed a pre-existing bug found on the way**:
    `/workspace/<id>` redirected to `/edit` *dropping the query string*, so
    `chapter-nav.tsx`'s `router.push('/workspace/<id>?chapter=<slug>')` silently
    lost the chapter selection; the redirect now forwards the query and those
    call sites build proper `/edit` hrefs. Verified the pure nav logic by
    exercising all 22 cases (every legacy `cat=` mapping, garbage params
    falling back rather than 404ing, build→parse round-trips). The redirect's
    query-forwarding could **not** be exercised without a session — middleware
    intercepts unauthenticated `/workspace/*` — so it rests on typecheck/build
    until P2.6's browser pass.
  - **P2.2** — per-tab session memo of generated editor HTML
    (`apps/web/src/lib/editor-html-cache.ts`). No cache existed: every mount
    was a worker round-trip returning a ~0.84–1 MB inline bundle. Keyed on
    `(packageId, path, title)`; the generate action now **returns the
    server-resolved theme** so the entry can be invalidated honestly rather
    than blindly. A save overwrites the entry with the file's own `rendered`
    bytes (kept client-side; still dropped server-ward), so switching back
    mounts the **saved** document, never a stale pre-save one; a theme change
    clears the memo. Bounded LRU (6 entries); never persisted (a ~1 MB blob
    per document would blow storage quota and outlive deploys).
  - **P2.4** — left nav becomes one unified pane: Course / Chapters /
    Collections, with the collapse control in the nav's own top-right and a
    single mobile drawer (the shell previously had two independent overlays).
  - **P2.5** — chapter landing list + document switcher; the rail (pane 2) is
    deleted and the main pane runs full width, which the hosted iframes want.
    A chapter now opens a **landing list** (`?chapter=<slug>`, the paramless
    default) grouping its five documents into "Course spine · not shown to
    students" and "Published to the student site"; each row carries its own
    glyph. Opening one shows a header with a back link, a popover **switcher**,
    and a **focus-mode** toggle that fills the viewport with the document
    (hiding app header, publish header and nav; Escape or the exit button
    leaves; it auto-exits if the view stops being a document, so the exit
    control can never vanish while the educator is inside). Focus mode is a
    class change on the editor's *ancestors* only — verified by tagging the
    editor's DOM node and confirming it survives the toggle, since re-wrapping
    the subtree would unmount the hosted iframe and lose unsaved edits. The
    spine marker is an eye-with-a-slash, **not a
    padlock**: the concept map and assessment guide are in the *public* repo and
    citable — they are simply not rendered on the student site. A padlock would
    promise a confidentiality the two-repo invariant does not give them. *Every*
    navigating control — landing rows, switcher items, tabs, back, left nav —
    is an `<a>`/`<Link>`; there is no `<select>` and no `router.push` in the
    shell. Server loads are gated so a bare `?chapter=` costs no study-guide
    read. **Fixed a pre-existing bug the browser pass exposed**: five
    components each called `useUnsavedGuard`, and since the shell mirrors the
    active editor's `dirty`, two `document` capture listeners were armed at
    once. `stopPropagation()` does not stop other listeners on the *same* node
    (that is `stopImmediatePropagation`), and the `defaultPrevented`
    early-return only masked it on the cancel path — so **accepting** the
    discard prompted twice. `use-unsaved-guard.ts` now refcounts a single
    shared listener pair. Also added the first tests for `apps/web`
    (`vitest.config.ts` pinned to `src/`, so the generated `.next/` tree can
    never gate CI): 29 tests over `nav.ts`, including a build→parse
    round-trip for every view and the legacy `?cat=` mappings. The three that
    pin the new landing default were **verified to fail against the old
    fallback** before being accepted; the legacy-mapping tests pass under
    both, which is what proves the change didn't widen them.
  **Next:** P2.6 (the remaining preserve-don't-regress items that need a
  signed-in session: the base-route redirect's query-forwarding, and the
  hosted-editor unsaved paths), then the **collections framework** (below).
- **Collections framework — design approved (owner, 2026-07-11).**
  [collections-framework.md](specs/collections-framework.md) is the durable
  shared machine behind Assets/Current/Private (supersedes the per-collection
  *detail* sketch in workspace-collections.md P3–P5; that spec still owns the
  scope model + nav, which are built). Three forks locked (all the recommended
  option): **folders** = scope (course/chapter) as the semantic top layer + free
  nesting below (no contract change — depth already ignored); **type registry** =
  curated handling classes, user-addable via an additive manifest field, class
  drives insert/open/download; **upload** = follow GitHub (warn ~50 MB, block
  100 MB), binaries require a published package (trial stays text-only —
  locked trial-storage decision). Impl plan CF0–CF6: CF0 type registry (pure),
  CF1 folder-aware tree, CF2 one generalized (scope,folder,type)+register door
  (will fold in `importFileAction`; still the live path for study-guide
  section-merge upload until callers migrate), CF3 Private (proves the framework), CF4 Assets
  (+Discover element search), CF5 Current (term pointer model + sections + "This
  term" area), CF6 creatable-formats roadmap (Excalidraw `.excalidraw.svg`,
  3Dmol `.mol.html`, p5.js `.sim.html`).
  - ✅ **CF0** file-type registry (`packages/package-contract/src/file-types.ts`):
    handling classes, longest-suffix resolution, `BUILTIN_FILE_TYPES`,
    `CREATABLE_FILE_TYPES`, additive `manifest.fileTypes`. 19 tests.
  - ✅ **CF1** folder-aware collection tree + `moveFile`/`moveFolder`/`deleteFolder`
    (`packages/package-ops/src/collections-tree.ts`), all fail-closed. 19 tests.
    (`moveFile`/`moveFolder`/`deleteFolder` are built + tested but not yet wired
    to a cross-scope "Move to chapter…" UI — folder-move UI is a follow-up.)
  - ✅ **CF2** one generalized write door
    (`uploadCollectionFileAction` in `workspace/[packageId]/collection-actions.ts`) — two-repo
    routing (private space ⇒ private repo), traversal-safe path, upload verdict
    (binary-on-trial blocked; 50 MB warn / 100 MB block), register on commit.
  - ✅ **CF3** Private collection UI (`PrivateCollectionView` in studio-shell):
    scope bands + free folders + upload + Create-menu placeholders + open/rename/delete.
  - ✅ **CF4** Assets collection (`edit/assets-collection-view.tsx`,
    `AssetsCollectionView`): same framework over the public `materials/` space,
    plus class-driven Open (anchor to `/api/asset/…`) · Insert (Object permalink
    `/d/{docId}`; documents/opaque excluded, unregistered insertables disabled) ·
    Metadata/share panel (description + tags + license + discoverable →
    `setAssetMetadataAction`, object-needs-description gate) · Adapt-by-permalink.
    CF4.1 added per-file `tags` to the registry (migration 0019). Structure/plot
    creation unified under the Create menu as CF6 placeholders. Browser-verified.
    **Held from push pending migration 0019** (per-file tags column).
  - ✅ **CF5** Current collection (`edit/current-collection-view.tsx` +
    `terms.ts` in contract & ops + `term-actions.ts`): the pointer model —
    files at `current/<term-id>/…`, `manifest.currentTerm` (immutable id) +
    `currentTermLabel` (display) name the active term, every other term is
    archived (read-only), rollover is one manifest write (no file moves).
    A term is just a two-segment `spaceDir` — the framework was generalized to
    a multi-segment, boundary-safe prefix (`scopeForPath` + `listCollection`),
    so the whole tree/upload/register machine is reused verbatim. Reserved
    course-level sections (announcements/assignments/misc) drive a data-driven
    **"This term"** area on the published course home (`course-site.ts`
    `CourseTermData` → site-actions gathers announcements as rendered markdown +
    assignment/misc links). Term switcher, new-term dialog with structure
    carry-over (`planCarryOver`, announcements excluded), announcement composer.
    Browser-verified (current/archived/empty states); contract 225 + ops 237 +
    renderer 69 tests green.
  - ✅ **CF6** creatable formats — the Create menu now creates + edits **six**
    formats in-app, all on the framework: `.md` (plain-text editor), `.md.html` /
    `.slides.html` / `.paged.html` (the self-contained file's own in-file editor,
    mounted in a sandboxed iframe via the hosted-carrier module + orz-host-save),
    and `.ketcher.svg` / `.plot.svg` (editor-kit WYSIWYG; save re-embeds the
    editable source so the SVG stays re-editable). The contract carries an
    `editorKind` per creatable type (`editorKindForPath`, `isSeededOnCreate`);
    `createCollectionFileAction` seeds the four text/doc formats (via
    `generateEditableFile` for the docs, a heading stub for `.md`) and
    `saveCollectionFileAction` is the one host-save sink; a shared
    `CollectionEditorPane` mounts the right surface by kind and is reused by
    Private/Assets/Current. `.html` (plain web page) and the roadmap formats
    (Excalidraw `.excalidraw.svg`, 3Dmol `.mol.html`, p5.js `.sim.html`) stay
    **planned** (uploaded-only) until their builders ship. Doc/markdown editing
    is browser-verified; `.ketcher.svg`/`.plot.svg` need the vendored canvas
    builds and are verified interactively (per the editor-module convention).
    Also fixed a latent CF5 bug: the collection delete/rename space-boundary
    check used a first-segment match, which rejected multi-segment `current/<term>`
    paths — now boundary-safe (`underPrefix`).
  - ✅ **Web transclusion (`orz-host-include@1`).** Inserting a `.md` asset emits
    `{{md-include https://…/d/{docId}}}` (a permalink directive, not a raw path),
    resolved into the rendered/built copy while the editable source keeps the
    directive. Shared primitive: orz-markdown `prepareSources` (SSRF allowlist +
    recursion/cycle guard + injectable fetcher, 1.5.0). Host side:
    `apps/web/src/lib/resolve-includes.ts` (`resolveWebIncludes` on the publish +
    `/api/preview` paths; `resolveIncludeUrl` bounded to `NEXT_PUBLIC_APP_URL` —
    manual redirects, timeout, size cap) and `include-actions.ts`
    (`resolveIncludeAction`, sign-in gated) over the `orz-host-include@1`
    postMessage bridge (`packages/editor-kit/src/host-include-client.ts`). The
    in-file editors of orz-mdhtml 0.9.0 / orz-slides 0.8.0 / orz-paged 0.7.0
    resolve includes in their preview via the host; a **standalone file never
    auto-fetches** an author URL. Best-effort: unset host / failed fetch leaves
    the directive in place.
  - ✅ **Binary uploads commit as real bytes.** github-bridge now uploads binary
    (base64) content via the blobs API and references it by sha in the tree, so
    an uploaded `.png`/`.pdf`/media file lands on GitHub as its bytes, not its
    base64 text (`FileChange.encoding`, `client.buildTreeEntries`). Fixes the
    prior corruption where the create-tree `content` field (always UTF-8) was
    handed base64. Serving routes (`/d/{docId}`, `/api/asset`) sandbox
    self-contained HTML/SVG into an opaque origin (`Content-Security-Policy:
    sandbox allow-scripts`, `nosniff`) so a shared permalink can't run script
    against the viewer's session. *(Full user-content isolation — a separate
    cookieless origin — remains a follow-up; sandbox is the interim.)*
  - 🔄 **Illustrated Guide (`/guide`), Phase A.** Grew the one-page "seven
    things" orientation into a multi-page guide section. Home is an illustrated
    **card hub** (Understand / Do groups; Do pages tagged "soon"); sub-pages get
    a sticky **sidebar rail** (drawer below `lg`, active page in copper) via a
    shared `GuidePageShell` + `GuideSidebar` + prev/next. Four **Understand**
    pages shipped — Core ideas, Anatomy of a package, Documents & collections,
    Citing/versions & links — each carrying **generated line-SVG concept figures**
    (`guide-figures.tsx`: package public/private split, study-guide spine,
    collections, permalink, self-contained doc, publish) in the house idiom
    (muted base + copper detail, theme-aware). Educator voice throughout,
    grounded in goal.md; built via the impeccable craft flow and browser-verified
    at 375 / 1280 in both themes (fixed a JSX line-wrap whitespace bug and a
    mobile flex-vs-stack layout bug found in review). Content follows the owner's
    **two-tier model** (2026-07-11, see [DecisionLog](DecisionLog.md)): the
    **blueprint** (concept maps + assessment guides — the plan) vs. the
    **course** (study-guide-centered public materials, AI-assembled) — with a
    `BlueprintFigure` (plan → AI → course) and **coursewerk** named as the
    upstream authoring pipeline. **Phase B shipped:** the five **Do** walkthrough
    pages — Getting started, Creating & editing, Work offline & upload,
    Publishing, Share & adapt — each with a workflow figure (`StepsFigure`,
    `RoundTripFigure`, `AdaptFigure`, + reuse); nav flipped all-live. Sidebar
    group labels reworked into tracked section headers (distinct from page
    items). Every inline-tag boundary made explicit `{" "}` to retire the
    line-wrap whitespace bug for good; browser-verified clean. **Accuracy pass
    (owner review):** AI/instructor division sharpened (AI does the tedious
    mechanical editing; the instructor owns the substance, scaling with how much
    OER exists); offline framing corrected to "documents carry their own editor"
    (self-contained, no external tools); publishing reframed as a **transfer to
    the educator's own GitHub + GitHub Pages, Alembic as bridge** (not "hosted
    under your account"); **"This term"** made consistent with the system label
    (`Current (this term)`); and **List publicly → Discover** added as an explicit
    sharing step, separate from publish (new "5 · Share it" on Getting started and
    a lead "List your work publicly" section on Share & adapt; `StepsFigure`
    extended to 5 steps with the broadcast/list step). **Three-aspect
    incorporation (2026-07-13, owner-directed).** Distilled a whole-family study
    (`orz-family/oer_authoring_with_alembic.md` — what Alembic brings the OER
    community across the six repos) down into the guide. **Core ideas** reframed
    around the **three pillars** (versioning-and-publishing-without-Git · you
    lead / AI handles the details · documents carry their own editor), folding
    the old five ideas in. New **Understand** page **How a course gets built**
    (`/guide/building`) fills the under-covered "instructor high / AI details"
    story in a plain-voice **"how it works" layer** — names **Coursewerk** as the
    whole-package agent path, the six in-workspace scoped AI ops, and the
    **guarantees** (clean provenance & attribution, accessibility floor,
    cross-document consistency via the study-guide spine, valid formatting) +
    free-platform/metered-AI; uses `BlueprintFigure` + `SpineFigure`, new
    `AssuranceVignette` hub card art. Fixed the `offline` page's Coursewerk link
    (`wangyu16/orz-coursewerk`) + cross-linked it to `/guide/building`.
    Typecheck + web build clean; browser-verified. **Follow-up (optional):**
    real workspace screenshots/GIFs — the pages read complete on generated
    figures; captures need an authenticated session.
  - 🔄 **Offline document round-trip (U1).** Download a course document, edit it
    offline, upload it back to **replace** the current version — for all course
    documents. `replaceCollectionFileAction` writes the edited bytes at the
    document's existing path, so the registry's location match keeps the same
    docId → the **permalink survives the round-trip**. Enforces: file-must-exist
    (replaces, never creates), the two-repo invariant (repo from space), block-ID
    integrity (rule 7, for block-bearing docs), the storage/size verdict, and
    binary-as-blob (fix #1). Thin client: a shared **`ReplaceFileButton`** on the
    Assets / Private / Current file rows, AND — via a shared
    **`DocumentActionsBar`** (Download + Replace) — on every single-document
    editor: study guide, slides, practice, concept map, assessment guide. (The
    per-chapter editors mount the self-contained in-file editor in an iframe,
    which has no host-level Download/Replace; the bar adds it so the round-trip
    reaches those documents, not just the collections. It derives the space from
    the path and reloads after a replace so a hosted editor regenerates from the
    new source.) Raw binaries (no meta island) stay path-based. **Download +
    Replace are compact icon buttons** (2026-07-14) — a matched
    down-arrow / up-arrow-into-tray pair (title + `aria-label`), tucked into the
    editor header cluster and the collection file rows so they add no space vs.
    the old text buttons.
  - 🔄 **Post-upload viewing fixes (2026-07-14, from a live upload test).**
    **Bug A — slide deck trapped at a `step`/reveal slide.** With no `WORKER_URL`,
    published/preview slides render through the renderer's fallback deck
    (`packages/renderer/src/slides.ts`), which has no orz-slides `step` handling —
    a `<!-- slide step -->` slide stacks all items into one oversized section and
    `scroll-snap: y mandatory` + scroll-derived nav traps it. Hardened the
    fallback: snap `mandatory`→`proximity`, slide `flex-start`+`margin-block:auto`
    (no clipped head), and **authoritative explicit-index nav** (a key press always
    advances). Browser-verified on the real 31-slide chapter-2 deck: ArrowDown
    1→31 and ArrowUp back, past all 5 step slides, no trap. (Proper fix for a
    deployment is still to set `WORKER_URL` so real orz-slides renders.) **Bug B1
    — uploaded assets/private missing from the collection view.** `edit/page.tsx`
    hardcoded the v1 dirs (`materials`/`private-instructor`); a v2 Coursewerk
    package stores under `assets`/`private`, so the tree filtered them out. Now
    detects the dir the package actually uses (files, not the unreliable
    schemaVersion) and threads it to both read (`collectionTree`) and write (the
    `spaceDir` prop replaces the hardcoded `MATERIALS_SPACE`/`PRIVATE_SPACE`).
    **Bug B2 — scope dropdown did nothing.** It only set the upload target; the
    tree rendered all scopes. The Assets + Private views now filter the tree by the
    selected scope (course-wide vs a chapter). **Bug B3 — binary images corrupted
    on serve (SVGs fine, JPGs broken).** `fetchPublicRepoFile`'s `res.text()`
    UTF-8-decoded binary bytes and `/d/[docId]` + `/api/asset` served the base64
    string as the body — corrupting every image, which F1's permalink rewrite
    would route through `/d/`. Added `fetchPublicRepoBytes` (arrayBuffer),
    `fetchDocBytes` now returns real `Buffer` bytes (base64-decoding the sandbox
    binary), and both routes serve an `ArrayBuffer` (`bytesToBody`). Typecheck +
    all tests + web build clean. (Raster asset `ridgecrest-road-offset.jpg` failing
    was this corruption, not a size gate — there is none.)
  - 🔄 **Populate-path ingest fixes (F1–F4, 2026-07-14).** Root-caused four
    failures on a real Coursewerk upload (`wikipedia_plate_tectonics`) and fixed
    the Alembic side (see [upload-contract.md](specs/upload-contract.md) Part 3).
    **F1** — the populate route registers assets, then rewrites `../assets/x.svg`
    relative refs to `/d/{docId}` permalinks via the shared `rewriteMarkdownRefs`
    (`lib/rewrite-md-refs`, extracted from `collection-actions`) and commits the
    resolved links, so figures render. **F2** — `blockFromHeading` no longer
    silently drops a malformed/hyphenated `{{attrs[#blk-…]}}` id or leaves the
    marker in the heading (tolerant detect + strip → anonymous, re-minted on
    save); the publish gate dropped `allHaveIds` for `validateBlockIds`-only
    (v2 anonymous-legal). **F3** — the renderer's `splitSlides` strips the leading
    `<!-- deck … -->` block (no phantom first slide) and `hosted-actions`
    surfaces + logs the previously-swallowed slide-generation error. **F4** —
    `loadCourseConceptMap` reads `concepts/course.md` (canonical) with a legacy
    `metadata/course.md` fallback. Typecheck + all tests (package-contract 238,
    package-ops 272, renderer 73) + web build clean. The corresponding **producer
    rules** (block-id format, asset refs, slide parity, concept-map path) are the
    hard rules in the upload contract for Coursewerk to enforce.
  - 🔄 **Upload a package into a published empty course (2026-07-14, "Case A").**
    > **Largely superseded 2026-08-28 (Wave 3 / T31+T32).** Three things below
    > are no longer how it works: (a) the zip no longer travels in the request
    > body — it goes **straight to the private `staging` bucket via a signed
    > URL**, so the ~4.5 MB Vercel cap is out of the path and the limit is a
    > stated **50 MB**; (b) the **pristine gate is gone** — populate plans
    > against repo head + registry and takes a **plan-diff confirmation**
    > (adds/overwrites/unchanged/cleared) plus an explicit "empty this course and
    > upload" path, so "Case B" (upload into a non-empty course) is **no longer
    > deferred**; (c) the route is **repos-first** through `writeThrough`
    > (commit → project), not `putFiles` → `syncFilesToGitHub`, and is
    > **idempotent + resumable**, so an interrupted upload continues instead of
    > dead-ending. `SEED_CONTENT_PATHS`/`isPristinePackage` survive only to
    > recognize *legacy* packages' placeholders. The rest of the entry (the
    > create → publish → upload model, binary-as-blob commits, identity forcing,
    > the two-repo split) still holds.

    Reframed the whole zip-upload flow so **nothing is left behind** (the old
    trial import stored text only and skipped images/PDFs). Upload now targets a
    package that is **already published** to GitHub — so every valid file, text
    **and** images/PDFs, is committed to the paired repos (images as real blobs
    via the `encoding` flag), and the as-created placeholders are cleared.
    **Upload no longer creates a package** (owner decision): the model is *create
    → publish → upload to populate*, and populate is refused unless the target is
    published **and** still pristine (replacing a course that already has content
    is "Case B", deferred). Durable core (`@alembic/package-ops`): `SEED_CONTENT_PATHS`
    + `isPristinePackage` (path-based, rebuildable — no migration) and the pure
    planner `planPackagePopulation` (same structural + two-repo + uid validation
    as import; forces the target's packageId + repo pair onto the uploaded
    manifest; emits public/private change sets + placeholder deletions) — 11 tests
    (two-repo boundary, binary-as-blob, identity forcing, deletion logic, validation
    failures). Thin client: `/api/populate-package` (unzip → guards → plan →
    projection `putFiles`/`deleteFiles` → `syncFilesToGitHub`/`syncPrivateFilesToGitHub`
    → manifest adopt → registry re-projection); a fixed **empty-state banner**
    (`PopulatePackageBanner`) shown in the editor only when published + pristine;
    the old create-from-zip route + `ImportPackage` button removed, replaced by a
    guided hint in the workspace list. Guide `offline` page updated to the new
    flow. Typecheck + all tests (package-ops 268) + web build clean. **Not yet
    live-verified in the browser** (the empty-state needs a GitHub-published
    package + auth); durable logic is unit-covered. **Case B (upload-to-replace a
    non-empty course)** — snapshot-first, diff preview, embedded-identity
    preservation — deferred as a future feature.
  - ✅ **Durable document identity (U2).** A stable `uid` is embedded in each
    self-contained carrier's `#orz-meta` island — `orz-markdown@1.6.0`
    (`DocMeta.uid`, published) carries it; because `serializeDoc()` never
    rewrites that island, the uid **survives in-file edits and travels with the
    file**. `createCollectionFileAction` mints the uid (`newDocId`) at create so
    a carrier's docId is fixed from birth; `registerFile` matches an embedded
    uid FIRST (before hash/location) via `extractEmbeddedUid` — the uid IS the
    docId. So a `.md.html`/`.slides.html`/`.paged.html` re-uploaded after an
    offline edit keeps its permalink **even when renamed/moved**, and a future
    whole-package import / direct-GitHub commit inherits the same identity with
    no rework. Registry store gains `getByDocId` (memory + Supabase). Additive:
    files with no uid (plain `.md`, raw binaries, pre-U2 docs) keep
    hash→location identity. No orz-mdhtml/slides/paged republish needed (their
    bundled builders already serialize a `uid` a titled meta carries); worker
    redeployed so freshly-generated carriers embed it.
  - ✅ **Relative→permalink rewrite (U3).** On the write path, a plain-markdown
    document's relative asset references (`![](figures/x.png)`,
    `<img src="../assets/y.png">`) are rewritten to permalinks
    (`…/d/{docId}`) — matching what "Insert" bakes in — so a cross-reference
    survives the document being moved and still resolves in a downloaded copy.
    Pure helper `rewriteRelativeRefs` (package-ops; POSIX path resolution,
    injected registry resolver, 10 tests) wired into
    upload/replace/save-collection actions. Best-effort + non-destructive: only
    `.md` content, only refs that resolve to a REGISTERED asset in the same repo,
    no-op when `NEXT_PUBLIC_APP_URL` is unset or a ref is external/data/anchor/
    already-permalink. Carriers (`.md.html`/…) keep their own refs (Insert +
    publish resolution cover them); rewriting carrier-embedded sources is a
    follow-up (needs regeneration). This completes the offline round-trip trio
    (U1 replace · U2 identity · U3 references).
  - ✅ **Offline package-authoring contract + agent skill.** Groundwork for
    whole-package upload / direct-GitHub push (author a full package offline
    with an AI agent). Confirmed the contract is comprehensive via a two-agent
    audit; filled the gaps: **`repoForPath(path)`** — the two-repo split as a
    total, fail-closed, dual-mode derivation (single source of truth so the
    importer + the skill can't drift; `package-contract`, tested);
    **`validateProject` now requires the skeleton** (`alembic.json` + `LICENSE`
    present); **`validatePackageForImport`** (`package-ops`) — the import-ready
    validator that injects the carrier extensions, the ONE call the importer
    runs and the offline author targets. Resolved the study-guide-extension
    ambiguity in the spec (canonical = plain `study-guide/<slug>.md`, not
    `.md.html`). Wrote **[.claude/skills/alembic-package/SKILL.md](../.claude/skills/alembic-package/SKILL.md)**
    — a self-contained agent skill (directory→repo map, minimal + full manifest,
    file formats, `uid`/block-ID identity, naming, pre-upload validation),
    portable so an external authoring agent can follow it. Still deferred (not
    yet built): private-repo reconcile + bootstrap-from-existing-repos for the
    GitHub-direct path.
  - ✅ **Whole-package import (zip upload).** Upload a package authored offline
    (e.g. by an AI agent following the `alembic-package` skill) as a `.zip`; it
    becomes a new trial package. `importPackageFromFiles` (`package-ops`,
    8 tests) is the durable core — a composition over existing seams, no new
    mechanism: parse `alembic.json` → derive each file's repo with
    `repoForPath` → `validatePackageForImport` (two-repo + skeleton + chapters
    + carrier placement) → **duplicate-uid detection** → mint a fresh platform
    packageId → `store.createPackage`, with `assertPathAllowedInEitherContract`
    fail-closed before persisting. A LICENSE is generated from the manifest if
    absent. Server route `/api/import-package` unzips (fflate), strips a single
    common root folder, splits text vs binary (`isBinaryPath`), and registers
    with `origin: "uploaded"`. Trial is text-only, so **binaries are reported,
    not stored** (add after publishing). Thin client: an **Import a .zip
    package** control on the workspace page that surfaces per-file validation
    issues on rejection. **By design (permanent):** a trial package is
    text-only, so imported images/PDFs are always added after publishing — this
    is the storage policy, not a gap. **Deferred to future:** direct-to-GitHub
    ingest (private-repo reconcile + bootstrap-from-existing-repos), plus UI
    polish and minor feature expansions.
- **Post-session coherence audit (2026-07-09, owner request).** Fanned out
  6 parallel read-only subagents (dangling references from today's renames;
  Status.md accuracy vs code; goal/Roadmap/specs coherence; the
  assets/private/current collections' actual status; the AI-operations
  registry end-to-end; version-control/manifest-sync maturity) over
  everything landed today. Findings and fixes:
  - **Real bug found and fixed**: `setUnitTermAction`
    (`chapter-actions.ts`) wrote `manifest.unitTerm` only through the
    file-based path (`sandbox_files`), never refreshing the
    `packages.manifest` DB column — but `edit/page.tsx` reads
    `record.manifest.unitTerm` straight off that column, so the editor
    kept showing the old unit term after a change until some unrelated
    DB-column writer happened to refresh it. Same bug family as the
    manifest split-brain fixed earlier today, opposite direction (a
    file-based write not mirrored back to the DB column, rather than a
    DB-column write not mirrored to the file). Fixed by re-reading the
    manifest after `setUnitTerm` and pushing it into the DB column too.
  - **Defense-in-depth**: `renamePackageAction` was the one remaining
    direct `packages.manifest` writer not calling `mirrorManifestToSandbox`
    — audit confirmed it's currently benign (the file-based write already
    happens first, same value), but added the call anyway so a future
    reorder can't silently reopen the split-brain bug here too.
    *(Superseded 2026-08-28, Wave 1 / T14: `renamePackageAction` now goes
    through `updateManifest`, which owns the file↔column relationship;
    `mirrorManifestToSandbox` survives only on the exempt
    publish/graduation path.)*
  - **Dangling references cleaned up**: a stale comment in
    `studio-shell.tsx` still named `saveCourseDescriptionAction` (renamed
    to `saveCourseConceptMapAction` earlier today); the orphaned
    `skills/ai-operations/draft-description/` directory (op removed
    earlier today) was deleted and its stale listing in
    `skills/ai-operations/README.md` removed.
  - **Stale specs fixed**: `docs/specs/package-layout.md`'s forward-looking
    v2 layout still described `metadata/course.md` as "canonical course
    description" and posited a `concepts/course.md` file that was never
    built — updated to match the actual 2026-07-09 decision (description
    is a manifest field, not a file; `metadata/course.md` is the Course
    concept map; per-chapter concept notes are at `concepts/<chapter>.md`,
    distinct from the deferred structured JSON concepts/objectives model).
    `docs/specs/orz-host-ai.md` incorrectly listed "course description" as
    one of the AI-assisted plain-text editors — it's a plain unassisted
    field now; fixed to name only concept map/assessment guide/private.
  - **Status.md self-contradictions fixed**: the running summary near the
    top (workspace-polish paragraph) still described the pre-today
    Source/Preview course-description editor and the `draft-description`
    "Generate with AI" button as current — annotated both as superseded.
    A "Not done: no DB migration for Discover keyword search" note in the
    Course-details-card entry was stale the moment the Discover entry
    above it shipped the same day — cross-referenced instead. Migration
    `0015` marked applied (owner confirmed) in both its own entry and the
    pending-operator-actions list, which also had a duplicate "2." — fixed.
  - **Verified clean, no action needed**: the assets and private
    collections work fully end-to-end (list/upload/share/view for assets;
    save/load through the private-repo path for notes) with zero bugs
    found; "current" is confirmed as an intentional, self-documented
    static placeholder — the `currentTerm` manifest field is defined but
    genuinely unused anywhere, matching what's already flagged in
    memory/Roadmap, not a bug. Every `status:"available"` AI operation is
    genuinely dispatched (no orphans); `generate-concept-map` (planned) is
    correctly disabled in the UI rather than clickable.
  - **Informational findings for future work** (not fixed here, out of
    scope for a coherence pass — noted for "AI enrichment" and "tighten
    version control"): AI-op coverage is lopsided — `content`/`slides`/
    `paged` each get 1 category-specific op beyond the 3 universal aids;
    `course`, `concept-map`, `assessment-guide`, `practice`, `assets`,
    `current`, `private` get zero. `restoreStudyGuideAction` (per-chapter
    restore-to-commit) exists in code but is wired to no UI anywhere —
    `edit/page.tsx` hardcodes `versions: []` with a stale "history is
    per-chapter elsewhere" comment, and `PublishHeader`'s own
    `versions`/`PackageVersion` prop is declared but never rendered.
    Whole-package snapshots (git tags) are cite/list-only, no restore.
    External-edit reconciliation covers the public repo only, not private.
    No diff view or history browser exists anywhere.
  Green (typecheck across all 13 workspaces + full test suite + web build).
- **Discover: 2-line clamped description + tag/token search (2026-07-09,
  owner request).** `PortalRegistration` gains `keywords: string[]`; new
  migration `0015_portal_keywords.sql` adds `portal_registrations.keywords
  text[] not null default '{}'` (same pattern as `accessibility_status`,
  0006), backfilling existing rows to `{}` automatically. `registerPackageAction`
  now writes `manifest.keywords` into it. `PortalBrowser`'s description
  under the title is now a new `ClampedDescription` component — 2 lines
  (`line-clamp-2`) with a "Show more"/"Show less" toggle that only
  appears when the text actually overflows (measured post-mount +
  on resize, the same reliable technique as the course-home clamp,
  translated into a React ref/effect rather than vanilla JS). **Search**
  changed from one brittle exact-phrase substring check to tokenized
  matching: the query splits on whitespace and every token must appear
  somewhere in title, description, *or* keywords — so a query matches
  regardless of word order and now genuinely searches tags, not just
  title/description. Verified live (real browser, not just unit-style
  checks): built a throwaway `/scratch-portal-test` route (deleted after)
  mounting `PortalBrowser` with 3 fabricated registrations — confirmed
  the clamp shows/hides the toggle correctly per description length,
  expand/collapse works, a query matching *only* a keyword (not present
  in title or description at all) correctly found its course, and a
  multi-word query in reversed order still matched via token-set
  semantics. Along the way, corrupted the local Turbopack dev cache by
  deleting `apps/web/.next` while the dev server was still running and
  writing to it (unrelated to this change — a `rm -rf` timing mistake);
  recovered by stopping the server and restarting clean. Green (typecheck
  across all 13 workspaces + full test suite + web build). Migration
  `0015` — ✅ **applied 2026-07-09**.
- **Course details card gains description + tags; the old free-text editor
  becomes "Course concept map" (2026-07-09, owner decision).** Reworks
  the split introduced earlier the same day (fullDescription/clamp): the
  "Course details" card (Instructor/Course number/Department) now also
  has **Course description** (one paragraph, plain text, soft-capped at
  200 words — `manifest.description` is directly authored here, no
  longer derived from a markdown file) and **Tags/keywords**
  (comma-separated → `manifest.keywords: string[]`, additive). Both feed
  the published home page, Discover/portal, and LRMI JSON-LD (`keywords`
  added to `learningResource()`). The section that used to be titled
  "Course description" (full markdown, Source/Preview, AI) is **renamed
  "Course concept map"** and repurposed: free-form notes — concepts/
  topics, correlations, course-level learning objectives, any structure —
  that **never** reach the published page or Discover (confirmed by
  removing the `fullDescription` wiring added earlier the same day, and
  by a `setCourseConceptMap` test asserting it never touches
  `manifest.description`/`keywords`). Same file path
  (`metadata/course.md`) and save mechanics, renamed for clarity
  (`COURSE_DESCRIPTION_PATH` → `COURSE_CONCEPT_MAP_PATH`,
  `setCourseDescription`/`loadCourseDescription` →
  `setCourseConceptMap`/`loadCourseConceptMap`, actions renamed to match).
  Removed the now-incoherent `draft-description` AI op (drafting "the
  course description from title + chapters" no longer has a home — the
  new description field is a plain manual field, and the concept map
  isn't a course blurb) along with its sole implementation,
  `@alembic/ai-assist`'s `generateCourseDescription`/
  `COURSE_METADATA_SYSTEM` (both fully unused after removal — deleted
  rather than left dead). The `generate-concept-map` op stays
  `status:"planned"` (unrelated, deferred, structured-data feature) but
  is now a coherent fit for this section once built. Caught mid-build: a
  `"use server"` file may only export async functions — an
  `export const COURSE_DESCRIPTION_MAX_WORDS` broke the *entire*
  `metadata-actions.ts` module ("has no exported member") until made
  module-private. Verified live: generated a real published-page sample
  with `*asterisks*` and `&` in the description and confirmed they render
  as literal escaped text (not markdown `<em>`), and that `keywords`
  reaches the LRMI JSON-LD. Green (typecheck across all 13 workspaces +
  full test suite + web build). At the time this entry was written,
  `keywords` only reached the LRMI JSON-LD, not the Discover/portal
  search UI itself — **done later the same day**: see the "Discover: 2-line
  clamped description + tag/keyword search" entry above, which added
  migration `0015_portal_keywords` and wired `keywords` into
  `portal_registrations` and `PortalBrowser`'s search.
- **Course home: expandable description (2026-07-09, owner report).** [Superseded same day, above — the fullDescription/concept-map split it introduced was reworked into the description+keywords/concept-map design.] The
  published course home only ever showed `manifest.description` — a
  short, truncated LRMI/portal derivation (first paragraph, 300 chars) —
  as the visible intro, with no way to read the rest. `buildCourseSite`
  gains `fullDescription` (the canonical `metadata/course.md`, loaded via
  `loadCourseDescription` and threaded through both `site-actions.ts`
  publish and `/site-preview`); it's now what renders, clamped to ~5
  lines with a bottom fade and a "Show full description" toggle that
  reveals the rest (`manifest.description` still feeds LRMI/portal
  unchanged — that use case genuinely wants short). **Two rounds of real
  browser verification caught real bugs a unit test alone would have
  missed**: (1) the first CSS approach (`-webkit-line-clamp`, a legacy
  flexbox display mode) doesn't compose reliably with the
  `scrollHeight`-vs-`clientHeight` overflow check used to decide whether
  the toggle should even appear — confirmed live, it showed the toggle
  for a genuinely one-line description. Switched to a plain
  `max-height`/`overflow:hidden` clamp, which gives a fully reliable
  comparison. (2) The overflow check running synchronously in an inline
  `<script>` raced the page's own layout/paint — confirmed by a transient
  0-width/mis-measured read immediately after navigation — so it now
  waits for `load` + one `requestAnimationFrame` before measuring.
  Reverified in a real browser after both fixes: long descriptions clamp
  correctly with the toggle appearing and expanding/collapsing on click;
  short ones never show a toggle at all; confirmed at both desktop and
  375px mobile widths. 3 new renderer tests. Green (typecheck across all
  13 workspaces + full test suite, 56 renderer tests + web build).
- **Fixed inconsistent slide themes across a published course's chapters
  (2026-07-09, owner report).** Root cause: orz-slides always prefers a
  deck's OWN embedded `<!-- deck ... theme: X ... -->` config over the
  `theme` option a caller passes in (`deck.config.theme || opts.theme ||
  'paper'`, confirmed in orz-slides' `lib.ts`) — by design for orz-slides
  as a standalone tool, but it defeats Alembic's course-wide
  `manifest.themes.slides` default: only chapters whose deck was itself
  saved *after* the instructor last picked a theme get it; every other
  chapter's deck keeps whatever it had baked in from whenever it was last
  touched, so published slides render inconsistently across chapters.
  Verified directly against the real `orz-slides` package (not just a
  string-rewrite unit test): the same deck + `opts.theme:'architect'`
  rendered `data-theme="paper"` before the fix and `data-theme="architect"`
  after. **Fixed** with a new `withDeckTheme(source, theme)`
  (`packages/renderer/src/slides.ts`, companion to `deckThemeFromSource`):
  rewrites/inserts the deck config's `theme:` line to force the course-wide
  default, applied to the **in-memory** copy right before generating —
  never persisted back to the chapter's own committed `slides/NN.md`, so
  re-picking a theme *in that specific deck* still writes back exactly as
  before. Wired into both `site-actions.ts` (publish) and
  `hosted-actions.ts`'s `generateSlidesHtmlAction` (the editing/preview
  surface), so what an educator sees while editing now always matches what
  publishes. 4 new renderer tests. Green (typecheck across all 13
  workspaces + full test suite, 54 renderer tests + web build).
- **Adopted the owner's proposed authoring convention: "# Title" then "##
  Section" (2026-07-09).** Following up on the gate false-negative below —
  `parseStudyGuide`'s design already anticipated an optional leading H1
  (its own doc comment: preamble "may be ... e.g. an H1 chapter title"),
  so no parser or gate change was needed, just the starter content. Traced
  one real risk first: `renderDocument`/`renderPlainDocument`
  (`packages/renderer/document.ts`, the **preview**-only path — confirmed
  the actual published `.md.html` never auto-inserts a title, since
  orz-mdhtml's `template.ts` only uses `title` for the `<title>` tag, not
  a body heading) unconditionally prepended `<h1>{chapterTitle}</h1>`
  above the rendered source — if the source itself now opens with its own
  `# Title`, that would have doubled up. Guarded both functions to skip
  the injected heading when the source already starts with its own `#`
  line (new `document.test.ts`, 6 tests). Updated both starter-content
  generators to the new shape — `welcomeChapter()` (`create.ts`, the
  package's first/implicit chapter) and `seedChapter()` (`chapters.ts`,
  chapters added via "Manage") now open with `# {title}` before their
  first `##` section, instead of reusing the title as the section's own
  heading text. New tests in `create.test.ts`/`chapters.test.ts` pin the
  invariant that mattered here: seeded content always parses to at least
  one real block, so a fresh course/chapter clears the study-guide release
  gate immediately. Green (typecheck across all 13 workspaces + full test
  suite, 193 package-ops tests + 50 renderer tests + web build).
  *(Superseded 2026-08-28, Wave 2 / T21 "slots, not placeholders":
  `welcomeChapter()` and `seedChapter()` are **gone** — a new package is
  `alembic.json` + `LICENSE` with an explicit first chapter declared in the
  manifest and no file, and `createChapter` writes no file at all. The
  invariant pinned here is deliberately reversed: **a fresh course no longer
  clears the study-guide release gate**, which is correct under "empty slots
  never publish". The `#`-vs-`##` heading fix in the renderer still holds.)*
- **Root-caused the third symptom from the same report: a "study guide
  section" publish-gate false negative (2026-07-09).** Not a bug in the
  strict sense — `parseStudyGuide` (`package-contract/block-source.ts`)
  only treats text under a `##` (H2) line as a "section"; a single `#` is
  reserved for the chapter's own auto-rendered page title (chapter-mgmt
  overhaul, above). The owner's module opened blank (an old/pre-seed
  package — new packages then seeded `## Getting started…` via
  `welcomeChapter()` in `create.ts`; **no longer, as of 2026-08-28 — every new
  package now opens blank**, so this "blank module" state is the normal one and
  the save-time warning below is what carries the explanation) and they typed
  `# Module 01` — an H1, so `parseStudyGuide`
  filed it as unstructured `preamble`, not a block; the text saved
  correctly, it just didn't count as a "section." The real gap: nothing
  said so at save time, and the eventual gate message didn't mention heading
  level at all. Fixed two ways: (1) `saveStudyGuideAction`
  (`apps/web/.../actions.ts`) now returns a `warning` the moment a save
  produces zero blocks from non-empty preamble, wired into the block-editor
  fallback's (`ContentEditor`) UI; (2) the release-gate message
  (`release-gates.ts`) now spells out the `##`-vs-`#` rule. **Known
  limitation, not shipped**: the save-time warning does NOT yet reach the
  primary path — the **hosted** in-file editor (orz-mdhtml) — because
  `orz-host-save@1`'s ack (`editor-kit/host-save-client.ts`) only carries
  an `error` field on `ok:false`; a successful save's ack is bare
  `{ok:true}`, so a warning has nowhere to ride. Surfacing it there needs
  an additive protocol field plus an orz-mdhtml `app.js` update (cross-repo,
  version bump + republish + worker redeploy) — not done; the improved gate
  message is the fallback until that lands. Green (typecheck + full test +
  web build).
- **Two follow-on fixes from the same owner report, on "Chem 320" and a
  second, freshly-published course (2026-07-09).** (a) The "① Save to
  GitHub" control had no way to re-trigger once `manifest.publicRepo` was
  wiped by the split-brain bug below: `edit/page.tsx` computed `published`
  from `record.storage === "github"` alone, so the header showed the inert
  "Saved online" checkmark (no `href`, no `onClick`) instead of the
  actionable button — publishing looked unrecoverable even though clicking
  "Save to GitHub" would have safely self-healed it (deterministic repo
  names ⇒ 422-tolerant reuse, never a duplicate). Fixed: `published` now
  also requires `manifest.publicRepo` to be present, matching what the
  server actions actually check. (b) On a second course, saving the course
  description showed a "Saved." confirmation but the header's "● Unsaved"
  dot never cleared: `CourseHome`'s save handler (`studio-shell.tsx`)
  branched on whether the action's response included a `markdown` field to
  decide "was this a save or a fresh AI generation" — but
  `saveCourseDescriptionAction` echoes `markdown` back on **every**
  success, so every save mis-hit the "just generated, still unsaved"
  branch and set `dirty` back to `true` right after clearing it. That
  branch is dead code now anyway (AI generation applies through
  `AIAssistant`'s own `onApply`, not through this handler) — simplified to
  always clear `dirty` on a successful save. Still under investigation:
  the same report's third symptom, a "study guide section" publish-gate
  false negative on a chapter the owner says was saved — no root cause
  found yet by static tracing (`listChapters`/`loadStudyGuide`/the hosted
  editor's save path all read/write the same path consistently); needs a
  repro to pin down. Green (typecheck + full test + web build).
- **Fixed a manifest split-brain bug that silently unpublished live
  packages (2026-07-09, owner report on "Chem 320").** Editing the course
  description saved locally but wouldn't sync to GitHub, and "Update page"
  then failed with "Publish to GitHub first, then publish the website" —
  on a package that had already been published, with a live Pages site.
  **Root cause:** the trial-sandbox store keeps the manifest in **two
  places** that must stay identical — the `packages.manifest` DB column
  (read by `store.getPackage()`, what `site-actions.ts`/`github-actions.ts`
  check for `publicRepo`) and a mirrored `alembic.json` row in
  `sandbox_files` (read by every package-ops **file-based** write —
  course description, chapters, rename, adaptation — via
  `listFiles`/`readManifest`). Four call sites wrote the DB column directly
  without updating the `sandbox_files` mirror: `publishToGitHubAction`
  (sets `publicRepo`/`privateRepo` on publish), `setCourseThemeAction`,
  `setCourseInfoAction`, and `recheckA11yAction`. The next file-based write
  (e.g. saving the course description) then read the **stale**
  `sandbox_files` copy — missing `publicRepo` — merged in its own change,
  and wrote that stale-based manifest back to **both** stores, wiping
  `publicRepo`/`privateRepo` from the DB column even though the GitHub repo
  and its Pages site were completely intact. **Fixed**: added
  `mirrorManifestToSandbox` (`apps/web/src/lib/github.ts`) and call it from
  all four sites so the DB column and the sandbox file mirror can no longer
  diverge. *(Superseded 2026-08-28: the mirror-both-copies approach was
  itself the split-brain. TH1 + Wave 1 made the **file** manifest the sole
  authoritative copy — every writer patches it via `updateManifest` and the
  `packages.manifest` column became a derived read cache no writer may use as
  input. `mirrorManifestToSandbox` now has one caller, the exempt
  publish/graduation path.)* **Recovery for already-affected packages** (no direct DB access
  from here to hand-repair the owner's live row): clicking "① Save to
  GitHub" again is safe and self-healing — `publishToGitHubAction` derives
  the repo names deterministically from the immutable `packageId` + title,
  so it hits GitHub's "already exists" 422 on both repos, reuses them
  (never creates a duplicate or touches existing content beyond
  re-committing `alembic.json`), and — with this fix — now also mirrors
  the recovered `publicRepo`/`privateRepo` into `sandbox_files`, so the
  package stays fixed. Green (typecheck + full test + web build); no
  apps/web test suite exists to pin this with a regression test (thin
  client, per rule 9 — the durable logic here is the two Supabase tables
  themselves, not covered by any package's test harness).
- **Dead-code cleanup: the worksheet / derived-slides-artifact system
  (2026-07-09).** Removed, after exhaustively grepping every symbol for
  live callers first: `ArtifactView` (studio-shell — confirmed never
  rendered), `slides-actions.ts` (`generateSlidesAction`), the
  `/workspace/[packageId]/artifact/[artifactId]` viewer + export route
  (both reachable only through `ArtifactView`), the `artifacts`/
  `chapterBlockIds` props threaded from `page.tsx` purely to feed it (a
  **wasted live query** on every Slides/Practice pane load —
  `listArtifacts()` walked and parsed every package file, plus a second
  `loadStudyGuide` call, for a UI path nothing rendered), `ai-actions.ts`'s
  `generateWorksheetAction`/`regenerateWorksheetAction`/
  `keepWorksheetMineAction`, and `package-ops/src/worksheets.ts` in full
  (`generateWorksheetArtifact`, `listArtifacts`, `loadArtifactContent`, …).
  `package-ops/src/slides.ts` trimmed to only the live authored-deck
  helpers (`chapterSlidesPath`/`loadSlidesDeck`/`saveSlidesDeck`); the
  derived `generateSlidesArtifact` half and its now-dead test file are
  gone. Dropped `listArtifacts` from the `packageOps()` facade (`ops.ts`)
  too — no caller through it either. Contract-level primitives
  (`DerivedArtifactRecordSchema`, `artifactRecordPath`, …) are untouched —
  verified `assets.ts` still depends on them for an unrelated, live
  feature. This resolves the naming-collision hazard the audit flagged:
  "slides" named three things and "practice" named two, any of which a
  future edit could land in by mistake. Green (typecheck + full test + web
  build; package-ops test count 200→191, the two deleted dead-code test
  files).
- **Docs coherence pass (2026-07-09)**, prompted by the same audit: fixed
  the banner above (was still asserting `.md.html` as the chapter's
  committed source of record, superseded by the lean-source model — see
  the still-open cross-doc drift note at the end of this file) and the
  orz-host-ai/AI-ops paragraph (was still calling the bridge "planned" for
  slides and saying orz-slides was "held from npm" — both live since
  0.6.1). `docs/specs/document-model.md`, `course-structure.md`,
  `package-contract-v2.md`, `package-layout.md`, `self-contained-editing.md`,
  and `ai-operations.md` still contain some of the same superseded claims
  (`.md.html`-as-source, "slides derived from the study guide") and were
  **not** individually rewritten in this pass — flagged, not fixed, at the
  end of this file so they aren't lost.
- **E3 bugfix: hosted editor showed blank + the pencil did nothing.** The
  hosted-carrier iframe sandbox was `allow-scripts` WITHOUT `allow-same-origin`,
  giving the file an opaque origin. But the self-contained file renders its
  preview into a NESTED iframe via `contentDocument.write` and lazy-loads its
  editor — both need same-origin, so under an opaque origin the file rendered
  blank and the edit toggle failed. Fix: add `allow-same-origin` (+ `allow-
  popups`) to the sandbox. Reproduced and verified in the preview against a real
  generated `.md.html`: opaque origin → blank; `allow-same-origin` → full
  render + working CodeMirror editor. Safe because Alembic GENERATES the hosted
  file from the educator's own source (trusted orz runtime); documented that on
  a `srcdoc` iframe `allow-same-origin` is the HOST origin, so hosting UNTRUSTED
  documents this way would instead need a separate content origin (follow-up if
  in-app preview of others' files is ever added).
- **E3 editing-shell coherence (increment 1).** With hosted editing live, the
  file's own **Save** (content) sat next to the header's **"Save to GitHub"**
  (which is really the publish/promote step, not a second content-save) — two
  "save" concepts. Fixes: (1) renamed the header control **"Save to GitHub" →
  "Save online"** ("Saved to GitHub" → "Saved online", tooltips reworded) —
  drops the dev term per the CLAUDE.md educator-language rule and reframes the
  header as *publishing*, distinct from the in-editor save; (2) a header
  **"● Unsaved"** chip driven by the lifted `dirty` state, so the in-editor
  save is the obvious content-save; (3) a **shell-level `useUnsavedGuard`** so
  navigating away warns for EVERY surface, including the hosted editors (which
  had no guard of their own); (4) a one-line hint in the hosted study-guide pane
  ("edit inline — changes save with the document's Save button; Save online
  publishes"). Green (typecheck + web build). **Remaining coherence** (later
  increments): the duplicate orz logo/theme chrome (needs the upstream
  `?embed=minimal`, deferred), pane sizing polish, and bringing concept-map /
  assessment-guide / private onto the hosted editor for a consistent model.
- **Module S1 landed: student-site information architecture + per-chapter
  offline downloads** (owner decision: full S1 incl. `.md.html` downloads).
  `buildCourseSite` (`@alembic/renderer`, rule 7) reworked into a reading-first
  IA: a course **home** with intro + **chapter cards** (each linking its page
  and its offline copy) + Practice; per-chapter reading pages with a top nav,
  a **resource bar** (⬇ Download this chapter), rendered study guide, and
  prev/next (`← Prev` / `Next →`); a "Published with Alembic" footer; all on a
  theme-neutral reading-chrome stylesheet that sits on either orz theme.
  `publishSiteAction` now generates a **self-contained `.md.html` per chapter**
  via the worker (falls back to an in-process rendered copy when no worker) and
  commits them under `downloads/`, linked from the cards + resource bars
  (best-effort per chapter — a generation hiccup skips that download, never
  blocks publishing). `CourseSiteInput` gained `description` + per-chapter
  `downloadHref`; site-preview passes the description. +4 renderer tests
  (intro, download links root- vs `../`-relative, omit-when-absent); browser-
  verified the home + chapter pages render cleanly (dark theme). Green
  (typecheck + full test + web build). **Meets the S1 DoD** (any public
  resource ≤2 clicks from home). **Owner smoke test:** Publish web page, open
  the site — confirm the chapter cards, a chapter's Download-offline link
  resolves to its `.md.html`, and prev/next work. **Deferred (S2/S3):** the
  full impeccable reading design pass, slides/paged on the site, current-term
  section, permalink stamps + pinned assets (R3).
- **Module S2 (partial): copy-as-source on every page — the real orz-markdown
  runtime.** (Corrected from a first attempt that hand-rolled a copy button.)
  Copy-as-source is a **built-in feature of orz-markdown**, exactly as `.md.html`
  has it: `themedDocument` now inlines `getBrowserRuntimeScript()` (from
  `orz-markdown/runtime`) — the same runtime `.md.html` ships — so **selecting
  rendered content and Cmd/Ctrl-C yields Markdown** (a DOM→Markdown walker over
  `.markdown-body`, reading preserved `data-md`). Every themed surface (student
  site, in-app preview, worksheet viewer) gets it for free; the custom button /
  hidden-textarea was removed. Browser-verified on a generated chapter page: a
  synthetic copy over `.markdown-body` is intercepted (`defaultPrevented`) and
  the clipboard receives Markdown (`## The atom … **atoms** … - protons`); page
  is clean + responsive at 375px. +1 renderer test (runtime inlined on every
  page). Green (typecheck + full test + web build).
- **Thin CDN delivery shipped end-to-end (owner-approved release).** The
  student-site views are now **small CDN-linked files** that load the framework
  from jsDelivr at view time (owner goal: don't commit the ~1 MB framework
  repeatedly; viewers get the published framework). **Upstream:** added a
  `delivery: 'inline' | 'cdn'` option to the three library builders
  (`buildMdHtml`/`buildSlidesHtml`/`buildPagedHtml` — the CDN compose already
  existed in each CLI, just wasn't exposed) and **published 6 packages**:
  `orz-mdhtml@0.5.0` + `orz-mdhtml-browser@0.5.0`, `orz-slides@0.4.0` +
  `-browser`, `orz-paged@0.4.0` + `-browser` (each tool bumped to
  `orz-markdown ^1.3.2`). Verified thin output before publishing: md **75 KB**
  (vs 827 KB inline), slides **78 KB** (vs 1.07 MB), paged **89 KB** (vs
  1.44 MB) — each correctly referencing `…-browser@<ver>` + `orz-markdown@1.3.2`.
  **Alembic:** `delivery` threaded worker-client → worker (`jobs`/`server`) →
  `@alembic/generators`; `publishSiteAction` now generates each chapter as
  `.md.html` **+ `.slides.html` + `.paged.html`** (all `cdn`) and the course
  home links **Slides · Print** per card (extend-to-slides/paged, owner ask);
  practice pages are `cdn` too. Downloads/editing keep `inline` (default) for
  offline self-containment. Green (typecheck + full test + web build).
  **REQUIRES: redeploy the Fly worker** (`apps/worker`) so it runs the new code
  + orz tools — until then the worker still emits inline. Vercel auto-deploys
  the web side. **✅ VERIFIED LIVE (2026-07-06):** Fly worker redeployed
  (`/health` → `orz-markdown@1.3.2`); orz-markdown `CHANGELOG.md` documents the
  1.3.2 image fix (`98e7cd6`); owner confirmed a **published study guide in the
  GitHub Pages repo is 74.4 KB** (thin CDN file, framework loaded from jsDelivr)
  — the lean-source model holds in production.
- **Bugfix (upstream orz-markdown + vendored copy): image sizing `![](img =WxH)`
  did nothing.** `markdown-it-imsize` was correctly emitting `width`/`height`
  attributes, but `common.css`'s `.markdown-body img { width:auto; height:auto }`
  (CSS properties) **overrode** them, so sized images rendered at intrinsic size.
  Fix: apply `auto` only to images WITHOUT an explicit dimension
  (`img:not([width])` / `img:not([height])`) — responsive default kept, `=WxH`
  wins. Fixed in **orz-markdown** `themes/common.css` (upstream, `a80b60a` —
  reaches `.md.html` via the CDN theme once orz-markdown is republished) **and**
  Alembic's vendored `renderer/theme-css.ts` (both dark + light inlined copies —
  live now for `themedDocument`: student-site home, previews, worksheet viewer).
  Browser-verified: a `=200x100` image renders 200×100 (old CSS gave 400×400
  intrinsic); unsized images stay responsive. Green (renderer typecheck + 35
  tests + web build).
- **Course theme is a per-course manifest setting** (owner note: one theme for
  the whole course, not per-file or the transient editor cookie). Added optional
  `theme` (`dark`|`light`) to the manifest (pure enum, no renderer import);
  `setCourseThemeAction` persists it (manifest row + `alembic.json` commit); a
  **Course theme** selector in the Course pane (`CourseThemeControl`);
  `publishSiteAction` now uses `manifest.theme ?? cookie` so every generated
  view is consistent. Students still switch after downloading a copy. +1 test.
  Green (typecheck + full test + web build). **Owner smoke test:** open a
  course's Course pane, pick a theme, republish, confirm all pages match.
  **Note (student save):** already handled — the published `.md.html`, opened
  standalone, turns Save into "download a local copy" (a student can't write to
  the instructor's GitHub); orz default, no work needed.
- **Module S — viewing = the self-contained files** (owner decision, supersedes
  the S1 bare-render reading pages + `downloads/`). The student-site chapter
  **view IS its `.md.html`** (rationale: slides always need a framework anyway,
  so plain-markdown's size edge never held uniformly; and the files ARE the
  product experience — copy-as-source, editor, themes, math all built in and
  identical to what the educator sees). ~1 MB/page accepted for today's web.
  Model: `buildCourseSite` is now a **course-home hub** (title + intro + chapter
  cards linking `chapters/<slug>.md.html` + practice) — hub-and-spoke;
  `publishSiteAction` generates each chapter (and practice artifact) as its own
  self-contained page via the worker (in-process fallback) and serves it as the
  page. The bare-render chapter/worksheet pages and the separate `downloads/`
  are gone (the page IS the download). Source of record stays lean `.md`.
  `CourseChapter` is now `{slug, title, viewHref}`; added `CoursePractice`;
  site-preview shows the home hub. Browser-verified: hub cards link to
  `chapters/*.md.html`, and the linked page is a real self-contained `.md.html`
  (823 KB, orz runtime + reading view + content). Renderer tests rewritten (35
  pass). Green (typecheck + full test + web build). **Trade-off noted:** a
  chapter page has no course prev/next (standalone file) — hub-and-spoke covers
  navigation; in-chapter prev/next would want an upstream `buildMdHtml` nav-slot
  (future). The edit pencil on a student page is intentional (OER remix: edit
  locally → download your copy). **Deferred:** slides/paged ON the site
  (`.slides.html`/`.paged.html` per the same policy), current-term, R3 pins.
  cause was a datetime round-trip: `RegistrationRecordSchema.registeredAt`
  used `z.iso.datetime()`, which accepts a bare `Z` but **rejects a timezone
  offset**. Writes stored `Date#toISOString()` (`…Z`, so rows inserted fine),
  but Postgres `timestamptz` reads back as `…+00:00` → `parseRegistrationRecord`
  threw on **every** row → `listByPackage` threw → the edit page's `catch`
  blanked `assetDocs` → no "Share this" on any asset, for every account, while
  the rows sat plainly in the dashboard. Fix: `registeredAt` (and
  `DocumentVersionSchema.savedAt`) now use `z.iso.datetime({ offset: true })`
  — still accepts `Z`, so writes/tests are unaffected. Added two regression
  tests (Postgres offset + microseconds). Also made the edit page's registry
  `catch` **log** instead of silently swallowing (it hid this). Audited the
  other seven `z.iso.datetime()` schemas: all parse file/manifest content
  (verbatim `…Z`), and `research_events` reads bypass the Zod schema, so
  registration was the only timestamptz-through-Zod path. Green (typecheck +
  full test + web build).

### 2026-07-05
- **Phase 1 (Module R) implementation — 2 of 3 increments landed, green.**
  (1) **Contract v2 activation + registry projection** (`dda7df0`): manifest
  accepts schemaVersion 1|2 (creation default stays v1 until the E3 gate);
  block IDs optional (§4); dual-mode path validation; the `documents` registry
  table (migration `0014`) + the pure idempotent `document-registry.ts`
  (+9 tests). (2) **Write paths v2-aware** (`22cc7b3`): exported
  `assertPathAllowedInEitherContract`; editor-edit + reconcile + findLeakedPaths
  are dual-mode (v2 spaces validate, two-repo invariant still fail-closed);
  reconcile validates block IDs of v2 `.md.html` study guides via carrier
  extraction (door-#3 origin parity); +4 adversarial tests. (3) **Registration hooks** (`4398977`): migration `0014` **applied**;
  `SupabaseDocumentRegistryStore` + best-effort `syncPackageRegistry`
  (rebuildable projection, never breaks a workflow) wired at the edit-page
  load (`created`) and reconcile-absorb (`external-commit`) doors. **R2 core
  done** (registration happens on open + external commit) — unblocks Module P
  (permalinks). Human smoke check pending: open a package → rows appear in the
  `documents` table. **Remaining in R:** the v1→v2 migration runner (rides
  E3) and R3 version listing; and rounding out registration to the upload
  door + a permalink resolver route (P1). Phase 1's durable contract + registry
  foundation is now real, tested, and coherent with the docs.
- **Coherence re-evaluation (owner-requested) — done; plan de-conflicted +
  leaned.** Three concurrent audits (coherence: 30 findings; simplification:
  7; code-reality). Key insight: the plan's conflicts and its complexity were
  the same thing, concentrated in unbuilt parts. **Owner decisions:** lean
  core first (defer element notifications, `changeKind` UI, unified Inbox,
  Module I — schema seams kept dormant); permalinks ID-based but a **thin**
  `/d/{docId}` route (not permanent infra); keep the `space` field + retire
  "layer"; content-hash asset identity for MVP. **Wrote the authoritative
  [specs/package-contract-v2.md](specs/package-contract-v2.md)** (consolidates
  the schema, dissolving ~half the findings); softened Roadmap rule 5
  (unified-Inbox-vs-separate decided when Module T is built); v2 supersession
  pointers added to carriers-and-assets + package-contract-v1. **Code-reality:
  contract v2 is ~70% in code** (spaces/registration/ids landed); remaining
  Phase-1 is mechanical — bump SCHEMA_VERSION→2 + migration, wire write paths
  to spaces, extract `.md.html` source in editor-edit/reconcile, the
  `documents` table (migration 0014) + registration hooks. Implementation next.

### 2026-07-04
- **Generator adoption — Step 1 DONE (carrier codec).** `@alembic/carriers`
  `extractSource`/`hasCarrier`/`detectFormatVersion` now read the upstream
  self-contained-file source islands (`#orz-src` → md/paged, `#orz-deck` →
  slides) with their `</script>`-only escaping, alongside the native
  `#orz-carrier` and legacy `#md-source` (`9ca4897`; +4 tests incl. the
  literal-backslash edge case). Alembic can now round-trip source out of
  upstream-generated files.
- **Generator adoption — Step 2 UNDERWAY (worker tier, owner-chosen).**
  Durable core landed: **`@alembic/generators`** (`db33db6`) —
  `generateSelfContained({kind, markdown, title, theme})` wraps the
  published upstream libs, returns a live-editable file (in-file editor +
  host-save); Node-only (reads package assets), so it runs in the worker,
  never Vercel serverless. Verified installed library entries resolve
  assets from `node_modules`; source round-trips out via `@alembic/carriers`
  (Step 1) modulo the tools' `\n` padding (slides/paged pad, md doesn't —
  consumers `.trim()` before hashing; a future upstream consistency fix
  would make it byte-exact). **(a)–(c) DONE** (`0074212`): worker is a
  long-running HTTP service (`POST /generate` → `@alembic/generators`,
  `GET /health`, optional `WORKER_TOKEN`; `generate-file` job contract) —
  smoke-tested end to end; web seam `lib/worker-client.ts` (`server-only`)
  calls the worker when `WORKER_URL` is set (LIVE in-file-editable files),
  else falls back to the renderer's in-process builders (exports keep
  working with no worker); wired both `.md.html` export routes
  (`mdHtmlResponse` async) + slides generation (injected into `package-ops`
  so it stays free of the worker/Node-only dep). `.env.example` documents
  the vars; `pnpm dev:worker` runs it. **(d) DEPLOYED to Fly.io.**
  Worker live at `https://alembic-worker.fly.dev` (app `alembic-worker`,
  region `iad`, 1× shared-cpu-1x/512MB, `/health` check green); Dockerfile +
  fly.toml at `apps/worker/`. `WORKER_TOKEN` set as a Fly secret; verified
  end to end (health, 401 without token, authorized `/generate` → live
  823KB `.md.html`). **Vercel wired + redeployed:** `WORKER_URL` + `WORKER_TOKEN`
  set on the `alembic` project (Production, encrypted); production
  redeployed and healthy (`alembic.orz.how` 200). The generator adoption is
  now **live end to end** — exports and generated slides route through the
  Fly worker and produce live-editable files (in-file editor + host-save),
  with the in-process fallback still there if the worker is unreachable.
  **Human-verified in production (2026-07-05): downloading a study guide
  produces a correct live `.md.html`.** The Module R/E generator-adoption
  arc is complete: carriers read upstream islands · `@alembic/generators` ·
  worker HTTP service on Fly · web seam with fallback · deployed + wired.
  `.md.pdf` retirement is a no-op.
- **Generator adoption — Step 2 BLOCKED ON A DECISION (owner).**  ~~superseded above~~ Swapping
  `renderer/mdhtml.ts` + `renderer/slides.ts` to call `buildMdHtml` /
  `buildSlidesHtml` / `buildPagedHtml` surfaced two real issues: (a) the
  upstream libs are **Node-only and read package assets at runtime**
  (`readFileSync` via `import.meta.url`) → in Next.js/Vercel serverless the
  asset files aren't traced by default (works locally, 404s on deploy)
  unless forced via `outputFileTracingIncludes` **or** generation moves to
  the **worker tier** (Module W) which has a real filesystem — the
  architecturally cleaner home for heavy asset-reading generators; (b) the
  library entry is **inline-only** (~800KB self-contained) — right for
  *downloadable* `.md.html` exports, but heavy for *repo-committed* study
  guides (E3), which may want a CDN mode (smaller) that the upstream lib
  doesn't yet expose. Decision needed before wiring. Theme mapping
  (Alembic `RenderTheme` → orz theme id) is trivial by comparison.
- **Upstream library entries DONE (pushed, NOT published).** Each orz-family
  package now exports an in-process generator so Alembic can build files
  without shelling to the CLI: `buildMdHtml` (orz-mdhtml `98835ef`),
  `buildSlidesHtml` (orz-slides `a7c9978`), `buildPagedHtml` (orz-paged
  `79566ab`). All: single shared inline-composition path (CLI `--inline`
  output byte-identical; CDN path unchanged), `exports`+`types`, assets
  resolved via `import.meta.url` (npm-installable), builds + suites green
  (slides 54, paged 132). **RELEASED (owner-authorized):**
  `orz-mdhtml@0.4.0`, `orz-slides@0.3.0`, `orz-paged@0.3.0` (each + its
  lockstep `-browser`), registry-verified — Alembic can consume from npm
  now. **Adoption note
  — source-island markers differ per format** (mdhtml/paged
  `<script type="text/markdown" id="orz-src">`, slides
  `<script type="text/orz-slides" id="orz-deck">`); verify
  `@alembic/carriers` `extractSource` handles all three as the first
  adoption step. paged output is fully deterministic (no per-doc id);
  mdhtml/slides carry a random docId (IndexedDB save handle).
- **Hosted-chrome logo-hide REVERTED (owner).** The upstream attempt to
  hide the orz brand on host handshake (orz-mdhtml/slides/paged) was
  reverted and pushed (revert commits `9d495d1` / `050cfbd` / `d2a5e9d`);
  the `orz-host-save@1` protocol itself is untouched. Duplicate-logo
  suppression is **deferred** — the general file shouldn't carry
  Alembic-specific policy, and the duplicate only shows while editing.
  Future path documented in workspace-framework.md §3 (a generic,
  download-safe `?embed=minimal` file capability). Established constraints:
  sandboxed opaque iframe (no host DOM access) + `serializeDoc`
  deep-clones live DOM (in-file hides bake into saves without a serializer
  strip).
- **Owner decision: Alembic drops its own dual-extension builders.**
  `.md.html` / `.slides.html` generation moves to the upstream orz-family
  generators (and `.md.pdf` is retired — print a `.paged.html` instead), so
  every file Alembic produces carries its in-file editor + host-save
  protocol. Plan: (1) upstream library entries (`buildMdHtml` /
  `buildSlidesHtml` / `buildPagedHtml` exported from the three packages,
  inline-runtime mode; CLI refactored over the library) — queued behind the
  in-flight hosted-chrome agent (same repos); (2) owner publishes releases
  (npm token was deleted after the last publish); (3) Alembic renderer
  adopts: replace `renderer/mdhtml.ts` + `renderer/slides.ts` builders,
  update `package-ops/slides.ts` + web export; verify carrier
  `extractSource` round-trips upstream-generated files.
- **E1 host side landed: the generic hosted-carrier editor.**
  `@alembic/editor-kit` gains the pure `createHostSaveClient` (hello retry →
  ready → save relay → `orz-host-saved` ack → dirty; 8 tests, fake-timer
  verified) plus additive `EditorContext.hostSave` / `onDirty` hooks. ONE
  `hostedCarrierModule(kind)` (apps/web `lib/editor-modules/hosted-carrier.ts`)
  registered for `md` / `slides` / `paged`: sandboxed-iframe mount
  (`allow-scripts`, opaque origin), source = the full self-contained file,
  saves persist the re-serialized document via the host's validated write
  path; pre-protocol files time out gracefully (stay viewers). ModuleMount
  passes the new hooks through. All suites + build green. **Gap to close
  next (E1→E3):** Alembic's renderer still generates its own
  `.md.html`/`.slides.html` without the orz in-file runtimes, so
  Alembic-generated files can't answer the hello yet — adopt the orz-family
  generators (upstream library entries or worker-tier CLI) so generated
  files carry their editors. Hosted-chrome logo hide is in flight upstream.
- **`orz-host-save@1` implemented upstream (all three sibling repos, one
  pass) and browser-verified** — canonical PROTOCOL.md + runtime hook in
  orz-mdhtml (`efd6d4b`), orz-slides (`37459cc`), orz-paged (`c5f25e9`).
  Handshake (parent-only trust, origin pinning, version negotiation),
  hosted Save `{source, html}` with ack + 10s watchdog, dirty signal,
  unhosted behavior unchanged; slides 47/47 + paged 125/125 tests green.
  ~~Pending operator action~~ **RELEASED same day (owner-authorized):**
  pushed and published in lockstep pairs — `orz-mdhtml@0.3.0` +
  `orz-mdhtml-browser@0.3.0`, `orz-slides@0.2.0` + `orz-slides-browser@0.2.0`,
  `orz-paged@0.2.0` + `orz-paged-browser@0.2.0` (browser pairs are
  mandatory: generated files pin `browser@<selfVersion>` CDN URLs). All
  versions verified on the registry. Alembic host side must retry the
  hello. E1's generic hosted-carrier EditorModule is fully unblocked.
- **Sprint 1 (Modules R+E) landed.** **R1 core primitives** (subagent,
  purely additive to v1): `package-contract` gains the v2 spaces module
  (space=layer; `spaceForPath`, `assertPathAllowedInRepoV2`, v1→v2
  mapping), registration-record schema + `newDocId()` + invariants
  (current/private locked non-discoverable), optional manifest
  `currentTerm`; `carriers` gains the `paged` kind and plain-media kinds
  (`binary` payload; embed/extract fail clearly; `.ketcher.svg` still
  beats plain `.svg`) — so plain media now classifies on import instead of
  failing. 151+27 package tests; typecheck/tests/build green.
  **E1 strategy decided** (workspace-framework §3): the orz-family
  runtimes gain a versioned `orz-host-save` postMessage protocol upstream;
  Alembic mounts each file in a sandboxed iframe via editor-kit modules —
  next E1 step is the upstream protocol in orz-mdhtml, then the md module.
  **E2 shipped:** the minimal `.md` editor (concept maps, assessment
  guide, private notes) has a Source ⇄ Preview toggle via `/api/preview`.
- **Roadmap review pass (owner request): two adversarial audits, 25
  coherence findings + 9 code-gap areas, all resolved.** Roadmap gains:
  explicit R1 code-touchpoint list (layers.ts, validate.ts,
  reconcile/editor-edit carrier extraction, `paged` kind + plain-media
  fallback, hardcoded-path cleanup), an **E3-gated-on-R1-in-code** rule
  (no `.md.html` study guides before schema v2), a T1 notice taxonomy,
  **Flexibility guarantees** for modules T/I/S (interface-committed,
  implementation-open; dependencies one-way), and **Approval semantics**
  (registration=Tier-1 auto; "share this"=the Tier-3 act; `current/`
  locked non-discoverable at registration). Spec fixes: registration field
  renamed **`space`** (v2: space=layer; kills the terminology collision);
  reference-vs-copy lineage rule; block-anchor forms disambiguated
  (`#blk-` view vs `/blocks/` raw); assessment guide marked public-safe
  by definition (keys always `private`) with adapt-preview exclusion;
  migration additions (additive `unitTerm`/`currentTerm`; `privateRepo`
  nullable, created on demand); stale open questions in
  self-contained-editing §6 closed as DECIDED; **supersession banners** on
  package-contract-v1 and carriers-and-assets. Package-layout §8 ruled
  (all four per recommendation) same day.
- **New module-based [Roadmap.md](Roadmap.md) (owner-directed).** The four
  owner-named elements → modules with one-owner seams: **R** registry/
  document contract v2, **E** editing experience (**first**), **P**
  permalinks/sharing/adaptation, **T** trust surfaces (Inbox — complete
  UI/UX redesign of the parked review/a11y/adapt/history/reconcile
  features), **I** AI (deliberately open; seams preserved), **S** student
  site, **W** worker enabler. Seven conflict-avoidance rules (one schema
  owner, one write path, one metadata source, one editor seam, one Inbox,
  AI behind AIProvider, site = renderer concern). **Old roadmap + 3
  superseded specs archived** to docs/archive/ (editor-layout,
  workspace-editor-overhaul, local-mode) with supersession notes; their
  built history stands. Next: Module E kickoff (E1 editor hosting + E2
  minimal .md editor), with R1 contract-v2 slice pulled forward for E3.
- **Workspace framework pass (owner brief):
  [specs/workspace-framework.md](specs/workspace-framework.md).** The
  three-pane shell is now *the* editor: **classic editor removed** (~2.2k
  lines; `/workspace/[id]` redirects to `./edit`; `PublishingState` moved
  into publish-header). Site header full width. **Categories = the document
  model** (Concept map · Study guide · Slides · Assessment guide · Practice
  · Assets · Current (new space, explanatory view) · Private). **Uploads
  accepted** in Study guide (`.md`/`.md.html`, block-ID reconciling merge)
  and Assets (carrier files) via the existing lossless import pipeline —
  origin-parity door #2 in the UI. Classic-only side panels (review queue,
  a11y, assessments, adapt, planning, history, reconcile banner) are
  **consciously parked** — durable actions untouched; re-land per the new
  design (review queue + reconcile banner first). Deep alignment (hosted
  in-file editors, real file spaces, registration) comes with the document
  contract.
- **orz-markdown upgraded 1.0.0 → 1.3.1** (built-in editor, copy-as-source,
  themes) — all 9 test suites green. `rendererVersion()` no longer
  hardcoded: derived from the renderer's dependency declaration, so the
  homepage footer and generated-artifact stamps update with future bumps.
  **Discover + Workspace aligned to the homepage/guide identity** (`#`
  serif headline, copper accents); Discover gains the **two-scope framing**
  from document-model.md — Courses (live) · Elements (disabled "soon"
  chip) — plus a better empty state; homepage button renamed "Browse
  Discover". Next: the workspace overhaul (the big one).
- **Studio removed; `/guide` added (owner decision).** `/studio` and its
  studio-only `/api/render/md-html` route are deleted — a self-contained
  file is itself the local anonymous editor. In its place, **`/guide`**: a
  brief educator-facing orientation ("the five things worth knowing" —
  packages & two-repo ownership, self-contained documents with built-in
  editors, study guide as source of truth, publish/snapshot/cite on your
  own GitHub, adapt & suggest-back). Header nav (all three variants) and
  the homepage button now point to Guide.
- **Design sessions locked:** [specs/document-model.md](specs/document-model.md)
  (taxonomy from the owner's userguide + 4 rulings) and
  [specs/permalinks-and-registration.md](specs/permalinks-and-registration.md)
  (registration record, `/d/{docId}[@version]` + `/p/{packageId}[@snapshot]`,
  layered resolution, content-hash pins, platform-served pinned versions,
  pinned inserts + in-app-inbox notifications, per-file "share this"
  discovery; current space excluded from element search).
- **Docs rebuild started (owner-approved process):** recreate the docs with a
  clearer structure; once an old file's content is covered, move the original
  to `docs/archive/`. **goal.md recreated** — vision unchanged, revisions:
  workspace hosts plugged-in in-file editors and builds none (§1 renamed
  "Workspace (hosting, not editing)"; core idea #4); orz-markdown **v1.3.1**
  (built-in editor, copy-as-source, themes) + orz-mdhtml/orz-slides/orz-paged
  named as canonical format implementations (VS Code extensions demoted to
  history); `.paged.html` replaces `.md.pdf` (print-to-PDF from paged);
  document contract + two-class permalinks added to the Package Model; module
  map gains Document Registry + Editor Hosting rows; "not an editor project"
  added to non-goals. Original archived verbatim at
  [archive/goal-2026-06.md](archive/goal-2026-06.md). Next: specs (bigger
  revisions expected), then the new roadmap.

### 2026-07-03
- **[SteeringNote.md](SteeringNote.md) added (owner request)** — the living
  steering note consolidating the day's direction (self-contained editing,
  Studio removal, document contract, two-class permalinks, taxonomy next);
  the owner refines it before implementation. When it and the spec disagree,
  the note is newer thinking.
- **⭐ Reminder (owner request): next design session = the document
  taxonomy** — what document types a course package should have, their
  formats and functions, in detail. Blocks the document-contract schema;
  tracked at the top of
  [self-contained-editing.md §6](specs/self-contained-editing.md). A
  **permalink mechanism proposal** (ID-based indirection; 302→GitHub Pages
  for public, platform-served for private/trial; block-fragment inserts;
  `@snapshot` pinning; raw-GitHub links rejected) is written up in the same
  spec §7, pending owner approval. **Owner clarification (same day): two
  permalink classes** — dual-extension files are *final views* (share /
  cite / always-findable; never inserted anywhere), while *objects*
  (images, audio, raw markdown fragments, …) have permalinks used directly
  as `src` to embed; `<iframe>` for HTML units is a tolerated fallback,
  not preferred (spec §4/§7 updated).
- **Design direction locked (owner decision):
  [self-contained-editing.md](specs/self-contained-editing.md).** Core idea
  (goal.md) unchanged; editing offloads from the platform to the
  self-contained dual-extension files built by the sibling orz-family
  projects — `.md.html` (orz-mdhtml), `.slides.html` (orz-slides),
  `.paged.html` (orz-paged) — each carrying its own in-file editor. The
  workspace **plugs these editors in and builds none of its own**;
  **Studio (`/studio`) is slated for removal** (a self-contained file *is*
  the local anonymous editor; supersedes local-mode.md). A **document
  contract** (package-contract extension) gives origin parity — documents
  created in the workspace, uploaded to it, or committed directly to the
  GitHub repos all *register* identically (kind, format version, source
  hash, provenance, block IDs, layer) with the two-repo invariant enforced
  on every door. **Every file gets a permalink** for citation and insertion
  (generalizing the carriers-and-assets asset-permalink model). Open
  questions tracked in the spec §6 (study-guide source of record, fate of
  the studio-shell block editor, `.md.pdf` vs `.paged.html`, upload policy
  vs trial storage). CLAUDE.md updated (key-docs pointer + rule 3 note).
  Implementation not started.
- **UI/UX audit + responsive & accent pass (impeccable).** Full audit of the web
  app with the impeccable design skill (installed at `.claude/skills/impeccable`;
  design context captured in `apps/web/PRODUCT.md` + `apps/web/DESIGN.md`).
  **Responsive (narrow screens now work):** site header no longer wraps at 375px
  (compact spacing; signed-in nav collapses into a CSS-only Menu below `sm:`);
  studio-shell chapter/category panes become overlay drawers below `md:`
  (auto-closed on mobile, one at a time, backdrop + close-on-pick); shell/editor
  toolbars wrap; Ask-AI before/after diff stacks; plot editor stacks below `md:`;
  snapshots popover clamps to viewport; workspace list rows + rename form wrap;
  admin stats grid stacks; homepage hero scales (`text-4xl sm:text-5xl`); touch
  targets grow under `pointer: coarse`. **One decoration color — copper** (the
  alembic still), replacing the generic blue accent in both themes with computed
  WCAG-verified values (dark `#d99a6c` 8.1:1 on canvas; light `#a4551e` 5.4:1 on
  white; accent-ink pairs ≥5.4:1): primary buttons, links, focus rings, active
  nav, selection. Neutrals unchanged (still harmonize with orz-markdown rendered
  themes; document previews keep their bookish palette by design). Verified in
  the browser at 375/1280 in both themes; typecheck + 242 tests + web build green.
- **M37 deferred post-pilot (user decision).** Institution/workshop-managed mode
  (org-installed GitHub App, bot-as-educator commits) is heavy/external and best
  shaped by pilot needs; uniform managed AI for a cohort is already covered by the
  per-user budget + gateway (M16/M36). **Phase 7 core (M34–M36) complete.** Next
  candidate: Phase 8 (hardening & sustainability) or a pilot-readiness pass.
- **M36 — centrally-managed credits + usage visibility + FERPA/IRB review.**
  research-events pure `summarizeUsage` (totals + by-kind + by-user, **token-only**,
  never prompts/outputs; 4 tests → 13) + an "AI usage" section in `/admin`
  (service-reads only the token columns). Centrally-managed credits are already
  delivered (uniform per-user `AI_TOKEN_BUDGET` + gateway/routing + governed
  logging); per-institution grouping is a follow-up (needs an institution model).
  Wrote [specs/data-handling-review.md](specs/data-handling-review.md) closing the
  M16.4 FERPA/IRB task (data-touch inventory, gateway retention/region/FERPA/IRB
  checks, per-deployment decision table) — mechanism built, the review is a
  per-deployment operator/PI action. typecheck + all tests + web build green.
  Next: M37 institution-managed mode (org GitHub App — heavier/external).
- **M35 — admin / operations module.** Admin gate: migration `0011`
  (`profiles.is_admin`); `requireAdmin` checks the user's own profile (user client),
  then hands out a service-role client (`lib/supabase/service`, server-only) for
  the cross-user reads research/admin need — **service-role used ONLY behind the
  gate**. `/admin`: package/registration/event counts, recent `error.surfaced`,
  and open-`portal_reports` resolve/dismiss (the Phase-6 deferred admin UI; the
  `portal_eligible` toggle was removed when listing went open). De-identified export download
  `GET /admin/export?format=csv|json` (service-reads `research_events` → M34
  `deidentifyEvents` with a salted `exportPseudonymizer`). "Admin" header link for
  admins. typecheck + web build green. **Migration 0011 + `SUPABASE_SECRET_KEY`
  awaited.** Next: M36 credits/quotas + FERPA review. Demo-content management deferred.
- **M34 — research event taxonomy + de-identified export (Phase 7 durable core).**
  Reviewed the taxonomy (34.1): broad coverage — authoring with `durationMs`
  workload signal, AI accept/edit/reject with Tier-1 logged separately, reuse
  events, a11y/import/agent/reconcile/leak/export — sufficient for the study,
  additive if a metric is missing. Built (34.2) `@alembic/research-events`
  `deidentifyEvents` (caller injects a salted one-way `pseudonymize`, keeping the
  package dependency-free and the salt out of it; raw user_id/package_id dropped)
  + `eventsToCsv`/`eventsToJson` (RFC-4180 escaping). 5 tests (9 total); typecheck
  green. The export *download* (admin reads `research_events` via service-role +
  this transformer) lands in M35. Next: M35 admin/ops module (needs `profiles.is_admin`).
- **M33 — governance scaffolding (completes Phase 6 core).** Registration is **open to
  all educators** (the grant-period `portal_eligible` gate was removed in the pilot
  UI/UX pass; column dropped in migration `0013`); `registerPackageAction` requires only
  GitHub-published + Tier-3 gates. Reporting/takedown: `portal_reports`
  table (RLS — insert by anyone incl. anonymous, read by operators only) +
  `reportPackageAction` + a "Report" control on portal cards; takedown = owner
  unlist or operator removal; procedure in [specs/portal-governance.md](specs/portal-governance.md).
  In-app admin/moderation UI is Phase 7; open registration + stewardship handoff
  Phase 8. typecheck + web build green. **Migrations 0009 + 0010 await `db push`.**
  **Phase 6 (portal & discovery) complete (M30–M33).**
- **M32 — searchable portal.** `/portal` split into a server page (data + the M30.2
  LRMI `ItemList` JSON-LD) + a `PortalBrowser` client component: text search over
  title/description plus discipline / license / accessibility facets (client-side
  over the small index), a live result count, license + a11y quality indicators,
  and per-result "Visit site" / "Source" / "Adapt →" (to the workspace AdaptPanel,
  which lists portal sources — M31). typecheck + web build green. Follow-ups:
  level / artifact-type / teaching-time facets (need richer registration metadata);
  one-click portal→adapt with the source preselected. Remaining Phase 6: M33 governance.
- **M31.2 — cross-owner suggest-back (completes the two-way ecosystem loop).** Per
  the chosen model: a dedicated `suggestions` table (migration `0009`) with
  **RLS, no service-role bypass** — insert only to a portal-registered package
  (consent = registration) as yourself; read by the upstream owner (inbox) + the
  sender; resolve by the owner only. `lib/suggestions` (send/list/get/setStatus);
  `suggestBackAction` now routes by ownership (own package → the M28 review queue;
  another owner's → the suggestions inbox); `listIncomingSuggestionsAction` +
  `resolveSuggestionAction` (accept applies the suggested title/body to the block
  via `saveStudyGuide` + sync; reject discards); `SuggestionsInboxPanel` (Review
  group, shown only when suggestions exist). typecheck + all tests + web build
  green. **Awaits migration 0009 `db push`.** **Phase 6 cross-owner ecosystem
  (M31) complete** — adapt a stranger's package + suggest back, both RLS-clean.
  Remaining Phase 6: M32 searchable portal, M33 governance. (28.3 GitHub-PR
  materialization still deferred.)
- **M31.1 — cross-owner adaptation (adapt a stranger's package).** Decision: dedicated
  table + RLS, **public GitHub reads, no service-role bypass**. Groundwork:
  `adaptGivenBlocksInto` (decouples source-read from target-write — the cross-owner
  primitive; 139 package-ops tests unchanged). github-bridge `fetchPublicRepoFile`
  (tokenless raw.githubusercontent read of a public repo). Web `adaptFromPortalAction`
  (gated on portal registration = public + consented; reads the source's `alembic.json`
  + first chapter from its public repo; license-gated via `canAdapt`; lineage +
  attribution recorded) + `listPortalAdaptSourcesAction`; AdaptPanel "From the portal
  (other educators)". typecheck + all tests + web build green. Next: **M31.2** cross-owner
  suggest-back via a `suggestions` table (needs migration `0009_suggestions.sql`).
- **M30 — LRMI / schema.org `LearningResource` markup (Phase 6 leading piece).**
  Published pages are now harvestable independently of the portal (goal.md §6).
  renderer `learning-resource.ts` (pure): `learningResource`/`learningResourceJsonLd`
  build a schema.org `LearningResource` JSON-LD (license URL from the new contract
  `licenseUrl`/`LICENSE_URLS`; accessibility hints only when the audit passed; `<`
  escaped for safe `<script>` embedding); `themedDocument` gained `headHtml`;
  `buildCourseSite` takes `meta` and injects the JSON-LD on the index page; web
  `site-actions` passes manifest-derived meta. M30.2: `/portal` emits a schema.org
  `ItemList` of `LearningResource` from `portal_registrations` via the same builder
  — consuming the standard, no proprietary record. Renderer gained a
  `@alembic/package-contract` dep (for `licenseUrl`); 4 renderer tests (37 total);
  typecheck + all tests + web build green. **Needs a structured-data-tester pass**
  on a published site. Next: M31 cross-owner adapt/suggest-back.
- **M28 — suggest back (adapter → author), data path.** Platform-mediated
  (goal.md): `suggestBackAction` uses the M26 lineage to find the upstream block
  and records a Tier-3 `suggest-back` change on the UPSTREAM package's review
  queue (`listAdaptedBlocksAction` lists eligible blocks; AdaptPanel "Suggest your
  improvements back"; logs `suggestion.sent`). The author accepts it via the
  `change-actions` `suggest-back` branch (applies the suggested title/body to their
  block through `saveStudyGuide`, stale-tolerant; Tier-3 itemized, not batchable).
  typecheck + all tests + web build green. Deferred: GitHub-PR materialization
  (28.3, external); cross-owner suggest-back (service-mediated). **Phase 5 core
  (adapt + pull + suggest-back) complete**; M29 DOI remains (external/Zenodo).
- **M27 — pull updates (upstream → adapter).** The lineage record (M26) now stores
  `sourcePath` + `sourceContentHash`; package-ops `detectUpstreamUpdates` flags
  adapted blocks whose source drifted (M3-style hashing), and
  `applyUpstreamUpdate(take|keep)` resolves each — take replaces the block via
  `saveStudyGuide`, keep records divergence; both advance the stored hash to clear
  the flag. Web `listUpstreamUpdatesAction`/`applyUpstreamUpdateAction` + the
  AdaptPanel "Updates from upstream" (Take/Keep) sync the chapter + provenance and
  log `upstream.update.applied`. 4 tests (139 package-ops); typecheck + build green.
  Deferred: AI-assisted merge for diverged blocks (27.3); cross-owner upstream via
  GitHub. Next: M28 suggest-back.
- **M26 — adaptation & lineage (Phase 5, fork at every scale).** Built durable-first.
  Contract `adaptation.ts` (M26.1): `canAdapt` pure CC-4.0 compatibility matrix
  (CC0→any; BY→any BY* not CC0; SA→same; NC stays NC) with educator-facing
  reasons + `AdaptationSource` (required attribution, snapshot pin = M15.5); manifest
  gains additive `adaptedFrom`. package-ops `adaptBlocksInto` (M26.2): license-gated
  copy of source blocks into a target chapter with NEW minted ids (identity never
  reused) via `saveStudyGuide`, per-block lineage recorded in public
  `provenance/adaptations.json`; `AdaptationNotAllowedError` on incompatible
  licenses. Web (M26.3): `adapt-actions` + `AdaptPanel` (Author group) adapt
  sections from another of your packages — license-gated, lineage + attribution
  recorded, synced to GitHub, `adaptation.completed` logged. 7 contract + 4
  package-ops tests; typecheck + all tests + web build green. Follow-ups:
  whole-package fork (createPackage + manifest.adaptedFrom), cross-owner/portal
  adaptation. Next: M27 pull-updates.
- **M25 — one-way LMS export (completes Phase 4 core).** package-ops `lms-export.ts`
  (subagent): `buildQti12` (QTI 1.2 — MCQ scored against the answer key; open →
  model-answer feedback; XML-escaped), `buildCommonCartridge` (CC 1.1 manifest +
  QTI), and a **dependency-free stored-zip writer** (`zipStore` with hand-rolled
  CRC-32, verified against the system `unzip` — no npm dep, dodging the flaky
  registry) + `exportCommonCartridge`. 15 tests (131 package-ops). Web:
  owner-authenticated `GET …/export/lms` bundles accepted items + their private
  answer keys into a `.imscc` download (logs `export.lms`); "Export to LMS" button
  in the Assessments panel. Confirmed: pure transformer + zip, **no worker tier**.
  typecheck + all tests + web build green. **Phase 4 core complete (M22–M25).**
  Follow-up: blueprint/embargo editor UI + owner early-lift.
- **M22–M24 — assessment & question templates (Phase 4 core).** Built durable-first
  (two concurrent subagents on disjoint packages + hand-integrated web). Contract
  `assessments.ts` (M22): QuestionTemplate/AssessmentBlueprint/QuestionItem (public,
  assessment-support) + AnswerKey (private, private-instructor), with a HARD
  boundary — `assertAnswerKeyPrivate` + path helpers; 8 tests. ai-assist
  `generateQuestions` (M23): pairs public stem/choices with the private
  answer/rationale, prompt forbids leaking the answer; 6 tests. package-ops
  `assessments.ts` (M24): load/save templates/blueprints/items (public) +
  `saveAnswerKey` (private only) + `isReleased()` embargo check + a release-gate
  "Answer keys & embargo" check; adversarial test proves a sentinel answer lands
  only in the private partition. Web: `saveTemplateAction`/`generateItemsAction`
  (Tier-3 review queue) + accept branch writing item→public + key→**private** via
  the new `syncPrivateFilesToGitHub` (commit plan repo:"private", validateCommitPlan
  fail-closed) + Tier-3 excluded from batch-accept + `AssessmentsPanel` (Generate
  group). The full loop — template → AI generate → Tier-3 itemized review → public
  item + private answer key — works; release gate guards leakage. typecheck + all
  tests + web build green. **Needs a live pass** (AI gateway on Vercel). Confirmed at
  planning: Phase 4 needs no worker tier. Next: M25 LMS export (QTI + Common
  Cartridge, pure transformer + zip). Follow-up: blueprint/embargo editor UI + early-lift.
- **Light theme.** Added a light/dark toggle (header ☀/☾) alongside the existing
  dark-elegant default. Cookie-based (`alembic-theme`, single source of truth):
  the root layout reads it server-side into `<html data-theme>` (no flash), the
  toggle flips it instantly client-side, and **rendered markdown + `.md.html`
  output switch to orz-markdown `light-neat-1`** when light is selected (vendored
  `ORZ_LIGHT_NEAT_CSS` + `themeCss()` in the renderer; `themedDocument`/
  `renderDocument`/`buildMdHtml` take a `theme`, default dark — backward-compatible).
  Threaded through the in-app preview, worksheet viewer, and `.md.html` exports
  (study-guide + artifact + studio). App-chrome light tokens in `globals.css`.
  **Scoped to in-app rendering + `.md.html`** as requested; the published Pages
  site + slide decks stay dark for now (a separate publish-time choice). renderer
  33 tests + web typecheck + build green.
- **M9.6 — the hidden planning layer, wired end to end (concept-map-first authoring).**
  Confirmed the design is coherent with goal.md (concepts/objectives are public-repo
  layers, adaptable on GitHub but not rendered on the student site; study-guide-centered
  generation), then built out the loop that was data-layer-only: package-ops `planning.ts`
  (load/save concept map + objectives at course/chapter scope through the validated write
  path; facade; 10 tests); web `PlanningPanel` (Author group — add/edit objectives +
  concepts, synced to the repo); **map→study-guide** drafting (ai-assist
  `draftOutlineFromPlan` → Tier-2 review queue via the existing `import-blocks` accept
  path); **map→coherence-agent** (M18 now reads objectives/concepts and checks coverage +
  prerequisite ordering, citing ids, never editing the planning layer itself). Built as a
  Phase-4 prerequisite (assessment aligns to concepts/objectives). package-ops 98 +
  ai-assist 49 tests; web typecheck + build green. The AI drafting + agent linkage need a
  live pass (Portkey on Vercel). Deferred: chapter-scope editor UI, objective↔block
  alignment recording.
- **M21 — leakage remediation (completes Phase 3 core).** M20 quarantine detects a
  leak in a foreign *diff*; M21 audits the WHOLE public tree and documents cleanup.
  github-bridge `listTree` (recursive, truncated flag); package-ops pure
  `findLeakedPaths` (reuses fail-closed `assertPathAllowedInRepo` — flags any
  private-layer or non-allowlisted path in the public repo; 2 tests); web
  `scanPublicRepoForLeaks`/`scanForLeaksAction` + "Scan for leaks" in the Review
  panel; `leak.detected`/`leak.remediated` events. Wrote the remediation runbook
  [specs/leakage-remediation.md](specs/leakage-remediation.md) (contain → confirm
  scope → clean re-publication via `publishToBranch` parentless root commit or
  `git filter-repo` → forced re-publish → incident note → verify; secret-rotation +
  GitHub-cache caveats). Destructive purge stays a **guarded operator step** (not
  one-click). Caught a test assumption — the contract manifest is `alembic.json`,
  not `manifest.json` (root-file allowlist), confirming the audit correctly flags
  unrecognized root files. typecheck + all tests + web build green. **Phase 3 core
  (M18–M21) complete.** Deferred: worker-tier agent execution, one-click in-app
  remediation, history-walking detection, private-repo reconciliation.
- **M20 — external-edit reconciliation.** Repos are the source of truth (CLAUDE.md
  rule 4); an advanced user may edit the public repo directly. New durable core
  (two concurrent subagents on disjoint packages): package-ops `reconcilePublicRepo`
  over a network-free `RepoReader` — detects foreign commits, validates every
  changed path with `assertPathAllowedInRepo` + block-ID integrity, **collect-all
  then fail-closed**: absorbs only a fully-clean changeset, else **quarantines and
  writes nothing** (a private path leaked into the public repo, or corrupted IDs,
  is held back). 11 adversarial tests prove no partial absorb. github-bridge gained
  `compareCommits(base,head)` (9 tests). Web: `packages.last_synced_sha` (migration
  0008) recorded on every commit; save is **reconcile-first / no force-push**
  (detects head≠last-synced, skips the auto-sync with a warning rather than
  overwriting an external commit; commits already keep `base_tree`); explicit
  `reconcilePackageAction` + `ReconcilePanel` (Review group) absorb clean changes
  or surface quarantine violations; `reconcile.completed`/`reconcile.quarantined`
  events. typecheck + all tests (incl. 17 new) + web build green. **Needs a live
  pass** + migration 0008 `db push`. Deferred: private-repo reconcile, same-file
  3-way merge, and leakage *remediation* (M21 — quarantine detects; M21 cleans up).
- **M19 — agent execution & gating.** `AgentRunJob`/`AgentRunResult` job contract
  added to the worker tier (forward-compat seam mirroring `BuildSiteJob`); the
  agent runs in-process for now (gated by the governed provider). Worker-tier
  execution + per-run quota deferred.
- **M18 — bounded Tier-B coherence agent (Phase 3 core).** The differentiator from
  [ai-architecture.md](specs/ai-architecture.md), built the forward-compatible way:
  an **app-orchestrated bounded agent** over the single-call `AIProvider` (not a
  container/CLI harness), producing **typed data** that flows through the existing
  Tier-2 review queue — no parallel write path. Layers: (1) contract
  `ProposedChangeSet` + `validateProposedChangeSet` (block-ID integrity: refs must
  exist, reorder = permutation, agent never invents/reuses IDs; `coherence-edit`
  Tier-2 kind; `agent.run.*`/`reconcile.*` events) — 9 tests; (2) ai-assist
  `CoherenceHarness` boundary (engine swappable) + `createProviderCoherenceHarness`
  (strict ID-preserving prompt, tolerant JSON parse, version-stamp + schema-validate)
  + `createStubCoherenceHarness` — 6 tests; (3) package-ops `gatherCoherenceContext`
  / `applyProposedChangeSet` (applies update/create/reorder through `saveStudyGuide`
  only) wired into the `packageOps` facade — 8 tests; (4) thin web client
  `runCoherenceAgentAction` (governed provider: rate limit + token budget; queues one
  reviewable item per op) + `change-actions` accept branch (stale-tolerant) +
  `CoherencePanel` in the Review group. Built via two concurrent subagents on disjoint
  packages (ai-assist + package-ops). typecheck + all tests + web build green. **Needs
  a live in-app pass** (a configured AI provider). Next: M19 execution/gating.
- **Forward-compatibility guardrails + `PackageOps` boundary (pre-Phase-3 foundation).** To keep Phases 3–8 from entrenching anything the post-v1.0 UI/UX overhaul must redo: wrote [specs/forward-compatibility.md](specs/forward-compatibility.md) (durable-core-stays-presentation-free; extend via existing seams not parallel mechanisms; one validated write path; thin disposable client; per-phase decoupling notes; anti-pattern review checklist) and added CLAUDE.md architecture rules 3 (strengthened: all writers go through `packageOps`) + 9 (Phases 3–8 = durable logic + thin client). Implemented the **`PackageOps` boundary**: `packageOps(store, packageId)` in `@alembic/package-ops` exposes the canonical content operations (study guide, chapters, carrier assets, artifacts) as one typed object — the same surface for cloud (Supabase), local studio (FSA, M17.1), and the Phase-3 agent/worker, all carrying the two-repo/block-ID/layer validation. 69 package-ops tests; web typecheck clean. Existing web actions already route through package-ops; new writers bind to the facade.
- **M15 snapshots & citation — core done; compare/DOI deferred.** Snapshots are immutable Git tags on the public repo (github-bridge `getDefaultBranch`/`listTags`/`createTag`; web `createSnapshotAction`/`listSnapshotsAction`; `SnapshotsPanel` in the Publish & share group). Tagging the whole repo freezes content **and** carrier assets together, so the asset-permalink pinning (15.6) the carrier spec promised is satisfied by construction (repo-relative `materials/…` refs resolve to the tag). Citation: pure `generateCitationCff` (package-ops; SPDX license + version + author + date) committed via `addCitationAction`; each snapshot has a stable tag URL. Deferred: GitHub compare/restore, Zenodo DOI (15.4), `adaptedFrom.snapshot` (15.5, with the adaptation phase). 196 package tests green; web typecheck + build pass. **Completes v0.3 (M9–M17).**
- **M16 model gateway & task routing — core done; budgets wired; per-institution + compliance later.** ai-assist gained `GatewayProvider` (OpenAI-compatible, native fetch — OpenRouter/Portkey/OpenAI) and `modelForTask`/`DEFAULT_ROUTING` (subagent; 49 tests). `lib/ai` now **selects the provider from env** (gateway if `AI_GATEWAY_URL`+`AI_GATEWAY_API_KEY`, else Gemini — provider-swappable, CLAUDE.md rule 6), **routes the model per task kind**, and enforces an optional **per-user token budget** (`recent_ai_token_usage` RPC, migration 0007; `AI_TOKEN_BUDGET`; `BudgetExceededError` surfaced at all AI call sites) atop the existing rate limit. Usage stays attributable via `ai_invocations`. web typecheck + build pass. Deferred: per-institution quotas + usage dashboards, and the third-party data-handling/FERPA review (ops). **Migration 0007 awaits `supabase db push` to enforce budgets.**
- **M17 local mode (v1) — anonymous single-file studio + entitlement seam.** `/studio` (no account, nothing stored): New note / Open a `.md` or `.md.html` (carrier source extracted client-side via `@alembic/carriers`) / live preview / Save `.md` (local) or `.md.html` (built via stateless unauth `/api/render/md-html`); File System Access `showSaveFilePicker` with download fallback. Delivers goal.md's stated student use case (open a downloaded `.md.html`, annotate, save back). **Entitlement seam** `lib/entitlements.ts` (`resolveEntitlements`: anonymous→`{localFile}`, user→full) — the monetization hook; future paid plans add caps there only. Home page "(coming soon)" → real **"Open the studio"** CTA. web typecheck + build pass; `/studio` route compiles. **Needs an interactive pass** (File System Access). Deferred: structures/plots/slides editing in studio (editors need a storage-agnostic save callback), local *projects* (PackageOps/LocalPackageStore, v2), app-wide entitlement enforcement + Google auth + paid AI (with M16).
- **M12 import — lossless re-import + AI restructure done; foreign binaries & bulk-zip deferred.** The carrier payoff: package-ops `classifyImport` + web `importFileAction` bring a `.ketcher.svg`/`.plot.svg`/`.md.html`/`.slides.html`/`.md` file back deterministically (assets stored under `materials/`; document/markdown → blocks appended) — no AI. Lossy path: ai-assist `restructureToBlocks` (subagent) + `restructureImportAction` → Tier-2 `import-blocks` review (accept appends sections). `import.completed` event for provenance; imported markdown gets IDs on save. "Import content" panel in the Author group. Foreign binaries (docx/pdf/pptx/images) and bulk zip/folder upload **deferred to the worker tier** (heavy parsers, npm-flaky). 184 package tests green (incl. ai-assist 33, package-ops 64); web typecheck + build pass.
- **M13 document carriers — slides done; PDF designed + interim print.** Examined the orz extensions (`orz-slides-html-vscode`, `orz-md-pdf-vscode`) and found real design problems (per-slide source islands with no single source of truth; no format-version markers; embedded reveal.js; CDN KaTeX) — fixes captured in [carriers-and-assets.md §4a](specs/carriers-and-assets.md) to feed back. Built: renderer `slides.ts` (lightweight **self-contained** deck — no reveal/CDN) + migrated `.md.html` onto the shared carrier codec (old `md-source` files read as format 0); package-ops `generateSlidesArtifact` (one slide per section, derived artifact with source-block staleness, idempotent regen); contract `DerivedArtifactKind` += `slides`; web "Generate slides" in the **Generate** group (per [workspace-framework.md](specs/workspace-framework.md)) + View/Download via `/api/asset` + "Printable handout (PDF)" via browser Print. `.md.pdf` worker pipeline (Chromium/paged.js) deferred to the worker tier. 171 package tests green (contract 79, renderer 33, package-ops 59); web typecheck + build pass. Decision recap: lightweight deck · design-PDF-now + worker-later · unify `.md.html` now. **Needs an interactive slides render pass.**
- **M11b plots (`.plot.svg`) — code complete (11b.2/11b.3 ✅; 11b.1 🔄 pending a live browser pass).** Proved the carrier registry generalizes: the `plot` kind was already in `BUILTIN_KINDS`, so the picker, `/api/asset` route, preview rewrite, and store all accepted it unchanged. New work was only the **editor** (`plot-editor.tsx`: lazy-loads vendored Plotly basic — `pnpm fetch:plotly` → `/vendor/`, gitignored ~1 MB, deploy-fetched, **never bundled into the site**; spec textarea + live preview; `toImage` SVG → carrier) and **generalizing the shared bits**: `saveAssetAction` (kind-aware path/ext, replaces `saveStructureAssetAction`) + `AssetsPanel` (Draw structure / New chart; Edit by kind). 11b.3 is free — the carrier stores the rendered SVG so the published site needs no runtime. web typecheck + build green; needs an interactive render pass + `fetch:vendor` wired into the Vercel build. New `pnpm fetch:vendor` runs both Ketcher + Plotly fetches.
- **Local mode & entitlements design** ([specs/local-mode.md](specs/local-mode.md)). A light, **anonymous, local** editor (open/edit/save supported carrier files on disk; no account, cloud, or AI) built on the carrier self-containment. Modeled as **capabilities → entitlements** resolved in one place (`resolveEntitlements(identity)`): today anonymous→`{localFile}`, cloud user→all; future paid plans add `ai`/`cloudProject`/sync with **no feature-code changes** — the resolver is the monetization seam (OER content stays open; the *service* is the paid part). Storage stays behind `PackageStore` (new `LocalPackageStore` over File System Access); the editor gets a `PackageOps` interface (cloud=server actions, local=client) — the one real refactor. Decisions: anonymous-only for now (pluggable `AuthProvider` later); no AI for anonymous (AI is an entitlement). Added **M17** to the tracker (17.0 entitlement seam → 17.1 local PackageOps → 17.2 single-file studio → 17.3 client-capability audit; v2/v3/v4 later). Known risk flagged: purge Node-only deps from the browser path (e.g. `hashContent` → Web Crypto).
- **M11 chemistry structures — done & verified live.** The full draw→save→insert→preview round-trip works on alembic.orz.how (Ketcher canvas, `.ketcher.svg` carrier written via `writeAsset`, reference inserted, preview renders via `/api/asset`). First asset kind shipped on the carrier foundation. Delivery decision: **self-host + iframe** (chosen over bundling ketcher-react ~27 MB+ or a CDN). `pnpm fetch:ketcher` vendors the Ketcher v3.12.0 standalone build into `apps/web/public/ketcher/` (gitignored, 96 MB, fetched at deploy — zero JS-bundle impact). `ketcher-editor.tsx` embeds it in a lazy **same-origin** iframe (talks to `window.ketcher` directly — no postMessage) and produces a `.ketcher.svg` carrier (KetJSON source + rendered SVG) via `saveStructureAssetAction` → `writeAsset` → GitHub sync. Insert pipeline: `StructuresPanel` (searchable picker, Draw/Insert/Edit) + caret-aware `insertMarkdown`; preview rewrites `materials/…` refs to `GET /api/asset/[pkg]/[...path]` (store-served, public-only, fail-closed); ai-assist `suggestStructureAltText` powers "Describe with AI". web typecheck + build green. **Needs:** an interactive browser pass on the canvas + `pnpm fetch:ketcher` wired into the Vercel build command. Follow-ups: persist asset alt for re-insert; published-site asset path resolution (with M15 pinning).
- **M11.0 carrier foundation — done.** Built via two concurrent subagents on disjoint pure packages, integrated by hand. New **`@alembic/carriers`** (future orz-artifacts): pure carrier codec (`embedSource`/`extractSource`/`detectFormatVersion`/`hasCarrier`) for SVG (`<metadata id="orz-carrier">` CDATA) + HTML (non-exec `<script>`) with `]]>`/`</` escaping and legacy format-0 detection, plus the **kind registry** (`BUILTIN_KINDS`: ketcher/plot/md/slides; `getKindByExtension` longest-suffix) — 19 tests. **`package-contract`** gained the asset model (`AssetRecordSchema` with required alt text, `newAssetId`), the reference resolver (`assertPublicReference` fail-closed on private layers; `classifyReference`; `livePermalink`/`pinnedPermalink`), and pure **`validateProject(input, {knownCarrierExtensions})`** (kinds injected, no registry dep) — +25 tests. **`package-ops`** gained `listAssets`/`readAsset`/`writeAsset` over the public `materials/` layer (5 tests). Reuses existing `materials` layer — **no new layer** (contract v1 layer set stays closed). 242 package tests green; typecheck + web build pass. Next: M11 Ketcher editor (`.ketcher.svg`) on this foundation.
- **Migrations 0005 + 0006 applied to production** — M10 tier queue and M14 accessibility features now live.
- **Carriers & assets design** ([specs/carriers-and-assets.md](specs/carriers-and-assets.md)). Unifies `.ketcher.svg` / `.plot.svg` / `.md.html` / `.slides.html` / `.md.pdf` under one **carrier** primitive (renderable payload + embedded source + `kind`/`format` markers) with two roles (authored **assets** vs derived **documents**) and a **kind registry** as the single extension point. Assets are standalone, public, addressable, referenced by permalink (intra-package = searchable click-insert; inter-package = paste the universal permalink). Decisions locked: foundation-first; live path + pin-at-publish; reuse via permalink universality. Borrows ideas from the orz VS Code extensions but the Alembic contract is authoritative. **Re-sequenced v0.3** around a new **M11.0 carrier foundation** (gates M11/M12/M13; supersedes the orz gap #5 blocker): `orz-artifacts` codec + registry, carrier resolver over the public `materials` layer (no new layer — contract v1 layer set stays closed), asset records, `validate()` → M11 Ketcher → M11b plot → M13 document carriers → M12 import/local-upload.

### 2026-06-11
- Planning docs: product vision, [Roadmap](Roadmap.md), [InitialReleasePlan](InitialReleasePlan.md) (Gemini as dev-phase AI provider). Repo live at github.com/wangyu16/Alembic; CI green.
- **M0 complete.** Monorepo scaffold (7 projects) + CI; `package-contract` (layers, blocks, manifest, two-repo invariant, adversarial tests); contract v1 spec; orz-markdown spike (heading block IDs work natively via `{{attrs[#blk-…]}}`; 5 upstream gaps filed, none blocking M1–M2); CLAUDE.md + this tracker.
- **M1 code complete.** Supabase schema (profiles/packages/sandbox_files/research_events, RLS), GitHub sign-in (Supabase Auth), app shell, sandbox creation via new `@alembic/package-ops` (M2.1 started early). Contract refined: repo refs optional (sandbox packages have none until graduation). orz-markdown Phase A fixes on branch `phase-a-alembic-fixes` (see [orz-stack ConsolidationPlan](../../orz-stack/docs/ConsolidationPlan.md)).

### 2026-06-14
- **orz-markdown 1.1.0 published** (Phase A merged: TOC ordering fix, Agent Skill shipped + block-ID rules, trailing-space fix).
- **M2.** Block-source parser (`{{attrs[#blk-…]}}`, code-fence aware, idempotent); load/save study guide with ID minting + integrity validation; block editor (add/edit/reorder/delete) + debounced live preview; authoring research events. **M1 + M2 live-verified** end to end against a real Supabase project. [LocalSetup.md](LocalSetup.md) added. Nav auth-state fix; [TechNotes](TechNotes.md) (auth-nav dynamic rendering).
- **M3.** Derived-artifact records + hash-based staleness; ai-assist drafting + worksheet generation (ID strip/reattach); governed provider (per-user rate limit + `ai_invocations` governance log, migration 0002); editor AI draft + worksheet panel; `ai.*` events. **Live-verified** against real Gemini (`gemini-2.5-flash`) + Supabase. Governed-provider failures surfaced (not swallowed); worksheet viewer added.
- **M4.** `.md.html` dual-extension export (`buildMdHtml`/`extractMdHtml`, `data-orz-format` marker, byte-identical round-trip, embedded source hash); download routes; unique-filename fix so re-downloads stay valid `.md.html`.
- **M5.** github-bridge with native fetch + node:crypto (RS256 App JWT, Git Data API commits, generate-from-template) — no Octokit; commit transport enforces the two-repo invariant (adversarial-tested). Connect publishing, sandbox→GitHub graduation, save→commit, version list, restore (migration 0003; [GitHubAppSetup.md](GitHubAppSetup.md)). **Live-verified:** published a real repo pair; public repo's full history has 0 `private-instructor` paths; restore round-trip tested.
- **M6.** App-side `buildSite` → clean `gh-pages` (orphan commit) + auto-enable Pages; release gates (license/content/IDs/separation) + Tier-3 confirm; in-app `/site-preview`. **Live-verified:** study guide live on GitHub Pages (after accepting the App's Pages permission; site-publish messaging clarified). Build runs in-process for v0.1.
- **M7.** Public `/portal` index + gated register/unregister (Tier-3, migration 0004); app `error.tsx`/`not-found.tsx` + retryable educator-facing errors.
- **M8 docs.** Educator [Quickstart](Quickstart.md) + production [Deployment](Deployment.md) guide.
- **UI polish** (impeccable + taste-skill): dark-elegant token system + component classes (`.btn`/`.panel`/`.field`/`.chip`), serif/sans pairing (Source Serif 4 + Geist), dropped uppercase eyebrows + ghost-cards + over-rounding, reduced-motion, focus rings. **All rendered output uses orz-markdown `dark-elegant-1`** (vendored `theme-css.ts`, shared `themedDocument`, shown in iframes) — preview, worksheet viewer, student site, `.md.html`. (Superseded by the light theme — see the 2026-06-16 Light theme entry: in-app rendering + `.md.html` switch to `light-neat-1` when selected.) Collapsible study-guide sections.

### 2026-06-15
- Course→chapter structure documented ([specs/course-structure.md](specs/course-structure.md)); `chapterStudyGuidePath` centralizes the convention; multi-chapter path kept open (additive — v0.1 single chapter is the degenerate case).
- orz family logo in the header; `A` favicon.
- Internal navigation switched to `next/link` (0 lint errors).
- **Production live at https://alembic.orz.how (M8.2).** Vercel (project `alembic`, root `apps/web`, Node 22, pnpm monorepo; env vars set; Supabase Auth + GitHub App callbacks → production; Cloudflare CNAME; Git auto-deploy on push to `main`).
- No-lock-in build config committed to the public template (criterion #3); portal migration 0004 applied. Design notes added: [package-lifecycle.md](specs/package-lifecycle.md) (rename/delete) and [ai-architecture.md](specs/ai-architecture.md) (execution + model access).
- **Phase 2 planned.** Modularized plan + tracker added above (M9–M16: multi-chapter, risk-tiered approvals, chemistry/structures, import, slides/PDF, accessibility, snapshots/citation, model gateway).
- **M9 multi-chapter courses — done.** Built via two concurrent subagents (package-ops chapter CRUD; renderer `buildCourseSite`) on the committed contract foundation (chapters index), integrated by hand: editor ChapterBar (add/select/rename/reorder/delete), per-chapter edit+save, GitHub-backed packages sync chapter files + manifest, and site build + in-app preview render the multi-chapter course (index TOC + per-chapter pages + prev/next). Fully additive — single-chapter packages unchanged. 134 package tests green; web typecheck + build pass. Follow-ups: `.md.html` export currently covers the active chapter only; the standalone no-lock-in build concatenates chapters rather than per-chapter pages.
- **M14 accessibility — done (14.1/14.2/14.3).** New pure `@alembic/a11y` package (built by subagent; 33 tests) audits *rendered HTML* — never a second markdown parser — for img-alt, heading-order, empty-heading, link-text, table-header, with educator-facing messages and per-block locations. ai-assist gained `suggestA11yFix` (subagent; alt/link-text remediation, 17 ai-assist tests). Web: editor "Accessibility" panel (findings + locations + "Fix with AI" → Tier-2 queue), `accessibility` manifest field (additive; "Re-check & record" rolls up all chapters), portal badge (`portal_registrations.accessibility_status`, migration 0006, set at register). AI fixes reuse the M10 Tier-2 queue (`a11y-fix` kind) — reviewable, never auto-applied; accept applies a located source rewrite. Contrast is theme-guaranteed (dark-elegant = AA), so not a per-content check. 195 package tests green; web typecheck + build pass. Migrations 0005 + 0006 applied to production (2026-06-16) — tier queue + a11y features live.
- **M10 risk-tiered approvals — done (10.1/10.2/10.4/10.5; 10.3 deferred to feature milestones).** Contract foundation (`change-tiers.ts`: `BASE_TIER`, `effectiveTier`=max(base,minTier), `canAutoApply`; Tier-3 pinned, never lowerable; 6 tests) + tidy transform (`tidyStudyGuide`, 15 tests, subagent). Infra: `package_changes` table + `packages.review_all` (migration 0005, applied to production 2026-06-16), event taxonomy (`tier1.auto-applied`/`change.undone`/`review.queued` kept separate from human `ai.suggestion.accepted`/`rejected`). Web "Changes & review" panel: **Tier-1** tidy auto-applies and is undoable (restores stored inverse); **Tier-2** queue holds AI drafts (no inline apply) with per-item Accept/Reject + Accept-all (commits deduped per path); **policy** "Review all AI changes" toggle routes even tidy into the queue. All mutating actions sync to the public repo for GitHub-backed packages. 154 package tests green; web typecheck + build pass.

## Known doc drift (2026-07-09 audit)

A coherence audit (two parallel read-only agents + direct verification)
found several specs describing superseded behavior. Fixed directly in this
pass: `docs/specs/document-model.md` (§1 principles + the per-chapter table
— study guide/slides/practice now correctly show `.md` committed /
`.md.html`+`.slides.html` generated, and slides is marked independently
authored, not derived), `docs/specs/course-structure.md` (same slides
correction + practice added to the chapter breakdown),
`docs/specs/ai-operations.md` and `docs/specs/orz-host-ai.md` (hosted-editor
AI bridge status — live for study guide + slides, only paged still pending;
`orz-slides@0.6.0`→`0.6.1` release history added), and the `generateWorksheetAction`
mention in `ai-operations.md`'s migration list (removed as dead code
2026-07-09).

**Not fixed in this pass** — flagged so the drift isn't lost:

- **`.md.html` as the committed source of record** — still stated in
  `docs/specs/package-contract-v2.md` ("Study guide = one `.md.html` file")
  and `docs/specs/package-layout.md`, and implicitly in
  `docs/specs/self-contained-editing.md`. Actual model (owner decision,
  2026-07-08, "lean-source"): the committed source is lean markdown
  (`study-guide/`, `slides/`, `practice/` — `.md`); the self-contained file is
  generated on demand, purely as the editing/viewing surface, never itself
  committed. These three are more foundational/architectural than
  `document-model.md`/`course-structure.md` (which code comments cite
  directly) and would benefit from a careful full pass rather than a
  targeted edit — deferred.
- **No single current page states "these are the chapter's document types
  and how each works."** `document-model.md` §2's table is the closest
  candidate and is now current (per the fixes above), but it's still one
  candidate among several partially-overlapping docs (this file's banner,
  `course-structure.md`, `self-contained-editing.md`) rather than a single
  canonical source — a docs-organization gap, independent of any one
  factual error, worth a real consolidation pass later.

None of the above are code bugs — the code (verified via typecheck/test/
build + live browser checks throughout this session) matches what this file
and the fixed specs say, not what the three still-stale specs say.
