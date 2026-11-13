# Offline courses in the installed app (Door F, stage 2) — draft 1

Status: **approved 2026-11-06** (owner: the limits, with room to keep more when the device nears them; instructor files only when turned on per course). **Built 2026-11-06** on `phase5/workspace-v3` (not committed or deployed yet), with audit rounds 1–3 fixed (below; round 3 found no HIGH, so the stop rule is met). Blind block on testing still to run. Design: family `ALEMBIC-WORKSPACE-DESIGN.md` §7.7 (R22).
Stage 1 is built (`ad293e2`, `c40e9e0`): a change kept on the device asks the browser to keep it, and says "for now"
where it won't.

## What the person gets

- The **last five courses opened** on this device are kept on it automatically; any other can be marked **Keep on
  this device** from its More menu. A line in the More menu says what is kept and how much room it takes.
- **Offline**, a kept course opens on a plain offline page (the studio's outline, the page list, the editor and
  preview), from the course as it was when last opened online. The bar says **Offline** once, plainly.
- **What works offline:** reading every page, editing and previewing text pages, Download. Changes are kept on the
  device exactly as today (one pending change per page, with its base version).
- **What says "offline" instead:** the assistant, Needs you, Publish, Share, History beyond the kept version,
  Sources, Replace, People.
- **Back online:** the course opens as usual and every kept change goes to the course through the normal version
  rule; the bar's result line says "3 pages saved, 1 has both changes: compare". Nothing new is invented for
  conflicts: the existing Both-changed path handles them.
- **Private material:** instructor files are kept only if the person turns it on for that course; Sources never.
  Signing out clears the device; losing access to a course clears it at the next connection.
- **Signing out, as built (a registered divergence from design §7.7 "signing out clears the device"):** signing out
  clears every course kept for offline use and its pictures at once. Changes that haven't reached a course yet are
  *not* deleted: online, signing out first tries to send them (a few seconds); any that remain stay on this device
  **for their owner only** (each change records whose it is), and the page says so: "Some changes are still only on
  this device; they will be sent when you sign in here again." Another person signing in on the device never sees,
  resumes or sends them (private ones included, the offline page included); they are put aside and come back when
  their owner signs in. Deleting someone's unsent work on sign-out would lose it; this keeps it without showing it.

## How it works (why not "cache the pages")

The studio's pages are rendered on the server for each request, with security headers bound to that request, so
caching them for offline use is fragile. Instead:

1. **A course snapshot in the browser's database (IndexedDB):** when a course opens online, its page texts and its
   outline are stored (pictures through the browser's cache, up to a size limit), at most five courses, oldest
   dropped first. Records, sources and server-only files are never stored.
2. **One offline page (`/offline`)**, kept by the service worker together with the editor's pinned script files: it
   reads the snapshot and mounts the same editor with the same device saving, so edits made offline are the same
   pending changes the online editor already sends.
3. **The service worker** sends a studio address to `/offline` only when the network fails (online, it never answers
   from its store), and keeps nothing else.

## Limits (proposed)

- At most five automatic courses and **100 MB** in all on a device by default; a course larger than 40 MB is kept
  without its pictures (pages still work; a picture shows its description instead).
- **Room to keep more** (owner 2026-11-06): when what is kept reaches about 80% of the allowance, Alembic asks once,
  in the More menu's offline line and as a quiet notice: "Keep more courses on this device?", offering a larger
  allowance sized from what the browser says it can spare (its storage estimate), for example 250 MB or 500 MB. Saying
  no keeps 100 MB and drops the oldest course as before; the question comes back only after the allowance changes.
- A snapshot older than 30 days is dropped unless the course is marked Keep on this device.

## Verification

Claims: a studio page offline opens the kept course; an edit offline is sent on reconnect through the version rule
and a both-changed case shows the existing compare; nothing private is stored unless chosen; signing out empties the
store; the service worker never answers online. Blind block on testing: laptop Chrome with the network switched
off, and a phone with the home-screen app in airplane mode.

## Owner decisions (2026-11-06)

- The limits as proposed, with the room-to-keep-more question near the allowance.
- Instructor files kept offline only when turned on per course.

## Round 1 (independent audit, 2026-11-06)

Probes: `apps/web/src/lib/offline/audit.test.ts`. All findings fixed; probes and the full web suite green.

- **HIGH H1** — unsent changes had no owner, so after A signed out, B opening a course sent A's changes as B's.
  Fixed: every change kept on the device records its owner; sending kept changes and every resume (the editor's
  `resumeFrom`, `claimDraft`) skip another person's, whose records are put aside for them (never listed, shown or
  sent for anyone else) and come back when they open the page again; records from before owners existed are adopted
  only by the device's own person. Sign-out sends the person's own changes first (online, bounded) and says plainly
  if some remain. Divergence from §7.7 recorded above.
- **MEDIUM M1** — a second tab could send a page another tab was still typing in (the person conflicting with
  themself). Fixed: an open editor holds a Web Lock on its page; sending kept changes skips a page it can't lock.
- **MEDIUM M2** — kept changes went in as typed now ("typist on top"). Fixed: they are sent with
  `fromOpenEditor: false`, which the sync route validates and passes on (default stays true for the open editor).
- **MEDIUM M3** — on reconnect only the open course was sent. Fixed: every course with the person's changes is sent,
  from the studio and from the offline page when it comes back online; a course that refuses keeps its changes.
- **MEDIUM M4** — offline could show text older than the person's own last save. Fixed: a saved change newer than
  the kept copy (edited from exactly its version) opens instead; the kept copy follows each save that lands.
- **MEDIUM-LOW ML1** — turning private pages off during a refresh was undone by it. Fixed: the refresh re-reads the
  course's switches before writing and filters again; a course cleared meanwhile stays cleared.
- **MEDIUM-LOW ML2** — clearing on sign-out was best effort. Fixed: a flag set at once on sign-out hides every kept
  course until the course next confirms who is signed in; a suspended account's page clears too.
- **LOW** — L1: an open editor ignores a version of an older commit than the one it shows. L2: the snapshot route
  has the sync route's same-site and JSON checks and a per-person limit (20 a minute). L3: the open page is read when
  sending, not when set up. L4: the 30 MB keeper test has a longer timeout.

## Round 2 (fresh auditor, 2026-11-06)

Probes: `apps/web/src/lib/offline/audit2.test.ts`. All findings fixed; probes of both rounds and the full web suite green.

- **HIGH H1-R2** — a tab left open from A's session could still send A's text after B signed in (a cached person in
  the studio; the open editor sending on hide/close after a refusal), and the sync route trusted the cookie. Fixed at
  the server, the trust boundary: every send carries whose text it is (`ownerId`: the editor's person, or the person
  whose kept changes are being sent), and the sync route refuses it, not to be retried, when someone else is signed
  in. The route requires it: a page from before the check can't say whose its text is (and was exactly the
  mis-attribution), so it is asked to reload; its text stays on the device. The studio also asks the course who is
  signed in before every sending instead of reusing an earlier answer. The probes' fake server models the route's
  rule; `sync/route.test.ts` tests the real route.
- **MEDIUM (records from before owners)** — the device's person was overwritten by every open, so a later person
  could adopt an earlier person's old text. Fixed: the device's person is set once, never overwritten
  (`devicePerson`); only they adopt such a record; anyone else's open puts it aside *for them*, so it is never lost;
  with no device person known at all it is left where it is, never shown or sent.
- **MEDIUM (round 1 M4 online)** — the "saved text newer than the copy" rule also applied online, where a version
  equal to the one edited from means a co-author restored it. Fixed: it applies only on the offline page; online, the
  kept copy follows each landed save instead.
- **MEDIUM (round 1 M2, other half)** — the open editor sent text resumed from the device, and the offline page's
  editor sent on reconnect, as typed now. Fixed: an editor sends as typed now only after the person typed in this
  session, and never on the offline page.
- **MEDIUM-LOW** — an editor took its page's lock after reading the kept text. Fixed: it takes the lock first (waiting
  at most 1.5 s), so a sending already under way finishes before the editor starts. Round 1's probe keeps the
  original scenario (no lock support): the older keystroke is sent as not typed now, and the person's newest text
  stays on top with the older kept beside it (nothing lost).
- **LOW** — a page's own record supersedes one put aside for the same person (the older is dropped); the signing-out
  flag is set only on the sign-out that goes through; sign-out asks open editors to send first. L1's extra check
  (one ancestry question per incoming version) noted; no change.

## Known limits (as built)

- **Without Web Locks** (very old browsers), a page open in one tab can be sent from another tab's sending of kept
  changes while the person is still typing; the version rule then keeps both, the person's newest text on top and
  the earlier keystroke beside it ("both changed" with themself). Nothing is lost. All current browsers have Web Locks.
- **Shared computers:** after sign-out, a change that hasn't reached its course stays in the browser's storage for its
  owner (see "Signing out, as built"), private pages' text included. It is never shown or sent for anyone else, but
  someone with access to the browser's storage could read it. On a shared computer, let changes reach the course
  before signing out (sign-out says when some remain).

## Round 3 (fresh auditor, 2026-11-06)

Probes: `apps/web/src/lib/offline/audit3.test.ts`. **No HIGH: the stop rule is met.** The auditor judged the earlier
probe edits faithful; round 1's probe 1 now runs as B (it was vacuous without a person). Fixed:

- **MEDIUM** — B typing in A's tab left open was kept as A's. Fixed: the editor asks the browser who is signed in
  (shared by all tabs) before keeping or sending, and when the tab comes back into view; once it isn't the tab's
  person, the editor becomes read-only with "Signed in as someone else: reload this page." and keeps nothing more
  (`mayKeepAs`). The sync route's refusal now reads "Signed in as someone else: these changes stay on this device
  for the person they belong to."
- **LOW (transition)** — an unowned record saved after the device's person was set comes from a tab still on the old
  code: the time is recorded, and such a record goes to whoever opens the page now (they reload as told).
- **LOW (no storage)** — an unowned record that can't be placed is moved out of the way (`parked:orphan:`), never
  shown, sent or overwritten by the next keystroke.
- **LOW (wording)** — sign-out's "still only on this device" no longer counts a change already sent whose reply was
  lost.
- The limits above are recorded.

## Blind check F, first run on testing (2026-11-06) — fixes

- **F1 short visit:** the editors' files were kept only by a hidden page opened later. Now the helper keeps
  everything the offline page needs at install and at every studio visit (from the first), following the build's own
  chunk graph from the page's scripts (the three editors included). A page that still can't open offline says "This
  page isn't ready to open offline yet. Open it once while online." instead of a technical error or "Opening…".
- **F1 aged sign-in:** the editor's "who is signed in" check reads the stored sign-in only (never the network) and
  never waits more than 1.5 s; "can't tell" changes nothing.
- **F2 saved copies:** offline, workspace pages showed the browser's saved copy of the online page. Now the helper
  asks the network with no saved copy (and, when the browser says it is offline, goes straight to `/offline`);
  workspace responses say `no-store`; and a workspace page that loads while offline hands over to the offline page.
- **F3 wording:** offline, Save says nothing alarming: the change is kept here, the editor's bar shows Saved, and the
  line above says "Kept on this device; it goes to the course when you're back online". "Saved to the course at"
  shows this device's newer save; the result line counts only changes sent in that pass.
- **F4:** the switch reads "Also keep instructor-only pages (the Private section)", or "This course has no
  instructor-only pages."; the offline page's More menu shows the "On this device" line.

## Blind re-check F (testing, e56c022) — polish

- **Readiness:** while a course is first being kept, the More menu's "On this device" says "Getting this course
  ready to open offline…", then "Ready to open offline". The helper's keep and the course's own keeping start
  together at the first studio visit; the helper does one keeping at a time.
- **Any page offline:** a page of the site whose network fails (the home page, the guide, …) goes to the offline
  page's list of kept courses instead of the browser's error page; nothing of those pages is kept.
- **Arrival notice:** a section that needs a connection, asked for offline (a bookmark to Needs you, Publish, the
  assistant, People, Sources, History), lands on the course with one line naming it: "Needs you needs a connection;
  here is the course as kept on this device."
- **The editor's own words offline:** its status says "Offline: kept on this device" (amber; on phones the dot),
  never "Saved". Since 2026-11-12 these words come from FC-19 2.7.0's `hooks.saveStatus` (family D-131), fed by the
  sync scheduler (`lib/orz-editor/device-status.ts` `saveWords`): no more rewriting inside the editor. Offline,
  Save now finishes only once the course has the text (2026-11-12): until then the editor's words say "Offline: kept
  on this device" and no toast comes; back online it is sent at once and the editor's own "Saved." then is true (the
  toast itself is still the editor's, family D-144). The studio bar says **Offline** once, compactly; Needs you, the
  assistant and Publish… stay where they are, greyed, and the bar above the page adds no saving line of its own
  (only "Kept for now", amber, when the browser refused to keep Alembic's storage).
- The "may clear it after some days unused" note shows whenever a course is marked Keep in a browser that refused
  to keep Alembic's storage, not only right after ticking.

