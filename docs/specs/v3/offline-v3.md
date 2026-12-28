# Offline courses in the installed app (Door F, stage 2) — draft 1

Status: **approved 2026-11-06** (owner: the limits, with room to keep more when the device nears them; instructor files only when turned on per course). **Built 2026-11-06** on `phase5/workspace-v3` (not committed or deployed yet; *note 2026-12-27: in production since the 2026-11-25 switch*), with audit rounds 1–3 fixed (below; round 3 found no HIGH, so the stop rule is met). Blind block on testing still to run. Design: family `ALEMBIC-WORKSPACE-DESIGN.md` §7.7 (R22).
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


## Door F: the installed app (build plan B3, 2026-11-12)

Status: **built 2026-11-12** on `phase5/workspace-v3` (not committed or deployed yet). Design: family
`ALEMBIC-WORKSPACE-DESIGN.md` §7.7. Stage 2 above already keeps courses on the device; this adds the app itself:
installing it, opening it with no connection, its storage request, updates, and signing out in it.

### What the teacher gets

- **Install as an app**, in one plain place: the courses home's account links (beside AI credit and Settings) and the
  course's More menu. Shown only where this browser can install: Chrome and Edge on a computer and Chrome on Android
  get the browser's own install prompt (one click); an iPhone or iPad (any browser there) gets three short steps
  (Share, Add to Home Screen, then open it and sign in, and open the courses you want with you while online); Safari
  17+ on a Mac gets File, Add to Dock. Inside the installed app, and in browsers that can't install (Firefox on a
  computer), nothing is offered.
- **A gentle one-time suggestion** on the courses home, from the third day Alembic is used in this browser and only
  where installing is possible: "Install Alembic as an app? It opens like any other app, and the courses kept on this
  device open even without a connection." Install or Not now; either way it never comes back (the link stays). Never
  in the studio, never over a page.
- **Opening the app with no connection** (the app was closed, the device is offline): it opens on the offline home,
  "You're offline", listing the courses kept on this device, each with how many changes wait to go to it ("1 change
  waiting"), and one plain line: "You can read and change these courses here; changes are kept on this device. 1
  change is waiting on this device to go to your courses. They go to the course on their own when you're back online."
  A course opens its outline; a page opens in the same editor with preview; typing is kept on this device and sent
  on its own when the connection is back (stage 2's sending, unchanged). One course kept: it opens straight on it;
  "Courses" always shows the list (fix round).
  A long press on the app icon offers "Your courses" and "Courses on this device" (the latter opens offline too).
- **Keeping the app's storage:** when the app is installed (Chrome's `appinstalled`) and the first time it is launched
  as the app (all platforms, iOS included), Alembic asks the browser again to keep its storage, even if a web page was
  refused before (browsers agree far more readily for an installed app). If it still refuses, once: "This device
  didn't agree to keep Alembic's storage for good, so it may clear the courses kept here if it runs short of room.
  Your changes go to the course as soon as you're online; until then they stay on this device." (Since the fix round
  below, a refusal is said once, calmly, on the courses page; stage 1's amber "Kept for now" in the bar is gone.)
- **Updates:** when a new version is deployed, an open page or the installed app shows, bottom left, "A new version is
  ready. [Reload] [Later]". It appears only after typing has paused for 5 s, never takes the keyboard, never reloads by
  itself. Reload first asks every open editor to send what it holds (the sign-out request), waits at most 4 s, then
  reloads without the browser's "Leave site?" (every change is already kept on this device, and the editor resumes it
  after the reload). Later hides it until the next load, which is the new version anyway.
- **Signing out in the app** (design §7.7) behaves as stage 2 online. Offline it now works too, from the offline page's
  More menu or any open page: the unsent changes are counted, the person is asked once ("1 change hasn't reached the
  course yet. It stays on this device for you. Sign out?" with Sign out / Stay signed in), then the courses kept
  for offline use are cleared, the stored sign-in is removed from this device, and the offline page says "You're
  offline and signed out": the unsent changes stay on the device for their owner only, as before.

### How it works

- **Manifest** (`src/app/manifest.ts`): id and start `/workspace`, scope `/`, standalone, the dark canvas as background
  and theme colour, PNG icons at 192 and 512 (plain and maskable, `public/icons/`, made from the favicon's "A" mark),
  the SVG, two shortcuts. The root layout adds the Apple touch icon (180), the Apple web-app tags, and a theme colour
  that follows the theme chosen.
- **Install glue** (`components/app-install.tsx`; rules in `lib/app-install/install.ts`): `beforeinstallprompt` is
  caught when the script loads (before any component mounts) and kept for the menu item; the steps open in a small
  dialog; the suggestion's state (days seen, answered) is in `localStorage` (`alembic.install.suggest`).
- **The helper from the courses home** (`components/app-helpers.tsx`): on workspace pages and in the installed app, the
  helper (`public/push-sw.js`, unchanged) is registered and asked to keep the offline page, so a cold launch works even
  if no course page has been opened since the last update (it was only the studio before). The offline page and the
  editors' files then come from the helper's store; the courses from the browser's database (stage 2).
- **The cold launch** is the helper's existing rule: a workspace address with the browser offline (or a failed
  network) is answered with the kept offline page; nothing waits on the running page.
- **Version stamp** (`next.config.ts`): each build gets a stamp, inlined into the pages and returned by
  `/api/app-version` (`no-store`, nothing about the person). Pages compare (`lib/app-install/update.ts`): 15 s after
  load, every 10 minutes in view, on coming back into view and on reconnecting (never twice within a minute, never
  hidden or offline).
- **Storage request** (`lib/persist-storage.ts`): `ensurePersistentStorage(…, { askAgain: true })` asks past a
  remembered refusal, once per install.
- **Offline sign-out** (`components/sign-out-form.tsx`, `lib/offline/stored-session.ts`): who is signed in is read from
  the stored sign-in (never the network); the `sb-…-auth-token` cookies are removed on the device. The session on the
  server is not ended (see Known limits).

### Claims and test oracles

| Claim | Oracle |
|---|---|
| **I0** The manifest makes Alembic installable on Chrome, Edge and Android. | `src/app/manifest.test.ts` (fields, 192/512 plain + maskable PNGs exist at their sizes, Apple 180, shortcuts in scope); browser check: Chrome's `Page.getInstallabilityErrors` and `Page.getAppManifest` report none. |
| **I1** Install is offered only where possible, with the browser's prompt or short plain steps. | `lib/app-install/install.test.ts` (Chrome/Edge/Android prompt; iPhone, iPad-as-Mac, iOS Chrome steps; Mac Safari 17+; nothing in Firefox or inside the app; no technical words in the steps). Real devices: see below. |
| **I2** The suggestion comes once, from the third day, only where installing is possible. | `install.test.ts` (days counted once per day, threshold, answered never returns, damaged state starts over). |
| **I3** At install and first launch as the app, the browser is asked again to keep storage; a refusal is said once in plain words. | `lib/persist-storage.test.ts` (askAgain asks past a remembered refusal and records a grant; a refusal stays "refused"). The notice: by hand (a browser that refuses). |
| **O1** A cold launch with no network lands on the offline home with the kept courses. | Browser check `e2e/door-f-app/check.mjs`: fresh profile, helper registered and offline page kept online, two courses seeded; **browser closed and relaunched offline**; `/workspace` → `/offline`, "You're offline", both courses (≈0.9 s). |
| **O2** The offline home says what waits to be sent, in plain words, and fits a phone. | `lib/offline/home.test.ts` (own changes only, put-aside ones counted once, another person's never; the lines' words); browser check (the line and "1 change waiting"; no sideways scroll at 390 px). |
| **O3** A kept page opens in the editor on that cold launch, and typing is kept for its owner, to be sent when online. | Browser check (CodeMirror mounts offline; the record has the new text, `userId` of the course's person, `synced: false`); sending on reconnect: stage 2's `flush.test.ts`, `audit*.test.ts`. |
| **O4** Offline the words are plain ("Offline", "Offline: kept on this device"). | Browser check (no sync/cache/service-worker words). |
| **U1** A new deployment is noticed; an unknown version never nags. | `lib/app-install/update.test.ts` (`newVersionReady`, `shouldCheck`). Build check: the same stamp in a client chunk and from `/api/app-version`. |
| **U2** The notice never interrupts typing and never takes focus. | `update.test.ts` (`noticeMayShow`); browser check (typing for 22 s: no notice; then it shows and the focus stays in the text box). |
| **U3** Reloading loses nothing. | `update.test.ts` (editors asked first and waited for, at most 4 s; the last keystroke's keeping settles first; a failing editor never blocks); the editor skips "Leave site?" only for this reload (`reloadingSafely`); browser check (Reload reloads). |
| **S1** Signing out in the app, online or offline, keeps unsent changes for their owner and shows nobody's courses after. | Browser check (offline sign-out: told once, courses cleared, sign-in cookie gone, both unsent records still there and still the owner's, "You're offline and signed out"); stage 2's audits for online and the next person. |
| **S2** Offline sign-out removes only the sign-in's cookies. | `lib/offline/stored-session.test.ts` (`sessionCookieNames`). |

### Needs a real device (not verifiable here)

- **Android:** the install prompt from the menu item and the suggestion; the maskable icon's shape; a cold launch in
  airplane mode from the home-screen icon; the shortcuts.
- **iPhone / iPad:** Add to Home Screen with the steps as written; the app's own storage and sign-in (a Home Screen app
  does not share Safari's: the courses must be opened once inside the app); the storage request's answer there;
  airplane-mode launch; the update notice after a deploy.
- **Desktop Chrome / Edge:** the real install prompt and the installed window (the check above runs the same browser
  headless, but not as an installed window).

### Known limits (as built)

- A network that neither answers nor fails (a captive portal that hangs) leaves the app waiting like any page; the
  helper only stands in when the request fails or the browser says it is offline.
- On a device whose offline page was never kept (the helper couldn't fetch it), a cold offline launch shows the
  browser's own offline page. It is kept at the first visit to the courses home or a course.
- Signed out offline, the session on the server is **not ended**: it can't be told offline, and Alembic keeps no copy
  of the sign-in to end it later (keeping one would defeat signing out). Sign-ins don't simply run out: Supabase's
  refresh tokens last until used up or revoked. Nobody can use it from this device (the device no longer holds it); it
  ends when the person signs out everywhere, or under the project's session limits if the owner turns them on
  (Supabase Auth "time-box user sessions" / "inactivity timeout").
- Icons: the favicon's "A" on the dark canvas, made for now (owner to decide the artwork).
- **Nothing is offered** where the browser can't install: a private window, Firefox on a computer, Safari before 17
  on a Mac. Neither the link nor the suggestion shows there; that is accepted (hands-on check 2026-11-12).

## Door F round 1: audit and hands-on check fixes (2026-11-12, after f2b89aa)

Probes: `apps/web/src/lib/app-install/door-f.audit1.test.ts` (adopted; the F2 probe now hands its draft store to
`clearOfflineDevice`, which takes it as a parameter: as written it could not reach any store). Browser check
`apps/web/e2e/door-f-app/check.mjs` 21/21, with the auditor's two-window probe also passing.

- **HIGH F1 (two windows, offline sign-out):** the other window kept the next person's typing as the old owner's.
  Fixed as a class: (1) "can't tell who is signed in" is never a yes (`mayKeepAs(undefined, …)` is false; round 3's
  `flush.test.ts` expectation changed with it); (2) both editors (studio and offline page) ask `keepingSessionUser()`:
  no stored sign-in, or the very sign-in being signed out, is nobody; (3) the sign-out mark now names the sign-in
  being ended (`1:<fingerprint of the stored sign-in>`), so a window still holding it stops at once while a new
  sign-in is never mistaken for it (an old plain "1" mark counts a stored sign-in as new); (4) every editor hears the
  mark (`storage` event) and turns read-only at once with "Signed out: sign in to keep working. What you wrote before
  is kept on this device for you."; (5) every open Alembic window (studio, courses page, offline page, the installed
  app) reloads 2.5 s later into the signed-out state (`app-helpers.tsx`), online sign-outs included.
- **MEDIUM F2:** sign-out (online, offline, suspended) also deletes kept texts the course already has (`synced: true`
  without a sending awaiting confirmation; `clearSentCopies`). Only unsent changes stay, for their owner.
- **LOW F3:** sign-out clears the tab's `alembic.selection.*` and `alembic.here.*` with Go to…'s lists.
- **LOW F4:** the "reloading safely" mark lifts itself 3 s after it is set, so a cancelled reload never leaves editors
  skipping "Leave site?" (also on the offline sign-out path).
- **LOW F5:** the offline page hides Sign out only when signed out *and* no course is kept.
- **LOW, Reload offline:** the notice's button is disabled and reads "Reload when you're back online".
- **LOW, helper cache:** a new build's files are written beside the kept build's (content-named, never colliding), then
  its offline page, then its record; only then are the old build's files removed. Stopped at any point, the kept offline
  page has every file it needs (`push-sw.test.ts`: stopped while writing the page, the old build is whole). Same
  guarantee as a cache per build, with one cache name (the page's readiness check and tests unchanged).
- **LOW, typing after Reload:** a keystroke after the click is also let be kept and the editors asked again (3 rounds
  at most), then the reload.
- **LOW, iOS in-app views** (Gmail, Instagram, Facebook, the Google app, …): "Open it in Safari" steps instead of the
  Home Screen steps they can't follow.
- **Hands-on 1:** "Courses" always shows the list (`?all=1`), also with one course kept; arriving with one opens it.
- **Hands-on 2:** a refused storage request is said once, calmly, on the courses page's account area ("This browser
  keeps Alembic's storage only for now…", OK), whatever asked (`storageNoteDue`, `components/storage-note.tsx`); one
  "seen" for it and the installed app's note.
- **Hands-on 3:** online with a failed send the editor says "Not saved yet: kept on this device, trying again" (not
  "Offline"); offline one status only: the bar's "Offline" and the editor's "Offline: kept on this device" ("Kept for
  now" removed from the bar).
- **Hands-on 4:** sign-out with unsent changes asks once (`unsentQuestion`), online and offline.
- **Hands-on 5:** signed out with nothing kept, the offline page's menu shows only the device line and Sign in (offline
  "Sign in when you're back online."); a course's greyed actions show only inside a course.
- **Hands-on 6:** sign-out removes `alembic.recent.<course>` (the recent pages). `alembic.device.user` stays: it names
  whose the changes kept from before owners were recorded are (`devicePerson`), so they stay that person's and are
  never adopted by the next one; it holds an id only, no course or page.
- **Hands-on 7:** the courses page's "Install as an app" link steps aside while the one-time suggestion shows.
- **Layout audit (phone):** every `summary` and `button` is at least 24 px tall on a touch screen, set once in the
  base layer (`globals.css`), so a control's own classes still win.

## Door F round 2: audit and hands-on re-check fixes (2026-11-12, after f280bc4)

Probes: `apps/web/src/lib/app-install/door-f.audit2.test.ts` (adopted as written; all pass). Fixtures and the browser
check's seeds are now realistic: a landed copy and a change whose send was tried carry a `sentId`, as every real record
does (round 1's tests passed only because theirs didn't). Browser check `e2e/door-f-app/check.mjs` 23/23.

- **M1:** sign-out deletes every kept text the course already has (`synced: true`), `sentId` or not.
- **M2:** sign-out's count includes changes whose send was tried (`sentId`) but not confirmed, the same rule as the
  offline home. Round 3's `flush.test.ts` expectation (leave them out) is reversed with a note: sign-out's own send-now
  writes a `sentId`, so offline the question never came.
- **M3:** `confirmPerson` lifts the sign-out mark only when the course answers for a different sign-in than the one
  being ended. The online sign-out is posted with fetch; if it can't get through, the device signs out as offline
  (stored sign-in removed, the offline page), so a failed post never leaves the device signed in. Browser check S7.
- **L1:** if writing the new build runs out of room (`QuotaExceededError` only), the previous build's files go and it
  tries once more; if that fails too, the offline page and its record go as well (the page then says it isn't ready,
  rather than opening broken). Any other failure stops with the kept build whole (round 1's test still holds).
- **L2:** every tab clears its own session notes (Go to…, selection, "here") when another window signs out.
- **L3:** the 24 px rule is a minimum height only, no added padding (summaries already 24 px stay 24 px).
- **Re-check 1 (the sign-out question):** one shared question for every way to sign out (the site header, a course's
  More menu, the offline page), online and offline: a dialog, since a header has no room. It counts from the device's
  store (also after the browser was reopened), asks once when there are any, and comes before anything else; the
  sign-out then leaves without the browser's "Leave site?". Browser check S1 (offline), S8 (online).
- **Re-check 2 (iPhone install did nothing):** Chrome with an iPhone's identity announced its own install prompt, and
  Alembic used it (it shows nothing there). An iPhone or iPad now always gets its steps (or "Open it in Safari" inside
  another app, Gmail's identities included), whatever the browser announces; a prompt that can't open falls back to
  "Open the browser's menu, then Install Alembic". Every click shows something. A real iPhone is still to confirm.
- **Re-check 3 (saving words):** once a send has failed and none has got through since, every new edit says "Not saved
  yet: kept on this device, trying again" (not "Saved on this device"); offline, Save now shows "Offline: kept on this
  device", never "Saving…". The screen reader and the Page menu use the same words as the editor (the Page menu keeps
  the time once saved). The guide's table of status words follows.
- **Re-check 4 (storage note):** the browser is asked to keep Alembic's storage when a course is first kept on this
  device (and, as before, when a change is kept and when the app is installed). A refusal is said once, calmly, on the
  courses page or the offline page, whichever the person is on (also at once, if the page is open). The installed
  app's separate refusal notice is gone (one note in all). The courses page now also sends the person's changes waiting
  on this device, on arrival online and when the connection comes back (pages open in an editor are left to it).
- **Re-check 5 (tap targets):** a checkbox's label is at least 24 px tall on a touch screen (shared rule); the course
  overview's "open the website" uses the shared `.link-action` (24 px).

