# @alembic/web

The Alembic web app (Next.js App Router, TypeScript): the workspace, the course pages, the assistant, Discover, the
Guide (`/guide`) and the public permalinks. It runs in production at https://alembic.orz.how (testing:
https://alembic-test.orz.how) as a container on a self-hosted VM, not on Vercel; see
[docs/Deployment.md](../../docs/Deployment.md).

## Develop

From the repository root:

```bash
pnpm install
pnpm dev:web                         # http://localhost:3000
pnpm --filter @alembic/web build     # production build (CI runs this)
```

Local setup (Supabase, GitHub sign-in, the GitHub App) is in [docs/LocalSetup.md](../../docs/LocalSetup.md) and
[docs/GitHubAppSetup.md](../../docs/GitHubAppSetup.md). Secrets go in `apps/web/.env.local` (gitignored).

Pages live under `src/app/`. The visual system is described in [DESIGN.md](DESIGN.md) and the product register in
[PRODUCT.md](PRODUCT.md).

The site's fonts (Geist, Geist Mono, Source Serif 4; SIL OFL) are committed in `src/app/fonts/` and loaded with
`next/font/local`, so the build fetches nothing from the network for them.

## Deploy

`scripts/deploy-testing.sh` and `scripts/deploy-production.sh` build the image and start it on the testing or
production VM; [docs/runbooks/production.md](../../docs/runbooks/production.md) has the production steps.
