# Course write queue and worker jobs (v3) — mini-spec

**Status:** draft 2 for gate G0 (round 2 and round 3 resolutions; §9), 2026-10-27. This spec
**takes precedence** over the queue passages of `write-path-v3.md` and the
run model of `publisher-v3.md` where they differ. It answers G0 round 2.

## 1. Two mechanisms, clearly separated

| Mechanism | What it serialises | Holds the course for | Implementation |
|---|---|---|---|
| **Course write queue** (`write_queue`) | every commit to the course's **working repo** | seconds per row | one consumer per course, fenced lease (§3) |
| **Worker jobs** (pg-boss) | long work: Publish runs, site builds, checks, reconcile sweeps | minutes, but never blocks writes | `singletonKey = <kind>:<packageId>` so two runs of one kind for one course never overlap |

Publish is a **job**, not a queue row (§5). Its only working-repo writes
(approval-related rows, drift bring-in) are enqueued as ordinary queue rows.

## 2. The write queue

### 2.1 Table

```sql
create table public.write_queue (
  id uuid primary key default gen_random_uuid(),
  package_id text not null references public.packages(id) on delete cascade,
  seq bigint generated always as identity,
  kind text not null check (kind in ('sync','changeset','outside','restore','system','courseop')),
  actor_id uuid,                -- null only for kind 'outside'/'system'; required for 'courseop'
  invoker_id uuid,              -- agent changesets: the person who started the job
  pusher_login text,            -- 'outside': who pushed on GitHub (from the push event)
  payload jsonb not null,
  idem_key text not null,            -- stored prefixed by kind (§2.2)
  priority smallint not null default 0, -- 1 = front of line (undo rows, §4)
  depends_on uuid references public.write_queue(id),
  status text not null default 'queued'
    check (status in ('queued','processing','retry','done','bounced','refused','failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  result jsonb,
  created_at timestamptz not null default now(),
  unique (package_id, kind, idem_key),
  check (depends_on is null or depends_on <> id)
);
-- depends_on must be a row of the same course (checked by enqueue functions).
```

### 2.2 Who may insert, and where `actor` comes from

- **Nobody inserts directly.** `revoke insert, update, delete … from anon,
  authenticated`; members may SELECT their course's rows (to see status).
- `sync`, `restore`: through definer `enqueue_write(p, kind, payload,
  client_uuid)`, which requires a UUID, stores the key as `<kind>:<uuid>`,
  sets `actor_id = auth.uid()`, checks
  `can(role, editActionForPath(path))` for every path, refuses server-only
  and harness paths, and refuses if the course is read-only.
- `courseop` (amended 2026-10-29, package-contract-v3 §13.3; corrected after
  the foundations audit r1): like every row, inserted by the web server with
  the service role after `can(role, 'edit.course-files')` (or `license.change`
  for `setLicense`) in TypeScript, with `actor_id` from the verified session
  and the key `courseop:<tag>:<uuid>`. Migration 0063 requires an actor for
  the kind. The operation is shape-checked (`parseCourseOp`). Priority 0.
  The committer re-checks the actor's right at execution and applies the
  operation to the head manifest.
- Blob-reference entries (package-contract-v3 §11.2) are accepted in `sync`
  rows only when the service-role upload route inserted them, after writing
  the `course_blobs` ledger. `enqueue_write` refuses a payload with blob
  entries, and the committer also checks the ledger.
- `changeset`: only from the agent hand-over endpoint (service role), which
  verifies the session token and sets `invoker_id` from it.
- `outside`: only from the GitHub webhook receiver / sweep (service role),
  after signature verification and re-fetch; `actor_id` null,
  `pusher_login` from the push event.
- `system`: only from Alembic itself (undo of forbidden content, Publish's
  drift bring-in, migration helper).

**Repeated keys.** A repeated insert returns the existing row only if its
kind **and** actor match; otherwise it is refused. System keys
(`public:<P>:<n>`, `undo:<head sha>`, `approve:<run>:<part>`) are generated
only by Alembic and live in the `system` kind, so no member can pre-claim
them.

### 2.3 Order and claiming

- **Strict per-course order.** The consumer always takes the course's
  non-terminal row first by `priority desc`, then by `seq`. If that row is `retry` with
  `next_attempt_at` in the future, the course waits (no overtaking). Head
  of line blocking is per course only.
- A row whose `depends_on` is not yet `done` is skipped **only** while its
  dependency is non-terminal; if the dependency ends `bounced`, `refused` or
  `failed`, the dependent ends `bounced` ("depends on a change that didn't
  land").

### 2.4 Statuses and errors

| Error | Handling |
|---|---|
| GitHub unavailable (5xx, timeouts, rate-limit 403/429) | `retry`, backoff 1 min → 15 min, no attempt limit; course bound §2.6 |
| Access revoked (401, 403 not rate-limit, 404 on the repo) | `retry` with "Reconnect GitHub" raised to the owner once; course bound §2.6 |
| Compare-and-swap lost (head moved) | re-decide immediately, up to 5 times per attempt, then `retry` |
| Deterministic refusal (validation, permission at execution, 422 other than CAS, too large) | `refused` (terminal) with a reason; the client keeps its text and shows it |
| Unexpected exception | `retry`; after **8 attempts** → `failed` (terminal), operator alerted, owner told, the row's text downloadable |

Terminal statuses: `done`, `bounced`, `refused`, `failed`. A terminal row
never blocks the course.

### 2.5 Re-check at execution

The consumer re-reads the actor's role (or the invoker's, for changesets)
when it processes a row and re-checks **every path** with that current role
(`canWritePath`); removed or banned, or a path no longer allowed (e.g. a
deputy term ended) → `refused`. `outside` and
`system` rows are not permission-checked (the push already happened or the
platform is acting), but **are** subject to §4.

### 2.6 The 14-day bound

If the course's oldest non-terminal row is older than 14 days: every
non-terminal row → `failed` with its text kept for download, the course
becomes read-only, and any waiting Publish job is cancelled with that reason.
Reconnecting reopens the course (failed rows stay failed; their text is
offered back to their authors).

## 3. The consumer and its lease

- `course_committer(package_id, holder, fence bigint, lease_until)`. A
  worker takes or renews the lease with a short transaction: `lease_until =
  now() + 60 s`, renewed every 10 s. Taking it over increments `fence`.
- **Per-row deadline 45 s**, with a GitHub retry budget of 10 s per call. A
  row not finished in time is abandoned and its attempt counted (`retry`).
- All database writes for a row are conditional on the holder's `fence`.
- **Before every compare-and-swap ref move**, and on taking over a lease,
  the consumer scans the **last 50 commits** of the working repo head for an
  `Alembic-Write: <row id>` trailer. Found → the row already landed; record
  the result from that commit, never commit again. (This closes the
  stale-holder double-commit: the second holder sees the first holder's
  commit before moving the ref.) Since write-batching-v3: 100 commits, then
  the direct question; since 2026-12-09: not asked when it can't find
  anything (§3.1).

### 3.1 When the scan is skipped, and the lease renewed (save speed, second batch, 2026-12-09; migration 0116)

**What the scan can find.** A commit counts as the row's only if its id is among the row's **planned commits**
(`planned_shas`), or if the repository adapter flags it `byAlembic` (G2 finding 4, G2 r2: a trailer on a pushed commit
proves nothing). The GitHub adapter never flags `byAlembic`, and says so (`landedByPlanOnly`). So for it, a row whose
`planned_shas` is empty is "not landed" whatever the branch's history holds, and the scan is **not asked** (neither the
first one nor the one right before the move). This is not a guess: with that adapter there is no state in which the
skipped request could have answered anything else. A row with planned commits is scanned exactly as before (one page of
100, then the direct question for planned commits deeper than the page; write-batching-v3 round 1, A4). The per-page
size stays 100: the scan now runs only on that rare path (a retry after a failed, unclear or superseded move, or a
crash), where a batch's row can sit up to 39 commits deep.

The line (door-c-v3 §2) is **not** used for this decision: it moves with every move Alembic makes, a stale holder's
too, so "the head is the line" proves neither that the row landed nor that it didn't. The planned-commit record is the
proof:

- **Invariant P (planned before landed).** An attempt's commits can reach the branch only after
  `committer_record_planned` appended them to the row **while that attempt's claim was current** (holder, fence, a live
  lease, the same `attempts`; checked again in the UPDATE itself, under the row's lock). Every later claim of the row
  (`committer_next`, `nextInBatch`, `nextOver`: an UPDATE under the same lock that increments `attempts`) is therefore
  either after that record, and reads the commits in `planned_shas`, or before it, and then the record fails ("claim
  lost") and that attempt never moves the ref (the move is after the record: `beforeMove` one by one; a batch moves
  only to the commit before the first row whose record failed, after every earlier row recorded). `release` and `hold`
  give an attempt back (`attempts` - 1), so the same (holder, fence, attempts) can come round again under one lease;
  that is safe because a claim is given back only when no attempt of it can still move (a batch's moves are made by
  the drain itself, after its claims check; an abandoned attempt's batch is sealed and its signal aborted, and a record
  it still makes adds only commits that never move). A change that gives back a claim with an attempt still running
  needs a per-claim token first (write-batching-v3, "Guard for future changes").
- **A stale holder** (its lease lapsed; another worker took the course): if it recorded before the new claim, the new
  holder's row carries its commits and is scanned, before deciding and again right before the move; if it records
  after, the record fails and it can't move. A stale holder that recorded and then moves after the new holder's scan
  races it on the compare-and-swap move (the head read right before a non-force update): one lands; if it is the stale
  one, the new holder's move fails as a moved head, it decides again, and the scan before its next move finds the
  stale holder's commit (its planned commits are on the row): done, no second commit. ("Compare-and-swap" here is the
  head read right before a non-force update, which GitHub refuses unless it is a fast-forward: the same thing, because
  the commit moved to descends from the head expected through commits only this attempt built.)
- **A crash after the ref move, before `finish`:** the commits were recorded before the move; the row stays
  'processing'; the next claim reads them (and counts an abandonment), scans, and records the row as found landed.
- **Retries:** `finish(retry)`, `hold` and `release` never clear `planned_shas`; an attempt that recorded nothing never
  moved the ref.
- **Two workers at once:** one lease per course (fenced); the claims and the record are fenced; as a stale holder.
- **The head moved by a person** between the decision to skip and the move: the move is a compare-and-swap from the
  head the row was decided on, so it fails and the row is decided again on the new head (and waits for Door C while the
  head is not the line). A person's commit is never the row's (not planned).
- **The fenced claim check right before the move stays** (one statement for all of a batch's rows,
  `committer_claim_current` per row), and the planned commits are recorded by the same fenced function as before
  (`committer_record_planned`, now its "claim lost" read as superseded instead of a separate check first).

**Lease (restating write-batching round 1, A3).** `lease_until = now() + 60 s`. The committer keeps a conservative
local view of it (a monotonic clock, from the moment before the acquire was sent) and renews it only when less is
left than the next step needs: before a row is decided, the row's deadline + 5 s (50 s, so at least every 10 s, as
above); before the claims are checked and the branch moved, and before each row is recorded (one by one too), 30 s.
Safety never rests on the renewal: every write of the queue's state (claims, planned commits, finishes, releases,
holds) is fenced in SQL by holder, fence and a live lease on the database's clock, and a lease can be taken over only
after it lapsed there (the line's compare-and-set, Door C's follow-up item and the items raised after a landing are not
fenced, as before). The local view assumes `committer_acquire`'s 60 s (`LEASE_MS`); a monotonic clock that stops while
the machine is suspended can miss a lapse, which the fenced claims check and record then catch. A lapse the local view did not foresee shows as a refused fenced
write ("lease lost"): nothing more is recorded and the next holder reclaims the rows (and finds what landed). Only a
store that declares its lease length (`leaseMs`, the SQL store) skips renewals; any other renews every time, as before.

**Fewer statements (migration 0116, additive).** `committer_take(course, holder, fence)` renews (or takes) the lease and
claims the next row in one call (`committer_acquire` then `committer_next`, unchanged, plus the "after an outage" mark
the store read separately); a given fence that is no longer the lease's claims nothing. `committer_finish_landed(…,
versions)` finishes a row (exactly `committer_finish`), clears a wait's `held_since` on a retry, and records the
versions the row landed (`doc_versions`, the same upsert as `recordLandedVersion`), in one transaction under the same
fence; a failure of the versions' insert is rolled back alone (the finish stands, the function answers false) and the
store records them one by one as before. `nextInBatch` and `nextOver` return the outage mark with the claim. The store
falls back to the separate calls when 0116 is not applied (undefined function), so the order of applying the migration
and deploying is free; migration first is the intended order.

**Self-audit (2026-12-09, one independent read-only round on this amendment and the diff).** No HIGH: the skip was
confirmed exactly equivalent to the old scan for the GitHub adapter (and for the batch's own view, whose flagged commits
are a row's only after its record), and Invariant P, the stale holder, crash, retry, two-worker and push cases, the
single claims check, the gate's 40001 reading, the permission overlap, the tree cache and 0116's plpgsql were checked
sound. Fixed: M1, a row applied alone was recorded without renewing the lease after the worker's read of a combined text
(now renewed before every record, one by one too, and that read waits at most 10 s, a slower one is recorded after the
finish); M2, a failed version insert rolled back a landed row's finish (now a savepoint, as above); LOW-1–LOW-4, wording
above (attempts given back, fast-forward move, which writes are fenced, the lease length and a suspended clock). Fixed
too (it predates this batch): a batch decided again re-decided a row found landed in its first round with only the last
page of history, so a landing deeper than that could be applied a second time; such a row now keeps its result. Open
(predates, LOW-5): the worker's holder name (`worker-<host>-<pid>`) must be unique per process; two containers sharing
both would share a lease.

## 4. Forbidden content arriving through GitHub (Door C)

When the consumer (or the sweep) sees, at the working repo head `H`, any of:
- a symlink or submodule entry,
- a change under `.alembic/`, `.gitignore`, `private/sources/`,
  `private/coursewerk/`,
- an unclassifiable path,
- (amended 2026-10-29, package-contract-v3 §13.6) a pushed `alembic.json`
  that fails validity (schema, licence list, tree-aware rule), a change to
  its mechanics fields, or a licence change by a pusher who isn't the owner;
  edits to `LICENSE`, `CITATION.cff` or `private/README.md`; removals of a
  listed chapter's part files; an unsafe SVG or a blob whose bytes don't
  match its kind (§11.4),

it enqueues **one** `system` row with key `undo:<H>` and `priority = 1`
(processed before any other non-terminal row), which writes a forward commit
restoring those paths to their last Alembic-written state (deleting
additions). For `alembic.json` that is the last state that passed validity,
and the undo touches only the offending fields when the rest is valid. An
owner's valid licence change is kept, and `LICENSE`/`CITATION.cff` are
regenerated. An Edited elsewhere item names the pusher.

- **Never re-enqueued for the same head:** if the `undo:<H>` row ends other
  than `done`, Alembic raises an urgent owner/operator item instead of
  trying again, and Publish refuses with that reason (it does not wait).
- **403/404 on an undo row is deterministic** (`refused`), not an outage.
- **`.github/` is not undone.** The working repo is created with Actions
  disabled (quiet repos, design §12.3), so a workflow pushed there cannot
  run; `.github/` is never projectable, so it can never reach the public
  repo. A change there raises an informational item only. (This keeps the
  App without the Workflows permission.)
- **Force-pushes** on the working repo (branch protection is not available
  on free private repos): detected by the sweep when a recorded Alembic
  commit is no longer reachable from the head; a `system` row
  (`undo:<H>`) writes the last recorded tree forward again, and the pusher
  is named. (Built 2026-11-13: `door-c-v3.md` — the push event's `forced` flag or
  the catch-up sweep; the course as it was is kept as a snapshot first.)

## 5. Publish as a job

`publish` job (pg-boss, `singletonKey = publish:<packageId>`):

1. **Authorise:** `publish.first` / `publish.later`, `publish.anyway` per
   chosen chapter, and **`approve.plan` for any `approveAndPublish` part**.
2. **Wait** until the course's write queue has no non-terminal row created
   before the job (the publisher's own syncs land first). If the course is
   read-only → cancel.
3. **Pin** W, check the tree (regular files, not truncated).
4. **Public drift:** read public head P.
   - P = recorded `public_sha` → continue.
   - Else scan up to 50 commits from P back to `public_sha` for an
     `Alembic-Publish-Run` trailer of a `pending` run; found → complete that
     run's record and treat the commits after it as the drift (if none,
     continue).
   - Drift remains → enqueue **one** `system` row (idem key
     `public:<P>:<n>`, `n` = attempt number for this P) bringing in all changed projectable unit files (never
     `alembic.json`, `.alembic/`, `.github/`, `.gitignore`,
     `provenance/coursewerk/`), each with base = its `published_files`
     version. Wait for that row to be terminal; then record P as
     acknowledged and stop with "the public copy was changed on GitHub —
     those changes were brought in; run Publish again".
   - If the row did not land (refused / failed): P is not acknowledged; the
     owner gets an item with two actions: **try again** (a new row,
     `n + 1`) or **discard the public changes** (they are offered for
     download, and P is acknowledged). Publish never loops silently.
5. Checks, decisions, assembly, link-check fixpoint: as `publisher-v3.md`
   §3 steps 6–9. **Orphan files** (slot paths or `chapters/<slug>/` for a
   slug not in the manifest at W and never published) belong to no unit and
   are never published.
6. `approveAndPublish` approvals are written as `system` queue rows (key
   `approve:<run>:<part>`, bound to the part's content hash at W). Publish
   **waits until they are terminal**; a part whose approval row is not
   `done` keeps its chapter kept (not published).
7. **Commit:** insert `publish_runs(…, status 'pending', intended tree)`;
   one commit to the public repo on parent P with compare-and-swap; every
   file through `assertPublishWritable(path, 'unit' | 'generated')`
   (package contract §7: the public-repo boundary AND, for unit files,
   `isProjectable`; for generated files, only `alembic.json`, `.alembic/`,
   `.gitignore`, `provenance/coursewerk/`, `.github/` — implemented and
   tested in `contract-v3.ts`);
   trailer `Alembic-Publish-Run: <id>`. CAS lost → back to step 4 (at most
   3 times, then the job fails with "the public copy keeps changing").
8. Record `committed`, `public_sha`, `published_files`.
9. Enqueue a **`site-build` job** for the course (pg-boss with a
   singleton key that keeps **one queued** job besides the running one).
   The job builds **the latest committed run of the course, read when the
   job starts** (never a fixed run id, never W), and just before moving
   `gh-pages` checks that no newer run was committed meanwhile; if one was,
   it builds that instead (bounded to 3 rounds). So a dropped duplicate job
   never leaves the site stale. A failed build leaves the previous site live
   and marks the run `site failed` with a retry action.
10. **A second Publish request** while one is queued or running is answered
    "Publish is already running" (never silently dropped). The Publish job's
    expiry is longer than its longest wait (2 h); waits re-check every 10 s.

## 6. Repositories and installations

- `packages.repo_installation_id`: the GitHub App installation on the
  account that **owns the repositories**. `clientForCourse` uses it.
- **Course creation** (working repo) and **first Publish** (public repo):
  repository creation uses that installation's token **without** repo scoping
  (creation needs it), only inside those two operations, then the new repo
  is recorded and every later token is scoped to the course's repos.
- **Transfer:** the design's resumable transfer moves the repos on GitHub
  first; `repo_installation_id` changes to the receiving account's
  installation only when both repos have moved; `transfer_owner` (member
  roles) happens in the same step. Until then the course is read-only.

## 7. Grants and RLS for the new tables

| Table | anon | authenticated (members of the course) | service role |
|---|---|---|---|
| `write_queue` | — | SELECT own course | all |
| `course_committer` | — | — | all |
| `publish_runs` | — | SELECT own course | all |
| `published_files` | — | SELECT own course | all |
| `sources` | — | SELECT own course, **excluding** `storage_key` (column grant) | all |
| `source_fingerprints` | — | — | all |
| `course_invitations` | — | — (only through definers) | all |
| `course_members` | — | SELECT own course | all |
| `typing` | — | INSERT/UPDATE own rows for own courses; SELECT own course | all |
| `approvals` | — | SELECT own course | all |
| `agent_sessions`, `session_events`, `agent_changesets`, `jobs` | — | SELECT own course (events: own course) | all |
| ledger tables (`ledger_accounts`, `credit_lots`, `holds`, `hold_lots`, `ledger_entries`, `credit_grants`, `cohort_members`) | — | SELECT own user account and its lots/entries; owner: the course allowance | all (through definers; entries append-only) |

## 8. Claims (bound to tests)

| Claim | What |
|---|---|
| Q.1 | members can't insert/update/delete `write_queue`; `enqueue_write` sets `actor_id = auth.uid()` and refuses forbidden paths |
| Q.2 | strict order: a `retry` row is never overtaken; terminal rows never block |
| Q.3 | deterministic errors end `refused`; unexpected ones `failed` after 8 attempts; outages retry |
| Q.4 | stale holder after takeover: the trailer scan prevents a second commit (real Postgres + fake GitHub with CAS) |
| Q.5 | forbidden content pushed on GitHub is undone by a front-of-line `system` row; Publish then proceeds |
| Q.6 | drift: one row keyed `public:<P>`; P acknowledged only after it lands; a pending run behind newer public commits is completed |
| Q.7 | `site-build` never moves `gh-pages` for a run that is no longer the latest |
| Q.8 | orphan chapter files are never published |
| Q.9 | `approveAndPublish` requires `approve.plan` |
| Q.10 | the 14-day bound fails rows with text kept, makes the course read-only, cancels Publish |
| Q.11 | repo creation tokens are used only in creation; all other tokens are repo-scoped |
| Q.12 | the column `sources.storage_key` is not readable by `authenticated` |

## 9. Review resolutions (G0 round 3)

| Finding | Resolution |
|---|---|
| H1 a refused drift row blocks Publish forever | §5 step 4: attempt-numbered key; owner chooses try again / discard (download) |
| H2 members can pre-claim idempotency keys | §2.1 unique `(package, kind, key)`; §2.2 prefixed UUID keys for members, system keys only in the `system` kind; repeats returned only to the same kind and actor |
| H3 undo row fails or loops; 'front of line' unbuildable | §2.1 `priority`; §4 one row per head, never re-enqueued, 403/404 deterministic, `.github/` ignored (Actions off) |
| H4 site builds dropped | §5 step 9 build the latest run at start; keep one queued |
| H5 publish guard undefined; approval rows | §5 steps 6–7; `assertPublishWritable` exists in `contract-v3.ts` with tests |
| L depends_on cross-course; job expiry; force-push | §2.1 check; §5 step 10; §4 force-push restore |

**Stop rule:** round 3 found only targeted HIGHs in one new spec, each with a
mechanical fix. These fixes are verified by the G2 closed loop (claims Q.1–Q.12
bound to tests) rather than a fourth spec round.

## 10. Retention of finished rows (2026-11-24, migration 0104)

**Why.** Every row kept its whole `payload` (the texts it carried) for ever. On testing (2026-11-24) `write_queue`
was 591 MB of a 641 MB database on the 500 MB free plan, almost all TOAST of finished rows (done change sets:
236 rows, 550 MB). Production runs on the same plan.

**What a finished row still needs** (reader inventory, every reader of `payload` and `result`):

| Reader | Reads | On finished rows? | Kept by the stub |
|---|---|---|---|
| `committer_next` (0037/0087), `SqlQueueStore.next/nextInBatch/nextOver`, `assets/page.tsx`, `pending-status-map.ts`, `door-c-loop.ts` `pendingRestoreUnder` / `heldWithoutDoorC` | payload | no: open statuses only | — |
| `agent-pending.ts` `someoneTyping` | `payload.files[].path` | rows created in the last 2 minutes only | paths (sync) |
| `queue_insert` (idempotency) | `(package_id, kind, idem_key)` | yes | key untouched |
| a dependent row (`committer_next`) | the dependency's `status` | yes | untouched; and no row an open row depends on is compacted |
| `ownLandedVersionAction` → `ownLandedVersion` (the open editor's own landed version) | `payload.files[].text` of the person's own done sync | yes, seconds after landing (also the offline app later) | `files[].path` + `version` = sha256 of the text sent: the same answer |
| doc page "saved at" fallback (`doc/[...path]/page.tsx`) | `payload->'files' @> [{path}]` on done syncs | yes | paths (sync) |
| `door-c-loop.ts` `doorCKey` | `payload.line` of `system:undo:*` rows, any status | yes | `line` (small top-level values) |
| `door-c-loop.ts` `rewriteLimit` | `payload.snapshot`, rows of the last hour | no (but kept) | `snapshot`, `over` |
| `committer-loop.ts` `raiseBothChanged` | `payload.op` (removeChapter, slug) of done course operations | yes, any age | `op` (a large one: its `op` and `slug`) |
| History (`history-v3.ts`), Door C own commits (`lastOwnCommits`, `door-c-loop.ts`), `course-v3.ts`, upstream (0079/0081/0082), hand-backs (0084/0086, `handout.ts`), suggestions (`sharing/page.tsx`), assistant report (`agent-endpoint.ts`), monitoring (0090–0101), `update-course-package.ts` | `status`, `result`, `last_error`, `planned_shas`, `idem_key`, `finished_at` | yes | untouched |

A finished row (`done`, `refused`, `bounced`, `failed`) never becomes open again: `committer_finish`, `release` and
`hold` change only `processing` rows; the hand-out functions only bounce `queued`/`retry` rows. So no finished payload
is ever replayed. No admin page reads the queue's payload. **Failed rows are kept whole**: §2.4/§2.6 promise their
text back to its author (not built yet), they are rare, and the operator is alerted about each; the function can
compact them after `p_failed_days` days, which the worker does not pass (an owner decision once that download exists).

**How.** `write_queue_compact(p_limit 25, p_done_days 3, p_ended_days 14, p_failed_days null, p_max_bytes 32 MB)`
(service role) replaces, in one transaction, the payload of at most `p_limit` (≤ 200) rows and about `p_max_bytes` of
stored payload (always at least one row) finished more than 3 days (done) or 14 days (refused, bounced) ago, oldest
first, skipping rows locked elsewhere and rows an open row depends on (candidates are chosen without a lock; only the
rows taken are locked, `for update skip locked`), with `write_queue_stub(kind, payload, at)`:

- a payload of 2 KB or less: kept whole, marked `compacted: { v: 1, at, bytes, whole: true, files }`;
- larger: every top-level value of 512 bytes or less (Door C's `line`, `over`, `snapshot`, `summary`, `harness`, …),
  `op` (or `{ op, slug }` when larger), `files` (sync and restore rows: `[{ path, version? }]`, version = sha256 of the
  text, none for a deletion; other kinds: `[]`), and `compacted: { v: 1, at, bytes, whole: false, files }`. A new
  payload field that something reads on finished rows must be added to the stub (and to the table above).

`write_queue.compacted_at` records it; a CHECK keeps a compacted row finished for ever (it can't be claimed, retried
or replayed); the committer also refuses a compacted payload it were ever handed (`processRow`), and never batches
one. Twice = once (the stub of a stub is the stub; compacted rows aren't candidates). The worker's `queue-compact`
schedule (`apps/worker/src/queue-compact-job.ts`, every 10 minutes) calls it at most 4 times per run (while `more`;
a failed call is tried again with half the rows), and logs rows and MB before/after. `result` is kept whole: every key of it is still read (`commits` for ever).

**Space.** Postgres reuses the freed TOAST space for new rows, so the table stays near a few days' volume; giving the
already-used space back to the plan needs one `vacuum full public.write_queue` (owner, runbook §Database size).

Claims QR.1–QR.4 (`docs/claims/v3-foundations.toml`).

## 11. Waking the consumer (2026-12-08, migration 0115)

- **Notify.** An AFTER INSERT trigger on `write_queue` (`write_queue_wake`) sends `pg_notify('alembic_write_queue',
  package_id)`. A trigger, not a change to `queue_insert`: every way in is covered (`queue_insert`, `enqueue_write`, any
  later function inserting directly). NOTIFY is delivered at commit (never a row the worker can't read yet; a rolled-back
  insert sends nothing; identical ones in one transaction are sent once). The payload is the course id only. Additive:
  nothing else reads the channel.
- **Listen.** The background worker keeps ONE listening connection of its own (`apps/worker/src/queue-wake.ts`) and runs
  a committer pass when a notification arrives. LISTEN needs a session: production reaches Postgres through Supabase's
  session pooler (5432), which holds it for the connection's life (the transaction pooler, 6543, can't). Every 60 s the
  worker notifies its own channel through its main pool (`ping:…`, ignored as a wake) and expects to hear it within 15 s;
  unheard, or a listen that fails, the connection is thrown away and opened again (1 s, doubling to 60 s while it
  fails). On every (re)connect one pass runs (changes queued meanwhile).
- **The poll stays** every 3 s as the fallback. **One pass at a time** (`oneAtATime`): the poll and the wakes share it; a
  wake during a pass runs one more pass right after it (the new row may belong to a course the running pass passed).
  The per-course lease (§3) is unchanged, so several workers stay safe.

