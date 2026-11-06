# Applying a course's waiting saves together (write path v3, amendment) — draft 1

Status: **draft 1, 2026-11-06**; owner asked to go on after the load test (`load-test-2026-11-06.md`). Amends
`write-path-v3.md` (the per-course drain) without changing what anyone sees.

## What changes, and what doesn't

- **Unchanged:** one commit per save, with its person, door and trailers (History reads exactly as now); the version
  rule, kept versions, refusals and Needs-you items, per save; doc versions recorded per save; the order of saves.
- **Changed:** when a course has several saves waiting, the worker applies them in order to the course **as it will
  be**, builds one commit per save as a single chain on the head, and moves the branch **once**. Reads are shared:
  the head and its tree once per batch, each file's text once (then from the batch's own result).

## Rules

1. A batch is the course's queued rows in queue order, at most **20** and only **sync** rows (people's saves).
   Course operations, system rows, restores, the assistant's changesets and uploads keep going one at a time,
   and end a batch where they stand in the queue.
2. Each row is decided against the batch's tree so far, exactly as it would be against the head after the rows
   before it: same version rule, same outcomes.
3. A row refused in the batch adds no commit; the rows after it still apply.
4. The branch moves once, guarded as now (expected head, every row's claim still current right before the move). If
   the move fails, **no row of the batch is marked done**: they return to the queue as one retry, as a single row does
   today.
5. Every row's result records the batch's new head and its own commit, so `freshHead`, doc versions and the editor's
   "saved" check work unchanged.

## Verification

Claims, each with a test: a batch gives the same files, commits (count, order, author, trailers) and per-row outcomes
as applying its rows one by one; a refused row in the middle; two saves to the same page in one batch (the second
sees the first); a failed branch move leaves every row queued and nothing recorded; a row whose claim is lost is not
committed; non-sync rows are never batched. Then the load test again: GitHub calls per save and burst landing time,
before vs after.
