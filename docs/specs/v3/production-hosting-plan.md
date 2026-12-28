# Production hosting plan (before the cut-over, gate G9) — draft 2

> **Done (note 2026-12-27):** the plan was carried out. Production runs v3 on `yu-oracle1` at https://alembic.orz.how
> since the switch on 2026-11-25; the Vercel project and the Fly app `alembic-worker` have been deleted. Present-tense
> lines below ("Today", "Production today") describe 2026-11-21. How it runs now: [Deployment.md](../../Deployment.md),
> [runbooks/production.md](../../runbooks/production.md).

Status: **draft 2, 2026-11-21**, for the owner. Nothing changed in production. Draft 2 adds **Start: minimal cost**
(owner, 2026-11-21: *"I plan to pay minimal at the beginning. I will start to author course packages, one or two at a
time, myself and a few other collaborators, and publish 5 to 10 courses before real large-scale public usage. Services
which can stay free for now should stay free."*). Draft 1's Fly + Supabase Pro plan is kept below as **Later: when usage
grows**, with the triggers that move us there.

Today: testing runs everything on one Oracle VM (`manyu-oracle1`: web, worker, gateway, fetch proxy in docker compose,
behind a Cloudflare tunnel at alembic-test.orz.how), the testing Supabase project (free plan), the R2 testing bucket,
Resend, and one instabox free-plan machine for job sandboxes. Production today is the old model: the web app on Vercel
(alembic.orz.how), the Fly app `alembic-worker` (file generation only) and its own Supabase project
([Deployment.md](../../Deployment.md)).

---

## Start: minimal cost

Production copies the testing setup, which is already built and audited, on its **own** free resources. Nothing
new has to be built except production deploy scripts, the backup job and the restore drill (step 2–3 below).

### Per service

| Service | Free choice | Limits that matter at 5–10 courses, a handful of authors | Verdict |
|---|---|---|---|
| Web, worker, AI gateway, fetch proxy | **Owner, 2026-11-24: `yu-oracle1`, shared with the owner's other services, production as an unprivileged user with its own rootless Docker and capped containers** (runbook §Shared machine). Draft 2's choice was **a second Oracle Always Free VM** (Ampere A1, e.g. 2 OCPU / 12 GB), docker compose exactly as testing | Always Free A1 is 4 OCPU / 24 GB in total per tenancy, shared with `manyu-oracle1` (and anything else): check spare capacity; A1 capacity in the home region is sometimes "out of capacity" at creation. Idle reclamation does not apply: the tenancy is on Pay-As-You-Go (DecisionLog 2026-08-28; still $0 for Always Free shapes, re-check it). One host = one point of failure (see Risks). | Free. Separate from testing so a testing deploy or experiment can never touch production, and production secrets never sit on the testing box. Same VM as testing only as a fallback if no A1 capacity is left (then: separate compose project, separate env files). |
| Public entry | **Cloudflare Tunnel** (a second tunnel, `alembic.orz.how` → the production VM) | Free plan: request bodies up to **100 MB** through Cloudflare; our upload caps are 100 MB (sources, bring-in), so a file right at the cap may be refused — same as testing. Responses (the 300 MB job download) are not capped. | Free. No open ports on the VM. |
| Database + auth | **Supabase free**: reuse the existing production project (A1: reset to the v3 schema keeping accounts) | **500 MB database**; 1 GB file storage, **50 MB per file**; 5 GB egress/month; small shared compute; 2 active free projects per account (testing + production = both). Sign-in is GitHub only, so Supabase's built-in email limits don't matter. **No backups, no point-in-time recovery** on free → our own nightly dump (below). **Pause after 7 days of inactivity**: the worker queries every 15 s through the pooler, and the outside uptime checker calls `/api/health` every 5 min, which goes through Supabase's REST API (service client) — real API traffic around the clock, so the project should never look inactive. Watch the first weeks; a paused free project can be resumed from the dashboard. | Free. Our storage use there is small (24-hour staging bucket, assistant bundles). If the project is on Pro today, move it to free only after the backup job and one restore drill have passed. |
| Backups | **Our own nightly `pg_dump` from the VM to R2** | Cron on the production VM: `pg_dump --format=custom` of the whole database (incl. `auth`) with the postgres image matching the server's major version, encrypted with `age` (public key on the VM, private key only with the owner), uploaded to a separate R2 bucket `alembic-backups`; R2 lifecycle keeps 30 dailies, plus the first of each month for 12 months. A dump is a few MB at this size. Worst case loses up to 24 h of database-only state (see Risks). | Free (within R2's 10 GB). To build: one script + cron + a restore-drill script. |
| Storage (sources) | **Cloudflare R2**, production bucket + scoped token | Free: 10 GB-month, 1 M writes, 10 M reads a month, no egress fees. Course sources at 5–10 courses: well under. | Free. |
| Email | **Resend free**, production sender on orz.how (domain already verified) | **100 emails/day, 3,000/month**, one domain. Our mail: operator alerts, invitations, notifications to a handful of people. | Free. |
| GitHub | Free: the production App (Alembic Publisher) with v3 permissions and webhook; Pages | Public repos: Pages and Actions free. Private repos: 2,000 Actions minutes/month (our site builds run on the worker, not Actions). | Free. |
| Job sandboxes (the assistant) | **instabox free plan, a separate machine for production** (not the testing one), invited authors only | One shared VM; each course its own Linux user with nftables egress rules (verified 2026-10-27); jobs run one at a time (the sandbox lease); a quiet machine cools down and the next job waits (handled since 2026-11-08: the person is told, time and credit don't run). Weaker than one machine per course: on a shared machine any course user could use another job's placeholder key (O22) — accepted for testing with known testers, and acceptable for production **only while every author is personally invited**. Check instabox's terms allow this use; if the free plan allows only one machine per account, use a second account. | Free, already built. Fly per-job machines (draft 1) cost only cents per job but the Fly provider and its egress design (C3, O15) are not built yet: build them when a trigger below fires, not before. Never run sandboxes on the production VM itself (it holds the keys). |
| AI | **The owner's Anthropic credit** (owner, 2026-11-21): a production workspace and key; the Console **spend limit is just under $400/month** | Plus our own limits: per-job budgets and holds in the ledger, try-mode and triage daily caps. | **Paid from existing credit**, by use. |
| Errors | **Our own `/admin/health` operator emails** (built, C9) + a free **outside uptime checker** (UptimeRobot or Better Stack free: 5-min checks of `/api/health`, alert by email/phone) | The in-VM monitor cannot report its own VM going down: the outside checker covers that. Sentry's free Developer plan (1 user, 5k errors/month) is optional, add when there are users other than the owner's group. | Free. |
| Domain | orz.how (Cloudflare DNS), already owned | Yearly renewal. | **Paid**, already. |

**Retire after the cut-over:** the Vercel project and the Fly app `alembic-worker` (kept stopped for two weeks as a
rollback path, then deleted) — whatever they cost today goes away.

### Expected monthly cost

- **AI usage:** about **$5–30/month** for a few authors running assistant jobs and try mode (testing so far: a few
  dollars in total; read real spend in the Console, not the jobs' own estimates), never above the Console limit.
- **Domain:** the yearly renewal, about $2–3/month spread out.
- **Everything else: $0.**

So about **$10–35/month**, hard-capped by the AI spend limit.

### Risks and mitigations

| Risk | Mitigation |
|---|---|
| **The one VM dies or the account loses it** (all four services down) | The VM holds no unique data: the database is on Supabase, courses are on GitHub, the env file lives on the owner's Mac (`~/alembic-production.env`, never in a repo), and the deploy scripts rebuild everything. A written rebuild runbook (new VM → docker → tunnel token → four deploy scripts), rehearsed once: target under an hour. The gateway's unrecorded-usage journal is the only local file; it is copied to R2 with the nightly backup. |
| **Supabase free has no backups** | Nightly encrypted dump to R2 (above); a **restore drill** before the cut-over and then monthly: restore the newest dump into a throwaway Postgres container on the VM, compare row counts of the main tables, check the dump is under 26 h old. The `/admin/health` page shows the last backup's age; older than 26 h → operator email. |
| **Data loss window** (up to 24 h) | Course content is not at risk: saves are committed to GitHub within seconds (the committer), and GitHub is the permanent store. What could be lost is database-only state since the last dump: profile settings, permissions, ledger entries, job records, queued saves not yet committed. Acceptable at this size; point-in-time recovery comes with Supabase Pro later. |
| **Supabase pauses the project** | Continuous worker queries plus `/api/health` REST calls every 5 min; the uptime checker alerts within minutes if it happens anyway; resume from the dashboard. |
| **Nobody notices an outage** | Outside uptime checker on `/api/health` (it reports the database and the worker too); `/admin/health` emails for save-queue age, webhook failures, gateway errors. |
| **Shared sandbox machine** (O22) | Invited authors only; one job at a time; per-course users, homes mode 700, per-user egress rules. Moving to per-job machines is a trigger below. |
| **AI bill runaway** | Console monthly limit (hard stop) plus the ledger's per-job holds and budgets. |
| **A testing deploy breaks production** | Separate VM, separate env file, production deploy scripts that refuse anything but the production project ref (the testing scripts already refuse anything but testing). |

### Triggers to move to the paid plan

Move the named part, not everything, when any of these is true:

- **Database > 300 MB** (60 % of the free 500 MB), storage > 600 MB, or egress > 4 GB in a month → **Supabase Pro**
  (~$25: daily backups, more room; point-in-time recovery as an add-on).
- **An author who isn't personally invited** can start assistant jobs, **or more than ~10 active authors**, or jobs
  regularly wait > 10 min for the one sandbox → **Fly per-job sandboxes** (build C3's Fly provider and O15 first).
- The VM's CPU or memory sits above 70 %, or it goes down more than once a month → paid always-on hosts (Fly, as
  below).
- Email > 80/day or 2,500/month → Resend Pro (~$20).
- **Public launch** (Discover opened and announced, courses for students at scale) → the whole **Later** plan below,
  Sentry included.

### The switch (S8) on this setup

Each step verified before the next.

1. **Owner creates the accounts and resources** (checklist below).
2. **Production deploy scripts** (`apps/*/scripts/deploy-production.sh`): copies of the testing ones reading
   `~/alembic-production.env`, refusing any project ref but production's, SSH to the production VM. Plus the backup
   script, its cron, the restore-drill script, and the backup-age line on `/admin/health`. **Built 2026-11-21**
   (`ops/production/`, `apps/backup/`, migration 0101; [runbook](../../runbooks/production.md)); the owner fills in
   `PRODUCTION_REF` in `ops/production/guard.sh`.
3. **VM up**: docker, the production tunnel (first on a temporary hostname, e.g. alembic-next.orz.how), web, worker,
   gateway, fetch proxy deployed against **a copy**: dump today's production database, restore it into a throwaway
   Postgres on the VM, run the A1 reset (v3 schema keeping accounts) on the copy to rehearse it. First backup taken,
   first restore drill passed; the rollback rehearsed once (runbook §The switch).
4. **Gate G9** on testing as planned (full blind round as a new visitor and a new educator); the owner picks the date.
5. **Cut-over window** (A1): stop the old Vercel deployment and the Fly worker (no more writes) → final dump of the
   old production database (`keep/old-production-final-<date>.dump.age` in R2, kept permanently as the record) → reset the production schema keeping accounts, apply the v3 migrations → point
   the production deploy at the real project → GitHub App: v3 permissions, webhook URL and secret → move
   `alembic.orz.how` from the Vercel CNAME to the production tunnel (Cloudflare: tunnel public hostname; the hostname
   stays the same, so Supabase's auth URLs and the App's callback stay as they are) → smoke test: sign in, create,
   save, publish, open the site, run one assistant job.
6. **Move the courses in** (A14).
7. **After**: uptime checker on, first nightly backup confirmed in R2, monitoring emails reach the owner; Vercel and
   the Fly worker stopped (two weeks' rollback = restore the final dump + point DNS back), then deleted.

### Owner checklist

- [x] **Machine (owner, 2026-11-24): `yu-oracle1`, shared with the owner's other services** (1 core, ~5.9 GB RAM,
      2 GB swap), production as the user `alembic` with its own rootless Docker (`VM_DOCKER=rootless`; runbook
      §Shared machine). Done as root: user `alembic` (uid 1002, no sudo, not in `docker`, home 700), subuid/subgid
      231072:65536, linger, `user@.service` delegation (cpu cpuset io memory pids), uidmap + slirp4netns +
      dbus-user-session + docker-ce-rootless-extras, the AppArmor profile for `/usr/bin/rootlesskit`; checked
      read-only by the agent the same day (all present; SSH as `alembic` with `alembic_production_ed25519` works).
      Still to do: `VM_HOST=yu-oracle1`, `VM_USER=alembic`, `VM_DOCKER=rootless` in the env file. Optional: `systemctl set-property user-1002.slice MemoryMax=2300M
      CPUWeight=80` (a hard ceiling on all of production). Production's caps: 1.57 GB always-on, 1.95 GB while the
      nightly backup runs (runbook §Memory and CPU).
- [ ] **Cloudflare:** a second tunnel for production (its token goes on the VM); R2 bucket `alembic-sources` + a token
      scoped to it; R2 bucket `alembic-backups` + its own scoped token, lifecycle rule as above.
- [ ] **Supabase:** reuse the existing production project — confirm its plan; GitHub sign-in on; its URL, keys and
      pooler connection string; later, the fetch-proxy role's login (migration 0098's owner step).
- [ ] **GitHub:** the production App (Alembic Publisher): v3 permissions, webhook secret (the agent lists the exact set).
- [ ] **Resend:** a production API key; sender e.g. `alembic@orz.how` (domain already verified).
- [ ] **Anthropic:** a production workspace and key on the owner's credit; Console spend limit just under $400/month.
- [ ] **instabox:** a **second free account** for production jobs (owner, 2026-11-21), created at the switch, and its
      API key; check the free plan's terms allow this use.
- [ ] **Uptime checker:** a free UptimeRobot or Better Stack account, alerts to your email/phone.
- [ ] **Backup key:** an `age` key pair; the private key kept offline (password manager), the public key on the VM.
- [ ] Put everything in `~/alembic-production.env` on this Mac (the agent generates VAPID keys and internal secrets).
- [ ] Optional: a Sentry Developer (free) project.

---

## Later: when usage grows (draft 1, 2026-11-07)

The scaled plan, for when a trigger above fires — part by part, not all at once.

### What production needs

| Part | Testing today | Proposed for production | Why |
|---|---|---|---|
| Web app | VM container behind a Cloudflare tunnel | Same image on a small always-on host (Fly Machine, 1 shared CPU, 1 GB) behind Cloudflare; or keep Vercel for the web only | v3 needs a long-running worker anyway; one platform is simpler. Vercel's 4.5 MB request cap blocks bring-in uploads (Door E) and the 300 MB job download — so the web should not be on Vercel's serverless functions. |
| Worker (committer, Door C, publish, site build, schedules, push, job orchestrator) | VM container | Fly Machine, always on (1–2 GB) | Must never sleep: it drains saves. |
| AI gateway (own, per-job keys, metering) | VM container | Fly Machine, always on, private network to the worker; Anthropic key as a Fly secret | Never carried real traffic yet: one live spike first (O14). |
| Job sandboxes (the assistant) | instabox, one shared VM | Fly Machines created per job from an image, destroyed after; egress allow-list via a proxy (O15) | The testing VM's shared-user isolation was accepted only for testing (O22). |
| Database | Supabase testing project | the existing production Supabase project, reset to the v3 schema at the cut-over (A1, keeps accounts) | Owner's cut-over choice. |
| Storage | R2 testing bucket | a production R2 bucket + scoped token (sources), Supabase storage (job releases) | |
| Email | Resend, testing sender | Resend, production sender on orz.how (SPF/DKIM on Cloudflare) | |
| GitHub | `alembic-testing` app | the production app (Alembic Publisher) with the v3 permissions and webhook | |
| Monitoring (C9) | logs on the VM | Sentry (errors, web + worker) and a small uptime check; alerts for the save queue's age, webhook failures, gateway errors | |
| Web push | testing VAPID keys | production keys (generated, kept as secrets) | |

### Rough monthly cost (to confirm with current price lists)

- Fly: web + worker + gateway always on, about $15–40; sandboxes per job, cents per job-hour.
- Supabase Pro (production database, backups): about $25.
- R2: storage cents per GB, no egress fees. Resend: free tier, or about $20 at volume. Sentry: free tier at first.
- AI: what jobs use (the owner's Console shows real spend; testing so far a few dollars).

### Steps (each verified before the next)

1. Owner: create the Fly organisation (or choose another host), a production R2 bucket and token, a Sentry project;
   approve the budget.
2. Gateway on Fly + one live spike with a real Anthropic call through it (C2 O14).
3. Fly sandbox provider (C3) with its egress design; attack round as for instabox.
4. Worker and web on Fly against a **staging copy** of production's database (not production): full blind round
   (gate G9) as a new visitor and a new educator.
5. Owner chooses the cut-over date (A1): reset the schema keeping accounts, switch DNS, move the courses in (A14).

### Owner decisions

- Host: Fly for all (proposed), or another provider you prefer.
- Accounts to create and the monthly budget ceiling.
- When to start: now, in parallel with the remaining features, or after the guide and try mode.
