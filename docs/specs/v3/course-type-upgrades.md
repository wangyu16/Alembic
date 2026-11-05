# Course type versions and upgrades (D5, D6) — proposal

Status: **proposal, 2026-11-05**, for the owner. Not built. Replaces nothing yet.

## What is true today

- Alembic pins one release of each course type's tools (`ASSISTANT_RELEASES`, e.g. `coursewerk-1.0.2`) and one
  vendored definition. Every assistant job in every course of that type uses the pinned release.
- No course records which release last worked on it (the manifest's `harness` field exists but nothing writes it).
- When a new release changes what a course must look like (as v1.0 did for General Chemistry's plans), the course has
  to be brought up to date by a job with the right instructions. For General Chemistry that was done by hand-written
  job requests.

## Proposal

1. **The course type declares its tasks** (contract addition, SITE-TYPE-CONTRACT): the job release carries a short list
   of named tasks, each with a title, a one-line description, and the instruction the job receives, e.g.
   `upgrade` — "Bring this course up to date with Coursewerk <version>". Alembic never writes such instructions itself
   (mechanism only, FD-09/10).
2. **Alembic records the release on the course** when a job of that release lands a change (`harness: {name,
   version}` in the course settings, written by the server, like statuses).
3. **Version offers (D5):** when the pinned release is newer than the course's recorded one and the release declares
   an `upgrade` task, Needs you shows *Update available* to the owner and deputy, with the release's own one-line
   summary and **one button: Start the update** (an assistant job with the declared task, cost shown first, as any
   job). Dismissing it keeps it away until the next release.
4. **"Upgrade this course" (D6):** the same task, offered also in the assistant panel's task shortcuts (workspace brief
   §12), for courses that came from an older format.

## Why this shape

- Nothing about content lives in Alembic: the type package says what an upgrade is.
- It reuses jobs, Needs you and the panel; no new screens.
- It answers "which version is my course on" without a migration system.

## Owner decisions needed

- Accept the proposal (then: contract → Alembic → Coursewerk, in that order; Coursewerk's release needs your OK as
  always).
- Who may start an update: the owner and deputy (proposed), or any editor.
