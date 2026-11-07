# Production hosting plan (before the cut-over, gate G9) — draft 1

Status: **draft 1, 2026-11-07**, for the owner. Nothing changed in production. Testing runs everything on one Oracle VM
(`manyu-oracle1`: web, worker, gateway, tunnel) plus instabox for job sandboxes; production today is the old model's
web app (alembic.orz.how) on its own Supabase project.

## What production needs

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

## Rough monthly cost (to confirm with current price lists)

- Fly: web + worker + gateway always on, about $15–40; sandboxes per job, cents per job-hour.
- Supabase Pro (production database, backups): about $25.
- R2: storage cents per GB, no egress fees. Resend: free tier, or about $20 at volume. Sentry: free tier at first.
- AI: what jobs use (the owner's Console shows real spend; testing so far a few dollars).

## Steps (each verified before the next)

1. Owner: create the Fly organisation (or choose another host), a production R2 bucket and token, a Sentry project;
   approve the budget.
2. Gateway on Fly + one live spike with a real Anthropic call through it (C2 O14).
3. Fly sandbox provider (C3) with its egress design; attack round as for instabox.
4. Worker and web on Fly against a **staging copy** of production's database (not production): full blind round
   (gate G9) as a new visitor and a new educator.
5. Owner chooses the cut-over date (A1): reset the schema keeping accounts, switch DNS, move the courses in (A14).

## Owner decisions

- Host: Fly for all (proposed), or another provider you prefer.
- Accounts to create and the monthly budget ceiling.
- When to start: now, in parallel with the remaining features, or after the guide and try mode.
