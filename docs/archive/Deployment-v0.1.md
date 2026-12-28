> **Archived 2026-12-27.** This is the v0.1 production guide (web app on Vercel, the Fly worker
> `alembic-worker`), kept verbatim as history. Production has run on its own VM since the 2026-11-25 switch, and
> the Vercel project and the Fly app have since been deleted. For how Alembic is deployed now, see
> [../Deployment.md](../Deployment.md).

# Production Deployment (v0.1)

> **v3 cut-over (S8):** this page describes production as it runs today (old model: Vercel + Fly worker). The v3
> production setup and the switch are planned in
> [specs/v3/production-hosting-plan.md](specs/v3/production-hosting-plan.md) — start on free tiers (a second Oracle
> VM like testing, Supabase free with our own nightly backups, R2, Resend, instabox), paid plan when usage grows.

Deploy the Alembic web app to **Vercel**, backed by the existing **Supabase**
project, served at **alembic.orz.how** (DNS at Cloudflare). Site builds and
publishing run in-process in the web app. The **worker** (`apps/worker`, the Fly
app `alembic-worker`) is needed for the hosted in-file editors and live-editable
downloads: it generates `.md.html` / `.slides.html` / `.paged.html` (the upstream
generators are Node-only). Without `WORKER_URL` the app falls back to rendered
documents with no in-file editor — see §7.

Do these in order — the production URL feeds back into the auth/App callbacks.

---

## 1. Apply all database migrations

In the Supabase SQL editor, run every file in
[`supabase/migrations/`](../supabase/migrations/) in order (if you haven't):
`0001_init` → `0002_ai_invocations` → `0003_github` → `0004_portal` →
`0005_changes` → `0006_a11y` → `0007_ai_budget` → `0008_reconcile` →
`0009_suggestions` → `0010_governance` → `0011_admin` → `0012_lifecycle` →
`0013_drop_portal_eligible` (optional cleanup) → `0014_documents` →
`0015_portal_keywords` → `0016_profile_column_grants` →
`0017_user_governance` → `0018_rls_active_user` → `0019_document_tags` →
`0020_staging_bucket` → `0021_trackB_documents_hash_idx` (optional index) →
`0023_trackA_infra` (rate-limit counters + anonymous discovery events;
optional, additive) → `0024_harden_report_cap` (database-side report cap +
export index; needs `0023`; deploy the code first) → the Phase 5 closed-loop
round 1 set `0025_loop_r1_1` … `_5` → `0026_loop_r1b_discovery` →
`0027_loop_r1b_registry` (**strictly in file order, and only as described in
"Closed loop round 1" below** — they and the code depend on each other).

### Closed loop round 2 — combined (security + correctness, branch `phase5/loop-r2-cor`, 2026-10-23): deploy order

`phase5/loop-r2-cor` is built on `phase5/loop-r2-sec`, so the two ship as one code deploy and one migration
window. Every file is additive and passes the non-superuser fresh-session replay (P5.S.13); `0028_4` and `0029_3`
are the only ones that must follow the code. One window, in this order:

1. **Read-only pre-checks** (each file's header): `0028_1` future timestamps, `0028_2` ids the ledger back-fill
   records, `0028_3` oversized suggestions, `0028_4` registrations that become owner-only, `0028_5` definer
   functions without an empty search_path; `0029_1` texts the projector caps and the largest packages (whole
   refreshes above 1,000 elements are queued); `0029_3` stored descriptions / alt texts / tags beyond the new
   bounds (they are cut to the bound — expect zero). Plus published packages with no recorded repo (as for r2-sec).
2. **Deploy the combined web code** (`SUPABASE_SECRET_KEY` required, as before). It tolerates every migration
   below being absent: the discovery flush RPC (`discovery_flush_package`) is best-effort and ignored until
   `0029_1` exists; `documents_apply` keeps its signature; the commit guard (P5.B.3.f), `/d` re-verification
   (P5.A.6.o), keyset paging and the registry's identity/chunking rules are code only.
3. **Apply in file order:** `0028_loop_r2_1` (re-projects once) → `_2` → `_3` → `_4` (after step 2) → `_5` →
   `0029_loop_r2c_1_discovery` (re-projects once more: salted fingerprints rewrite every row under the caps) →
   `0029_loop_r2c_2_registry_apply` → `0029_loop_r2c_3_registry_bounds` (after step 2: the app refuses an
   over-long value in plain words before the database would).
4. **After:** `select * from public.discovery_rebuild_report() where not ok;` (service role) should return no row;
   `select count(*) from public.discovery_pending;` drains as owners visit; an operator may drain it at once with
   `select public.discovery_flush_pending(100, interval '60 seconds');`.

### Closed loop round 2 — security (branch `phase5/loop-r2-sec`, 2026-10-23): deploy order

All five files are additive, each passes the non-superuser fresh-session replay (P5.S.13), and only `_4` is
order-sensitive:

1. **Read-only pre-checks** (headers of each file): future timestamps the clamp will touch (`_1`); ids the ledger
   back-fill will record (`_2`); oversized suggestions (`_3`, they stay — the bound is NOT VALID); registrations
   that become owner-only to read (`_4`); definer functions without an empty search_path (`_5`). Also: published
   packages with no recorded repo (they can no longer save, snapshot or publish their website until re-published —
   the same query as `0025_loop_r1_2`'s first pre-check).
2. **Deploy the r2 web code** (needs `SUPABASE_SECRET_KEY`, already required): listing now writes through the
   service client.
3. **Apply in order:** `0028_loop_r2_1_timestamps` (re-projects Discover once) → `_2_retired_ids` →
   `_3_suggestions` → `_4_registrations` (must follow step 2) → `_5_definer_hygiene`. `_1`, `_2`, `_3`, `_5`
   work with the old code too.

### Closed loop round 1 (loops r1 + r1b, merged 2026-10-23): combined deploy order

The security round (`0025_loop_r1_1…5`) wants the new code **before** `_1`,
`_2` and `_5`; the correctness round (`0026`, `0027`) must be applied
**before** the new code (it selects `sandbox_files.content_sha256` and calls
`documents_apply`); and `0026` needs `0025_2` (its projector reads
`packages.a11y_status`). So the five order-sensitive migrations and the code
switch go together in one short quiet window:

1. **Before the window (no effect on the running code).**
   - Vercel: set `SUPABASE_SECRET_KEY` (publish / archive / restore / the
     accessibility check and every research event now write through the
     service client) and a non-blank `RESEARCH_EXPORT_SALT`.
   - Worker: set a non-blank `WORKER_TOKEN` on Fly and the same value on
     Vercel, then deploy the worker (it now refuses requests without one).
   - Build the integrated web code as a deployment **without promoting it**
     (a preview build of the branch), so the switch is a promotion, not a
     build.
   - Run the read-only pre-checks: the queries in the headers of
     `0025_loop_r1_1_listing_consent.sql` (listing rows not made by the
     package owner — step 5 deletes them) and
     `0025_loop_r1_2_package_trust.sql` (published packages with no recorded
     repo stop being listed; recorded vs manifest repo; listed courses whose
     accessibility badge returns to "not checked"); and
     `supabase/tests/0027_detect_cross_package_docids.sql` (docIds already
     moved across packages, non-canonical ids — Q1–Q3 only; its repair
     procedure is written out but must not be run without a decision).
   - Optional, any time: `0025_loop_r1_3_report_cap` and
     `0025_loop_r1_4_rpc_timeouts` (both work with the old and the new code).
2. **The window** (quiet time: `0027` rewrites `sandbox_files` once under an
   exclusive lock; `0025_2` and `0026` re-project Discover once). Apply, in
   this order: `0025_loop_r1_1_listing_consent` → `0025_loop_r1_2_package_trust`
   → (`_3`, `_4` if not yet) → `0025_loop_r1_5_research_events` →
   `0026_loop_r1b_discovery` → `0027_loop_r1b_registry`; then **promote the
   integrated deployment at once**. Until it is promoted, the old code's
   publish / archive / restore / "List publicly" are refused (visible errors,
   nothing half-written) and its client-side research events are dropped;
   saves and reading are unaffected.
3. **After.** Re-run `0027_detect_cross_package_docids.sql` Q1–Q3 (the guard
   now prevents new moves; existing ones still need the owner's decision),
   `supabase/tests/0024_verify_report_cap.sql`, and a smoke test: save a file
   and fetch its `/d` link twice (second answer 304), publish, archive /
   restore, list publicly, run the accessibility check. The first workspace
   visit of each course re-verifies its registry once (pre-r1b rows carry no
   content digest). Listed courses show "accessibility not checked" until
   their owners re-run the check (no back-fill from the manifest, by design).
   The template change (`persist-credentials: false`, the `.git` include
   guard) reaches each course repo on its next template update.

Never apply `0026` before `0025_2` (it fails: no `a11y_status`), and never
re-apply `0025_2` after `0026`: it would put back the two-argument projector
without r1b's guards and recency.

You may use your existing dev project, or create a separate production project
and run all migrations there (recommended for a real pilot).

### Migrations with special handling

| Migration | Note |
| --- | --- |
| `0016_profile_column_grants` | **Deploy code first.** The GitHub-install callback (`api/github/installed`) must already use the service client when this revokes the blanket profile UPDATE grant — so it also needs `SUPABASE_SECRET_KEY` set (step 2). See the security banner in [Status.md](Status.md). |
| `0017` + `0018` (user governance) | **Apply before deploying the AI gate.** `can_use_ai()` fails *closed*, so shipping the gate against a database without these stops AI for every account, owner included. |
| `0019_document_tags` | Required before relying on per-file asset tags/metadata in production. |
| `0023_trackA_infra` | Additive, any order relative to the code (Phase 5 Track A.6–A.7). Makes `research_events.user_id` nullable (an anonymous visitor's discovery event has no participant) and adds `rate_limit_counters` + `rate_limit_hit()` (service role only). Without it: report rate limits count per server instance only, and anonymous discovery events are dropped. |
| `0024_harden_report_cap` | **Deploy code first; needs `0023`; needs `SUPABASE_SECRET_KEY`.** Closes the direct anon/authenticated insert into `portal_reports` and makes `file_portal_report()` (service role only; per-package 10 / h, 30 / day; all reports 60 / h, 300 / day via `rate_limit_hit`) the only insert path; adds the `(occurred_at, id)` index the paged research export walks. Code from the Phase 5 hardening branch files reports through the function and falls back to the old direct insert only while the function does not exist — older code applied against 0024 cannot file reports. Verify with `supabase/tests/0024_verify_report_cap.sql`. |
| `0029_loop_r2c_1` … `_3` | Correctness loop r2 — see "Closed loop round 2 — combined" above. `_1` bounded projector (text caps, course-only refresh, large refreshes queued in `discovery_pending` and drained by `discovery_flush_package`, `query_canceled` caught, per-package advisory lock, isolated rebuild + `discovery_rebuild_report()`, concept-map rename); `_2` `documents_apply` keeps owner-set fields; `_3` CHECK bounds on `documents.description` / `alt_text` / `tags` (**code first**). |
| `0028_loop_r2_1` … `_5` | Security loop r2 — see "Closed loop round 2" above. `_1` server-owned registered_at + projector clamp + adaptations need content; `_2` retired-id ledger + scoped taken-lookup; `_3` suggestions pending/bounded/rate-limited; `_4` registrations server-written, readable when listable (**code first**); `_5` definer search_path + privilege sweep. |
| `0025_loop_r1_1` … `_5`, `0026`, `0027` | **One window with the code switch** — see "Closed loop round 1" above. `_1` owner-only listing consent; `_2` package trust (column grants on `packages`, server a11y record, recorded repo); `_3` report cap v2 (either order); `_4` role statement timeouts (either order); `_5` server-only research events; `0026` incremental discovery projector + trigger-owned recency (needs `0025_2`); `0027` content digests, one package per docId, `documents_apply` (needs `0026`). |
| `0020_staging_bucket` | **Requires owner / service-role privileges** — it inserts a row into `storage.buckets` and creates policies on `storage.objects`, which the ordinary anon/authenticated roles cannot do. Run it as the project owner in the SQL editor (or with the service-role connection), not from an app-side client. **Apply it *before* deploying the code that uses the staging bucket** (the Wave-3 zip-upload path: `api/staging-url`, `lib/staging.ts`, `api/populate-package`); without the bucket every whole-course zip upload fails at the signed-URL step. It is additive — a private `staging` bucket plus four owner-prefix RLS policies namespaced to it; no existing table, policy, or bucket changes. |

#### The `staging` bucket: 24-hour TTL is an operator responsibility

`0020` creates the platform's **only** object-storage use: a private `staging`
bucket that holds a zip (or raw source file) just long enough for the
populate/import run to consume it. It is staging, never a home — nothing durable
lives there, nothing reads from it after the run that staged it, and no
permalink ever points at it. Permanent content lives in the educator's GitHub
repositories; trial content lives in `sandbox_files`.

**Supabase Storage has no automatic bucket TTL**, so the 24-hour lifetime is a
contract the code and an operator sweep uphold together:

1. The populate/import path deletes each staged object as soon as it has been
   consumed successfully (`deleteStagingObject`, `apps/web/src/lib/staging.ts`).
2. A failed or abandoned run leaves an orphan. **Set up an operator or cron
   sweep that deletes every object in the `staging` bucket older than 24
   hours** (service role; it bypasses RLS). Nothing in the product may depend on
   a staged object surviving that long.
3. Anything still present after 24h is garbage by definition, not data loss —
   the educator still has their original file.

Access is owner-scoped: an object's name must begin with the uploader's user id,
and the `is_active_user()` ban backstop from `0018` applies to reads as well as
writes. There is no anonymous URL for a staged object; every read goes through a
signed URL.

The whole-course zip limit is **50 MB** (`MAX_PACKAGE_ZIP_BYTES`), a stated
product limit — the bytes bypass the Vercel function body entirely by going
straight to this bucket via a signed URL.

## 2. Deploy the web app to Vercel

1. **Vercel → Add New → Project → import the `wangyu16/Alembic` repo.**
2. **Root Directory:** `apps/web`. Vercel detects the pnpm workspace and
   installs from the repo root automatically; workspace packages are consumed
   as source via `transpilePackages`, so no build of the packages is needed.
3. **Framework preset:** Next.js (auto-detected). Leave build/output defaults.
4. **Node.js version:** 22.x (Project Settings → General).
5. Add the **Environment Variables** (Production) below, then **Deploy**.

### Environment variables (Vercel → Settings → Environment Variables)

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL        = https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY   = <publishable/anon key>
SUPABASE_SECRET_KEY             = <service-role/secret key>   # admin module + research export (M35/M36)

# AI (workspace asks, /edit included): the credit ledger + Alembic's metered gateway (ledger-v3 §11).
# No Gemini/LiteLLM fallback for workspace asks any more: without these, every AI ask is refused
# ("The AI assistant isn't available on this site right now."). See the AI note below.
DATABASE_URL                    = <direct Postgres URL>        # the ledger (lib/db.ts)
TRY_GATEWAY_URL                 = https://<alembic-gateway-host>   # Alembic's own gateway (apps/gateway), name kept
RESEARCH_EXPORT_SALT            = <random secret>            # stable pseudonyms in the research export (M34)
RATE_LIMIT_SECRET               = <random secret>            # optional: keys rate-limit counters (Track A.6); falls back to the secret key

# GitHub App (publishing)
GITHUB_APP_ID                   = <App ID>
GITHUB_APP_SLUG                 = <app slug>   # 2026-10-27: the app is "Alembic Publisher", slug alembic-publisher (renamed from alembic-dev-yu; commits are signed alembic-publisher[bot] from now on)
GITHUB_APP_PRIVATE_KEY          = <PEM with literal \n, one line>
GITHUB_TEMPLATE_OWNER           = <github username/org owning the templates>
GITHUB_PUBLIC_TEMPLATE          = alembic-public-template
GITHUB_PRIVATE_TEMPLATE         = alembic-private-template
```

Notes:
- **`SUPABASE_SECRET_KEY`** is the only way `/admin` (the research/ops module)
  works — without it the page shows a "needs the service key" notice. It is the
  service-role key; besides `requireAdmin` paths it backs the **public reads**
  of the permalink resolver (`/d/{docId}`, published public files only) and
  Discover's Elements list (shared public files of published courses), the
  report rate limit's shared counters, and anonymous visitors' de-identified
  discovery events (Phase 5 Track A.6–A.7) — see
  [specs/data-handling-review.md](specs/data-handling-review.md).
- **`RESEARCH_EXPORT_SALT`** keeps de-identified pseudonyms stable across
  exports; if unset it falls back to the secret key (still one-way, but rotates
  if you rotate the key). Set a dedicated random value for the pilot.
- **AI asks (ledger-v3 §11, from branch `phase5/workspace-v3`):** every
  workspace AI ask, including the classic editor's (`/edit`), is a quick ask
  on the credit ledger, paid by the person asking, through Alembic's metered
  gateway. The old governor path (Gemini-direct or self-hosted LiteLLM via
  `GEMINI_API_KEY` / `AI_GATEWAY_URL` / `AI_GATEWAY_API_KEY` /
  `AI_MODEL_*`, with `AI_TOKEN_BUDGET`) is **gone** for workspace asks; there is
  no code fallback. Any deployment serving `/edit` therefore needs, before
  this code reaches it: `DATABASE_URL`, `TRY_GATEWAY_URL` (a running
  `apps/gateway`), a row in `credit_prices` (no price → every ask refused), and
  migrations applied **through `0093_v3_quick_asks.sql`**. Otherwise the AI
  features fail closed with "The AI assistant isn't available on this site
  right now." (editing, saving and Publish keep working). Production has none
  of these yet; its v2 cut-over (A1) replaces this path.

The first deploy will use the default `*.vercel.app` URL; the custom domain is
step 3.

## 3. Custom domain: alembic.orz.how (Cloudflare DNS)

1. **Vercel → Project → Settings → Domains → Add** `alembic.orz.how`. Vercel
   shows the DNS target.
2. **Cloudflare → orz.how → DNS → Add record:**
   - Type **CNAME**, Name `alembic`, Target `cname.vercel-dns.com`
     (use the exact target Vercel shows).
   - **Proxy status: DNS only** (grey cloud) — let Vercel handle TLS/CDN.
3. Wait for Vercel to verify and issue the certificate.

## 4. Point auth + GitHub App at the production URL

- **Supabase → Authentication → URL Configuration:**
  - **Site URL:** `https://alembic.orz.how`
  - **Redirect URLs:** add `https://alembic.orz.how/**`
  - (Keep `http://localhost:3000/**` for local dev.)
  - The GitHub OAuth app's callback (in the Supabase GitHub provider) stays the
    `https://<project-ref>.supabase.co/auth/v1/callback` URL — unchanged.

- **GitHub App → Settings:**
  - **Callback URL** and **Setup URL:** `https://alembic.orz.how/api/github/installed`
    (add alongside or replace the localhost ones).
  - **Homepage URL:** `https://alembic.orz.how`.

## 5. Smoke-test production

At `https://alembic.orz.how`:

1. Sign in with GitHub → land in the workspace.
2. Create a course, open a chapter's study guide (the in-file editor needs the
   worker, §7), edit, save.
3. Draft with AI (needs an approved AI account, see the user-governance notes
   in [Status.md](Status.md)); add practice questions.
4. Connect publishing → Publish to GitHub → Publish website → open the live
   site link.
5. List on Discover → confirm it shows on `/portal`.
6. Verify the published public repo's history has **no** `private-instructor`
   paths (the core invariant) — e.g. `gh api repos/<you>/<pkg>-oer/git/trees/main?recursive=1`.

## 6. Enable the admin / research module

`/admin` (study readiness, research export, AI-usage dashboard, participant &
report management) is gated by `profiles.is_admin`. After you've signed in at
least once (so your `profiles` row exists), flag yourself in the Supabase SQL
editor:

```sql
update profiles set is_admin = true where github_username = '<your-gh-handle>';
```

Then open `https://alembic.orz.how/admin`. If it reports the service key is
missing, `SUPABASE_SECRET_KEY` isn't set (step 2).

For the full operator + live-verification + pilot sequence, follow
[PilotReadiness.md](PilotReadiness.md).

## Notes & deferrals (v0.1)

- **Worker tier:** deployed for file generation only (§7). Its **job queue**
  and agent lane are deferred: site builds still run in-process in the Next
  server. If packages grow large or builds slow, move the site build +
  `publishToBranch` into the worker behind a queue (see the roadmap).
- **Secrets:** never commit real keys; they live only in Vercel env (prod) and
  `apps/web/.env.local` (local).
- **CI:** GitHub Actions runs typecheck + tests + web build on every push;
  keep it green before deploying.

## 7. Worker (Fly app `alembic-worker`)

The worker generates the self-contained `.md.html` / `.slides.html` /
`.paged.html` files the workspace hosts for editing and offers as downloads.
Deploy from the **repo root** (the Docker build context is the monorepo):

```bash
fly deploy --config apps/worker/fly.toml
```

Then set on Vercel `WORKER_URL=https://alembic-worker.fly.dev` and the same
`WORKER_TOKEN` as the worker's secret (`fly secrets set WORKER_TOKEN=…`). The
token is required: without it the worker fails closed (every request, `/health`
included, answers 503). **Redeploy the worker whenever `pnpm-lock.yaml` or a package it
uses changes** (`apps/worker`, `packages/generators`, `packages/renderer`,
`packages/package-contract`): it installs with `--frozen-lockfile` from the
committed lockfile, independently of the Vercel deploy.
