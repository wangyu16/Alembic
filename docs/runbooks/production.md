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
| **The production VM** | `~/alembic-production/`: `.production-ref` (marker), `compose.yaml`, `web/ worker/ gateway/ fetch-proxy/ backup/` (bundles), `*.env` (written by the deploy scripts, mode 600), `gateway-data/` (the gateway's unrecorded-usage journal, the only file made on the VM; the gateway runs as the VM user, so the journal is that user's and the nightly backup, the same user, copies it to R2), `backup-work/` (scratch, empty between runs). systemd: `alembic-backup.timer`. Nothing on it is unique: everything can be rebuilt from the Mac. |
| **Supabase** | the database (incl. `auth`), sign-in. No backups on the free plan: ours are below. |
| **R2** | `alembic-sources` (course sources), `alembic-backups` (`db/<stamp>.dump.age`, `journal/<stamp>.jsonl.age`, `keep/` for permanent records, `storage/` when the optional storage copy is on). |
| **GitHub** | the courses (the permanent store), the App. |

## The guard (why a production script can't hit testing, and the other way round)

- `ops/production/guard.sh` holds **`PRODUCTION_REF`**: the production Supabase project's ref, **filled in by the owner**
  (not a secret). Until it is filled in, every production script refuses.
- Every production script sources the guard first. The guard's own settings (`PRODUCTION_REF`, the testing ref, host
  and key, `DRY_RUN`, where the env files are) are read-only before the env file is read, and so are its functions;
  the env file may hold only `NAME=value` lines and comments, and one that sets any guard setting (or `PATH`, `HOME`,
  `IFS`, …) is refused before it is read; after reading it the guard checks its settings again. It refuses unless: the
  env file exists and is mode 600; it never mentions the testing ref (`whbhiqnzknxnaxlulqga`) or
  `alembic-test.orz.how`, even in a comment; `SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL` are exactly
  `https://<PRODUCTION_REF>.supabase.co`; every database address (the known names and any other postgres address in
  the file) names the production ref **in its user** (`<role>.<ref>`, the pooler) **or host** (`db.<ref>.supabase.co`),
  never just somewhere in it; `VM_HOST` is set and is not the testing VM, as written or as `ssh -G` resolves either
  (an alias in `~/.ssh/config` pointing at the testing machine counts); none of `R2_BUCKET`, `R2_ACCESS_KEY_ID`,
  `R2_SECRET_ACCESS_KEY`, `INSTABOX_API_KEY`, `INSTABOX_SANDBOX_ID`, `GITHUB_APP_ID`, `RESEND_API_KEY`,
  `SUPABASE_SECRET_KEY` equals testing's, and the backups bucket and token are not testing's sources ones (it reads only
  those lines and `VM_HOST` from `~/alembic-testing.env`, at run time, and prints no value); the SSH key is not the
  testing key.
- On the VM, every remote command first checks `~/alembic-production/.production-ref` equals `PRODUCTION_REF` (written
  by `bootstrap-vm.sh`), so a deploy can't land on a machine not set up as this production.
- The backup container checks again: its database address must name `BACKUP_EXPECTED_REF` in its user or host and
  never the testing ref anywhere.
- The testing scripts keep their own guard, `ops/testing/guard.sh` (never the production one): every database address
  in `~/alembic-testing.env` must name the testing ref in its user or host, the file may never mention the production
  ref (once filled in; only that line of `ops/production/guard.sh` is read), and `SUPABASE_URL` must be testing's.
  Check the testing env file without deploying: `zsh -c 'cd apps/web && . ../../ops/testing/guard.sh && echo passes'`.
- Every production script has `--dry-run`: the guard runs, then it prints what it would do (env files by **name**
  only, never values) and stops before building or connecting.

## `~/alembic-production.env`

Start from the template below, with production values only; don't copy the testing file (the guard refuses testing's
values, ref and site). The web gets every name in the file except the deploy's, the backup's, the tunnel's and the AI
key. One `NAME=value` per line; comments allowed.

```bash
SUPABASE_URL=https://<PRODUCTION_REF>.supabase.co
NEXT_PUBLIC_SUPABASE_URL=https://<PRODUCTION_REF>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SECRET_KEY=
DATABASE_URL_POOLER=postgresql://postgres.<PRODUCTION_REF>:<password>@<pooler host>:6543/postgres
FETCH_PROXY_DATABASE_URL=postgresql://alembic_fetch_proxy.<PRODUCTION_REF>:<password>@<pooler host>:6543/postgres
BACKUP_DATABASE_URL=postgresql://postgres.<PRODUCTION_REF>:<password>@<pooler host>:5432/postgres
NEXT_PUBLIC_APP_URL=https://alembic.orz.how
APP_URL=https://alembic.orz.how
VM_HOST=
VM_USER=ubuntu
CLOUDFLARE_TUNNEL_TOKEN=
ANTHROPIC_API_KEY=
R2_ACCOUNT_ID=
R2_BUCKET=alembic-sources
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
BACKUP_R2_ACCOUNT_ID=
BACKUP_S3_BUCKET=alembic-backups
BACKUP_S3_ACCESS_KEY_ID=
BACKUP_S3_SECRET_ACCESS_KEY=
BACKUP_AGE_RECIPIENT=age1...
BACKUP_PG_MAJOR=17
GITHUB_APP_ID=
GITHUB_APP_SLUG=
GITHUB_WEBHOOK_SECRET=
GITHUB_TEMPLATE_OWNER=
GITHUB_PUBLIC_TEMPLATE=
GITHUB_PRIVATE_TEMPLATE=
RESEND_API_KEY=
EMAIL_FROM=
ACTION_LINK_SECRET=
RATE_LIMIT_SECRET=
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
INSTABOX_API_KEY=
INSTABOX_SANDBOX_ID=
```

What each holds:

| Name | What |
|---|---|
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` | `https://<PRODUCTION_REF>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY` | the production project's keys (the web deploy refuses an anon JWT whose `ref` isn't production's or whose role isn't `anon`, and a secret key there) |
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
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | required by the web deploy (built into the browser bundle) |
| `BACKUP_STORAGE_BUCKETS` | optional: Supabase storage buckets copied by the nightly backup, e.g. `assistant-releases` (uses `SUPABASE_URL` and `SUPABASE_SECRET_KEY`; see §Backups) |
| `GITHUB_APP_*`, `GITHUB_TEMPLATE_OWNER`, `GITHUB_*_TEMPLATE`, `GITHUB_WEBHOOK_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `ACTION_LINK_SECRET`, `RATE_LIMIT_SECRET`, `VAPID_*`, … | production values (own App, own Resend key) |

Check the names before the first deploy: `apps/web/scripts/deploy-production.sh --dry-run` lists what web.env and the
build get (names only); compare with the names (only) the app reads in the repo's `.env.example`.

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
3. **If the old VM still runs, stop it now**, before anything starts on the new one: `sudo docker compose down` in its
   `~/alembic-production` (two workers must never run at once: both would commit and run the schedules). Copy its
   `gateway-data/unrecorded-usage.jsonl` to the new VM's `~/alembic-production/gateway-data/` if it is reachable;
   otherwise decrypt the newest `journal/<stamp>.jsonl.age` from R2 to that place (lines still unrecorded are replayed,
   idempotently, when the gateway starts).
4. Deploy, in this order (each prints its own check):
   1. `apps/gateway/scripts/deploy-production.sh`
   2. `apps/fetch-proxy/scripts/deploy-production.sh`
   3. `apps/worker/scripts/deploy-production.sh`
   4. `apps/web/scripts/deploy-production.sh`
   5. `apps/backup/scripts/deploy-production.sh --run-now` (installs the nightly timer and takes a backup now)
5. Check: `https://alembic.orz.how/api/health` answers 200; `/admin/health` all green, "Backup age" a few minutes.
6. Delete the old VM.

## The switch (S8), from the plan

1. Owner creates the accounts and resources (plan §Owner checklist), fills in `PRODUCTION_REF` in
   `ops/production/guard.sh`, writes `~/alembic-production.env`.
2. Scripts: built (this runbook).
3. VM up (above), first on a temporary hostname (e.g. `alembic-next.orz.how` as the tunnel's public hostname), against
   **a copy**: dump today's production database, restore it into a throwaway Postgres on the VM, run the A1 reset (v3
   schema keeping accounts) on the copy to rehearse it. First backup taken, first restore drill passed (below).
   The first backup runs against the real project's **pre-v3 schema**, which has no `backup_record` yet (migration
   0101 comes with the reset): the job detects that, takes and stores the backup all the same, and only skips the
   record (the log says "not recorded: backup_record is not in this database"); the run is not failed. "Backup age"
   on `/admin/health` starts after 0101. Don't apply 0101 to the old schema early: the reset brings it.
   **Rollback rehearsal:** take a kept copy (`apps/backup/scripts/keep-now.sh --name rehearsal-<date>`), run the
   restore drill on it (`restore-drill.sh --identity … --key keep/rehearsal-<date>.dump.age`), and time the way back
   on the temporary hostname: point it at the Vercel deployment and back again in Cloudflare. Write down the minutes it
   took; the real rollback is the same steps (below).
4. Gate G9 on testing (full blind round as a new visitor and a new educator); the owner picks the date.
5. Cut-over window (A1), in this order:
   1. **Stop every writer of the old production:** pause the Vercel project (or take `alembic.orz.how` off it) and stop
      the Fly worker (`fly scale count 0 -a alembic-worker`). Nothing writes to the database from here on.
   2. **Final dump**, now that nothing changes it: `apps/backup/scripts/keep-now.sh --name old-production-final-<YYYY-MM-DD>`
      runs the installed backup job once with `--keep`: `keep/old-production-final-<date>.dump.age` in the backups
      bucket (size and checksums checked; an existing name is never overwritten; retention never touches `keep/`).
   3. Reset the production schema keeping accounts, apply the v3 migrations (0101 included).
   4. Deploy against the real project → GitHub App: v3 permissions, webhook URL and secret → Cloudflare:
      `alembic.orz.how` from the Vercel CNAME to the production tunnel's public hostname → smoke test: sign in, create,
      save, publish, open the site, run one assistant job (production instabox).
   **Rollback** (within the two weeks): stop the VM's compose project, restore `keep/old-production-final-<date>`
   into the project (§A real restore), unpause Vercel, `fly scale count 1 -a alembic-worker`, point
   `alembic.orz.how` back to the Vercel CNAME.
6. Move the courses in (A14).
7. After: uptime checker on `/api/health`; the first nightly backup in R2 and "Backup age" green; monitoring emails
   reach the owner; Vercel and the Fly worker stopped (two weeks' rollback = restore the final dump + point DNS back),
   then deleted.

## Backups

- **What:** every night at 03:17 UTC (+ up to 10 min; a missed night runs at boot) the `alembic-backup` systemd timer
  runs the `backup` compose service (image `alembic-backup:pg<major>`: node 22 + the PostgreSQL client; read-only, no
  capabilities, the VM user): first it removes work folders a killed run left behind, then `pg_dump --format=custom`
  of the whole database (auth included), read back with `pg_restore --list`, encrypted with the age public key,
  uploaded as `db/<stamp>.dump.age` with `Content-MD5` (the store refuses a corrupted body) and its SHA-256 as metadata;
  the stored size, ETag (MD5) and SHA-256 are read back and must match. Then the gateway journal as
  `journal/<stamp>.jsonl.age`, the optional storage copy, retention, and `backup_record` (migration 0101).
- **What decides the run:** the dump and the checked upload. Anything after a good upload (the journal can't be
  read, the storage copy, retention, the record) is a warning in the run's record ("uploaded; journal not copied: …",
  "uploaded; cleanup failed: …") and in the log, never a failed run. A database without `backup_record` (before
  0101) is backed up all the same; the run is just not recorded.
- **Not in the dump:** files kept in Supabase Storage (`pg_dump` has the `storage.objects` rows, not the files).
  The buckets: the staging bucket (24-hour intake of uploads, nothing to keep) and `assistant-releases` (the
  assistant's job releases, named by SHA-256; they can be uploaded again from the Coursewerk release). To copy them
  too, set `BACKUP_STORAGE_BUCKETS=assistant-releases` and redeploy the backup: each night new objects are copied once,
  encrypted, as `storage/<bucket>/<name>.age` (retention never touches `storage/`; the job then also holds the
  project's secret key, besides the database owner's address it already has). The R2 sources bucket is not copied by
  this job.
- **Retention:** 30 daily (the newest backup of each of the 30 newest days that have one) + 12 monthly (the oldest of
  each of the 12 newest months). Done by the job itself (`apps/backup/src/retention.ts`), so no R2 lifecycle rule is
  needed. It deletes only `db/…` and `journal/…` objects that follow the pattern, never `keep/` or `storage/`, and
  nothing at all if the run just made wouldn't be kept. Optional hardening: an R2 bucket lock rule on `db/` and
  `journal/` for 7 days (a stolen VM token then can't wipe the recent ones). Retention does delete young objects in one
  case: two runs on one day (a `--run-now` and the nightly) keep only the day's newest. Under a lock that delete is
  refused; the run is still good, recorded as "uploaded; cleanup failed: …", and a later run deletes the object once
  the lock has lapsed.
- **Seen on `/admin/health`:** "Backup age": amber after 26 h without a good backup (or when the latest try failed),
  red after 50 h (red emails the operators). Production's web and worker get `ALEMBIC_BACKUPS_EXPECTED=1`, so "never
  backed up" is red there; on testing (no backup job) the line says "not set up on this server".
- **By hand:** `ssh … 'sudo systemctl start alembic-backup.service; sudo journalctl -u alembic-backup -n 20'`.
- **A kept copy** (never deleted): `apps/backup/scripts/keep-now.sh --name <name>` → `keep/<name>.dump.age`.
- **Failure:** the run is recorded with its error (shown on `/admin/health`); the log is in `journalctl -u alembic-backup`.
  Usual causes: the session pooler address (must be port 5432), the R2 token, a Postgres major newer than the image's
  client (raise `BACKUP_PG_MAJOR` and redeploy the backup). "journal not copied: EACCES" means the journal isn't the
  VM user's: redeploy the gateway (it runs as the VM user and hands it `gateway-data/`). Schemas the `postgres` role can't read: add
  `BACKUP_PG_DUMP_ARGS=--exclude-schema=<name>` and redeploy; check the first dump of the real project in step 3.

## Restore drill (before the cut-over, then monthly)

On the Mac, with the age private key in a temporary file:

```bash
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey            # needs Docker on the Mac
apps/backup/scripts/restore-drill.sh --identity /path/to/alembic-backup.agekey --on-vm    # no Docker here: the throwaway container runs on the VM (its marker checked first)
rm /path/to/alembic-backup.agekey
```

It downloads the newest `db/…` (or `--key db/<stamp>.dump.age`), decrypts it into a private temp folder, starts a
throwaway `postgres:17-alpine` container **with no network**, creates Supabase's role names, runs
`pg_restore --no-owner --no-acl`, and reports the row counts of the main tables, the newest migration, the newest
recorded backup, and the error lines of the restore (Supabase-only extensions and event triggers are expected there).
**PASSED** needs: the restore ran, `auth.users`, `public.profiles`, `public.packages` exist, `auth.users` and
`public.profiles` hold rows, no restore error on a `public` or `auth` table (its definition or its rows; errors on
Supabase's own schemas and extensions are expected and only listed), a migration record, and the backup under 26 h old
(`--max-age-hours`; not checked for a kept copy, `--key keep/…`). The container and the decrypted file are always removed. Compare the
counts with the live numbers (Supabase table editor) before calling it good.

**A real restore** (production lost): decrypt the newest dump (`age -d -i key db.dump.age > db.dump`) and restore it
into the production project, or a new Supabase project, following Supabase's guide for restoring a `pg_dump` (its own
schemas such as `auth` already exist there: restore `public` and the `auth` rows, not Supabase's internals); rehearse it
once on a scratch project before you need it. A new project means a new ref: update `PRODUCTION_REF`, the env file and
the auth/App URLs, then redeploy everything. Course content is on GitHub regardless; the loss window is up to 24 h of
database-only state.

## Tests behind this

- `apps/backup/src/production-guard.test.ts`: every refusal of the guard and the VM marker (incl. an env file setting
  guard variables, testing's values, an ssh alias for the testing VM, a ref only in a password), each script's dry run
  (names only, no value ever printed), the web's anon key and explicit build environment, the drill's VM guard,
  keep-now; the testing guard run for real (zsh) on fixture env files.
- `apps/backup/src/retention.test.ts`, `backup.test.ts`: retention, the container's guard, age round trip, the
  nightly run with stand-ins (journal unreadable, stale work folders, cleanup/record failures after a good upload, no
  `backup_record`, checksum mismatch, `--keep`), the storage copy, the drill's verdict and its public/auth errors. `packages/notify/src/monitor.test.ts`, `apps/web/src/lib/backup-runs.sql.test.ts`: the signal.
- `apps/backup/e2e/run-local.sh`: the whole pipeline on throwaway local services (Postgres with every migration,
  MinIO for R2, a throwaway age key): backup → checksums → retention → record → a kept copy of a database without
  `backup_record` → `age -d` → restore drill → PASSED.
- Lint: `shellcheck -x -P SCRIPTDIR -e SC2218 ops/production/*.sh ops/testing/guard.sh apps/*/scripts/deploy-production.sh apps/backup/scripts/*.sh`
  (SC2218 is a false positive of shellcheck 0.11 here).
