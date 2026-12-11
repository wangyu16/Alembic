# Acceptance spec: the course studio (workspace v3, frozen 2026-11-03)

What an educator should get when they work inside one course: the page owns the screen, and everything else comes
to it when called. Judged only through the running product, on the testing site. Amend only through the log at the
end, never quietly. The design brief this follows is `docs/specs/v3/workspace-ui-v3.md` (for the referee, not for
verifiers).

The course: "General Chemistry" on https://alembic-test.orz.how, 19 chapters, each with a concept map, a study
guide, slides, an assessment guide and practice questions. People: the **owner** (edits, publishes, takes pages off
the website), a **co-author** (edits; may not publish or take pages off the website).

## Block S: inside a course

- **S1** One bar. From "your courses", opening the course by a click shows exactly one top bar: one logo, one
  place to sign out. The same holds when the course is opened by typing its address, after a reload, and after
  using the browser's Back and Forward buttons.
- **S2** Leaving. Going from inside the course to "All your courses", Discover or the Guide by a click shows the
  site's normal header again, and no course bar.
- **S3** What is always there. The bar shows where you are (course › chapter › page), Needs you with its count,
  Assistant, Publish… and a More menu. On a document it also shows the page's status, Share… and a Page menu. On a
  document, nothing sits between this bar and the editor's own toolbar (no extra rows).
- **S4** Where you are. The course name in the bar leads to the course overview. Chapter and page names are
  readable words, not file names.
- **S5** The outline. A button at the left edge opens the course's outline over the page: the whole-course
  documents, the chapters (each opening to its documents, each marked completed or draft), This semester when the
  course has one, Assets with a count, and Private. Choosing a document opens it and the outline gets out of the
  way. The page you are on is highlighted and its chapter is open.
- **S6** Keeping the outline. On a wide screen the outline can be pinned beside the page and is still pinned after
  a reload. Esc closes an unpinned outline when you are not typing; Esc while typing in the editor neither closes
  it nor disturbs the editor.
- **S7** Menus behave like menus. The More menu, the Page menu, the status menu and Share… each open with a click
  and close when you click anywhere else (also into the editor), press Esc, choose an item, or go to another page.
  Opening one closes any other. Two are never open at once.
- **S8** Status. The page's status (Draft, Completed, Off the website) is always in sight. The owner can mark the
  page completed, set it back to draft, take it off the website and bring it back, from the status itself; the
  change shows at once and is still there after a reload. A co-author can mark completed and back to draft, but is
  not offered taking it off the website.
- **S9** Saving. While all is well no saving line takes up room; the Page menu says when the page was last saved to
  the course. When a change is on its way, or cannot reach the course (offline), the bar says so where it can be
  seen; back online, it is saved without the person doing anything. The change is still there after a reload.
- **S10** The Page menu offers History (which opens the page's history and leads back to the page), Download (a
  file that opens on its own in a browser) and, for slides, Present.
- **S11** Nothing got lost. From a document, each of these is reachable in at most two clicks: the course overview,
  Publish, Needs you, the Assistant, People, History, Share, Download, all your courses, Discover, the Guide, the
  theme, and signing out.
- **S12** No repeats. Inside the course, no page repeats what the bar already offers: no second "back to the
  course" link and no second set of Assistant / Needs you / Publish buttons.
- **S13** Phone (390 px wide). The bar fits: nothing is cut off at the edge. The More menu is reachable and offers
  Publish…. The page's status can be seen and changed. The outline opens and is usable. Reading a page and a small
  text edit work. (Sharing sections from a phone is not required.)
- **S14** Light and dark. The theme can be switched from inside the course, and the bar and its menus are readable
  in both.
- **S15** Every course page in the bar. The course overview, Publish, Needs you, People, the Assistant and a
  document's History all open inside the course with its bar, without errors, blank areas, or technical words
  (branch, commit, repo, merge, SHA).
- **S16** Keyboard. Every control in the bar can be reached with Tab and used with Enter or Space, with a visible
  focus ring.

## Block G: finding a page (step 2, added 2026-11-03 before it was verified)

- **G1** Go to… opens from the bar (its button shows the shortcut), with ⌘K (Ctrl+K on Windows) from anywhere in the
  course — also while typing in the editor — from the outline, and on a phone from the More menu. It opens over the
  page with the cursor in its search field; Esc or a click outside closes it and leaves the page as it was.
- **G2** Typing part of a page's name ("gases study") lists that page first, with where it sits (its chapter).
  Typing words from a section heading (for example "partial pressure") lists that section, with its page and
  chapter. Words can be typed in any order; capitals do not matter.
- **G3** The arrow keys move through the list and Enter opens the chosen page; a click opens it too. The page
  opens fully, with its bar and status.
- **G4** Recent: with nothing typed, Go to… lists the pages opened last in this course, newest first (at most 8),
  and still does after a reload. A page never opened shows a short note instead.
- **G5** The first search of a visit may take a few seconds while the sections are read, and says so; the page names
  are findable at once. Later searches are immediate.
- **G6** In the outline, each chapter shows its progress (pages completed of its pages).
- **G7** Nothing in Go to… shows file names or technical words; on a phone it fits the screen.

## Block P: the assistant beside the page (step 3, added 2026-11-04 before it was verified)

- **P1** From a document, the Assistant button (or ⌘J, Ctrl+J on Windows) opens the assistant beside the page: the
  page stays exactly as it was (its text, where it was scrolled, typing not yet saved). ✕, Esc (when not typing) or
  ⌘J again closes it and the page is as it was left. The bar still says which page you are on.
- **P2** The assistant shows, next to the request, what it may work on: *This selection* (when text is selected in
  the page), *This page*, or *Whole course*. It starts from where you are (a selection, the page, or the course
  overview), and one click changes it. A request that clearly reaches further ("…in every chapter") offers *Whole
  course* with one tap; the assistant never widens it by itself.
- **P3** Before anything starts, the cost shows: the sizes with what they usually use and at most, and the credit
  you have.
- **P4** Needs you opens in the same place (its own button in the bar, or a tab beside Assistant), and its answers
  work there.
- **P5** On a wide screen the panel can be kept beside the page (the page narrows instead of being covered), and it
  stays that way next time.
- **P6** While the assistant works, its progress shows in the panel and the page stays usable; its report shows
  when it finishes, in plain words.
- **P7** The panel's own address, opened directly, shows the full Assistant or Needs you page.
- **P8** On a phone the panel fills the screen, fits it, and closes back to the page.

## Block V: views (step 4, added 2026-11-04 before it was verified)

- **V1** A document can be seen as the text, the page, or both side by side (the editor's own Editor / Preview /
  Split). The view last used is remembered for each kind of document on this device: open another slides deck
  and it opens as the last one was left. On a phone, the phone's own last view is kept separately.
- **V2** A slides deck can be presented from the Page menu; a print document can be printed from it (where the
  course has one).
- **V3** Where the course relates a page to another (its plan, what it plans, its pair: a study guide's concept map
  and slides; practice questions' assessment guide; a concept map's study guide), the page's bar offers to open
  it beside the page, in one click: the related page shows next to it, read-only, with "Open it" to edit it. It
  closes like the assistant (✕, Esc, Back), can be pinned (the page narrows), and when pinned, the next page
  opens its own related page of the same kind. A page with no related page offers nothing.
- **V4** Focus: a button in the bar (and ⌘., Ctrl+. on Windows) hides the course's bar, the rail and any side
  panel, so only the page shows; a small "Show bars" in the corner (and ⌘. again) brings them back. Esc does not
  leave Focus (Esc belongs to the editor).
- **V5** None of this shows file names or technical words, and on a phone nothing is cut off.

## Block O: the course at a glance, resuming, the phone (step 5, added 2026-11-04 before it was verified)

- **O1** The course Overview is a map of the course: a card per chapter with its progress (pages completed of its
  pages) and its documents (each marked completed or draft, each opening the page), plus at the top the whole
  course's progress, the website's state (on the web with its address, being updated, not published yet; when it
  was last published) and a way to ask the assistant about the whole course. Everything the overview offered
  before (adding chapters, starting a chapter's missing documents, This semester and exams, course options,
  snapshots, course-wide and instructor-only files) is still there.
- **O2** "Ask about the whole course" opens the assistant beside the overview, working on the whole course.
- **O3** Opening a course from "your courses" goes on where it was left on this device: the page opened last. A
  course never opened here opens its overview. The course name in the bar still leads to the overview.
- **O4** On a phone, tabs along the bottom: Course (the overview), Page (the page you are on, or the last one),
  Assistant and Needs you (with its count). The tabs never cover what you need to reach (the page's end, the
  panel's buttons), and the bar at the top still fits.
- **O5** No file names or technical words; nothing cut off on a phone or a laptop.

## Block X: assets (step 6, added 2026-11-04 before it was verified)

- **X1** The outline's Assets place opens the course's assets: every picture the course holds, each with a preview,
  its name (its title once described) and how many pages show it; grouped under the chapter whose pages show it.
  The outline's count and the view's count agree.
- **X2** Finding: typing words from what an asset shows, its topic or its name narrows the list; "Without a
  description" shows only those not described yet; the view says how many are described.
- **X3** Opening an asset shows it larger, the pages that use it (each opens the page), and its description:
  title, what it shows or does, subject, topic, and (if you like) source, credit and licence. Where a page already
  describes the picture (its alt text), one click starts the description from those words. Saving says so; the
  description is still there after a reload, and is never lost when it can't be read.
- **X4** A co-author can describe assets too; nothing in the view shows file paths beyond the file's own name, or
  technical words. Esc or ✕ closes an asset; the view fits a phone.

## Block R: sources (B4, added 2026-11-05 before it was verified)

- **R1** From inside a course (the More menu), the Sources page lists the course's sources: files, links and books,
  each with who added it and whether it is shared with the course and whether the assistant may read it.
- **R2** A person adds a file (shown as added without leaving the page), a link (only web addresses), or a
  description of a book. A file larger than the stated limit is refused before it uploads, in plain words.
- **R3** Opening a file gives the file itself (it downloads or opens), and an opened link stops working after a short
  while (about a minute); a member who is not the uploader can't open a file that isn't shared with the course, and
  someone who isn't a member of the course gets nothing.
- **R4** Only the person who added a source can share it with the course (after confirming its licence allows it) or
  let the assistant read it; the owner can remove any source, others only their own; a removed file can't be opened
  any more.
- **R5** No file addresses, storage names or technical words appear; the page fits a phone.

Carried over from `v3-workspace-spec.md` (Block A), judged inside the studio: **A3** (a change is kept, then saved
to the course, and survives a reload), **A7** (the browser's Back button returns to the previous page; the bar's
course name returns to the course), **A8** (download), **A9** (no technical errors, blank areas or developer terms).

## Block E: bringing in a course from a computer (Door E, added 2026-11-05 before it was verified)

- **E1** From the list of courses, the New course box offers a second way in: bringing in a course kept on a computer
  as one zipped folder. The person sees the most it may be before choosing a file.
- **E2** While it comes in, the page says honestly what is happening (sending, checking, making the course), and a
  zip larger than the stated limit is refused before it is sent, in plain words.
- **E3** A zip that is not a course, or that holds anything unsafe (a name leading outside its folder, a link, a
  damaged or protected file), is refused with every problem listed at once in plain words, and no course is made.
- **E4** A good course arrives as a new course of the person's own: its chapters in order with their titles, its
  pages and pictures, opening on the course's overview. Files the course can't hold are listed as left out, not
  silently dropped. The course's history begins with an entry saying it was brought in from the person's computer.
- **E5** Pages the computer had marked ready are not marked completed by themselves: the owner is asked once (Mark
  them completed / Not now), and after Mark them completed they count as completed on the overview.
- **E6** Signed out, the bring-in does nothing but ask to sign in; the page fits a phone; no technical words appear.

## Block U: course type updates and ready-made tasks (D5/D6, added 2026-11-05 before it was verified)

- **U1** When the owner (or deputy) opens a course last brought up to date by an older release of its course type's
  tools (or one brought in from a computer), Needs you shows one *Update available* item: what the update does in a
  sentence, what it usually costs, and one button, *Start the update*, beside *Not now*.
- **U2** *Not now* removes the item, and it does not come back after a reload or on opening the course again.
- **U3** *Start the update* starts the assistant on it, showing the job as getting ready or working, with the cost
  set aside as for any request; the person can stop it before it starts, and nothing in the course changes.
- **U4** A co-author does not see the update offer as theirs to decide, and can't start it.
- **U5** The assistant panel lists the course type's ready-made tasks (folded under the request form), each with its
  title, a sentence, and its usual cost; a person sees only the tasks they may start.
- **U6** A course newly made in Alembic shows no update offer. No technical words appear; it fits a phone.

## Block F: working offline in the installed app (Door F, added 2026-11-06 before it was verified)

- **F1** A course opened recently on this device can be opened again with the network off: its pages are listed and
  readable, a text page can be edited and previewed, and the page says plainly that it is offline.
- **F2** Things that need the network (the assistant, Needs you, Publish, Share, History, Sources, People) say
  "offline" rather than failing or spinning.
- **F3** An edit made offline is not lost: closing and reopening the page offline shows it; with the network back,
  opening the course sends it, and it is in the course after a reload (and in History).
- **F4** The More menu says how many courses are kept on this device and how much room they take, and offers "Keep on
  this device" for a course; instructor pages are kept only when the person turns that on.
- **F5** After signing out, the kept courses are no longer listed on the device; another person signing in on the same
  browser never sees the first person's courses or unsent changes, and an unsent change of the first person is not
  sent under the second person's name.
- **F6** Online, everything behaves as before; no technical words appear; the offline page fits a phone.
- **F7** Alembic can be installed as an app from one plain place (the courses page's account links, a course's More
  menu): one click where the browser offers it, a few short steps on an iPhone or iPad. Inside the installed app it
  isn't offered. A suggestion to install comes at most once and never over a page being edited.
- **F8** The installed app, closed and then opened with no connection, opens on the courses kept on this device, says
  plainly that it is offline and how many changes wait to be sent; a page opens in the editor and an edit made there
  is in the course after the connection comes back.
- **F9** After a new version is deployed, the open app says a new version is ready without interrupting typing, and
  reloading loses nothing. Signing out in the app, also with no connection, leaves no one's courses showing and an
  unsent change still goes to its owner's course when they sign in again.

## Block A: adapting a course, suggesting back, taking updates (E4, added 2026-11-07 before it was verified)

- **A1** A teacher can adapt a published, openly licensed course of someone else (from its website or its Alembic
  link) into a new course of their own; the copy has the original's published pages (every page a draft, nothing of
  the original's unpublished or private material), says where it came from, and keeps the original's licence. A course
  that isn't published, or isn't openly licensed, can't be adapted, and the page says why.
- **A2** In the copy, Course sharing shows the original and, after the original publishes changes, what changed, with
  Take, Keep mine, or Let the assistant combine (the cost shown before anything starts). Taking replaces the page and
  the teacher's earlier version is still in History.
- **A3** The adapting teacher can suggest changed pages back to the original with a note; they can see what they sent
  and withdraw it.
- **A4** The original's owner sees one Needs-you item for suggestions received, and on the Suggestions page the change
  itself; accepting brings it in (History credits the suggester), declining (with a note) doesn't; nothing in the
  original changes without accepting. Muting a person stops their suggestions from reaching Needs you.
- **A5** Nobody but the original's owner (or deputy) can bring a suggestion in; nothing private crosses; no technical
  words appear; the pages fit a phone.

## Block H: handing a course to a computer and back (Door E, added 2026-11-07 before it was verified)

- **H1** The owner can hand the course to their computer from the course page in one step: a zipped folder of the
  course downloads, with the sources the owner uploaded beside it (a co-author's sources are not in it). Nobody else
  in the course is offered this, and asking for it some other way does nothing.
- **H2** While it is out, every page of the course says, for everyone in it, that the course is on the owner's
  computer and since when. Editing works as usual for everyone, and Publish still works. Asking the assistant for
  something says, in plain words, that it waits until the course comes back; nothing is lost.
- **H3** The owner can download the same folder again while it is out.
- **H4** The owner brings it back by choosing the zipped course folder on the course page. Before anything changes,
  the page says what bringing it back would change, and one click brings it back; the page says honestly what is
  happening. Pages changed only on the computer arrive; a page changed both on the computer and in Alembic
  keeps both versions, and the owner is asked which to keep; History says the changes were brought back from the
  owner's computer. Afterwards the course no longer says it is on the computer, and the assistant works again.
- **H5** A folder that isn't this course's, or whose course records were damaged or cut short on the computer, is
  refused with the reasons in plain words, and nothing in the course changes. Bringing the same folder back twice
  changes nothing the second time and says it was already brought back.
- **H6** The owner can take the course back without the computer (one confirmation), also while it is being brought
  back. If that folder is brought
  back later, only its page changes arrive, as changes made elsewhere, and the owner is offered a check of them.
- **H7** A course left on the computer for a month brings a reminder in Needs you. No technical words appear
  anywhere in this; the pages fit a phone.

## Amendment log

- **2026-11-03, S9 (owner's direction, after round 1).** The owner asked for saving to be a secondary item, not a row.
  A change normally waits about half a minute on the device before it goes to the course; round 1 showed that
  announcing that routine wait ("Not in the course yet") reads as a problem on every edit. S9 now reads: *While all
  is well no saving line takes up room; the Page menu says when the page was last saved to the course. The bar
  speaks up the moment it matters: while saving to the course, as soon as the device is offline with a change not
  yet in the course, and when a save is refused. Back online, it is saved without the person doing anything. The
  change is still there after a reload.*
- **2026-11-03, S8.** "Bring it back" is offered as two choices, *Bring back as completed* and *Bring back as a
  draft*, since a page's status before it was taken off is not kept.
- **2026-11-03, S3 and S8 (after round 2).** Share… appears when the page has something that can be shared on its
  own (a published section or figure, or a section that can be given an address); a page with nothing to share
  does not offer an empty panel. The status appears on the course's *pages* (the documents that go to the
  website); a course file that is not a page (for example Attribution) has no Draft/Completed status.
- **2026-11-03, S1 and S3 on a phone (after round 2).** At phone width the logo and the course name step aside so
  the page's name fits: S1's "one logo" is "at most one logo"; the course stays one tap away (the outline and the
  More menu). On a phone the status shows as a coloured dot, its word in the status menu.
- **2026-11-04, P7 (after the first Block P round).** A reload with the panel open lost the page (the full Assistant
  page came instead). P7 now reads: *The Assistant's or Needs you's own address shows its full page; opened with
  the page it was called from (a reload with the panel open), it brings back that page with the panel beside it.*
- **2026-11-04, S3 (after the assets round).** On a document the bar's trail keeps the page's name whole; below
  laptop width (1280 px) the course's name gives way first and then the chapter's (the course is one click away:
  the outline, the More menu, the phone's Course tab).
- **2026-11-12, F7–F9 (the installed app, build plan B3, before it was verified).** Block F covered the course kept on
  the device; the installed app itself (installing, a launch with no connection, updates, signing out in it) had no
  items. Added F7–F9; F1–F6 unchanged.
