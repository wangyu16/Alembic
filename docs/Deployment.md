# Deployment

How Alembic runs today (updated 2026-12-27). The older v0.1 guide (web app on Vercel, a Fly worker) is kept as
history in [archive/Deployment-v0.1.md](archive/Deployment-v0.1.md); Vercel and Fly are no longer used at all, and
both the Vercel project and the Fly app have been deleted.

## Where it runs

| | Production | Testing |
|---|---|---|
| Address | https://alembic.orz.how | https://alembic-test.orz.how |
| Machine | `yu-oracle1`, a self-hosted VM shared with the owner's other services; Alembic runs as its own user with its own rootless Docker | `manyu-oracle1` (Oracle VM) |
| Services (docker compose) | web, worker, AI gateway, fetch proxy, nightly backup | web, worker, AI gateway, fetch proxy |
| Public entry | a Cloudflare tunnel (no open ports) | a Cloudflare tunnel |
| Database and sign-in | its own Supabase project | its own Supabase project |
| Since | the switch on 2026-11-25 | 2026-11 |

Other services: Cloudflare R2 (course sources; production backups in their own bucket), Resend (email), the GitHub
App "Alembic Publisher" (courses live in the educators' own GitHub repositories), and instabox machines for assistant
jobs (one for testing, one for production).

What each service does:

- **web** (`apps/web`): the Next.js app, built as a standalone server.
- **worker** (`apps/worker`): the write-queue committer, website builds and publishing, and the scheduled jobs.
- **gateway** (`apps/gateway`): the AI gateway; meters every AI call against the credit ledger. Reachable only from
  the other containers.
- **fetch proxy** (`apps/fetch-proxy`): the course assistant's only way to read web pages.
- **backup** (`apps/backup`, production only): nightly encrypted database dump to R2, plus the restore drill.

## Deploying

Each service has a deploy script for each place. Run them from the Mac; they build locally and send the result to the
VM. Every script supports `--dry-run`.

```bash
apps/web/scripts/deploy-testing.sh          apps/web/scripts/deploy-production.sh
apps/worker/scripts/deploy-testing.sh       apps/worker/scripts/deploy-production.sh
apps/gateway/scripts/deploy-testing.sh      apps/gateway/scripts/deploy-production.sh
apps/fetch-proxy/scripts/deploy-testing.sh  apps/fetch-proxy/scripts/deploy-production.sh
                                            apps/backup/scripts/deploy-production.sh
```

- The testing scripts read `~/alembic-testing.env` through `ops/testing/guard.sh`; the production scripts read
  `~/alembic-production.env` through `ops/production/guard.sh`. Each guard refuses the other place's database,
  machine and keys, so a testing deploy can never reach production and the other way round.
- **Migrations first.** Every deploy script checks that each file in `supabase/migrations/` is recorded in the target
  database and refuses otherwise (the migration guard; runbook §Deploying: migrations first). Migrations are applied
  by hand in the Supabase SQL editor. Today both databases have every migration through `0116`.
- Feature flags are set in the env files. Production has `ALEMBIC_ASSISTANT_CONVERSATIONS` on; the semester item
  editors (`ALEMBIC_TERM_FORMS`) are on testing only.

The full production procedure (env file, guard, shared-machine setup, backups, restore drill, rebuilding the VM) is
in [runbooks/production.md](runbooks/production.md). The plan it came from is
[specs/v3/production-hosting-plan.md](specs/v3/production-hosting-plan.md).

## Running locally

See [LocalSetup.md](LocalSetup.md).
