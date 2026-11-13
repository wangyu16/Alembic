# Monitoring (C9, provider-independent part) — mini-spec

**Status:** built 2026-11-13 (migration 0090, not yet applied). Sentry (errors) and the choice of uptime service are
the provider-dependent part of C9 (production-hosting-plan.md, Monitoring row) and are not here.

**Why.** On testing the VM's Docker network went down: worker, gateway and web lost DNS and nobody was told until the
owner noticed. Slow failures (save queue backing up, GitHub pushes failing, AI charges not recorded, Publish failing,
assistant jobs stuck, credit holds the sweep missed) were visible only in logs.

## 1. Pieces

| Piece | Where |
|---|---|
| `worker_heartbeats` (one row per worker, `last_seen`), `monitor_alerts` (episodes) | `supabase/migrations/0090_v3_monitoring.sql` |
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
| `github_pushes` | `github_events` with `last_error`, still unprocessed or given up within the hour | 1 | 5 |
| `ai_charges` | `gateway_usage` not `captured`: oldest age | 15 min | 1 h |
| `publish` | `publish_requests` `failed` in 24 h | 1 | 3 |
| `assistant_jobs` | `agent_jobs` `running` started > 45 min ago (limit 30 + 5) | any | oldest started 3 h ago |
| `credit_holds` | open `holds` the orphan sweep should have released (same last-activity rule as `ledger_sweep_orphans`, + 15 min slack) | any | oldest idle 6 h |

A course waiting behind a row in back-off is not "waiting": only due rows count, so one disconnected course does not
turn the queue red for two weeks.

## 3. Who is told, and how

- **Operators** = `profiles.is_admin` (the flag `requireAdmin` checks), their sign-in email, not suspended. No
  address is configured anywhere else.
- **Once per episode.** Red with no open episode opens one (one "needs attention" email); green closes it (one "back
  to normal" email). Amber neither opens nor closes. An episode that ended before anyone was told gets no "recovered".
  `monitor_record` runs under an advisory lock, and each email has an idempotency key `monitor:<id>:<change>:<to>`,
  so two workers never double-send. A failed send stays owed and is retried at the next check.
- **Database unreachable from the worker** (3 checks running): one email to the operators last known, one when it
  answers again (in-memory; needs email to still work).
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

## 5. Owner set-up

- Apply 0090; deploy worker and web.
- Point an outside uptime checker (any: UptimeRobot, Better Stack, a Fly/Cloudflare health check) at
  `https://<site>/api/health`, every 1–5 min, alerting on non-200.
- Email needs `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL` on the worker (already used by the Needs-you email); without
  them episodes are still recorded and shown on `/admin/health`.
