# Production runbook (S6 minimal-cost setup)

The plan behind this: [production-hosting-plan.md §Start: minimal cost](../specs/v3/production-hosting-plan.md)
(approved by the owner 2026-11-21). Production mirrors testing: one Oracle Always Free VM runs **web, worker,
gateway, fetch proxy** in docker compose behind a **Cloudflare tunnel**; the database and sign-in are the existing
**Supabase production project (free plan)**; files are on **R2** (bucket `alembic-sources`); **backups** go to their own
R2 bucket (`alembic-backups`); AI is on the owner's **Anthropic credit** (Console spend limit just under $400/month);
assistant jobs run on a **second free instabox account** made for production at the switch.

Nothing here has been run against production yet: the owner creates the resources first (plan §Owner checklist).

## What's where

| Place | Holds |
|---|---|
| **The Mac** | `~/alembic-production.env` (mode 600; every setting and secret, the only copy besides the services themselves), `~/alembic-production-app.pem` (the GitHub App's private key), `~/.ssh/alembic_production_ed25519` (SSH to the VM), this repo with the deploy scripts. The **age private key** for backups is in the password manager, copied to a file only for a restore drill. |
| **The production VM** | `~/alembic-production/`: `.production-ref` (marker), `compose.yaml`, `web/ worker/ gateway/ fetch-proxy/ backup/` (bundles), `*.env` (written by the deploy scripts, mode 600), `gateway-data/` (the gateway's unrecorded-usage journal, the only file made on the VM; copied to R2 every night), `backup-work/` (scratch, empty between runs). systemd: `alembic-backup.timer`. Nothing on it is unique: everything can be rebuilt from the Mac. |
| **Supabase** | the database (incl. `auth`), sign-in. No backups on the free plan: ours are below. |
| **R2** | `alembic-sources` (course sources), `alembic-backups` (`db/<stamp>.dump.age`, `journal/<stamp>.jsonl.age`, `keep/` for permanent records). |
| **GitHub** | the courses (the permanent store), the App. |

## The guard (why a production script can't hit testing, and the other way round)

- `ops/production/guard.sh` holds **`PRODUCTION_REF`**: the production Supabase project's ref, **filled in by the owner**
  (not a secret). Until it is filled in, every production script refuses.
- Every production script sources the guard first. It refuses unless: the env file exists and is mode 600; it never
  mentions the testing ref (`whbhiqnzknxnaxlulqga`) or `alembic-test.orz.how`, even in a comment; `SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_URL` are exactly `https://<PRODUCTION_REF>.supabase.co`; every database address names the
  production ref; `VM_HOST` is set and is not the testing VM (it compares with the `VM_HOST` line of
  `~/alembic-testing.env`, the only line it reads there); the SSH key is not the testing key.
- On the VM, every remote command first checks `~/alembic-production/.production-ref` equals `PRODUCTION_REF` (written
  by `bootstrap-vm.sh`), so a deploy can't land on a machine not set up as this production.
- The backup container checks again: its database address must name `BACKUP_EXPECTED_REF` and never the testing ref.
- The testing scripts are unchanged and keep their own guard (they refuse anything but the testing project).
- Every production script has `--dry-run`: the guard runs, then it prints what it would do (env files by **name**
  only, never values) and stops before building or connecting.

## `~/alembic-production.env`

Same names as `~/alembic-testing.env` (the web gets every name in the file except the deploy's, the backup's, the
tunnel's and the AI key), plus:

| Name | What |
|---|---|
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` | `https://<PRODUCTION_REF>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY` | the production project's keys |
| `DATABASE_URL_POOLER` | transaction pooler (6543), `postgres.<ref>` user: web, worker, gateway |
| `FETCH_PROXY_DATABASE_URL` | the `alembic_fetch_proxy` role's pooler address (migration 0098's OWNER STEP) |
| `BACKUP_DATABASE_URL` | **session** pooler (port **5432**), `postgres.<ref>` user: pg_dump needs a session; the free plan's direct host is IPv6-only |
| `NEXT_PUBLIC_APP_URL`, `APP_URL` | `https://alembic.orz.how` (or the temporary hostname before the switch) |
| `VM_HOST`, `VM_USER` | the production VM; `PROD_SSH_KEY` if not `~/.ssh/alembic_production_ed25519` |
| `CLOUDFLARE_TUNNEL_TOKEN` | the production tunnel's token |
| `ANTHROPIC_API_KEY` | the production key (gateway; the worker's own AI calls) |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET=alembic-sources` | sources |
| `BACKUP_R2_ACCOUNT_ID`, `BACKUP_S3_BUCKET=alembic-backups`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | the backups bucket's **own** token (Object Read & Write on that bucket only) |
| `BACKUP_READ_ACCESS_KEY_ID`, `BACKUP_READ_SECRET_ACCESS_KEY` | optional: a read-only token for the drill |
| `BACKUP_AGE_RECIPIENT` | the age **public** key (`age1…`) |
| `BACKUP_PG_MAJOR` | the server's Postgres major version (default 17; check Supabase → Settings → Infrastructure) |
| `INSTABOX_API_KEY`, `INSTABOX_SANDBOX_ID`, `ALEMBIC_AGENT_*`, … | the production instabox (second free account) and the assistant's settings, passed to the worker when present |
| `GITHUB_APP_*`, `GITHUB_TEMPLATE_OWNER`, `GITHUB_*_TEMPLATE`, `GITHUB_WEBHOOK_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `ACTION_LINK_SECRET`, `RATE_LIMIT_SECRET`, `VAPID_*`, … | as testing, production values |

Compare names with testing before the first deploy: `ssh <testing> "cut -d= -f1 ~/alembic-testing/web.env"` against
`apps/web/scripts/deploy-production.sh --dry-run`.

## Backup key (once)

age, because it is one small key pair, no keyring, and a standard file format: `age-keygen -o alembic-backup.agekey`
(or the TypeScript `age-encryption` package the scripts use; the format is the same). Put the **public** key line
(`age1…`) in the env file as `BACKUP_AGE_RECIPIENT`; keep the file with the `AGE-SECRET-KEY-1…` line **only** in the
password manager. Losing it makes every backup unreadable; the VM never sees it.

## Rebuild the VM from scratch (target: under an hour)

1. Oracle: create an Always Free A1 VM (Ubuntu 24.04, ~2 OCPU / 12 GB), add `~/.ssh/alembic_production_ed25519.pub`,
   note its address → `VM_HOST`, `VM_USER=ubuntu` in the env file. (The VM needs no open inbound port: the tunnel
   dials out.)
2. `ops/production/bootstrap-vm.sh --dry-run`, then without `--dry-run`: installs Docker, writes the marker, the base
   `compose.yaml` (web + tunnel) and `tunnel.env`, starts the tunnel.
3. Deploy, in this order (each prints its own check):
   1. `apps/gateway/scripts/deploy-production.sh`
   2. `apps/fetch-proxy/scripts/deploy-production.sh`
   3. `apps/worker/scripts/deploy-production.sh`
   4. `apps/web/scripts/deploy-production.sh`
   5. `apps/backup/scripts/deploy-production.sh --run-now` (installs the nightly timer and takes a backup now)
4. Check: `https://alembic.orz.how/api/health` answers 200; `/admin/health` all green, "Backup age" a few minutes.
5. If the old VM still exists: stop its compose project (`sudo docker compose down` in `~/alembic-production`) so two
   workers never run at once, then delete it. The gateway journal from the old VM: the newest
   `journal/<stamp>.jsonl.age` in R2 (lines still unrecorded are replayed, idempotently, when the gateway starts with them in
   `gateway-data/unrecorded-usage.jsonl`).

## The switch (S8), from the plan

1. Owner creates the accounts and resources (plan §Owner checklist), fills in `PRODUCTION_REF` in
   `ops/production/guard.sh`, writes `~/alembic-production.env`.
2. Scripts: built (this runbook).
3. VM up (above), first on a temporary hostname (e.g. `alembic-next.orz.how` as the tunnel's public hostname), against
   **a copy**: dump today's production database, restore it into a throwaway Postgres on the VM, run the A1 reset (v3
   schema keeping accounts) on the copy to rehearse it. First backup taken, first restore drill passed (below).
4. Gate G9 on testing (full blind round as a new visitor and a new educator); the owner picks the date.
5. Cut-over window (A1): final dump of the old production database → upload as `keep/old-production-final-<date>.dump.age`
   (retention never touches `keep/`) → stop the Vercel deployment's writes → reset the production schema keeping
   accounts, apply the v3 migrations (0101 included) → deploy against the real project → GitHub App: v3 permissions,
   webhook URL and secret → Cloudflare: `alembic.orz.how` from the Vercel CNAME to the production tunnel's public
   hostname → smoke test: sign in, create, save, publish, open the site, run one assistant job (production instabox).
6. Move the courses in (A14).
7. After: uptime checker on `/api/health`; the first nightly backup in R2 and "Backup age" green; monitoring emails
   reach the owner; Vercel and the Fly worker stopped (two weeks' rollback = restore the final dump + point DNS back),
   then deleted.

## Backups

- **What:** every night at 03:17 UTC (+ up to 10 min; a missed night runs at boot) the `alembic-backup` systemd timer
  runs the `backup` compose service (image `alembic-backup:pg<major>`: node 22 + the PostgreSQL client; read-only, no
  capabilities, the VM user): `pg_dump --format=custom` of the whole database (auth included), read back with
  `pg_restore --list`, encrypted with the age public key, uploaded as `db/<stamp>.dump.age` (stored size checked), the
  gateway journal as `journal/<stamp>.jsonl.age`, then retention, then `backup_record` (migration 0101).
- **Retention:** 30 daily (the newest backup of each of the 30 newest days that have one) + 12 monthly (the oldest of
  each of the 12 newest months). Done by the job itself (`apps/backup/src/retention.ts`), so no R2 lifecycle rule is
  needed. It deletes only `db/…` and `journal/…` objects that follow the pattern, never `keep/`, and nothing at all if
  the run just made wouldn't be kept. Optional hardening: an R2 bucket lock rule on `db/` for 7 days (a stolen VM token
  then can't wipe the recent ones; retention never deletes anything that young).
- **Seen on `/admin/health`:** "Backup age": amber after 26 h without a good backup (or when the latest try failed),
  red after 50 h (red emails the operators). Production's web and worker get `ALEMBIC_BACKUPS_EXPECTED=1`, so "never
  backed up" is red there; on testing (no backup job) the line says "not set up on this server".
- **By hand:** `ssh … 'sudo systemctl start alembic-backup.service; sudo journalctl -u alembic-backup -n 20'`.
- **Failure:** the run is recorded with its error (shown on `/admin/health`); the log is in `journalctl -u alembic-backup`.
  Usual causes: the session pooler address (must be port 5432), the R2 token, a Postgres major newer than the image's
  client (raise `BACKUP_PG_MAJOR` and redeploy the backup). Schemas the `postgres` role can't read: add
  `BACKUP_PG_DUMP_ARGS=--exclude-schema=<name>` and redeploy; check the first dump of the real project in step 3.

## Restore drill (before the cut-over, then monthly)

On the Mac, with the age private key in a temporary file:

```bash
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey            # needs Docker on the Mac
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey --on-vm    # no Docker here: the throwaway container runs on the VM
rm /path/to/alembic-backup.agekey
```

It downloads the newest `db/…` (or `--key db/<stamp>.dump.age`), decrypts it into a private temp folder, starts a
throwaway `postgres:17-alpine` container **with no network**, creates Supabase's role names, runs
`pg_restore --no-owner --no-acl`, and reports the row counts of the main tables, the newest migration, the newest
recorded backup, and the error lines of the restore (Supabase-only extensions and event triggers are expected there).
**PASSED** needs: the restore ran, `auth.users`, `public.profiles`, `public.packages` exist, a migration record, and
the backup under 26 h old (`--max-age-hours`). The container and the decrypted file are always removed. Compare the
counts with the live numbers (Supabase table editor) before calling it good.

**A real restore** (production lost): decrypt the newest dump (`age -d -i key db.dump.age > db.dump`) and restore it
into the production project, or a new Supabase project, following Supabase's guide for restoring a `pg_dump` (its own
schemas such as `auth` already exist there: restore `public` and the `auth` rows, not Supabase's internals); rehearse it
once on a scratch project before you need it. A new project means a new ref: update `PRODUCTION_REF`, the env file and
the auth/App URLs, then redeploy everything. Course content is on GitHub regardless; the loss window is up to 24 h of
database-only state.

## Tests behind this

- `apps/backup/src/production-guard.test.ts`: every refusal of the guard and the VM marker, each script's dry run
  (names only, no value ever printed), the testing scripts' own guard untouched.
- `apps/backup/src/retention.test.ts`, `backup.test.ts`: retention, the container's guard, age round trip, the
  drill's verdict. `packages/notify/src/monitor.test.ts`, `apps/web/src/lib/backup-runs.sql.test.ts`: the signal.
- `apps/backup/e2e/run-local.sh`: the whole pipeline on throwaway local services (Postgres with every migration,
  MinIO for R2, a throwaway age key): backup → retention → record → `age -d` → restore drill → PASSED.
- Lint: `shellcheck -x -P SCRIPTDIR -e SC2218 ops/production/*.sh apps/*/scripts/deploy-production.sh apps/backup/scripts/*.sh`
  (SC2218 is a false positive of shellcheck 0.11 here).
