# One course map (v3) — design and build plan

**Status:** design agreed with the owner 2026-12-06 (mock-up: AgentPortal "Alembic — one course map",
`orz-family/output/course-map-mockup`); build plan proposed, waiting for the owner's approval.

## 1. What was decided (owner, 2026-12-06)

1. **One map.** The studio's left panel is the only map of the course. Clicking a page opens it in the editor and
   preview; clicking a section heading opens that section's page with its items and the operations that belong there.
   No overview page repeats the panel. The course's name opens the course home: website status, Publish, completion,
   what waits in Needs you.
2. **Sections, in order:** Course · Chapters · This semester (when the course website is on) · Pictures & media ·
   **Private** (a highlighted box) · Settings. Tools that aren't content stay in the top bar (Publish, Needs you,
   Assistant) and ⋯ (People & sharing, History & snapshots).
3. **Must-haves are always listed** (the course type's): a missing one shows as "not started" with Start. **Freedom is
   in one place per section:** ✎ Add at its end. Chapters' five pages are fixed: no extra pages per chapter.
4. **One fact, one home.** Course description = the course map's **Summary** (shown on Discover, the front page,
   Settings read-only with "Edit in the course map"). Chapters (titles, order) = the **Chapters** list; the course map's
   chapter sequence follows it. Instructor = **About you**. **About this course** holds only what it alone knows
   (how the course runs, contact, office hours, location, policies). Course number, level, audience, licence =
   Settings → Details & licence (the licence becomes settable). Term = This semester.
5. **This semester:** no home page (the front page comes from Settings → Look → Front page). A catalogue of common
   items switched on or off, each with the editor that fits it — Announcements (dated list), Syllabus (sections),
   Schedule (table, topics linked to chapters), Assignments (list with due dates), Office hours (fields), Links &
   resources (list), Past exams (collection of files or pages) — plus the teacher's own pages (plain Markdown), all in
   a free order that is the website's order. Switching an item off hides it; nothing is deleted. Files uploaded to a
   term item are public, in the term's folder (`current/<term>/files/…`).
6. **The visibility rule.** Workshop slogan: **"Only Private is private; everything else is public."** Precisely:
   Private never leaves the course's private repository; everything else goes to the public repository when it is
   marked completed and published — listed on the website or not. Drafts stay unpublished. Planning pages (course map,
   concept maps, assessment guides) are **public, not listed** — so other teachers can adapt them. Every section shows
   it plainly: Private in a highlighted box with the rule; other sections marked public; the first upload into a public
   place says the file will be public.
7. **Marks, one set everywhere:** ● completed · ○ draft · dashed: not started · eye-off: public, not listed on the
   website · lock: Private.

## 2. Who builds what (FD-09/FD-10: Alembic is mechanism, Coursewerk is content)

| Piece | Alembic (mechanism) | Coursewerk (content / course type) |
|---|---|---|
| Visibility rule | Publish copies every completed non-private page to the public repo; `website: false` now means "not listed", not "not published"; orz-site builds exclude unlisted pages | — (its planning pages simply become public) |
| One map | Panel, section pages, course home, Settings page, marks, ✎ Add spots, People & sharing / History & snapshots | — |
| Description from the Summary | A type may declare a detail as **derived from a document section** (`details[].from: { doc, heading }`); Alembic reads it, shows it read-only, uses it on Discover and the front page | Declares `description ← course-map / "Summary"`; the course map starter says the Summary is public |
| Chapters ↔ course map | A type may declare a **generated block** in a document (a heading whose list Alembic rewrites from the chapter list with a declared line template), updated in the same saved change as any chapter operation — free, immediate, no AI | Declares the course map's "Chapter sequence" as that block with its line format; its checks read it as before |
| About this course | — | New starter: how the course runs, contact, office hours, location, policies |
| This semester catalogue | Item kinds and their editors (list, sections, table, fields, collection, page); order and on/off in the manifest's term; public term files under `current/<term>/files/`; no semester home page | Nothing required; it may later suggest items for its course types |
| Licence | Settable in Settings (the licence and citation files follow) | — |

All new type fields are additive (SITE-TYPE-CONTRACT draft 19); a type that declares none keeps today's behaviour.

## 3. Order of work (each step tested, on testing first, then production with the owner's go)

1. **Visibility rule** (small, important): Publish puts completed unlisted pages in the public repo; Private box and
   public labels in today's UI; the first-public-upload notice. Contract draft 19 (§7 meaning of `website: false`).
2. **One map, structure:** the panel's new sections and marks; section pages for Course, Chapters (chapter management
   moves here from the overview), each chapter, Private (Pages, Exams, Files), Pictures & media; the course home; the
   Settings page (Details & licence, Look, Website, Editing, On your computer); ⋯ People & sharing, History & snapshots
   (a course-wide History). The old overview's tabs and cards go.
3. **One fact, one home:** derived details (description from the Summary), the course map's generated chapter block,
   instructor from About you, the About starter — with Coursewerk's site type (dev.11) and release.
4. **This semester catalogue:** item kinds and editors, order and on/off, term files, the semester home page retired.
5. **Existing courses** (§4), then a closed-loop round (UI rules UI-1..UI-4, layout at three sizes, a blind check of
   "can a new teacher find X") before production.

## 4. What changes for courses that already exist

- **Planning pages become public at the next Publish** (completed ones): the owner's General Chemistry and Chemistry
  of Macromolecules — said in the Publish dialog the first time.
- **Course map chapter sequence** is rewritten from the chapter list the first time a chapter changes (or by one
  "Bring the course map up to date" click); the old text stays in History.
- **Home page (`home.md`):** no longer listed; the file is kept (History), the front page comes from Settings.
- **Existing term pages** appear as the teacher's own pages, in their current order; common items start switched off,
  so nothing changes until the teacher switches one on (the existing Syllabus page can be adopted as the Syllabus
  item).
- **Description:** a course whose course map has a Summary uses it; otherwise the description typed in Course details
  stays until the Summary exists (shown with a hint to move it).
