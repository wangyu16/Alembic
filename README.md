# Alembic

An open educational resource (OER) ecosystem for STEM. Raw, messy course
materials go in; refined, reusable open educational resources come out —
educators organize knowledge and pedagogy while the platform handles
structure, versioning, publication, provenance, and reuse on GitHub-backed
infrastructure.

**Status:** Alembic v3 runs in production at **https://alembic.orz.how** (since
2026-11-25); the testing site is https://alembic-test.orz.how. Both run on
self-hosted VMs with Supabase as the database; see
[docs/Deployment.md](docs/Deployment.md). Rule of thumb for course files: only
Private is private; everything else is public. What is built and what is next:
[docs/Status.md](docs/Status.md). Product vision: [docs/goal.md](docs/goal.md).

## Repository layout

```
apps/
  web/                  Next.js app (authoring workspace, API routes)
  worker/               background worker: write-queue committer, site builds
                        and publishing, scheduled jobs
  gateway/              AI gateway: meters every AI call against the credit ledger
  fetch-proxy/          the course assistant's only way to read web pages
  backup/               nightly encrypted database backups (production)
packages/
  package-contract/     package schema, block identity, two-repo invariant (pure TS)
  package-ops/          UI-independent package operations; the validated write path
  renderer/             orz-markdown wrapper: preview, student pages, course site
  carriers/             carrier codec + kind registry (pure TS)
  generators/           worker-side generation through orz-mdhtml/-slides/-paged
  editor-kit/           host-agnostic editor-module interface
  github-bridge/        the only code that talks to GitHub
  notify/               email: notifications, invitations, one-click links
  ai-assist/            provider-swappable AI interface (AIProvider)
  ai-operations/        typed catalog of AI operations (pure metadata)
  a11y/                 accessibility checks over rendered HTML (pure TS)
  research-events/      research event taxonomy + logger
templates/              files for the public/private template repositories
docs/                   product vision, roadmap, plans, specs
```

## Development

Requires Node ≥ 22 and pnpm.

```bash
pnpm install
pnpm typecheck    # all workspaces
pnpm test         # all workspaces
pnpm dev:web      # Next.js dev server
```

Environment variables (local only, never committed): copy `.env.example` to
`apps/web/.env.local` and fill in values.

## License

[MIT](LICENSE) © 2026 Yu Wang
