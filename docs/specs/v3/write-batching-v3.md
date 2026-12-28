# Applying a course's waiting saves together (write path v3, amendment) — draft 1

Status: **built, 2026-11-06** (branch `phase5/workspace-v3`, not yet deployed; round 1 below; *note 2026-12-27: in production since the 2026-11-25 switch*); owner asked to go on
after the load test (`load-test-2026-11-06.md`). Amends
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
   and end a batch where they stand in the queue. An upload is a sync row with a file by blob id or a move
   (`movedFrom`); it neither starts nor joins a batch (the queue's claim excludes it, and the committer checks what
   it is handed: one handed over anyway is applied alone, right after the batch). A row still marked as being
   processed (left by a worker that died), or a retry not yet due, also ends a batch.
2. Each row is decided against the batch's tree so far, exactly as it would be against the head after the rows
   before it: same version rule, same outcomes.
3. A row refused in the batch adds no commit; the rows after it still apply.
4. The branch moves once, guarded as now (expected head, every row's claim still current right before the move). If
   the move fails, **no row of the batch is marked done**: they return to the queue as one retry, as a single row does
   today.
5. Every row's result records the batch's new head and its own commit, so `freshHead`, doc versions and the editor's
   "saved" check work unchanged. `head` is the branch's head after the batch, `at` the commit holding the row's own
   result (versions and Needs-you items are read there), `commits` its own commits, `base` the head it was decided on.
   A row recognised as already landed reports the same way: `head` the branch's head now, `at` its own commit.

Notes:

- **Recognising a landed row** (crash recovery): a row's planned commits are looked for in one page of the
  branch's history (100 commits, one GitHub call); one not found there is asked about directly (is it in the
  head's history?), so a row is recognised however far the branch has moved on. A batch's oldest row sits up to
  19 commits (39 with kept versions) below its newest before anyone else commits.
- **After a crash** every row of the batch is still marked as being processed, so each is counted as abandoned
  once, and recovery goes one row at a time (a row being processed never joins a batch). Correct, only slower,
  and only after a crash.
- **Deadlines:** each row keeps its own; the batch's move is skipped (every row retried) if the batch as a whole
  ran past deadline × rows. A row past its deadline ends the batch: the rows before it land, it is retried.
- **Lease:** renewed before every row (in every round of deciding again), before the claims are checked and before
  every row is recorded. Lost: nothing more is recorded; the next holder reclaims the rows and finds those that
  landed.
- **A failed move** ends only the rows that needed it (those with commits of their own), each as that row alone
  would on the same error: an outage or lost access waits, a refusal GitHub will repeat (422) refuses, any other
  error fails a row after its last attempt. Every other row keeps its own outcome if it was decided on the branch as
  it is (before the batch's first commit: a save that changed nothing, a refusal for its own reason); a row found
  already landed is done wherever it stands; a row decided on top of commits that did not land goes back to the
  queue, its claim given back uncounted. A move cut off by the batch's own time limit always retries. A head moved
  by someone else decides the whole batch again (up to 5 times).
- **A move that answers with an error may still have landed** (a 502, the client's own time limit after GitHub
  applied it): after any error other than a moved head, the branch head is read; if the batch's last commit (one
  by one: the row's last commit) is on it, the move is taken as made. This includes a moved head: a replayed update
  can meet a push after the first one landed, so the branch is checked before anything is decided again. A row's
  recorded commits are kept current within an attempt, so a later round recognises them. A request cut off by a
  time limit or an abort is retried, and failed only after twice the usual attempts. Both paths, batch and one by one.
- **A refusal of the move needed by several rows** (GitHub's 422: a rule on one path may be one row's doing) puts
  every row of the batch back uncounted; those rows are then applied one at a time, so only the row that causes it
  is refused.
- **Waiting through an outage:** a row that joins a batch behind a row on a later attempt counts as having waited
  through an outage (one by one, finishing that row moves the outage mark before this one is claimed).
- **The head unreadable** at the start of a batch: the first row meets the error. When a batch is being decided
  again: a row already found on the branch is done, every other row goes back uncounted.
- **Claims given back** (rows claimed but not decided, or decided on commits that did not land): queued again with
  the attempt not counted; never counted as abandoned. **Guard for future changes:** because `release` decrements
  `attempts`, the same (holder, fence, attempts) triple can recur for a row; claim checks
  (`committer_claim_current`, `committer_record_planned`) cannot tell the two claims apart. This is safe today
  because a claim is given back only for a row with no attempt still running (never decided, or decided and
  finished deciding). If that ever changes (e.g. a timed-out attempt's row is given back), use a per-claim nonce.
- **A move's landed check** has three answers: landed, not landed, or unknown (the head could not be read twice).
  Unknown is neither recorded nor classified: the rows retry, and the next attempt settles it by their planned
  commits.
- **Door C** does not handle a force-push while any change of the course is being processed (the event is retried
  shortly), so it never takes an older commit as Alembic's last while newer ones are being recorded.
- **Door C** takes Alembic's last commit from the newest finished row's own commits, never from a row's `head`
  (which, after a batch or for a recovered row, can be someone else's commit).

## Verification

Claims, each with a test: a batch gives the same files, commits (count, order, author, trailers) and per-row outcomes
as applying its rows one by one; a refused row in the middle; two saves to the same page in one batch (the second
sees the first); a failed branch move leaves every row queued and nothing recorded; a row whose claim is lost is not
committed; non-sync rows are never batched. Then the load test again: GitHub calls per save and burst landing time,
before vs after.

## Round 1 (independent audit, 2026-11-06)

**Findings** (no HIGH; tests in `packages/package-ops/src/course-committer.batch.audit.test.ts`):

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | MEDIUM | A failed move was always retried: a 422 (e.g. a protected branch) retried forever, a repeated error never failed (A1, A1b) | the batch uses processRow's own error classification (`outcomeOfError`), shared by both |
| 2 | MEDIUM | A later round that stopped early left rows claimed in an earlier round as being processed (counted abandoned later) (A2, A2b) | rows not reached go back to the queue at once |
| 3 | MEDIUM | The lease was not renewed while a batch was decided again, before the claims check or while recording (A3) | renewed before every row in every round, before the claims check, before every record; lost: stop, record nothing |
| 4 | MEDIUM | Crash recovery scanned 50 commits; a batch's oldest row can sit 19–39 deep (A4) | scan 100 (one call) and ask directly for planned commits not found there |
| 5 | MEDIUM | Uploads were batched (A5) | excluded in the queue's claim and the committer's start condition; one handed over anyway goes alone |
| 6 | LOW | A crash marks every row abandoned; recovery goes one row at a time | kept (correct, only slower after a crash); noted above |
| 7 | LOW | A recovered row reported its own commit as `head` | `head` = the branch's head now, `at` = its own commit (one by one too) |

The audit's fake queue handed a batch an upload because it did not follow the queue's claim (rule 1); it was
corrected to follow it, and the committer's own check of what it is handed is tested separately.

**Open:** the load test again (GitHub calls per save and burst landing time, before vs after) on testing; the
fake-repo measure is 10 → 3.6 calls per save (different pages) and 10 → 2.7 (one page).

## Round 2 (a second independent audit, 2026-11-06)

Confirmed round 1's fixes 1–5 and 7 and the correction of the round-1 fake. **Findings** (no HIGH; tests in
`packages/package-ops/src/course-committer.batch.audit2.test.ts`):

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | MEDIUM | A failed move's error was applied to every row: a save that changed nothing, a row already landed, or a row refused for its own reason was refused with GitHub's 422 (B1, B1b, B1c) | applied only to rows with commits of their own; rows decided on the branch as it is keep their outcome, a landed row is done, rows decided on commits that did not land go back uncounted |
| 2 | MEDIUM | The batch's own time limit on the move was read as an error and could fail a row on its last attempt (B2) | a move cut off by the batch's time (or the caller's) retries every row |
| 3 | MEDIUM (rare) | Door C took the newest row's `head` as Alembic's last commit; with round-1 fix 7 that can be someone else's commit, and a deliberate force-push could be undone | Door C uses the newest row's own last commit (`lastOwnCommit`), the `head` only if no row has commits |
| 4 | LOW | The deeper recovery check asked GitHub about every planned commit at every check (B3) | asked only at a row's first check, newest planned commit first, stopping once the landed run ends |
| 5 | LOW | A claim given back counted an attempt each time | `release`: queued again, attempt not counted |

The round-2 test file's `sleep` was given a `Promise<void>` type so the package typechecks (type only).

**Open:** the load test again on testing (unchanged from round 1). The deeper recovery check still asks once per
planned commit when none landed (a chain of a kept version and a top is two questions); a row's attempts are not
recorded separately, so "only the last commit of each attempt" is approximated.

## Round 3 (a third independent audit, 2026-11-06)

**Findings** (tests in `packages/package-ops/src/course-committer.batch.audit3.test.ts`,
`packages/github-bridge/src/commit-chain.audit3.test.ts`, `apps/web/src/lib/write-batching.sql.audit3.test.ts`):

| # | Severity | Finding | Fix |
|---|---|---|---|
| C2, C2b | HIGH | The client's own 20 s limit on the ref update (a `TimeoutError` with no status, after GitHub applied it) was classified as a generic error: a landed save could be marked failed on its last attempt. **C2b: the same flaw existed before batching in the one-by-one path; fixed there too.** | after any move error other than a moved head, the head is read and a landed move is taken as made (batch and one by one, saves and course operations); a time limit or abort is never failed, only retried |
| C3 | MEDIUM | A move that landed but answered with an error put rows back that were then decided out of order | the same head check: the batch is recorded as landed |
| C1 | MEDIUM | A 422 caused by one row's content refused every row with commits | a 422 on a move several rows need puts them all back uncounted; they are applied one at a time next |
| C6 | MEDIUM | A row claimed into a batch behind a retried row missed "waited through an outage" (its open editor's text could go on top) | the queue's batch claim and the committer both mark it, as one by one |
| C4 | LOW | A head-read failure while deciding a batch again applied its error to every row | only the first row meets it; the rest go back uncounted |
| — | LOW | Door C could take an older commit as Alembic's last when a priority row committed on top of a recovered one | when the newest is a recovered row, the newest other row's commit is a candidate too; Door C keeps the one newer on the branch |
| — | LOW | The deep landed check was repeated in every round of deciding again | asked in the first round only |

Test corrections by the implementer (marked in the files): the fake queues in all audit files and in
`course-committer.batch.test.ts` claim nothing once the simulated worker is dead (with the head check, the drain no
longer stops after a "worker killed" move error, and a dead worker can't claim rows); round 2's B1b accepts `done`
as well as `retry` right after the move that landed (it is recognised at once now; it is still never refused).

**Open:** the load test again on testing. Rows marked to go one at a time after a 422 are remembered by the worker
process (a new process meets the 422 once more, then goes one at a time). The deep landed check still asks once per
planned commit when nothing landed (a row's attempts are not recorded separately).

## Round 4 (a fourth independent audit, 2026-11-06)

Judged the round-3 test-fake corrections faithful. **Findings** (tests in
`packages/package-ops/src/course-committer.batch.audit4.test.ts`):

| # | Severity | Finding | Fix |
|---|---|---|---|
| D1, D1c, D1d | HIGH | A move that landed but answered "moved head" (its answer lost, the client replays the update, a push meanwhile makes the replay not a fast-forward) made the batch decide every row again on top of itself: a save re-applied over a later one, a landed save reported refused, or reported done while the course held older text | before deciding again, the branch is checked (`landedAnyway`, as for other move errors); a landed batch is recorded as landed. Also a row's recorded commits are kept current on the row within an attempt, so a later round or check recognises them (two independent guards; each tested alone) |
| D1b | LOW | Same race one by one (pre-existing): the row was done with no commits and someone else's head | the same check in both single-row paths (saves and course operations) |
| D3 | MEDIUM | A head-read failure while deciding a batch again failed a row already found landed | rows found landed are done; every other row goes back uncounted (the error is applied to the first row only at a batch's start) |
| D2 | LOW | A time limit was never failed: a course could wait forever | failed after `MAX_ATTEMPTS * 2` attempts (after the landed check) |
| — | LOW | Door C kept the first candidate when GitHub could not say which commit is newer | the error is thrown; the push event is handled again later |

Test corrections by the implementer (marked in the files): D2 starts at `MAX_ATTEMPTS * 2 - 1` attempts (the bound
chosen; it started at `MAX_ATTEMPTS + 5`); round 3's C4 no longer asserts that one by one fails r1 (the one bad head
answer is now met by the landed check, read as "not landed"); the fake repo in `course-committer.test.ts` no longer
reuses commit ids of commits built for a failed move (GitHub never does; the reuse made a push look like our own
commit to the new check).

**Open:** the load test again on testing; the items still open from rounds 2 and 3.

## Round 5 (a fifth independent audit, 2026-11-06)

**No HIGH: the stop rule is met.** All the implementer's marked test edits were judged faithful. Three LOW findings
(tests in `packages/package-ops/src/course-committer.batch.audit5.test.ts`), fixed:

| # | Finding | Fix |
|---|---|---|
| E1 | The landed check treated doubt as "not landed": with two faults (a 422 after the move landed, a failed head read) a save on the branch was refused | three answers: landed / not landed / unknown; the head is read once more before "unknown"; unknown retries without classifying (one by one, course operations and batches) |
| E2 | Course operations lacked the time-limit rule | their errors use the same classification as saves |
| E3 | A force-push while a batch was being recorded could make Door C put back an older own commit | Door C waits (the event is retried) while any change of the course is being processed |

Recorded as a guard for future changes (no code): `release` lets (holder, fence, attempts) recur; safe while no
running attempt is ever given back (see Notes).

**Open:** the load test again on testing; the 422 one-at-a-time list is per worker process; the deep landed check
asks once per planned commit when nothing landed; a force-push arriving while a dead worker's rows are still marked
as being processed waits until they are reclaimed (if that outlasts the push event's retries, the event is
dropped as today's failing events are).

