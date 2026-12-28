# Monitoring (C9, provider-independent part) — mini-spec

**Status:** built 2026-11-13, audit rounds 1 and 2 fixed the same day (migrations 0090 and 0092, not yet applied; *note 2026-12-27: since applied on testing and production*). Sentry (errors) and the choice of uptime service are
the provider-dependent part of C9 (production-hosting-plan.md, Monitoring row) and are not here.

**Why.** On testing the VM's Docker network went down: worker, gateway and web lost DNS and nobody was told until the
owner noticed. Slow failures (save queue backing up, GitHub pushes failing, AI charges not recorded, Publish failing,
assistant jobs stuck, credit holds the sweep missed) were visible only in logs.

## 1. Pieces

| Piece | Where |
|---|---|
| `worker_heartbeats` (one row per worker, `last_seen`), `monitor_alerts` (episodes) | `supabase/migrations/0090_v3_monitoring.sql`; `monitor_signals` redefined after the ledger's 0091 in `0092_v3_monitoring_release_after.sql` |
| `monitor_signals()`, `monitor_record()`, `monitor_mark_notified()`, `monitor_mark_told()`, `monitor_operators()`, `monitor_liveness()`, `monitor_heartbeat()` — SECURITY DEFINER, `search_path = ''`, service role only | same |
| Thresholds, evaluation (pure), operator emails | `packages/notify/src/monitor.ts` |
| Schedules `heartbeat` (1 min) and `health` (2 min) | `apps/worker/src/monitor-job.ts`, registered in `background.ts` |
| `GET /api/health` (public, for an outside checker) | `apps/web/src/app/api/health/route.ts` |
| `/admin/health` (operator page) | `apps/web/src/app/admin/health/page.tsx` |

## 2. Signals and thresholds

A value at or above amber is amber, at or above red is red; otherwise green.

| Signal | Computed from | Amber | Red |
|---|---|---|---|
| `worker` | newest `worker_heartbeats.last_seen` | 3 min | 10 min, or never seen |
| `save_queue` | each course's first unfinished `write_queue` row (priority desc, seq) that is due (`next_attempt_at <= now()`): time since due | 5 min | 30 min |
| `save_failed` | `write_queue` rows that ended `failed` (the committer gave up) in 24 h | 1 | 3 (one is one course's problem; several in a day point at Alembic) |
| `github_pushes` | `github_events` that failed for their own reasons (`last_error`, `attempts > 0`): still unprocessed, or given up (attempts ≥ Door C's `MAX_EVENT_ATTEMPTS` = 10) within the hour. A push that went through in the end, or failed only on GitHub's side (attempts 0), never counts | 1 | 5 |
| `ai_charges` | `gateway_usage` not `captured`: oldest age | 15 min | 1 h |
| `publish` | `publish_requests` `failed` in 24 h, except those GitHub's rate limit stopped (`outcome.rateLimited`) or GitHub failed on its side (a 5xx, `outcome.githubSide`, as Door C counts pushes) | 1 | 3 |
| `assistant_jobs` | `agent_jobs` `running` started > 45 min ago (limit 30 + 5), except while their sandbox rests (`rest_started_at` set and `resting_until` later than 15 min ago: the clock moves on when the rest ends; a rest left uncleared long past its wake time excuses nothing) | any | oldest started 3 h ago |
| `assistant_waiting` | `agent_jobs` `starting` (waiting to start): the oldest's wait | 40 min (past one job's whole run: a full sandbox has turned over) | 2 h 15 min (past the orchestrator's longest wait for a resting sandbox, `REST_LIMITS.waitMs` 2 h, + 15 min) |
| `credit_holds` | open `holds` the orphan sweep should have released (same last-activity rule as `ledger_sweep_orphans`, + 15 min slack; a hold whose `release_after` (0091, try mode) is ahead is skipped, and its slack counts from `release_after`) | any | oldest idle 6 h |
| `ledger` | rows in the ledger's `ledger_problems` (0091: things it couldn't do on its own, e.g. a month-end run; shown on `/admin/credit`); from 0092 | — | any |
| `monitor` | the health check's own query failed although the database answered (worker-side, §3) | — | the query failed |

Cost: the signals start from small sets by index (`holds_open`, `ledger_entries_job_at`, `github_events_failing`); at
100k holds / 400k ledger entries `monitor_signals` takes ~36 ms (was ~1.3 s).

A course waiting behind a row in back-off is not "waiting": only due rows count, so one disconnected course does not
turn the queue red for two weeks.

## 3. Who is told, and how

- **Operators** = `profiles.is_admin` (the flag `requireAdmin` checks), their sign-in email, not suspended. No
  address is configured anywhere else.
- **Once per episode.** An episode is the time a signal is red: red with no open episode opens one (one "needs
  attention" email); amber or green closes it (one "back to normal" email). The worker marks an "opened" email
  *attempted* before sending it; an episode that ended before any "opened" email was attempted gets no "recovered",
  one whose "opened" was attempted always gets its "back to normal" (even when the send was never confirmed told).
  `monitor_record` and the attempt mark run under one advisory lock, and each email has an idempotency key
  `monitor:<id>:<change>:<to>`, so two workers never double-send and a resend is safe. Who was told is kept per
  change and operator (`open_told` / `close_told`, `monitor_mark_told`): a retry goes only to those not yet told. A
  change counts as sent when every operator has it; an operator whose email keeps failing 24 h after the change was
  owed (the "opened" email's first attempt, or the episode's end) is given up on for that change, and logged.
- **Flapping.** A signal red again within 30 minutes of the close of an episode whose "opened" email was attempted
  (told or not) opens an episode at once (recorded, shown on `/admin/health`) but its email waits until those 30
  minutes are over; if it ended by then, no email at all.
- **Database unreachable from the worker** (3 checks running with no answer: a network failure, a timeout, or the API
  answering 502/503/504): one email to the operators last known, one when it answers again. The episode's id is the
  first failure's time and its end is pinned at the first check that reached the database again, however late the
  email goes. Down again before that end was told to anyone, the same episode goes on; once its "back to normal" went
  to any operator, a new outage is a new episode (new id), so an email key never carries two bodies. In memory only:
  **a worker restarted while the database is down knows no operators and sends nothing** (the outside checker on
  `/api/health` covers that).
- **The health check itself.** A query the database answers with an error (a 4xx/500, e.g. a broken function) is
  logged and recorded as the red signal `monitor` ("The health check itself"), emailed like any other; it never counts
  toward the database email. When `monitor_record` itself fails with such an error (a wrong key: 401 on every call,
  403, 404, 500), nothing can be recorded: the worker keeps a `monitor` episode in memory exactly like the database
  one (3 checks running → one email to the operators last known; recording again → one "back to normal"). If it
  records again while its numbers still fail, the database's own `monitor` episode takes over: its "needs attention"
  is marked told without a second email, and its end is emailed as usual.
- **A dead worker** (crashed, stopped, its container gone) sends nothing about itself: the other workers' health
  checks see its heartbeat age, but with one worker only the **outside checker on `/api/health`** (503 after 10
  minutes without a heartbeat) catches it.
- **Whole server down** (the testing outage): nothing on the server can send. An **outside uptime checker** polls
  `GET /api/health`: `200 {ok:true, db:true, web_db, worker_age_s}` when fine; `503` when the database doesn't answer within
  5 s, the web's own direct database connection fails, or the worker hasn't been seen for 10 min (or never). Public, no
  other detail, `Cache-Control: no-store`.
- **The web's direct database connection** (`apps/web/src/lib/db.ts`, `DATABASE_URL`, the v3 save path) is a second
  way in, separate from the REST API that `db` checks: on testing it once failed ("too many authentication failures"
  at the pooler) while `/api/health` stayed green. `web_db` is the result of a `select 1` on it with a 3 s timeout:
  `true`, `false` (error or timeout: 503), or `null` where `DATABASE_URL` isn't set (not checked, no effect on `ok`).
  The error text is never returned. Added 2026-11-15.

## 4. Claims (bound to tests)

| Claim | What | Test |
|---|---|---|
| C9.1 | Evaluation is pure and matches §2's thresholds at each boundary; never-seen worker is red | `packages/notify/src/monitor.test.ts` |
| C9.2 | `monitor_signals` computes each signal from the real tables (due-head queue age, failing pushes, pending captures, failed publishes, overdue agent jobs, missed holds, heartbeat age) | `apps/web/src/lib/monitoring.sql.test.ts` |
| C9.3 | Episodes: red opens once, amber keeps it, green closes it; owed emails are returned until marked; an unseen episode gets no "recovered" | same |
| C9.4 | Only the service role can call the functions or read the tables; operators are `is_admin` with an address, not suspended | same |
| C9.5 | The health schedule sends exactly one email per operator when an episode opens and one when it closes, marks them told, and retries a failed send | `apps/worker/src/monitor-job.test.ts` |
| C9.6 | Database unreachable 3 checks running: one email, one on recovery, none before | same |
| C9.7 | `/api/health`: 200 when the database answers and the worker is fresh; 503 when the database fails/times out, the web's direct connection (`web_db`, where `DATABASE_URL` is set) fails/times out, or the worker is stale/never seen; `no-store`; only `{ok, db, web_db, worker_age_s}` | `apps/web/src/app/api/health/route.test.ts` |
| C9.8 | `/admin/health` passes the admin gate before any read | `apps/web/src/app/admin/health/page.test.ts` |
| C9.9 | `github_pushes` counts only real failures: not a push that went through in the end, nor one failing only on GitHub's side; the give-up count is Door C's | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.10 | A Publish GitHub's rate limit stopped is marked `rateLimited`, one GitHub failed on its side (5xx) `githubSide`; neither is counted | `monitoring.sql.test.ts`, `apps/worker/src/publish-loop.test.ts` |
| C9.11 | Below red (amber) closes an episode | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.12 | At size, the holds and pushes signals use indexes from the open holds and failing pushes (no sequential scan of ledger_entries, ai_jobs, holds, github_events) | `monitoring.sql.test.ts` |
| C9.13 | A query error is the `monitor` signal, not "database unreachable"; only no answer or 502/503/504 counts as unreachable | `monitor-job.test.ts`, `packages/notify/src/monitor.test.ts` |
| C9.14 | An "opened" email attempted but not marked told is still followed by one "back to normal" | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.15 | Flapping: red again within 30 min of the close of an episode whose "opened" was attempted is recorded but emailed only if still open after them | `monitoring.sql.test.ts` |
| C9.16 | A send counts only when every operator got it; only those not yet told are retried, with the same idempotency key | `monitor-job.test.ts` |
| C9.17 | The database episode has one id (first failure) and its end pinned at the first answer | `monitor-job.test.ts` |
| C9.18 | A running assistant job whose sandbox rests isn't overdue, only while the rest is current (wake time later than 15 min ago) | `monitoring.sql.test.ts` |
| C9.19 | A hold kept open until `release_after` isn't missed before it; its slack counts from it (0092) | `monitoring.sql.test.ts` |
| C9.20 | Failed saves in 24 h, the oldest request waiting to start, and `ledger_problems` rows are signals at §2's thresholds; absent keys (0090 alone) are green | `monitoring.sql.test.ts`, `packages/notify/src/monitor.test.ts` |
| C9.21 | `monitor_record` failing with any non-unreachable error: an in-memory `monitor` episode, one email after 3, one on recovery; handed over to the database's episode without a second email | `monitor-job.test.ts` |
| C9.22 | Told is kept per recipient: a refused address doesn't re-send the others; it is given up on (logged) 24 h after the change was owed, database and in-memory episodes alike | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.23 | An in-memory episode down again after its "back to normal" went to anyone is a new episode: every email key carries one body | `monitor-job.test.ts` |

## 5. Owner set-up

- Apply 0090, then (after the ledger's 0091) 0092; deploy worker and web.
- Point an outside uptime checker (any: UptimeRobot, Better Stack, a Fly/Cloudflare health check) at
  `https://<site>/api/health`, every 1–5 min, alerting on non-200.
- Email needs `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL` on the worker (already used by the Needs-you email); without
  them episodes are still recorded and shown on `/admin/health`.

## Round entry — audit round 1 (2026-11-13)

Independent audit of eef9e4a (probes `/tmp/monitor-audit/probe*.test.ts`). Findings and fixes (0090 edited in place,
never applied):

- **M1** `github_pushes` counted pushes that went through (Door C leaves `last_error` with attempts 0 on GitHub's
  errors and never clears it): now `attempts > 0` and, once processed, only given up (attempts ≥ 10). Door C
  unchanged except exporting `MAX_EVENT_ATTEMPTS`. C9.9.
- **M2** `credit_holds` scanned `ledger_entries` per open hold (100k holds / 400k entries: 1.29 s; the plan seq-scanned
  ai_jobs and ledger_entries ×5). Now starts from `holds_open`, a pk probe per job, and a backward index-only scan on
  `ledger_entries_job_at` for the last entry: 36 ms (execution 1.3 ms). The same index takes `ledger_sweep_orphans`
  from 1.31 s to 7 ms in that probe. C9.12.
- **M3** "back to normal" lost when the "opened" was sent but not marked: `open_attempted_at`, set (`monitor_mark_notified(…,
  'attempted')`, under the record lock, returning the ids still open) before sending; an attempted episode always owes
  its close. C9.14.
- **M4** episodes closed only at green: amber closes too. Publish failures from GitHub's rate limit carry
  `outcome.rateLimited` and are excluded. C9.10, C9.11.
- **L1** flapping: `notify_after` = last told close + 30 min. C9.15.
- **L2** `mailAll` succeeded when one operator was mailed: now all. C9.16.
- **L3** database email: id from the first failure, end pinned at the first answer; the restart-while-down residual is
  stated in §3. C9.17.
- **L4** a dead worker is caught only by the outside checker: stated in §3.
- **L5** jobs whose sandbox rests excluded from `assistant_jobs`. C9.18.
- **L6** partial index `github_events_failing`. C9.12.
- **Ledger 0091** (coordinator, from the ledger fixer's 7700157): try-mode holds stay open until `holds.release_after`;
  0092 (after 0091) redefines `monitor_signals` to skip them until then and count the slack from it. C9.19.
- **L7** a query error vs an unreachable database (`RpcHttpError` status; 502/503/504 or no answer = unreachable):
  query errors are the `monitor` signal. C9.13.

## Round entry — audit round 2 (2026-11-13)

Independent audit of f74f1b5 (probes `/tmp/monitor-audit2/probe.test.ts`, `w1.wtest.ts`, `log.txt`). 0090 and 0092 edited
in place again (never applied); 0092 stays the final `monitor_signals` (after the ledger's 0091). Each finding's test
failed before the fix (except LOW-6, a wording fix).

- **MEDIUM-1** `monitor_signals` failing and then `monitor_record` failing with a non-unreachable error (401/403/404/500)
  recorded and emailed nothing, and reset the database-failure count (probe L7: a wrong key, 0 emails). Any such
  `monitor_record` failure now runs an in-memory `monitor` episode to the operators last known, like the database one;
  recording again hands it over to the database's episode without a second email. C9.21.
- **LOW-1** a database episode reopened after a partly sent close kept its id, so the close went again under the same
  key with another body (Resend 409; probe L3). Once any close was sent, a new outage is a new episode. C9.23.
- **LOW-2** a permanently refused address kept every episode owed and re-sent the others each check. Told is kept per
  recipient (`open_told` / `close_told`, `monitor_mark_told`; in memory for the in-memory episodes); a recipient is
  given up on 24 h after the change was owed, logged. C9.16, C9.22.
- **LOW-3** a rest left uncleared (the orchestrator died mid-rest) excused its sandbox's jobs for ever: only while
  `resting_until > now() - 15 min`. C9.18.
- **LOW-4** new signals `save_failed` (amber 1, red 3 in 24 h), `assistant_waiting` (oldest `starting`, amber 40 min,
  red 2 h 15 min) and `ledger` (any `ledger_problems` row is red; 0092 only, since the table is 0091's). Index
  `write_queue_failed`. C9.20.
- **LOW-5** a Publish GitHub failed on its side (5xx) is marked `githubSide` and not counted, as Door C counts pushes
  (network errors still count: they may be Alembic's own). C9.10.
- **LOW-6** §3's flapping wait reworded to what the code does: it counts from the close of an episode whose "opened"
  was attempted, told or not (probe M3/L1, path B). C9.15.
- Probes T2a/T2b/T2c and M2 (one-transaction apply, grants and `search_path`, 0092 needing 0091, holds signal at size
  with `release_after`): as intended; covered by C9.4, C9.12, C9.19.
