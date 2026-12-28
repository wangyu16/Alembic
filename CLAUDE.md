# Alembic — Claude Code Instructions

> **orz family:** this repo is one member of the orz family — before changing anything another member depends on, read the family docs via [`../CLAUDE.md`](../CLAUDE.md) (contracts, shared rules, release order, and drift ledger in `../docs/`).

Alembic is an authoring and publishing platform (GitHub as storage, GitHub
Pages as the website engine, a workspace, an AI assistant, discovery); its first
use is open educational resources, with Coursewerk as the content profile.
Educators organize knowledge and pedagogy; the platform handles saving,
versioning, publication and reuse.

**Alembic and Coursewerk: the boundary (owner, FD-09/FD-10, restated 2026-10-30 after
recurring mix-ups).** Alembic provides only the *tooling and mechanism* for authoring and
publishing: workspace, editors, saving and history, people and permissions, storage on
GitHub, Publish and the website, the AI assistant's plumbing, discovery. It has **no
opinion about content**. Anything about what a course says or contains (structure, quality,
licence, accessibility, copyright, attribution, answer keys, what counts as ready) is
Coursewerk's: Coursewerk defines it, and Alembic only runs what the Coursewerk profile hands
it. A file is public or private by where it is, never by its text. Before adding any check,
rule or message that looks at content, stop: it belongs in Coursewerk, not Alembic.
Coursewerk is maintained in the family root's `coursewerk/` (FD-12, 2026-11-02); its own
`CLAUDE.md` governs work there.

Educators are NOT developers — never surface Git/developer concepts in
educator-facing UI or messages (use save, preview, publish, snapshot, restore,
adapt, cite, share).

## Key documents

- [docs/goal.md](docs/goal.md) — product vision (authoritative; do not contradict it)
- [docs/Roadmap.md](docs/Roadmap.md) — phased development plan
- [docs/InitialReleasePlan.md](docs/InitialReleasePlan.md) — v0.1 scope, milestones M0–M8
- [docs/Status.md](docs/Status.md) — sub-module status tracker. **Update it whenever a sub-module's status changes.**
- [docs/DecisionLog.md](docs/DecisionLog.md) — dated record of concrete
  decisions (the "why"), permanent by-design constraints, and the deferred
  future plan. Add an entry when a non-obvious decision or deferral is made.
- docs/specs/ — written specs (package contract, etc.)
- [docs/specs/storage-and-write-paths.md](docs/specs/storage-and-write-paths.md) —
  **the three-store contract + repo-first write-through rule**: GitHub is the
  only permanent store; Postgres is trial store + rebuildable projection
  (never a write input); published writes go validate → commit → project →
  record SHA, fail-loudly; slots not placeholders. Implementation:
  [docs/StorageWritePathPlan.md](docs/StorageWritePathPlan.md); acceptance is
  verified blind against [docs/blind-critique/acceptance-spec.md](docs/blind-critique/acceptance-spec.md)
  (frozen — amend only via its dated Amendment log, never quietly).
- [docs/specs/educator-version-contract.md](docs/specs/educator-version-contract.md) —
  **the "just enough git" contract**: the closed list of educator version-control
  verbs and their Git translations, the permanent exclusions (branch/merge/PR/
  rebase — never surfaced), the two-pointer publish model, the no-merge
  divergence policy, and the lean-`.md`-source ruling. Version-control features
  and UI must trace to a verb here; never add Git concepts outside it.
- [docs/specs/upload-contract.md](docs/specs/upload-contract.md) — **the
  Alembic⇄Coursewerk package upload contract**: the hard rules a package MUST
  satisfy to upload/save/publish cleanly (block-id format, asset refs, concept-map
  path, slide-engine parity, two-repo, manifest), each with its gate cross-check,
  plus the Alembic-side ingest fixes the populate path still needs. Keep
  `package-contract`, `release-gates`, the `alembic-package` skill, and
  Coursewerk's `check_oer.mjs` in sync with it.
- [docs/SteeringNote.md](docs/SteeringNote.md) — **owner's living steering
  note** (2026-07 direction; refined ahead of the specs — newer thinking wins
  until folded back). Read it before any design/architecture work.
- [.claude/skills/alembic-package/SKILL.md](.claude/skills/alembic-package/SKILL.md) —
  **agent skill for authoring a whole package OFFLINE** (directory→repo map,
  manifest, file formats, identity, pre-upload validation). Its structural rules
  mirror `validatePackageForImport` (`package-ops`) + `repoForPath`
  (`package-contract`) — keep the three in sync.
- [docs/specs/self-contained-editing.md](docs/specs/self-contained-editing.md) —
  **2026-07 design direction:** editing offloads to self-editing files
  (`.md.html` / `.slides.html` / `.paged.html` from the sibling orz-family
  projects); the workspace plugs in their in-file editors and builds no
  editors of its own; Studio (`/studio`) is removed (2026-07-04, replaced by
  `/guide`); a **document
  contract** gives origin parity (created in workspace / uploaded / committed
  directly to GitHub all register equally); **every file gets a permalink**
  (cite + insert).

## Commands

```bash
pnpm install          # all workspaces
pnpm typecheck        # tsc --noEmit in every workspace
pnpm test             # vitest in every workspace that has tests
pnpm dev:web          # Next.js dev server
pnpm --filter @alembic/web build   # production build (CI runs this)
```

CI (`.github/workflows/ci.yml`) runs typecheck + test + web build on Node 22.
All three must pass before any push.

## Architecture rules (non-negotiable)

1. **Two-repo invariant.** A package = paired public + private GitHub repos.
   `private-instructor` content must NEVER be staged to the public repo, even
   transiently. Enforcement lives in `packages/package-contract`
   (`assertPathAllowedInRepo`, fail-closed) and `packages/github-bridge`
   (`validateCommitPlan`). Never add a bypass, override flag, or alternate
   commit path that skips this check.
2. **`packages/package-contract` is pure** — no IO, no framework imports. It is
   the single owner of the package schema. Everything else consumes it.
3. **The editor UI is a replaceable client.** UI code calls package operations
   in `packages/package-ops`; it never touches files, Git, or schema internals
   directly. Every writer — UI server actions, the agent/worker, plugged-in
   in-file editors — goes through the one validated write path:
   `writeThrough` (files) and `updateManifest` (the manifest), which validate,
   commit first for a published package, then update the projection
   ([storage-and-write-paths.md](docs/specs/storage-and-write-paths.md)).
   Never add a route around them. (The end-state "editor UI" is the in-file
   editors of `.md.html`/`.slides.html`/`.paged.html`, hosted by the
   workspace — see self-contained-editing.md; the local studio is gone.)
4. **Repos are the source of truth.** App-side DB state must always be a
   rebuildable projection of repository content.
5. **`packages/github-bridge` is the only code that talks to GitHub.**
6. **AI is provider-swappable.** Workflow code depends only on `AIProvider`
   (`packages/ai-assist`); AI calls go through the gateway, which meters them.
   Never hardcode a provider or model name outside `packages/ai-assist`.
7. **Block IDs are immutable and never reused.** AI rewrites must preserve
   them; validate with `validateBlockIds` on every save path.
8. **Publish/registration always requires explicit educator approval**
   (Tier 3). Never automate past it.
9. **Phases 3–8 land as durable logic + thin disposable client** (the
   editing/viewing UI is overhauled after v1.0). Extend via existing seams —
   carrier kind registry, `CHANGE_KINDS`+tiers, entitlement resolver,
   `research-events` enum, additive+versioned manifest — never a parallel
   mechanism; layers are closed. Durable artifacts carry typed data, not
   rendered HTML. See [docs/specs/forward-compatibility.md](docs/specs/forward-compatibility.md).

## Conventions

- TypeScript everywhere, strict mode; workspace packages are consumed as
  source (`exports` → `./src/index.ts`) and transpiled by Next/tsx/vitest.
- Intra-package relative imports are **extensionless** (`./layers`, not
  `./layers.js`) — Turbopack cannot resolve `.js`-suffixed imports to `.ts`
  source in transpiled workspace packages.
- Markdown parsing/rendering goes through `@alembic/renderer` (orz-markdown).
  Never add a second markdown parser.
- Tests live next to source (`*.test.ts`, vitest). Anything touching the
  public/private boundary needs adversarial tests, not just happy-path.
- Research events: log via `@alembic/research-events`; logging failures must
  never break an educator workflow.
- **Every control answers at once** ([docs/specs/ui-response.md](docs/specs/ui-response.md), owner 2026-12-05): a
  button that waits shows its busy words at once and can't be pressed twice — a form submit is `SubmitButton`, an
  async click is `BusyButton` (or `disabled` while busy); every other `<button>` is `type="button"`; the outcome shows
  near the control without a reload. Enforced by `apps/web/src/ui-response.test.ts`.

## Workflow

- **Plan before implementing.** Always produce a thorough, modularized plan
  first. When the work decomposes cleanly, break it into independent pieces and
  employ **subagents to implement and verify concurrently** (disjoint packages /
  files), then integrate by hand. Place durable logic first, thin client last
  (see rule 9).
- Commit and push to `main` (https://github.com/wangyu16/Alembic) when each
  major step completes, after typecheck + tests + build pass locally.
- **Always update [docs/Status.md](docs/Status.md)** in the same commit as the
  work it tracks — every status change (✅/🔄/⏸/⬜), new milestone, deferral, or
  pending operator action. Status.md is the canonical tracker; never let it drift.
- **After each phase, run a coherence pass** over the goal/plan/status docs
  ([goal.md](docs/goal.md), [Roadmap.md](docs/Roadmap.md), Status.md, and
  [docs/specs/](docs/specs/)): verify status matches the code, the docs don't
  contradict each other or the product vision, and the future plan still holds —
  fix drift before starting the next phase. (Fan out read-only audits when broad.)
- Secrets live in `apps/web/.env.local` (gitignored); `.env.example` documents
  the required variables. Never commit real keys.
