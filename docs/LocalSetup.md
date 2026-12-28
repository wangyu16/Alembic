# Local Setup — Supabase + GitHub sign-in (M1)

What you need to run Alembic locally: a Supabase project (Postgres + Auth) and
a GitHub OAuth app for sign-in. Do these once. ~10 minutes.

The order matters: create the Supabase project first (you need its URL to
register the GitHub OAuth app), then GitHub, then wire them together.

---

## 1. Create the Supabase project

1. https://supabase.com/dashboard → **New project**. Pick a name (e.g.
   `alembic-dev`), a strong database password, and a region near you.
2. Wait for it to provision (~2 min).
3. Open **Project Settings → Data API** (or **API**) and note two values:
   - **Project URL** — looks like `https://abcdefgh.supabase.co`
   - **anon / public key** (newer projects call it the **publishable key**) —
     the *public* key, safe to ship to the browser. **Not** the secret/service key.

The part of the URL before `.supabase.co` (here `abcdefgh`) is your
**project ref** — you need it in step 2.

## 2. Create the GitHub OAuth app (identity only)

1. https://github.com/settings/developers → **OAuth Apps** → **New OAuth App**.
2. Fill in:
   - **Application name:** `Alembic (dev)`
   - **Homepage URL:** `http://localhost:3000`
   - **Authorization callback URL:**
     `https://<project-ref>.supabase.co/auth/v1/callback`
     (use your real project ref from step 1)
3. **Register application**, then **Generate a new client secret**.
4. Note the **Client ID** and **Client secret**.

> This is sign-in identity only — no repository scopes. Repository access comes
> later (M5) through a separate GitHub *App*, not this OAuth app.

## 3. Wire GitHub into Supabase Auth

1. Supabase dashboard → **Authentication → Sign In / Providers → GitHub**.
2. Enable it; paste the **Client ID** and **Client secret** from step 2. Save.
3. **Authentication → URL Configuration:**
   - **Site URL:** `http://localhost:3000`
   - **Redirect URLs:** add `http://localhost:3000/**`
     (this allows the `/auth/callback` return after sign-in)

## 4. Apply the database schema

1. Supabase dashboard → **SQL Editor → New query**.
2. Run **each** file in [`supabase/migrations/`](../supabase/migrations/) in
   order, pasting the contents and clicking **Run**:
   - `0001_init.sql` → `profiles`, `packages`, `sandbox_files`, `research_events`
   - `0002_ai_invocations.sql` → `ai_invocations` + the rate-limit function
     (required for the M3 AI features)
3. Confirm in **Table Editor** that the five tables exist.

> **Beyond M1 sign-in.** `0001` + `0002` are the minimum to sign in and author.
> To exercise later features locally, run the rest of
> [`supabase/migrations/`](../supabase/migrations/) in order too — each file's
> header says if it needs special handling (the old notes on the early ones are
> in [archive/Deployment-v0.1.md §1](archive/Deployment-v0.1.md)). Two matter most for local work:
> **`0020_staging_bucket`** is required before the whole-course **zip upload**
> works at all (the zip goes straight to a private `staging` bucket via a signed
> URL), and it must be run **as the project owner** in the SQL editor because it
> writes `storage.buckets` and `storage.objects` policies. **`0019_document_tags`**
> is needed for asset tags/metadata.

## 5. Local environment file

Create `apps/web/.env.local` (gitignored) with the values from step 1:

```
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon / publishable key>

# AI asks (optional locally): the credit ledger + Alembic's metered gateway (ledger-v3 §11).
# GEMINI_API_KEY no longer powers workspace asks; without these two, AI asks say
# "isn't available on this site right now". Also needs migrations through 0093
# and a credit price (credit_prices).
DATABASE_URL=<direct Postgres URL>
TRY_GATEWAY_URL=<URL of a running apps/gateway>
```

Restart `pnpm dev:web` after editing `.env.local` so the new values load.

## 6. Run it

```bash
pnpm dev:web
```

Open http://localhost:3000 → **Sign in** → **Continue with GitHub**. After
authorizing, you land in the workspace. Create a package — it starts **empty**
(no sample content; the chapter's five documents are declared slots that get a
file only once you write something) — then open the editor, add a section to the
study guide, watch the live preview, and save.

### Quick checks if something's off

- **"Supabase is not configured"** → `.env.local` missing or the dev server
  wasn't restarted after creating it.
- **Redirect/`redirect_uri` mismatch after GitHub** → the OAuth callback URL
  (step 2) must be the `…supabase.co/auth/v1/callback` URL, and Supabase's
  Redirect URLs (step 3) must include `http://localhost:3000/**`.
- **Signed in but the workspace is empty / RLS errors** → confirm the
  migration ran and `on_auth_user_created` created a row in `profiles`.
