# One course map (v3) — design and build plan

**Status:** *(note 2026-12-27: steps 1–5 are live on production; the semester item editors, `ALEMBIC_TERM_FORMS`, are on
testing only. The "not deployed" remarks in the as-built notes below were true when written.)* Draft 4, 2026-12-06; steps 1–4 built, closed-loop round 1 fixed (§9, §5 as-built round 1, 2026-12-07) (step 4 as-built notes in §5, 2026-12-07, incl. the owner decisions of 2026-12-07: term item titles in their pages, a term in Private stays pages and can come back) (after a final check of draft 3). Design agreed with the owner 2026-12-06 (mock-up: AgentPortal "Alembic — one course
map", `orz-family/output/course-map-mockup`). Draft 1 was read by three context-free reviewers (an implementer, a
workshop teacher, an adversary), draft 2 by two more (implementer, adversary); draft 3 resolves both rounds (§9). Decisions the elephant took on the owner's
behalf, for the owner to confirm, are marked **[confirm]**.

## 1. The visibility rule (hard rules first)

*File drive (2026-12-10):* Private → Files, Pictures & media and This semester's item files are one drive
(`file-drive-v3.md`): nested private folders, select, move (drag within a place; **Move to…** also between Private and a
public place, asked first and naming what becomes public or private, V6), rename, delete, download as a zip. A file a
public page uses can't be moved into Private; links follow a moved or renamed file.

**Workshop slogan:** "Only Private is private; everything else is public."

**Precisely:**

- **V1. What is private: a place, never a flag.** A file is private if and only if its path is under `private/`
  (the Private box: Pages, Exams, Files, and the course type's own records there). Nothing else is private. Moving a
  page into or out of Private moves its file between those places.
- **V2. Private never leaves.** Nothing under `private/` ever reaches the public repository, the website, Discover,
  a derived detail or a generated block — not transiently, not by any flag, option or role. (The existing two-repo
  invariant, restated for the new mechanisms.)
- **V3. What is public — a closed list.** At each Publish the public repository receives exactly these, and nothing
  else whatever its path:
  (a) **pages** outside `private/` in the places the course type and Alembic define (course-wide pages, chapter
  documents and extra chapter pages that exist, term pages) that are **completed** — their latest saved text;
  (b) **term items that are on**, of the **current term and earlier terms** (the archive, owner 2026-12-06), while the **course website is on** (their pages and files);
  (c) **Pictures & media** files (`assets/…`);
  (d) files Alembic generates for the public copy: the **filtered manifest** (no statuses, options, private entries,
  term items that are off, or assistant settings — as today), the licence and citation files, and the website build.
  Drafts stay unpublished: saved in the course with every change and History, seen by the course's people, never
  published. Anything else outside `private/` (none exists today; a file a teacher might commit directly on GitHub) is
  never published until the course type or Alembic gives it a place.
- **V4. The public copy mirrors the course at each Publish.** The public repository is Alembic's output only: after a
  Publish it holds exactly V3's list, minus the items held back in that Publish (V5). A page set back to **draft** keeps
  its last published version public while it is revised (as today: the new draft text is never published, and the
  website doesn't lose the page); a page moved into Private, removed or taken off the website, a term item switched
  off, a term moved to Private, or anything no longer on V3's list **leaves the public copy at the next Publish**; a file put in
  the public repository by hand is replaced. Wherever a teacher takes something already published off the public side,
  Alembic says: "Earlier published versions stay in your course's public history on GitHub." The public repository
  receives content only — never the private repository's history or commit messages.
- **V5. Publish is the teacher's decision (Tier 3).** Only the owner or deputy publishes. Its dialog lists every page
  and file that will **become public for the first time** (highlighted, each with its own tick, so any can be held
  back), **change**, or **leave**, grouped as *on the website* / *public, not listed* / *leaving*; it marks what was
  changed since the last Publish by someone other than the publisher or by the assistant, what came out of Private, and
  a description that will change. The assistant may edit and mark pages completed (the dialog shows it) but never
  publishes, never moves anything out of Private, never switches a term item on and never starts a term. Moving or
  duplicating something out of Private is the owner's or deputy's, and the dialog marks it "came out of Private".
  Text pasted from a private page into a public one can't be told apart by Alembic (it never reads content to decide):
  that is the teacher's responsibility, and the dialog's "changed by" marks are the safeguard.
  **Holding back:** an unticked item is not published in that Publish; nothing is stored; it is listed again as
  first-time at the next Publish. Outside the step-1 migration, first-time items start **ticked** (the teacher already
  marked them completed or switched them on); in the migration, see §6.1. A completed page stays completed when it is
  edited (as today; Settings → Editing can make an edit return it to draft), so its latest saved text goes out at the
  next Publish, with who changed it shown in the dialog.
  **Taking something off now:** "Take it off the website now" is a removal-only Publish: it deletes only the named paths
  from the public copy, adds and changes nothing, is exempt from V4's "exactly", neither needs nor sets
  `visibility: 2` (§6.1), and is offered only to the owner or deputy (anyone else is told the page leaves at the next
  Publish).
- **V6. Assets and moves.** A picture or file added from a Private page is saved under Private (Files); one added from
  a public page goes to Pictures & media (or the term's folder). Moving a page into Private offers to move with it the
  pictures only that page uses, and offers "Take it off the website now" (a Publish that only removes). Moves are by
  the document's id: an editor or the assistant still open on the old place can't save there — it is told where the
  page went (the write path's version rule). The course type's must-have documents can't be moved into Private. A
  public page that links to a private page or file can't be ticked in the Publish dialog until the link is removed (so
  no private name or path is ever published; the private one is never copied).
- **V7. Public places say so, every time.** Every upload area and content section outside Private (not Settings) carries the word **Public**
  (a persistent label, not a one-time notice); Past exams is named "Past exams (public)". The eye-off mark never
  appears without the words "public, not listed".

**Planning pages** (the course type's documents with `website: false`; for Coursewerk the course map, concept maps
and assessment guides) are **public, not listed**: published when completed, kept off the website's menus, so other
teachers can adapt the course. SITE-TYPE-CONTRACT draft 19 changes the meaning of `website: false` from "not
published" to "not listed".

## 2. The left panel is the only map

The studio's left panel is the only map of the course. Clicking a page opens it in the editor and preview; clicking a
section heading opens that section's page with its items and operations. The course's name opens the **course home**:
website status (published when, what changed since), Publish, completion (completed must-have pages ÷ all must-have
pages), what waits in Needs you, and below them the course's **Settings** (owner 2026-12-06, "Settings joins the course
name": no separate Settings entry in the panel or Go to; the name's hint says "The course home and its settings").
No overview page repeats the panel.

Sections, in order, with what each holds (for a Coursewerk course):

| Section | Must-haves (from the course type) | What the teacher may add (✎ Add, at the section's end) |
|---|---|---|
| **Course** (public) | About this course; Course map (planning) | Any course-wide page |
| **Chapters** (public) | Per chapter, the type's unit documents: Concept map (planning), Study guide, Slides, Practice questions, Assessment guide (planning) | Chapters (add, rename, reorder, remove, bring back) — no extra pages inside a chapter |
| **This semester** (public; listed only while the course website is on) | — | Common items switched on, own pages (§5) |
| **Pictures & media** (public) | — | Upload |
| **Private** (highlighted box) | Pages, Exams, Files | Private pages, exam pages, folders and files |
| *Settings* (on the course home, below its cards; not a panel section since 2026-12-06) | Details & licence · Look (themes, front page) · Website · Editing · On your computer | — |

*Own course pages, as built (owner 2026-12-06):* Course → ✎ Add a course page keeps "Start <missing page>" for the
type's must-haves and always offers a title and Add. An own page is `pages/<slug>.md` (the slug from the title, made
free with "-2", "-3" …), in a public place Alembic owns in every course (`pages/` is in
`ALEMBIC_PATHS`, beside the course-website add-on's folders; no course type may place anything there). **One title, one
home** (owner 2026-12-06): a page's title lives only in its header; alembic.json `pages: ["pages/<slug>.md", …]` keeps
the order only (older `{ path, title }` entries are still read, their title ignored). Everything that lists them (the
panel, the Course page, Go to, the website's navigation, the public manifest) reads the title from the page: the studio
once per version of the page (`course-page-titles.ts`, as Go to's index reads headings), Publish from the text it
publishes (the public manifest's `pages` carry `{ path, title }` for the website); an edit of the title in the editor is
the list's title from then on. The order changes by course operations, one saved change each:
`addCoursePage`, `renameCoursePage` (edits the page's header, adding one if it has none; its address stays),
`moveCoursePage` (next to another page, by path), `removeCoursePage` (the file, its place and its status; History keeps
it). Owner or deputy (`edit.course-files`: own pages are course-wide files); the assistant can't propose them. The
panel, the Course page and Go to list them after the type's must-haves in their order (a page in `pages/` the list
doesn't name comes after them, titled from its file name). Publish treats them as every page outside Private (V3a): a
draft stays unpublished, a completed one is published and listed on the website after the type's course pages (the
navigation and the generated front page); the public manifest names only the published ones (`pages`, filtered).
A move into `pages/` (out of Private) adds the page at the list's end in the same commit, and a move out of it (into
Private) or a deletion takes it off the list (`followCoursePages`, beside a status following its file). orz-site 0.4's
front-page *templates* (Settings → Look) have no block for such pages (their data has the About link, this term's
links and numbered chapters only); listing them there needs an orz-site change (a `pages` list in `index.data`), not
made here.

Must-haves are always listed; a missing one shows "not started" with Start. Existing extra pages already inside a
chapter (from before) stay listed under that chapter, marked "extra", and are published as before; no new ones are
offered. Tools that aren't content: top bar (Publish, Needs you, Assistant) and ⋯ (People & sharing, History &
snapshots, a course-wide History).

**Marks** (one set, everywhere): ● completed · ○ draft · dashed ○ not started (expected by the type) · eye-off **with
the words "public, not listed"** · lock: Private. Whether a completed page has reached the public copy yet is shown in
the course home ("changed since last Publish") and the Publish dialog, not as a mark.

## 3. One fact, one home

| Fact | Its one home (where it is edited) | Shown read-only in |
|---|---|---|
| Course title | Settings → Details | everywhere |
| Description | **Course map → Summary** (derived detail, §4.1) | Discover, front page, Settings |
| Chapters (titles, order) | **Chapters** | panel, website, the course map's chapter sequence (generated block, §4.2) |
| Instructor (name, title, affiliation, bio) | **About you** — the course owner's profile in Alembic | front page, Discover, About this course |
| How the course runs, contact, where it meets | **About this course** | front page "About" link |
| Office hours, grading, term policies | **This semester** (Office hours; Syllabus) | — |
| Course number, level, audience | Settings → Details | front page, Discover |
| Licence | Settings → Details & licence (owner only; from the type's licence list; takes effect at the next Publish; recorded in History) | licence and citation files, website, Discover |
| Term (name, current) | This semester | front page |

About this course no longer repeats the description, the instructor, office hours or term policies; its new starter
(Coursewerk) says what belongs there. **[confirm]** office hours and term policies live only in This semester.

## 4. The two new course-type mechanisms (exact)

### 4.1 Derived detail — `details[].from: { doc, heading }`

- `doc` is the id of one of the type's documents (`documents[].id`, scope `site`); `heading` is the exact text of a
  level-2 heading (`## Summary`), matched exactly, case-sensitive. A `doc` whose path is under `private/` is refused by
  the schema (V2).
- **What is taken:** the text between that heading and the next heading of level ≤ 2 (headings inside code fences
  don't count), as plain text (markup and block-id attributes removed, paragraphs kept), cut at the detail's `max` in
  characters at a word boundary with "…". An empty or missing section, or two such headings, gives nothing.
- **When:** at each Publish, from the **version being published** (completed); the result is stored in the course's
  manifest details, so Discover and the website read the stored value. A draft course map, or one not yet published,
  never feeds it (V3); the previously stored value stays.
- **Fallback and the one-home switch:** until a published Summary gives text, the description typed before stays. The
  first Publish that yields a Summary offers "Use your course map's Summary as the description (your old text is shown
  so you can copy anything into the Summary first)"; the choice is stored with the detail (`source: "typed" | "from"`).
  Once switched, Settings shows the description read-only with "Edit in the course map" (opens the course map at its
  Summary). A course map set back to draft keeps the stored value until it publishes again (the dialog says so).

### 4.2 Generated block — `documents[].generated: { heading, line }`

- Declared on one site document (Coursewerk: the course map, heading "Chapter sequence", line
  `"{n}. **{slug}** — {title}"`; variables `{n}` (1-based position), `{slug}`, `{title}`).
- **Its region, and nothing else:** the region is marked in the file by the pair
  `<!-- generated: chapters -->` … `<!-- /generated -->` directly under the heading (chapters is the only source today;
  the field stays generic). Alembic writes only when there is exactly one well-formed pair there; otherwise it skips the
  block, the chapter operation still goes through, and Needs you says the course map's chapter list needs repairing.
  Text outside the markers is never touched. If the region differs from what Alembic last wrote there (someone edited
  inside it), the rewrite still happens and Needs you says "Edits inside the course map's chapter list were replaced;
  the earlier text is in History" (the last generated text's hash is kept with the manifest's generated-block record). Lines are keyed by chapter slug, so a line's block id (if any) stays with
  its chapter; a new line gets none unless the type requires one. `{title}` is written as plain text (Markdown and HTML
  characters escaped; a title can't contain a marker).
- **When:** in the same saved change as any chapter operation (add, rename, move, remove, bring back), through the
  normal write path: an editor open on the course map meets it as any concurrent change (combined, or both kept —
  never overwritten blindly). The page's status is unchanged; a completed course map publishes the new list at the
  next Publish.
- **First time on an existing course:** never as a side effect. The Chapters page offers "Bring the course map's chapter
  list up to date", showing before and after; on confirming, the markers are added around the list under the heading
  and the list is generated. Missing heading: offered as "Add the chapter list to the course map". Two such headings:
  refused, with a message. **[confirm]** notes inside the old list are not kept (per-chapter notes belong in each
  chapter's concept map); the old text stays in History and the preview shows what goes.

All new type fields are additive (SITE-TYPE-CONTRACT draft 21, written 2026-12-06). A type that declares neither keeps today's
description and course-map behaviour; the panel, the visibility rule and This semester change for every course.

*As built (step 3, 2026-12-06; not yet deployed, no migration):* the pure rules are package-contract's
`site-type/generated-block.ts` and `site-type/derived-detail.ts`; the schema refuses a `from` on a private, unit or
non-md document, a `url` detail from a page, and a `generated` block on anything but one site md document or with a line
that doesn't name `{slug}` exactly once. **§4.1:** the choice is the working `alembic.json` `detailSources` (never
public); the job decides the public value in `publicDetailsOf` (package-ops `publisher.ts`), reading the public copy's
`alembic.json` only when a detail is switched; the run's results record how each was filled (`derived: page | kept |
typed`). Settings → Details shows a switched detail read-only ("Comes from the course map → “Summary”; edit it there",
Open, "Type it here instead"), else the offer with what the Summary would give; the Publish page offers the switch when
the course map going out has a Summary and its dialog says when the description changes or stays (course map a draft);
the front page preview and "details changed since the last Publish" use the same rule. **§4.2:** the five chapter
operations regenerate the block in their own commit (`applyCourseOp` with the document read at the head by the
committer; `CHAPTER_OPS`); the queue row's result carries `generated: { outcome: written | repair, replaced? }`, from
which the worker raises Needs you ("…needs repairing", a `problem`; "Edits inside … were replaced", a `review`; one per
commit) and the Chapters outcome line says what happened to the list. **Deviation, for the owner:** an edit inside the
region is noticed by comparing it with what Alembic would have written for the chapters before the change (block ids
and blank lines aside) instead of keeping the last generated text's hash in the manifest: the same answer, without a
manifest record that a page edit can't keep in step. The markers may sit anywhere inside the heading's section (not
only directly under it), so a teacher's sentence above the list doesn't break it. "Bring … up to date" / "Add the
chapter list …" is the course operation `refreshGeneratedBlock` (owner or deputy; the Chapters page shows the section
before and after; with the heading and no markers, the section's first list is replaced and the rest of the section
stays). Starting the course map from a starter with the markers fills them with the chapters.

## 5. This semester

- **Data:** terms are a list in the manifest, one of them current: `{ id, name, items }` — `id` is a stable slug (the
  folder name, unchanged when the term is renamed), `items: [{ id, kind, title, on }]` in display order (the website's
  order). An item's file is always `current/<term id>/<item id>.md` (there is no separate path, so nothing can point
  elsewhere); `id` is a lowercase slug; each common kind at most once per term, own pages any number. Kinds: `announcements` (dated list), `syllabus` (sections), `schedule` (table; topics link to a chapter by
  slug; a removed chapter shows the row unlinked), `assignments` (list with due dates), `office-hours` (fields), `links`
  (list), `past-exams` (collection), `page` (the teacher's own Markdown page). Each item is one Markdown file in the
  term's folder `current/<term>/<id>.md`, written in a plain, documented form its editor reads and writes (so it
  publishes and reads as an ordinary page); uploaded files go under `current/<term>/files/<id>/`.
- **Publishing:** an item that is **on** is public at Publish (its page and its files) while the course website is on;
  its page is listed on the website in the item order. Switching it **off** removes it from the public copy at the next
  Publish (V4); its content stays in the course. Term items have no draft/completed status: on means published at the
  next Publish **[confirm]**; their changes since the last Publish are listed in the dialog with who made them.
- **No term home page:** the front page comes from Settings → Look → Front page. An existing `home.md` is no longer
  listed and is not published (a retired page); the file stays in the course.
- **Terms:** only the owner or deputy starts a term. A new term starts a new folder; "start from <last term>" copies its
  items' titles, kinds, order and contents (not uploaded files: a copied Past exams starts empty), all **switched off**
  until the teacher switches each on. Renaming a term keeps its folder. **Earlier semesters are a public archive** (owner 2026-12-06): when a new
  term starts, the earlier one stays published. In the panel they sit in a folded **Earlier semesters** group under This
  semester (open, edit, or start a new term from any of them); on the website an **Earlier semesters** link sits at the
  bottom of the menu, not in the main list, so past syllabi and past exams stay reachable. A term the teacher doesn't
  want public: **Move to Private** on the term (its folder moves under `private/`, as a page does; V6), so "Only Private
  is private" stays exactly true.
- **Website off:** term items are not published and This semester is not listed in the panel; their content stays.
  Turning the website on lists the items that are on as "becoming public" in the next Publish.

*As built (step 4, 2026-12-07; on `phase5/workspace-v3`, not deployed, no database migration):* the rules are the
course-website add-on's, in package-contract `site-type/semester.ts` (pure) and its row in `addons.ts`. **Data:**
alembic.json `terms[]` gains `items: [{ id, kind, title, on }]` (`title` only a fallback since 2026-12-07, below; additive; the term keeps its existing names `slug` and
`title` for the spec's `id` and `name`; a common item's id is its kind; `files` is reserved; ≤ 60 items, unique ids).
**Kinds** (the add-on's, like its starters before): announcements, syllabus, schedule, assignments, office-hours, links,
past-exams, page; each common item starts from a plain documented Markdown form (the editors are the ordinary page
editor; dedicated per-kind editors are not built; superseded 2026-12-09: the forms, below). Past exams is a common item that takes files. **Files:**
`current/<term>/files/<id>/<name>` (one level; PDF, Office/OpenDocument, text, CSV, ZIP, pictures, sound, video; no
HTML/JS/SVG; ≤ 10 MB, the website build's per-file limit being 15 MB), uploaded through the upload ledger like Private →
Files (`/api/term-files/<course>/upload`; the committer takes a ledger blob only at such a place, `isTermFilePath`).
**Ownership of a path in a term folder** (`termPlace`): `<id>.md` (the item's page), `files/<id>/…` (its files),
`<id>/…` (a folder of the item's pages, as older courses kept Past exams in `past-exams/`), else loose. **Migration on
read** (§7): a term without `items` is read from its folder (`termItemsOf`): each page `<id>.md` and each folder holding
pages is an item, a common kind when its name is one (the old starters wrote exactly those names, so an existing
Syllabus page is adopted as the Syllabus item: its content is already the page the item opens), alphabetical; on when
one of its pages is already public (the public copy's paths, where the reader has them: Publish, the Publish page, This
semester, the committer) or, in the current term only, completed; else off. So nothing changes on the website: an
earlier term's pages were never published before step 4, and they join the archive only when the teacher switches them
on. The first term operation writes every term's items. A loose file stays
in the course: a loose picture publishes while any item of its term is on (an older term's figures), a loose page never
(no place). **Operations** (package-ops `course-ops.ts`, `TERM_OPS`, owner/deputy, one commit each, decided at the head;
the assistant's hand-in refuses them): `addTerm` (copies the items' titles, kinds, order and pages, all off, never the
uploaded files), `setCurrentTerm`, `renameTerm` (folder stays), `setTermItem` (a common item not listed joins the end
with its page started), `addTermItem` (own page, a free slug never a common kind's, starts **on**), `renameTermItem`
(the page's header follows), `moveTermItem` (next to an item by id), `removeTermItem` (its page, folder and files;
History keeps them), `moveTermToPrivate` (every file of the folder moved by blob to `private/files/semesters/<slug>/`,
"-2" when taken; the term leaves the list; not the current term; superseded 2026-12-07: pages to the private pages'
place, see below). **Publish:** `forPublish` writes the items out in
memory and gives an on item's pages "completed" (stored statuses of term paths don't apply), so `publishPlan`,
`fileFate` and the job decide alike; the add-on's `allowsPublish` = `termPathPublishes`; term files go out by blob,
never read. The public manifest names only terms with an item in the public copy (and the current term), each with
only its on, published items (`publicTerms`). **Website** (worker): the menu (`courseNav`) lists this term's on items in
order after the course's own pages, then **Earlier semesters** last; the generated front page lists them under "This
semester" with the archive link after; a template's semester block (orz-site 0.5 `index.data.semester`) gets the items
and "Earlier semesters" as its last entry (no orz-site change); the archive is a page the worker generates,
`current/earlier-semesters.md` (never over a course file there), each earlier term with its published items, newest
started first. **Studio:** This semester (`s/semester`, `?term=` for an earlier term) is the catalogue; the panel lists
the current term's items that exist (on: "Public", off: muted, no draft/completed) and a folded "Earlier semesters"
group; Go to finds both; a term item's page shows "On: public at your next Publish" / "Off" instead of the status
control; the Publish dialog names term items by their catalogue titles and lists This semester's changes since the last
Publish with who made them. A page moved out of Private into This semester lands as an own page, switched off.

*As built (owner decisions 2026-12-07, on `phase5/workspace-v3`, not deployed, no database migration):* **One title,
one home for term items**, as for the course's own pages: an item's title lives only in its page's header. alembic.json
`terms[].items` is written as `{ id, kind, on }`; a stored `title` (written before, or for an item whose page doesn't
exist yet) is still read, only as a fallback (then the common kind's name, then the id's). Everything that lists items
reads the header (`termItemsOf`/`termsWithItems`/`forPublish` take `titleOf`): the panel, the catalogue and Go to through
`lib/course-page-titles.ts` (term item pages read once per version, with the course pages'), the Publish dialog from the
pages at the head, the public manifest (so the website's menu, front page and archive) from the text Publish sends
(`withTermTitles` in `assembleByFile`). Rename edits the header (adds one to a page without; a page that can't be read is
refused); the operations that name an item (switch, rename, move, remove's `was`) read its page at the head. **A term in
Private stays pages:** `moveTermToPrivate` moves its pages (`*.md`) to the course type's private pages' place, a folder
per term (`<place>/semesters/<slug>/`, e.g. `private/instructor/semesters/fall-2026/`), as text with their links written
for the new place, and its other files (uploads, pictures) by blob to `private/files/semesters/<slug>/`: each file keeps
its kind ("-2" when either place or a record has the name). The move is recorded in alembic.json `privateTerms` (`{
place, slug, title, items, pages, files, at }`; never public: the public manifest's schema refuses it): the repository,
not a queue row, is what a later move reads, so the record survives a rebuilt database. **Move back out of Private**
(`moveTermOutOfPrivate`, owner/deputy, by the record's `place`): every file in its two folders back under
`current/<slug>/` (pages' links written back, so an untouched page returns exactly as it was; pages edited in Private come
back edited), the term back in the list at its old place as an earlier term with its items in their order, **all
switched off** (nothing kept in Private becomes public without the teacher switching it on), the record gone. Refused
when a term uses the slug or files are in its folder, when nothing is left in its folders, and for anyone but the owner
or deputy; the second request is refused ("no longer in Private"). This semester → Terms lists the terms in Private with
**Move back out of Private…**.

*As built (closed-loop round 1, 2026-12-07, on `phase5/workspace-v3`, not deployed; §9 has the round):* **Standing:** a
term is current, **earlier** (before the current one in `terms[]`: the public archive) or **upcoming** (after it; none
current: all upcoming) — `termStanding`; an upcoming term never publishes (its paths, its name in the public manifest, the
website's archive), and the panel, Go to, the catalogue and the Publish dialog list it apart as "not public until
current". **Term pages keep a status** (this replaces "term items have no draft/completed status" above): switching an
item on (`setTermItem`) and adding an own page (`addTermItem`) mark its pages completed in the same commit, so on still
means published at the next Publish; a page that is a draft inside an on item (an older term's draft never published,
a page set back to draft, a page put in its folder later) is never published as it is now: one already public keeps its
last published version (V4), one never published stays out, until it is marked completed (the catalogue's "Mark
completed", the page's status control). An older term's folder page can't become its own item (an item's page is always
`<id>.md`), so a draft inside a folder item is held this way instead of being split off. **Moves:** a term item's page
moved into Private switches its item off in the same commit (`followTermItems`, as statuses and course pages follow
their files); a page moved out of Private onto an item's page lands off. A whole term moved into or out of Private
rewrites the links of the other pages that link into it (into Private: private pages only; public linkers are named in
the confirmation). A record in `privateTerms` comes back only from the folders `privateTermPlaces` made for its place;
one whose folders are gone can be forgotten (`forgetPrivateTerm`, owner or deputy). **Start from another term:** the
copies' links are written for the new folder (to another copied page: its copy; to anything else: the earlier term's
file, which stays). **Website:** "Earlier semesters" is linked (menu, front page, template block) only when Alembic
generates the archive, never to a course file at `current/earlier-semesters.md`. Files deeper under `current/` that
aren't in a term-shaped folder have no place and never publish (a course that never used the add-on keeps its folders).

*As built (closed-loop round 2, 2026-12-07, on `phase5/workspace-v3`, not deployed; §9 has the round):* **Switching on**
marks only the item's own page `<id>.md` completed, never a page taken off the website (withdrawn); the other pages in
its folder keep their status, and the line names the drafts that stay off ("2 drafts in it stay off the website until
marked completed"); the catalogue marks the drafts in an item that is off too. **Files in a term's folder that are no
item's:** `files/<id>/` of an id that is no item never publishes; a loose file publishes only when it is a picture (png,
jpg, gif, webp, avif, svg) that a page of an on item going out shows (completed: as it is now; a kept draft: only
pictures already public) — read by Publish and the Publish page from those pages' texts (`termFigureCandidates` +
`termFigures`; replaces "a loose picture publishes while any item of its term is on" above); anything else loose never.
**Links:** file includes (`{{md|markdown|md-include …}}`, orz-markdown's own list, the same orz-site reads through the
kit's `includeTargets`) and CSS `url(…)` in a style (`{{attrs[style="…"]}}`, raw HTML `style=`) are links for the
private-link check, the page and term moves, the copies of a started term and the kept-figure scan; the rewrite reads
each address as its reader does (Markdown escapes and character references, reference definitions in a quote or a list
or with the address on the next line, balanced parentheses). **Items switched on before term pages kept a status**
(step 4 on testing): until the first term operation (or a status change of a term page) writes it, an on, stored
item's own page that is public with no status reads as completed (`termStatusRead`); that operation writes those pages
completed and sets alembic.json `options.termPagesStatus: true` (never public), after which statuses read as stored. A
public manifest term without `items` (written before step 4) is left as it is by a removal-only Publish; a term moved
back out of Private lands before the current term; a new term's name can't hold `{{`/`}}`.

*As built (dedicated editors, owner approved 2026-12-09; on `phase5/workspace-v3`, not deployed, no database migration):*
**This semester's common items open as forms**: Announcements (a dated list: post with title, date and text; edit,
remove with Undo; a new or re-dated one goes to its date's place, newest first, the others never reordered), Schedule
(a table: Week, Dates, Topics, Readings, Due; rows added, moved, removed with Undo, cells edited in place), Assignments
(a table: Assignment, Due, Notes), Office hours (fields: Who, When, Where, How to book) and Links & resources (title and
address, added, edited, moved, removed with Undo); each has optional text above (Markdown). Syllabus, own pages and Past
exams (files) keep the page editor. **The file stays plain orz-markdown** (the website and the assistant read it as
text): each kind's page is in one documented shape, defined once in package-contract `site-type/term-forms.ts` (pure
`parseTermForm`/`serializeTermForm`, `readTermForm`/`writeTermForm` keeping the page's header and title exactly;
round-trip property tests both ways; e.g. an announcement is `## <title>`, a blank line, `*YYYY-MM-DD*`, then its
text). **In the shape** means exactly what the form writes (but for the newlines ending the file); anything else (edited
by hand or by the assistant, a prose page, an escape the shape doesn't write) opens in the page editor with one line
saying why and is never rewritten; a blank page or an untouched starter of before the forms (the office-hours table,
"Newest first. ## Welcome") opens as the empty form and the first change replaces it. **One write path:** the form is a
view inside the page's own editor (`EmbeddedEditor` `view`): the editor stays mounted, hidden, and each change is read
from its current text and typed into it (`typeText`, one undoable edit), so it is kept on the device, saved, synced,
merged by the page's rule (a term page is one block: a concurrent change keeps both, as typing does), versioned, in
History and live for co-authors exactly as typing is; nothing else writes. A co-author's update re-reads the form; one
that leaves the shape switches to the text with its line. "Edit as text" shows the editor; "Use the form" comes back
while the text is in the shape. A field takes its change when left (or Enter; Escape puts it back); an entry changed
meanwhile by someone else is refused with a line, never overwritten; a change that would leave only text above a list
is refused (it would open as text). The starters of these kinds now write their shape (office hours: the four fields;
announcements: empty). The front page's latest announcement skips the date line. Mobile: every button and field ≥ 44 px
below `sm` and on coarse pointers; tables stack as labelled fields in a narrow container (`@container`). Not built: a
schedule topic linked to a chapter by slug (still plain text in the cell).

*As built (editor fixes after the hands-on check, 2026-12-09; on `phase5/workspace-v3`, not deployed, no migration):*
**HIGH, data:** a form in a second tab or device showed an older value for 40–110 s after the page changed, and its next
change of ANOTHER field put the older value back silently. Root cause, two layers: (1) the page's editor never took the
co-author's version: a live version whose text couldn't be read at once (the course's host busy, a commit just made
and not yet readable, a failed read) was dropped ("arrives with the next one"), and a tab that missed a live update
caught up only on re-subscribing; the form, drawn from that editor, showed the older text, and its change was made to
it and sent from the older version; a term page is one block, so the version rule couldn't combine and, as for typing,
kept the open editor's whole text on top (the co-author's value only in Needs you); (2) a field kept its own draft while
focused and took its `was` when left, from the newest render, so a field open when a co-author's version came in wrote
its older value back over it unchecked. **Fixed structurally:** the form keeps no copy of the page: it is drawn from
the editor's text on every change (`onText`, a co-author's version included); a field being typed in keeps only what
was typed and the page's value when typing started (`FieldSession`: an untouched open field follows the page; a typed
one keeps its start), and its change is made to the editor's text at that moment (`getText`), to that one field or entry
only, found where it is now (`findEntry`: also after a co-author added or removed one above; never guessed when it is
there twice), refused if that field changed since typing started. A live version that can't be read at once is read
again for ~30 s (`lib/orz-editor/live-read.ts`, `readLiveVersionAction`: "skip" for an older commit, null to try again);
while one is on its way in the form makes no change (its field keeps what was typed and says so); the latest version is
caught up again when the tab comes back into view or online. Tests: the exact two-tab sequence through the editor
harness (`openLiveEditor`: two editors on one course, live updates by remote-version's rules), a property test that
every op changes only its own field (400 cases a kind), adversarial entry-finding tests, `readLive`. **UI:** outcomes
(Removed … with Undo) show in a toast at the bottom of the view (sticky), never scrolled away; focus follows a moved
row's arrow and, after Remove, goes to the next row's first control (or Undo); a link's unusable address is said under
that row's Address field (`aria-invalid`, `aria-describedby`); Enter in Address adds the link; a link's title is the
link (≥ 24 px) and its address plain text; the page chip "This semester · On" ≥ 24 px (44 coarse); tables get
`max-w-6xl` with one fixed-width grid for names and rows (names over their fields), cells show whole on hover; row
names capitalised and quoted like the others (“Week 2” is back.); announcement texts preview as safe Markdown
(`@alembic/renderer/chat`, the reply renderer); a posted announcement's form resets its date to today; Assignments is
described as what its editor has (due date and notes).

*As built (concurrency fixes after the live re-check of 2026-12-10 on testing, Alembic 50d55e9a, rounds r1–r7; on
`phase5/workspace-v3`, not deployed, no migration):* **Switch:** the forms open only where **`ALEMBIC_TERM_FORMS=1`**
(web, with v3 courses on; `termFormsEnabled()` next to `assistantConversationsEnabled()`, gate `lib/term-form-gate.ts`);
off, these pages open in the page editor exactly as before the forms (their starters are plain Markdown in the shapes).
**F2, root cause (r5, last writer wins):** not an editor claiming a version it hadn't applied, but the merge unit: B's
save was still in the queue when A saved (A's editor could not have B's text yet; A's base was honest), and a term page
combined as `whole`, one block, so the version rule found both sides changed and, for an open editor, kept A's whole
page on top: B's newer When was replaced by the When A's page still had (B's in Needs you). Offline (r4) and a missed or
late live update (r3/r6) reach the same place. **Fixed:** (a) the course combines a form page (`current/<term>/<kind>.md`
of the five kinds, `termFormPathKind`) block by block with orz-markdown's `unit: 'block'` (version-rule `constructs`:
one block per top-level paragraph, list, table or heading), and the shapes put each field and entry in its own block:
office hours `**Who:** …` one paragraph per field, links `[title](address)` one paragraph each (announcements already
were: heading, date, text). Office hours and links in the lists of before still open (`readTermForm` `legacy`); the
form's next real change writes the new shape (an unchanged value never rewrites the page). Tables (schedule,
assignments) stay one block: simultaneous changes to one table keep both versions (Needs you), never silently.
(b) The editor never sends a base it wasn't in step with (`honestBase`: else the screen's own version); after a save the
course *combined* (not kept as sent) it brings the newest version in before anything more is sent (`onWritten` →
DocEditor `catchUp`), merging from the text it sent (`unadopted`: its own change is not taken for a co-author's); a
version that leaves the screen as it is moves the waiting text to it (`rebase(version, text)`); and the editor's merge of
a co-author's version is line by line (`mergeRemote`: the same change on both sides counted once, two additions at the
same place a conflict, never both kept doubled; the one-region rule only for texts too large to compare). **F1 (r1/r4/r6,
"Later" dropped the change):** a change that can't be made now (a version on its way in, the editor not taking typing)
is queued (`lib/term-form-queue.ts`), shown "Waiting to save…" on its field, made as soon as the version is in and then
saved; Save now (and Cmd/Ctrl+S) makes waiting changes first (after the version, ≤ 35 s, then anyway); leaving the page
makes them anyway; offline they stay and go when back. **F3:** the form's words are never "Saved to the course" while a
change waits ("Waiting to save…") or a field holds text not taken ("Not saved yet"); "… saved on this device" clears once
the course has it; the line "Needs you asks which to keep" shows only for a save the course kept beside another version
(the lines that waited on a save clear when it lands combined). **F4:** a field someone else changed meanwhile keeps the
person's text and says "Someone else changed When meanwhile: your text is still here. Save yours to replace theirs, or
Discard yours." (Save mine / Discard mine). Tests: every round r1–r7 through two `openLiveEditor`s with the form queue
(`term-form-ops.rounds.test.ts`: B in flight while A saves, A offline, A idle, reads delayed/failed then succeeding,
the same field), property tests over random interleavings of two tabs (office hours 60 seeds; links and announcements
20; checked once at 800), `version-rule.term-forms.test.ts`, merge and queue tests.

## 6. Order of work

Each step is tested, shown on testing, and goes to production only with the owner's go.

1. **Visibility rule (with its migration safeguards):** V1–V7 and the mirror (V4); the Publish dialog (V5) with
   first-time-public items highlighted and individually ticked at every Publish; on an existing course's first Publish
   under the new rule (until a committed Publish run records `visibility: 2` — recorded with the publish run, in its results, never in
   the manifest; set only by a confirmed Publish; a cancelled, stopped or failed run leaves it unset), every path that would become public for the first time — not in the public repository now — is listed with a
   tick (planning pages pre-ticked, everything else unticked) and a "Move to Private" action; unticked ones are held back
   (V5) and listed again next time; the dialog says plainly that what is ticked becomes public; moves by document id and the stale-editor refusal (V6); the Private box and persistent Public labels in
   today's UI. Term pages and their files keep today's rule, for every term as today, until step 4. `home.md` is unchanged until step
   2. Contract draft 19 (`website: false` = not listed).
2. **One map:** the panel (§2), section pages, course home, Settings page (licence settable, front page under Look,
   which takes over from `home.md`: `home.md` is retired from listing and Publish in this step), ⋯ People & sharing, History & snapshots with a course-wide History.
   The old overview's tabs and cards go.
3. **One fact, one home:** §4.1 and §4.2 in Alembic; Coursewerk site type dev.11 declares them and the new About starter
   (release with the owner's OK).
4. **This semester (§5).**
5. **Closed loop:** UI rules UI-1..UI-4, layout at three sizes, and a blind "can a new teacher find X / tell what is
   public" round, before production.

## 7. What changes for courses that already exist

- **Step 1:** at the first Publish under the new rule, every path that would become public for the first time is listed
  for the teacher's choice before anything is published (§6.1). Nothing becomes public without that confirmation.
- **Course map chapter list:** unchanged until the teacher confirms "Bring … up to date" (§4.2).
- **Home page (`home.md`):** retired in step 2 with Look → Front page: no longer listed or published; kept in the course.
  *As built (step 2b, 2026-12-06):* a `home.md` already public leaves the public copy at the next Publish (V4's mirror),
  and its text is no longer shown on the generated front page (only this term's pages and the chapters are); switching
  semester pages on no longer starts one. Settings → Website says the old home page is kept and links to it, so a
  teacher can copy anything from it into the course's pages.
- **Moves into and out of Private (V6), as built in step 2b:** pictures that move with a page into Private go to the
  course type's place for a private page's figures (`assets.private`, Coursewerk's `private/instructor/figures/<doc>/`),
  not Private → Files: Files are downloads only (the editor never shows them), and a move never changes a file's kind.
  Out of Private (owner or deputy), Alembic offers back where the page came from (when its move is recorded), **a
  course page** (`pages/<slug>.md`, plain pages only; the default when where it came from isn't known; added 2026-12-06)
  and This semester (while semester pages are on). A page moved out
  arrives as a draft (a private page has no status), so it is published only once someone marks it completed.
  *Links to a moved page (owner 2026-12-06):* in the same commit, the relative links to it in other pages are rewritten
  for its new place (anchors and queries kept; every other address left exactly as written), from the scan the move
  already makes for pictures (each page's links read once per version). Into Private, only private pages' links follow:
  a public page that links to it is never rewritten (it would link into Private, which V6 keeps from being published);
  the confirmation names those pages ("their links will stop working on the website") so the teacher edits them. Out of
  Private, every page's links follow, private pages' too. Pages the mover can't change are named, not rewritten.
- **Existing term pages (step 4):** shown as the teacher's own pages (`kind: page`) in their current order; those
  completed or already published start **on** (no change on the website), drafts start **off** (listed as "becoming
  public" only when the teacher switches them on). Common items start off. An existing Syllabus page can be adopted as the
  Syllabus item only if its content maps to the editor without loss; otherwise it stays an own page.
  *As built (step 4):* read from each term's folder until the first term operation writes the items (§5 as-built
  note); no file moves or is deleted; the website doesn't change: the current term's completed (or public) pages stay
  on, an earlier term's pages (never published before) start off and join the archive when switched on.
  A page named like a common item (the old starters' `syllabus.md` …) is that item: its content is already the page
  the item opens (no dedicated editor yet).
- **Description:** stays as typed until a published Summary exists and the teacher accepts the switch (§4.1).
  *As built (step 3):* the switch is offered in Settings → Details and on the Publish page; nothing changes until the
  teacher presses it, and the typed text is kept (switching back shows it again).
- **Course map chapter list (step 3, as built):** a course map without the markers is never changed by a chapter
  operation; the Chapters page offers "Bring the course map's chapter list up to date" (or "Add the chapter list to the
  course map" when it has no such heading) with the section before and after. A course map whose markers are broken
  is left as it is; the Chapters page and Needs you say so.
- **Extra chapter pages:** stay listed under their chapter, marked "extra" (§2).
- **Own course pages (2026-12-06):** nothing changes for an existing course (no `pages` list: none listed; no
  migration). A course type that placed something under `pages/` would now be refused (none does: Coursewerk's
  oer-course@1 doesn't).

## 8. Teacher-facing words

Never shown to teachers: repository, path, `website: false`, manifest. Shown: **Public** / **Private** / "public, not
listed" / "on the website" / "Completed (publishes next time)" / "Draft (not published)". The course map document keeps
its name; the left panel is called "the course list" or just the panel in help texts, never "map" (avoids two "maps").

## 9. Review record (draft 1 → draft 2)

Reviewers (context-free, 2026-12-06): implementer (8 HIGH, 12 MEDIUM, 5 LOW), workshop teacher (9 HIGH, 8 MEDIUM, 3
LOW), adversary (5 HIGH, 8 MEDIUM, 4 LOW). Resolved: what makes a page private (V1); leaving the public copy (V4); the
`website: false` audit and its timing (§6.1, §7); Publish approval and the assistant's limits (V5); derived details
read only published, non-private versions (V2, §4.1); generated block boundaries, keys, conflicts and first run
(§4.2); term data model, when term files go public, switching off, rollover, website off (§5); assets of private
pages (V6); persistent public labels (V7); one home for office hours and policies (§3); the five chapter pages named
and extra pages kept (§2); `home.md` retired from Publish (§5); licence: owner only, from the type's list, at Publish
(§3); front page during steps 2–4 (§6.2); words for teachers (§8). Marked **[confirm]**: office hours and term policies
only in This semester; notes in the old chapter list not kept; term items publish when on (no draft status).

Round 2 (draft 2): implementer (6 HIGH: files that aren't pages, private content outside `private/`, assets of moved
pages, term files before step 4, migration scope and marker, website off) and adversary (4 HIGH: V3 as an allow-list,
the public manifest, draft term pages switched on, stale editors at a moved path). Resolved in draft 3: V3 is a closed
list and the public manifest a filtered projection (V3d; verified today: the published manifest holds no statuses,
options or private entries, and a working repository holds nothing outside `private/` but the type's places and
generated files); the mirror's scope and hand-made files (V4); first-time-public ticks at every Publish and who
changed what (V5); asset moves, stale editors, must-have documents can't move into Private (V6); the step-1 marker
`visibility: 2` and its scope over all paths (§6.1); term ids, file paths, one per kind, copied items off, earlier terms
and website off (§5); draft term pages start off (§7); derived-detail storage, truncation and fences (§4.1);
generated-block malformed markers, escaping and block ids (§4.2); `home.md` retired in step 2 with the front page.

Final check (draft 3): 2 HIGH (what "held back" means; the removal-only Publish against V4 and the migration gate) and 5
MEDIUM (term files before step 4, copies out of Private, links naming private files, edits to completed pages, edits
inside the generated block). Resolved in draft 4 (V4, V5, V6, §4.2, §6.1). No design hole left open; the remaining
trust boundary (text pasted from Private by a person) is stated in V5.

Step 3 as built (2026-12-06): §4.1 and §4.2 in Alembic with adversarial tests (markers malformed, duplicated, nested,
reversed, outside the section or in code fences; text outside the markers byte for byte, CRLF too; titles that try to be
Markdown, HTML, a directive or a marker, also through orz-markdown's renderer; block ids kept with their chapter;
regeneration idempotent; a draft, held or unpublished course map never feeding the description; a missing Summary
keeping the last published value; nothing under `private/` ever feeding a detail). Two choices for the owner: the
edit-inside check compares with the chapters before the change rather than a stored hash (see §4.2 "as built"), and
markers are accepted anywhere in the heading's section. Coursewerk v1.4.1 (site type 1.0.0-dev.11) declares both fields
and the new About starter; it is prepared, not released; Alembic still vendors dev.10, so nothing changes for courses
until it is vendored.

**Closed-loop round 1 on the as-built steps 1–4 (2026-12-07).** An adversarial audit of `phase5/workspace-v3` at
f2463a0a (privacy/publish and ops/data); every fix has a test that fails on the old code (checked by reverting the
sources), adversarial at the public/private boundary (tests tagged `R1.*`: package-contract `semester.round1.test.ts`,
package-ops `semester-ops.test.ts` and `publisher.round1.test.ts`, worker `semester-site.test.ts`, web
`semester-view.test.ts`, `studio-outline.test.ts`, `page-move.test.ts`).
- **P-M1** (a term after the current one published as an earlier semester) — fixed: `termStanding`; upcoming terms never
  publish, never named in the public manifest or the archive; listed apart as upcoming (§5 as-built round 1).
- **P-M2 + O-M1** (a term item's page moved into Private left its item on; moved back it published while the UI said
  draft; the out-of-Private free id ignored stored items) — fixed: `followTermItems` in the committer's `followStatus`;
  `outOfPrivatePlaces` takes the stored item ids; the move's words say "switched off until you switch it on".
- **P-M3** (the private-link check missed `'title'`/`(title)`, `<…>` with spaces, unquoted `src`/`href`, folder links) —
  fixed: `link-scan.ts` joins orz-markdown's token stream (`linkAddresses` in `@alembic/renderer`, the one parser) with
  the text as written (raw HTML attributes quoted or not, character references decoded, backslashes); folder addresses
  are checked for Private before anything skips them. The page-move and term-move rewrite and the kept-figure scan use
  the same reading (a test checks every address the parser reads is one the rewrite sees).
- **P-M4** (a kept draft kept figures that should leave) — fixed: only a file gone from the whole working tree at W,
  never under `private/` or `current/`, never one whose content now sits under `private/` (moved there).
- **P-L1** (a removal-only Publish left removed titles in the public manifest) — fixed: `prunePublicManifest` (pages,
  term items, chapters with nothing left) committed with the removal.
- **P-L2** (move back out of Private trusted the record's folders) — fixed: `privateTermRecordPlaced`; the confirmation
  lists the files that come back.
- **P-L3** (the assistant could mark term pages) — fixed: the hand-in refuses `setStatus` on `current/…`.
- **P-L4** (`x{{span.red t}}}` rendered a span) — fixed: `breakBraces`/`titleLine` (no two braces side by side, opening
  or closing) in every title writer: term items, course pages, private pages, starters, the chapter profile, the
  website's generated pages, the front-page preview; `renameTerm`/`applyTheme` refuse `{{` too.
- **P-L5** (files under `current/` outside a term-shaped folder published) — fixed: only files directly under `current/`
  (a course that never used the add-on keeps its folders, as an earlier closed-loop round 3 decided, 3d2379d8).
- **P-L6** (a course file at `current/earlier-semesters.md` was linked as the archive) — fixed: `termArchiveLinked`; the
  menu links the archive only when the worker generated it.
- **O-H1** (migrating an older term published its drafts) — fixed: term pages keep their status (§5 as-built round 1);
  the catalogue marks "Draft: the website keeps the last published version" / "Draft: not published until marked
  completed" with Mark completed. *Deviation:* a draft inside a folder item is held as a draft, not split into an item
  of its own (an item's page is always `<id>.md`); the effect is the same: never published until marked completed.
- **O-M2** (a term started from another: copied links broke; only the first 300 files read) — fixed: copies' links
  written for the new folder; the committer reads only the copied item pages through `mapLimit`.
- **O-M3** (a whole term's move left other pages' links) — fixed: `followers` on `moveTermToPrivate` /
  `moveTermOutOfPrivate`, read at the head by the committer; public linkers named in the confirmation.
- **O-L1** (term slugs: accents, a hyphen at the cut, refusals, CJK titles) — fixed: `termSlug` folds accents and trims;
  `freeTermSlug` adds -2, -3 … (among terms and terms in Private); a CJK title gets "term" (made free).
- **O-L2** (more than 60 items in an older term dropped silently; 201 own pages made a move "not a valid course") —
  fixed: clamped, and the operation's line and the catalogue say what stays unlisted (never published); the course
  pages' list keeps 200 and says the rest are listed after them.
- **O-L3** (rename left a first heading saying the old title) — fixed: `withHeaderTitle(..., { was })` renames a first
  `# heading` equal to the old title (orz-markdown doesn't show the header's title on the page, so the heading stays).
  There is no private page rename today; it would use the same writer.
- **O-L4** — *dismissed in this round (2026-12-07):* a rename and the generated chapter list don't count as edits for "an edit
  returns a completed page to draft": they are titles and Alembic-generated text, not content.
- **O-L5** (U+200C/U+200D stripped from titles) — fixed: the joiners are kept; other format characters still go.
- **Improvements:** the Publish dialog's "This semester on the website" lists each publishing term's items that are on
  with their pages and marks a draft inside an on item (and an upcoming term as not public); "Forget this term…" for a
  term in Private whose folders are gone.

**Closed-loop round 2 (2026-12-07)** on round 1's result (e20e9e5e): 3 MEDIUM, 5 LOW, all fixed (§5 as-built round 2);
every fix has a test that fails on the old code (checked by reverting the sources; tests tagged `R2.*`: package-contract
`semester.round2.test.ts`, package-ops `semester.round2.test.ts`, renderer `link-addresses.round2.test.ts`, web
`semester-view.test.ts`, `page-move.test.ts`; round-1 tests whose claim changed updated).
- **M1** (switching on marked every page in the item completed, over `withdrawn`, publishing unreviewed drafts) — fixed:
  only its own page, never a withdrawn one; the line names the drafts that stay off; the catalogue marks drafts of off
  items ("Mark completed" says it goes out once the item is switched on).
- **M2** (`files/<id>/` of a non-item and loose files published while any item was on) — fixed: the stricter rule that
  keeps older terms' figures working: a loose picture only when a page of an on item that goes out shows it; tested
  through a whole term's round trip into Private and back (nothing of it out while its items are off).
- **M3** (includes and CSS `url()` not read as links) — fixed in both readings (`includeAddresses` = the kit's
  `includeTargets`; style values in the token stream and raw HTML) and in the rewrite; include targets read literally.
- **L1** (`prunePublicManifest` gave a pre-step-4 term `items: []`, hiding its pages) — fixed: left as it is.
- **L2** (the rewrite missed entity/escaped addresses and reference definitions in a quote, a list, or on the next line)
  — fixed; the §9 round-1 claim is now a test over a corpus of forms: every address orz-markdown reads before a move is
  read at the same file after it, and another page's links follow a moved file whatever form names it.
- **L3** (a term moved back out of Private could land after the current term, upcoming) — fixed: before it.
- **L4** (`addTerm` took `{{`/`}}`) — fixed, as `renameTerm`; the forms say so in words.
- **L5** (items switched on under step 4 looked like drafts) — fixed by the one-time rule above; the page-move label for
  a page going back into an item's folder now says it lands as a draft and its item stays as it is (a loose place: not
  listed, not published).


**Closed-loop round 3 (2026-12-07)** on round 2's result (83b81f4b): 1 MEDIUM, 3 LOW, all fixed; every fix has a test
that fails on the old code (checked by reverting the sources; tests tagged `R3.*`: package-ops
`link-rewrite.round3.test.ts` and `course-committer.test.ts`; web `page-move.test.ts` updated, see M1).
- **M1** (a move or a copy rewrote text that only looks like a link: a footnote `[^1]: Smith, J. Chemistry (2020).`,
  `[Note]: remember this`, `[Answer]:` and the next line, `src=` or `[a](b.md)` in a code span or fenced block, `f[a,b](t)`
  in math) — fixed: the rewrite changes an address only where orz-markdown itself reads one (`readByParser` in
  `link-rewrite.ts`: each written address swapped for a marker and the parser asked whether it reads the marker there:
  links, images, raw HTML, CSS `url()`, includes, and reference definitions used or not (`definitionAddresses` in
  `@alembic/renderer`); an address with a character that can change the parse around it is asked alone and must also be
  among the addresses read in the text as it is); a label starting with `^` is never rewritten. The private-link check
  stays broad (it still reads the look-alikes: reading more is safe there). Corpus test: footnotes, `[x]:` prose, code
  spans, fenced/tilde/indented code, inline and display math stay byte for byte after a move, a copy and another page's
  retarget; real links beside them still follow; round 2's 18-form corpus still passes. *Changed claim:* `![a](x.png
  =300x "A")` (a size with a title) is text to orz-markdown, never a picture, so a move leaves it; the web test now uses
  the forms the parser reads (`=300x`, and `"A"`).
- **L1** (`decodeEntities` read `&num`/`&lt`/`&dash` without `;` and wrote the decoded query back) — fixed: only
  references closed by `;`; the query and anchor after the address are copied back exactly as written (found by unit:
  a plain `?`/`#`, `&num;`, or Markdown's `\#`). Tests: `href="x.md?a=1&num=2"`, `[x](a.md?q=1&lt=2)`, `cats&dash.png`.
- **L2** (with "an edit returns a completed page to draft" on, a term page read as completed by the one-time rule was not
  set back to draft by an edit) — fixed: the save writes the rule first (its pages completed, `options.termPagesStatus`)
  and the edited page goes back to draft, in the same commit; only on a public copy read for sure.
- **L3** (`termPagesStatus` set without a sure read of the public copy) — fixed, fail closed: a failed read sets nothing
  (a save lands without the rule; a term operation or a term page's status tries again shortly), and an empty public copy
  never sets the flag (it can't tell which pages the rule names; the next operation that can does).
