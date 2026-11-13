# Monitoring (C9, provider-independent part) — mini-spec

**Status:** built 2026-11-13, audit round 1 fixed the same day (migration 0090, not yet applied). Sentry (errors) and the choice of uptime service are
the provider-dependent part of C9 (production-hosting-plan.md, Monitoring row) and are not here.

**Why.** On testing the VM's Docker network went down: worker, gateway and web lost DNS and nobody was told until the
owner noticed. Slow failures (save queue backing up, GitHub pushes failing, AI charges not recorded, Publish failing,
assistant jobs stuck, credit holds the sweep missed) were visible only in logs.

## 1. Pieces

| Piece | Where |
|---|---|
| `worker_heartbeats` (one row per worker, `last_seen`), `monitor_alerts` (episodes) | `supabase/migrations/0090_v3_monitoring.sql`; `monitor_signals` redefined after the ledger's 0091 in `0092_v3_monitoring_release_after.sql` |
| `monitor_signals()`, `monitor_record()`, `monitor_mark_notified()`, `monitor_operators()`, `monitor_liveness()`, `monitor_heartbeat()` — SECURITY DEFINER, `search_path = ''`, service role only | same |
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
| `github_pushes` | `github_events` that failed for their own reasons (`last_error`, `attempts > 0`): still unprocessed, or given up (attempts ≥ Door C's `MAX_EVENT_ATTEMPTS` = 10) within the hour. A push that went through in the end, or failed only on GitHub's side (attempts 0), never counts | 1 | 5 |
| `ai_charges` | `gateway_usage` not `captured`: oldest age | 15 min | 1 h |
| `publish` | `publish_requests` `failed` in 24 h, except those GitHub's rate limit stopped (`outcome.rateLimited`) | 1 | 3 |
| `assistant_jobs` | `agent_jobs` `running` started > 45 min ago (limit 30 + 5), except while their sandbox rests (`rest_started_at`: the clock moves on when the rest ends) | any | oldest started 3 h ago |
| `credit_holds` | open `holds` the orphan sweep should have released (same last-activity rule as `ledger_sweep_orphans`, + 15 min slack; a hold whose `release_after` (0091, try mode) is ahead is skipped, and its slack counts from `release_after`) | any | oldest idle 6 h |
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
  `monitor:<id>:<change>:<to>`, so two workers never double-send and a resend is safe. A send counts only when every
  operator's email went; otherwise it stays owed and is retried at the next check.
- **Flapping.** A signal red again within 30 minutes of a close the operators were told of opens an episode at once
  (recorded, shown on `/admin/health`) but its email waits until those 30 minutes are over; if it ended by then, no
  email at all.
- **Database unreachable from the worker** (3 checks running with no answer: a network failure, a timeout, or the API
  answering 502/503/504): one email to the operators last known, one when it answers again. The episode's id is the
  first failure's time and its end is pinned at the first check that reached the database again, however late the
  email goes. In memory only: **a worker restarted while the database is down knows no operators and sends
  nothing** (the outside checker on `/api/health` covers that).
- **The health check itself.** A query the database answers with an error (a 4xx/500, e.g. a broken function) is
  logged and recorded as the red signal `monitor` ("The health check itself"), emailed like any other; it never counts
  toward the database email.
- **A dead worker** (crashed, stopped, its container gone) sends nothing about itself: the other workers' health
  checks see its heartbeat age, but with one worker only the **outside checker on `/api/health`** (503 after 10
  minutes without a heartbeat) catches it.
- **Whole server down** (the testing outage): nothing on the server can send. An **outside uptime checker** polls
  `GET /api/health`: `200 {ok:true, db:true, worker_age_s}` when fine; `503` when the database doesn't answer within
  5 s or the worker hasn't been seen for 10 min (or never). Public, no other detail, `Cache-Control: no-store`.

## 4. Claims (bound to tests)

| Claim | What | Test |
|---|---|---|
| C9.1 | Evaluation is pure and matches §2's thresholds at each boundary; never-seen worker is red | `packages/notify/src/monitor.test.ts` |
| C9.2 | `monitor_signals` computes each signal from the real tables (due-head queue age, failing pushes, pending captures, failed publishes, overdue agent jobs, missed holds, heartbeat age) | `apps/web/src/lib/monitoring.sql.test.ts` |
| C9.3 | Episodes: red opens once, amber keeps it, green closes it; owed emails are returned until marked; an unseen episode gets no "recovered" | same |
| C9.4 | Only the service role can call the functions or read the tables; operators are `is_admin` with an address, not suspended | same |
| C9.5 | The health schedule sends exactly one email per operator when an episode opens and one when it closes, marks them told, and retries a failed send | `apps/worker/src/monitor-job.test.ts` |
| C9.6 | Database unreachable 3 checks running: one email, one on recovery, none before | same |
| C9.7 | `/api/health`: 200 when the database answers and the worker is fresh; 503 when the database fails/times out or the worker is stale/never seen; `no-store`; only `{ok, db, worker_age_s}` | `apps/web/src/app/api/health/route.test.ts` |
| C9.8 | `/admin/health` passes the admin gate before any read | `apps/web/src/app/admin/health/page.test.ts` |
| C9.9 | `github_pushes` counts only real failures: not a push that went through in the end, nor one failing only on GitHub's side; the give-up count is Door C's | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.10 | A Publish GitHub's rate limit stopped is marked `rateLimited` and not counted | `monitoring.sql.test.ts`, `apps/worker/src/publish-loop.test.ts` |
| C9.11 | Below red (amber) closes an episode | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.12 | At size, the holds and pushes signals use indexes from the open holds and failing pushes (no sequential scan of ledger_entries, ai_jobs, holds, github_events) | `monitoring.sql.test.ts` |
| C9.13 | A query error is the `monitor` signal, not "database unreachable"; only no answer or 502/503/504 counts as unreachable | `monitor-job.test.ts`, `packages/notify/src/monitor.test.ts` |
| C9.14 | An "opened" email attempted but not marked told is still followed by one "back to normal" | `monitoring.sql.test.ts`, `monitor-job.test.ts` |
| C9.15 | Flapping: red again within 30 min of a told close is recorded but emailed only if still open after them | `monitoring.sql.test.ts` |
| C9.16 | A send counts only when every operator got it; the rest are retried with the same idempotency key | `monitor-job.test.ts` |
| C9.17 | The database episode has one id (first failure) and its end pinned at the first answer | `monitor-job.test.ts` |
| C9.18 | A running assistant job whose sandbox rests isn't overdue | `monitoring.sql.test.ts` |
| C9.19 | A hold kept open until `release_after` isn't missed before it; its slack counts from it (0092) | `monitoring.sql.test.ts` |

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

