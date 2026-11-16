# Course type versions and upgrades (D5, D6)

Status: **approved by the owner 2026-11-05** (owner and deputy start updates, as proposed); built on phase5/workspace-v3, see "As built" below. Contract: family SITE-TYPE-CONTRACT draft 14; ledger D-138.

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

## Owner decisions (2026-11-05)

- Accepted, in the order contract → Alembic → Coursewerk; Coursewerk's release needs the owner's OK as always.
- The owner and deputy start updates.

## As built

- **Contract (draft 14):** `tasks` in the definition (`packages/package-contract/src/site-type/schema.ts`), each
  `{ id, title, summary, instruction, size, who?, offer? }`; at most one `offer`, which says `who: "lead"`. Pure helpers
  in `site-type/tasks.ts`: `tasksFor(role)`, `harnessFor(release)`, `updateOffer(recorded, release)` ("differs" is the
  rule: Alembic can't order release names), `taskRequest(task)`.
- **Recording (correction to step 2 above, found while building):** recording after *any* assistant change would let a
  typo fix under a new release hide the update. So the course records the release only when the job was started from
  the offered task: the hand-in (`agent-endpoint.ts`) compares the job's request, which the server composed, with
  `taskRequest(offer)` and sets `payload.harness` from the server's pin; after that change lands the worker
  (`committer-loop.ts` `recordHarness`) queues one system row writing `harness` into `alembic.json`, compare-and-swap,
  one at a time per course (`package-ops` `withHarness`). A course created by Alembic records the release it was made
  with. A partly failed update leaves the release recorded; the task stays in the assistant panel to run again.
- **The offer:** the studio layout, for the owner or deputy, raises one Needs-you `update` item keyed
  `update:<release>` (`lib/update-offer.ts`), so an answered one (started or *Not now*) never returns until the next
  release; when the course already records the pinned release, a live one is marked obsolete. No migration: the
  `update` kind and its owner/deputy rule existed (migration 0040).
- **Buttons:** Needs you shows *Start the update* with the size's usual cost and *Not now*; the assistant panel shows
  the ready-made tasks the person may start (`assistant/task-shortcuts.tsx`, `startTaskAction`), folded under the
  request form. Starting the offered task answers the offer.
- **Task identity (2026-11-16, extension-seams-v3 §2):** a job started from a ready-made task records
  `agent_jobs.task_id` and `task_source = 'type'`; the panel names it from the definition by id (older jobs by their
  request). The offer is kind `update`, decided by owner and deputy (registry `NEEDS_YOU_KINDS`); the design's
  `method-version` kind is never raised.
