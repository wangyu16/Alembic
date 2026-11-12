# The v3 workspace — design brief (U1, U2)

Status: **confirmed by the owner, 2026-11-03**. Build after General Chemistry's plans are settled.
Concept page: AgentPortal site `workspace-concept` (`orz-family/output/workspace-concept/`).

## 1. Job and audience

- **Who:** educators, not developers. Mostly at a desk or laptop between classes, sometimes on a phone.
- **Mode:** Operate. Success means writing and organising a course without the tool getting in the way. The work
  itself is immersive: the page is the room.
- **Product truth to honour:** Alembic is mechanism only (FD-09/FD-10). The course's structure, names, groups and
  views come from its course type's definition; nothing about a course is hard-coded. No Git terms.

## 2. The thesis

**The page owns the screen; everything else comes to it when called.**

- One document fills the workspace. The course outline folds to a thin rail.
- The assistant, Needs you, History and Publish slide in beside the page and leave again. Nobody leaves their page
  to visit another screen.
- Opening a course resumes the page left last time (owner). The course Overview is one click from the course title.

## 3. What is on screen, what is one click away

| Always on screen | One click (menu or panel) | Two clicks / settings |
|---|---|---|
| Where you are (course › unit › document) · the page's status (Draft ↔ Completed; the owner also Take off / Bring back) · Saved · who's here · Needs you (count) · Assistant · Publish… · the views · Focus | History · Share · Download / Replace · Present · Print · Open its plan beside · Go to… (⌘K) · Recent · the outline · the course Overview · People · course options | add-ons · licence and details · credit · theme |

Publish stays deliberate: it opens its panel, never publishes on one tap.

## 4. The outline

Always five places, in this order, with names from the course type:

1. **Course:** the whole-course documents (e.g. the course map, About this course).
2. **Units** (e.g. "Chapters" or "Modules"): each unit opens to its documents, in the definition's order, each with
   its status (● completed, ○ draft).
3. **This semester:** the current-term collection, as a group in the outline (owner). Public and private items sit
   together, the private ones marked 🔒.
4. **Assets** (owner: not "Figures"): see §6.
5. **Private:** instructor-only documents, never published.

Go to… (⌘K) searches every document's title and heading. Recent lists the last pages opened. A section opens its
page at that heading, the cursor in it and the preview beside it (FC-19 2.7.0 `reveal`, family D-134; on the page
already open, without reloading). The outline slides
over the page on small screens and can be pinned on wide ones.

## 5. The assistant

- **Called from anywhere:** the Assistant button, ⌘J, or "Ask" on selected text.
- **Placement:** it slides over the page and can be pinned beside it (owner). Needs you opens in the same place.
- **Scope is a visible chip** next to the input: *This selection*, *This page* or *Whole course*.
  - It is chosen from where you are: a selection, an open page, or the Overview.
  - One click changes it.
  - A request that clearly reaches further ("…in every chapter") proposes *Whole course* with one tap; the
    assistant never widens the scope silently.
- **Before a larger job,** the cost and what it will touch show first. Its changes arrive as ordinary edits, with
  History.

## 6. Assets (owner, 2026-11-03)

- **Not only figures.** An asset can be any supported kind of element. The name is "Assets", never "Figures".
- **The kinds are Alembic's, for every course** (owner): one list kept by Alembic. Any course may use any supported
  kind, not a list per course type.
  - **Now:** images (PNG, JPEG, GIF, WebP, safe SVG), as today with their checks.
  - **Next, when convenient (nothing urgent):**
    - **PDF:** shown as a download or link;
    - **audio:** MP3, M4A, OGG;
    - **data files:** CSV, JSON.
    None of them runs code.
  - **Video: not stored** (owner). Alembic suggests publishing it on a video site (YouTube) first and linking it from
    the page.
  - **Later:** code (animations, simulations). Follow the Observable notebook example: code runs in an isolated frame
    on its own web address, never inside the course page. Not today's work.
- **Every asset describes itself, so it can be found by meaning** (owner). Discover is searched with questions like
  "an animation showing how gas pressure changes with volume", not only with keywords. The description is written for
  that:

  | Field | Meaning | When |
  |---|---|---|
  | title | a short name | asked when added (prefilled from the file name) |
  | what it shows or does | a few sentences in plain words; also its alt text | asked when added (the assistant suggests one) |
  | subject | e.g. Chemistry | prefilled from the course |
  | topic | e.g. gas laws, Boyle's law | asked; the assistant suggests from the unit and the description |
  | source, credit, licence | where it comes from; the licence defaults to the course's | optional |
  | kind, size, added by, added on | | filled in by Alembic |
  | where it is used | the pages that show it | worked out by Alembic, never stored |

  - **Where it is kept:** a small file beside each asset with the same name plus `.about.json` (e.g.
    `assets/gases/barometer.png.about.json`). It moves, copies and is deleted with its asset; two people describing
    different assets never edit the same file; a copied asset brings its description along.
  - **Privacy follows place:** a public asset's description is published with it, so the website and Discover can
    show it; a private one stays private.
  - **What is required before publishing** (for example, rights evidence) is the course type's rule. Alembic only
    asks for title, what it shows or does, subject and topic, and never blocks on them.
- **Search by meaning:** Discover and Go to… search titles, descriptions, subjects and topics by meaning as well as by
  words. The search method itself (for example, embeddings) is decided when Discover is built.
- **Open contract points** (SITE-TYPE-CONTRACT; RULES §3 order: the contract first, then Alembic, then Coursewerk):
  - today's site type field `figures` (a folder pattern) becomes `assets`;
  - the media kinds a definition lists today become Alembic's own global list, so a definition names where assets
    live, not which kinds are allowed.

## 7. Views

- Edit (preview first), Source, Side by side.
- Present for slide decks and Print for paged documents, where they apply.
- **Open its plan beside:** where the course type relates a document to its plan, they open side by side in one
  click.
- Focus hides every bar; ⌘. or the Focus button brings them back (Esc belongs to the editor).
- The last view is remembered for each kind of document.

## 8. The course Overview

- A map of the course: one card per unit with its progress, plus This semester and the website's state.
- Whole-course assistant work starts here.
- People, course options, add-ons and the whole course's History are in the course menu from the title.

## 9. Phone

Quick and simple tasks only (owner): read, answer Needs you, ask the assistant, mark a page completed, small text
edits. Full editing is for larger screens. Tabs: Course · Page · Assistant · Needs you.

## 10. What stays

- The orz editors and their behaviour.
- Page status, Publish by page, Needs you, History and versions, People and roles, sharing, assistant jobs: all
  reachable, mostly one step closer than now.
- Alembic's look: the calm, dark-first studio, one copper accent, serif titles over a working sans (DESIGN.md).

## 11. Decided for building (owner, 2026-11-03)

- **Asset descriptions:** the `.about.json` file beside each asset, with the fields in §6.
- **Asset kinds:**
  - images now;
  - PDF, audio and data files next, when convenient;
  - video linked from a video site, never stored;
  - code later, Observable-style.
  The kinds are global to Alembic.
- **Keyboard:**
  - **⌘K:** Go to…;
  - **⌘J:** the assistant;
  - **⌘.:** Focus;
  - **Esc:** closes a panel, only when the cursor is not in the editor (the editor uses Esc itself).

  The orz editors already use ⌘S, ⌘E, ⌘P, ⌘\, ⌘Z/⌘⇧Z/⌘Y, ⌘F, ⌘⇧K and ⌘⇧Enter, so none of these clash. Every
  action also has a button or menu item that shows its shortcut.

## 12. Doors kept open for later (owner, 2026-11-03)

Not built now. The first build must not close either door.

**Editors for asset kinds.** Simple editors that edit an asset in place, with basic functions only, never
comprehensive tools.
- **Plug-in kinds:** each asset kind is an entry in Alembic's kind list. The entry declares:
  - its safety checks;
  - how it is shown (the viewer);
  - its description fields;
  - optionally an editor.

  The editor is a module loaded only when that kind is opened, so adding one never touches the workspace shell. The
  structure and plot editors (`ketcher-editor`, `plot-editor`) are the pattern to follow.
- **An editor opens where the asset opens:** the page area, with the same document bar (views, History, Share). It
  saves through the same write path as any edit, and the asset's description stays editable beside it.
- **Without an editor,** an asset still shows, with Replace and Download.

**The assistant's skills and tools.** Task-specific skills and tools, for example to create an asset.
- **Tools:** the assistant's tools in a job are the `alembic` commands (agent-runtime §20). New tools are added
  there: for example, `alembic asset add` with its description, built on today's `alembic figure`. Every tool goes
  through the hand-in checks, so nothing it makes skips the write path.
- **Skills:** a job already receives the course type's skills (its read-only release, §20). Alembic's own skills,
  for its own tasks such as making a kind of asset, arrive the same way: a pinned, read-only folder beside it. So
  adding a skill is a release, not a change to the workspace.
- **Invoking them from the workspace:** the assistant panel can offer task shortcuts (e.g. "Make a figure…") next to
  the scope chip. Each one simply starts a job with its skill named, so new tasks need no new screens.
