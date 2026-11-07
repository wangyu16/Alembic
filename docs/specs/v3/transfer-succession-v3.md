# Ownership transfer and succession (E3) — draft 1

Status: **draft 1, 2026-11-07**, for the owner. Not built. Behaviour: family design `ALEMBIC-WORKSPACE-DESIGN.md`
§10.4 (owner approved, R23). This draft maps it onto the v3 course model and lists what must be confirmed on GitHub
with test accounts first (build plan V4).

## What a v3 course is, for this purpose

A working repository in the owner's GitHub account (always), a public repository created at the first Publish (the
website), the Alembic Publisher app installed on the owner's account with access to both, the course's row and members
in Alembic, and its sources on R2 (stored per uploader).

## Transfer (owner → a co-author who accepts)

1. **Start** (owner, from People): choose a co-author; Alembic records one transfer operation and makes the course
   **read-only** for everyone (saves wait on the device, jobs and Publish refused with "the course is moving").
2. **Receiver accepts in Alembic**, and makes sure the Alembic Publisher app is installed on their account (one click,
   as at sign-up).
3. **Move each repository**: Alembic asks GitHub to transfer the working repo, then the public one. On GitHub a
   transfer to another person needs that person to accept on GitHub; Alembic shows both people the remaining steps
   ("1 of 2 moved: accept the second on GitHub") and checks GitHub every few minutes.
4. **Re-point and reopen**: when both repos are in the receiver's account and the app can reach them, Alembic records
   the new owner and repositories, makes the old owner a co-author (unless they chose to leave), and reopens the course.
   Links `/p/…` and `/d/…` don't change; the website address changes with the account (the course page shows the new
   one; GitHub Pages redirects where it can).
5. **Cancel** (either person, until step 4): Alembic guides any moved repository back and reopens the course as it was.
   An open transfer reminds both after 14 days. Every step is resumable after a crash (the operation records which
   repo is where).
- Sources stay with their uploaders: the new owner gets the pointers (shared ones stay shared), not the files.
- Credit: the course allowance (if any) stays with the course; personal credit stays personal.

## Succession (operator)

1. A co-author asks (People → "The owner can't be reached"). After 90 days without the owner's activity, the request
   reaches the operator's page.
2. The operator contacts the owner through GitHub and email (recorded); after a further 30 days without an answer, and
   with the evidence recorded, the operator makes the co-author the owner **in Alembic**.
3. Alembic **copies** the course into a new working repo in the successor's account (reading the original through the
   original owner's app install, if it is still there), first version "continued from <original> on <date>". Sources
   are not copied. The original repos and website stay as they are; the original course page links to the
   continuation. If the install is gone, only the published copy can be continued (as an Adapt, E4).

## To confirm on GitHub first (test accounts, before building the moves)

- Can a GitHub App with Administration: write transfer a user-owned repository to another user (or must the owner do
  it on GitHub, Alembic guiding)? Does the receiver's acceptance arrive as an email/notification only?
- After a transfer, does the app installation on the receiver's account see the repo automatically ("all
  repositories") or must it be added ("selected repositories")?
- GitHub Pages after a transfer: is the site rebuilt and does the old address redirect?
- Do Door C's webhooks follow the moved repository?

## Owner decisions

- Transfer only to an existing co-author (proposed, as the design) — or also to anyone by GitHub name?
- Read-only during the move (proposed) — the alternative, saving to the old repo and syncing after, risks loss.
- Succession timings 90 + 30 days (design) — keep?
- A second test GitHub account for the transfer checks (also useful for sign-out checks of Block F).
