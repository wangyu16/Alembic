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

Go to… (⌘K) searches every document's title and heading. Recent lists the last pages opened. The outline slides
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

- **Not only figures.** Assets can be pictures, audio, video, PDFs, small animations or simulations, data files and
  more. **Which kinds are allowed stays open:** the set is extensible, each kind added deliberately.
- **Code-carrying kinds need care.** A JavaScript animation or simulation runs code on the course website, so it is
  published only inside a safe container (an isolated frame) and is checked like pages are today. This is a mechanism
  decision for Alembic; which kinds a course type wants is the type's.
- **Every asset carries a description,** so it can be found and shared as an element on its own (element sharing):
  - title;
  - description (also its alt text);
  - kind;
  - source;
  - credit and licence;
  - where it is used (derived, not typed).

  What is *required* for a course type to publish (for example, rights evidence) is the type package's rule, not
  Alembic's.
- **Open contract point:** today's site type field is `figures` (a folder pattern). It becomes `assets`, and the
  asset record's format is decided with it (SITE-TYPE-CONTRACT; RULES §3 order: the contract first, then Alembic,
  then Coursewerk).

## 7. Views

- Edit (preview first), Source, Side by side.
- Present for slide decks and Print for paged documents, where they apply.
- **Open its plan beside:** where the course type relates a document to its plan, they open side by side in one
  click.
- Focus hides every bar; Esc brings them back.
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

## 11. Open decisions for building

- **The asset record:** its format and where it lives (beside each asset, or one record per course).
- **Which asset kinds come first,** and the safe container for code-carrying ones.
- **The keyboard map:** ⌘K, ⌘J and Esc are proposed. They must not clash with the orz editors' own keys.
