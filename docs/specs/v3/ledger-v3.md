# AI credit ledger (v3) — mini-spec

**Status:** draft 3 for gate G7, 2026-10-27 (two review rounds; resolutions
§8 and §9). Module C1. Design source: `ALEMBIC-WORKSPACE-DESIGN.md` §11; rulings
R9, R27 (Stripe top-ups and operator grants to specific users or cohorts),
O7.

## 1. Model: accounts, lots, holds

Credit is held in **lots**. Every operation locks the account row, so
concurrent operations on one account are serialised (L-1).

```sql
create table public.ledger_accounts (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('user','course-allowance','demo-budget','cohort-pool')),
  user_id    uuid references public.profiles(id),
  package_id text references public.packages(id),
  month      date,
  check ((kind = 'user' and user_id is not null and package_id is null and month is null)
      or (kind = 'course-allowance' and package_id is not null and month is not null and user_id is null)
      or (kind = 'demo-budget' and month is not null and user_id is null and package_id is null)
      or (kind = 'cohort-pool' and user_id is null and package_id is null and month is null)),
  debt       numeric(14,4) not null default 0 check (debt >= 0)   -- overruns not covered by any lot (§3.4)
);
create unique index on public.ledger_accounts (user_id) where kind = 'user';
create unique index on public.ledger_accounts (package_id, month) where kind = 'course-allowance';
create unique index on public.ledger_accounts (month) where kind = 'demo-budget';

create table public.credit_lots (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.ledger_accounts(id),
  credit_kind text not null check (credit_kind in ('granted','paid')),
  source      text not null,             -- 'grant:<grant id>', 'top-up:<stripe event>', 'transfer:<id>'
  remaining   numeric(14,4) not null check (remaining >= 0),
  expires_at  timestamptz,               -- granted lots only; paid lots never expire
  created_at  timestamptz not null default now(),
  unique (account_id, source)
);

create table public.holds (
  id         uuid primary key default gen_random_uuid(),
  job_id     uuid not null unique,       -- one hold per job; extending adds hold_lots
  account_id uuid not null references public.ledger_accounts(id),
  status     text not null check (status in ('open','released')),
  captured   numeric(14,4) not null default 0,
  margin     numeric(14,4) not null
);
create table public.hold_lots (hold_id uuid references public.holds(id), lot_id uuid references public.credit_lots(id), amount numeric(14,4) not null check (amount > 0), primary key (hold_id, lot_id));

create table public.ledger_entries ( … as draft 1, plus lot_id, hold_id; idempotency_key unique, prefixed by kind (§3.6) );
create table public.credit_grants ( … as draft 1, amount check (amount > 0), per_member boolean not null );
create table public.cohort_members (cohort_id uuid, user_id uuid, added_by uuid not null, added_at timestamptz, primary key (cohort_id, user_id));
```

- **Lot order:** a hold draws from granted lots with the earliest expiry
  first, then from paid lots, oldest first (L-6).
- **The balance** of an account is `sum(remaining)` over its unexpired lots,
  minus `debt`. Held amounts have already left their lots' `remaining`;
  that is the whole sign convention (L-2).

## 2. Grants, RLS, append-only

- **Grants and RLS (L-10):** `revoke all` from anon and authenticated on
  every ledger table. RLS allows members only to SELECT their own user
  account, its lots and entries; an owner may also read the course
  allowance. Every write goes through definer functions (§3), which are
  revoked from public, anon and authenticated and granted to
  `service_role` only.
- **Append-only (L-17):** `ledger_entries` has a `before update or delete`
  trigger that raises, for every role including the owner. `credit_lots`,
  `holds` and `hold_lots` change only inside the definer functions; each
  change writes a matching entry.
- **Actor (L-11):** every function takes `p_actor uuid`, set by the server
  from the verified session (a route never passes a user id from the
  request body; a scan test checks this). The function checks the actor
  itself:
  - `fund_allowance`: `course_role_of(package, actor) = 'owner'`;
  - `credit_grant` and `cohort_add`: `profiles.is_admin`;
  - the deputy-billing option: owner only.

## 3. Operations

### 3.1 Grants and cohorts (L-8)

- `credit_grant(actor, grant)`:
  - a user grant creates one lot on that user's account;
  - a cohort grant is either per member (`per_member`: each member's lot
    is created when they are added) or a pool on a cohort account.
- `cohort_add(actor, cohort, user)`: operator only. Creates the member's
  lot with source `grant:<grant>:<user>`, which is unique, so leaving and
  rejoining never yields a second lot. Adding after the grant's
  `expires_at` or `ended_at` creates nothing.
- Ending a grant (`ended_at`) expires its unused lots at once. Spent credit
  is never clawed back.

### 3.2 Top-ups (L-12)

The Stripe webhook:
1. verifies the signature and re-fetches the event from Stripe;
2. accepts only `checkout.session.completed` with `payment_status = paid`,
   or `checkout.session.async_payment_succeeded`;
3. takes the user id from the server-set `client_reference_id` (never from
   the payload body);
4. converts with the price row in force when the checkout was created
   (`credit_prices`, versioned);
5. creates a paid lot, source `top-up:<event id>`.

`charge.refunded` and `charge.dispute.created` reduce that lot's
`remaining` by the refunded credit. If the credit was already spent, the
rest goes to `debt`, and the account's new holds are refused until the debt
is cleared.

> **Amended 2026-10-27 (E5 adversarial review, migration 0044).**
> - Disputes use `charge.dispute.funds_withdrawn` and
>   `charge.dispute.funds_reinstated` instead of `.created`. Inquiries move
>   no money, and a won dispute gives the credit back (paying debt first).
> - Refunds and disputes are kept as the **state** of each payment: Stripe's
>   running refund total, plus disputes whose money is withdrawn. Credit is
>   reconciled to `paid − refunded − withdrawn` after every event, so event
>   order, retries, and a refund arriving before the payment is recorded
>   all end the same.
> - Credits are rounded to the ledger's 4 decimals, so there is no
>   rounding dust.
> - Paid events that can't be matched go to `stripe_problems` for the
>   operator.

### 3.3 Course allowance (L-7)

- `fund_allowance(actor, package, month, amount)`: owner only. It moves
  **paid** credit only, from the owner's lots to a new lot on the
  allowance account (`transfer:<id>`).
- Granted credit can't be moved, so its expiry can't be escaped.
- At month end the unused allowance returns to the owner's account as paid
  credit. On a transfer of ownership, it returns to the old owner.

### 3.4 Holds, captures, release (L-1–L-5, L-15, L-16)

All under the account row lock.

**`hold(actor, job, account, estimate)`:**
- Idempotent by `hold:<job>`.
- Draws `estimate` from lots in lot order into `hold_lots`; refuses if the
  balance is below the estimate (fail closed).
- `margin = min(max(10% of estimate, 1), the account's free margin)`. Each
  account may have at most **5 credits of margin outstanding** across all
  open holds, so parallel holds can't compound an overrun.
- **`extend(job, more)`** adds lots to an open hold; it is used when a job
  outgrows its estimate (A-5).

**`capture(job, call_id, cost)`:**
- Idempotent by `capture:<job>:<call_id>`. A repeat with a different cost
  raises an alert and is not applied (L-13).
- The cost is rounded **up** to 4 decimals.
- It adds to `holds.captured`. The part beyond the hold's drawn amount is
  first drawn from lots (in lot order), then from the margin; anything
  beyond that goes to the account's `debt`. Every overrun is recorded,
  never free (L-2).
- On a released hold, the cost is drawn from lots directly and the rest
  goes to debt (L-3).

**`release(job)`:**
- Idempotent by `release:<job>`; it is a no-op once the hold is
  `released` (L-4).
- Returns `drawn − captured` (never below 0) to the hold's lots, in reverse
  lot order. A lot that has expired meanwhile expires the returned amount
  at once (L-6).

**`refund(actor, job, call_ids[], reason)`:**
- Idempotent by `refund:<job>:<call_id>`.
- Refunds at most the captured cost of exactly those calls (L-5).
- Credit goes back to the lots it came from, and the expired-lot rule
  applies.
- "Platform fault" is decided by the platform: sandbox loss, gateway 5xx,
  a failed call. It is never set from a request.

**Orphan sweep (L-16):** every 5 minutes, holds of jobs that ended, or
that have shown no activity for 1 hour, are released.

**Late usage (L-3):** a nightly job reconciles the gateway's usage records
against the captures and applies any missing ones.

### 3.5 Gateway callbacks (L-14)

The gateway's usage callback is authenticated:
- an HMAC signature with a shared secret;
- a timestamp, with replay-window checks;
- the job's key id, which must match `jobs.gateway_key_id`.

Anything else is refused.

### 3.6 Idempotency keys (L-13)

Every key is prefixed by kind and scoped: `hold:<job>`,
`capture:<job>:<call>`, `release:<job>`, `refund:<job>:<call>`,
`top-up:<event>`, `grant:<grant>:<user>`, `transfer:<id>`.

## 4. Who pays

As draft 1 §3 (requester; course allowance for automatic work; the owner
for a deputy's "approve and draft materials" if the owner turned that on;
demo budget for try mode). Quick asks hold and capture on the asker's
account. The **existing `ai.ts` governor path is removed** for every AI call
that moves to the ledger: its rate-limit and budget checks fail open (L-18).

### 4.1 `ai_jobs.kind` is a billing class, never a task kind (2026-11-16)

`ai_jobs.kind` (`request`, `automatic`, `checkpoint`, `deputy-draft`,
`quick-ask`, `try`) says **who pays and under which rules** (§3.3, §3.4,
§4, §11): it is a billing class. It never names what the work is. A new
task (a ready-made task of the course type, a task an add-on brings, a new
Needs-you action that starts a job) maps to an **existing** billing class,
usually `request` (the person who starts it pays) or `automatic` (the
course allowance pays); it never adds a value to this list. What the task
is lives on the job (`agent_jobs.task_id`, `task_source`, migration 0099;
extension-seams-v3 §2). A new billing class is a ledger change (new payer
rules, new claims here), never a side effect of a new task.

### 4.2 One meter, one rule: one ceiling per assistant job (owner 2026-12-01)

Credit is metered and regulated only by Alembic. A `request` job (typed, ready-made, combine, conversation) holds
`min(max_job_credits(), floor(free credit))` (0109; operator setting "Largest single assistant job", default 300);
under 5 credits free nothing starts. A conversation's default is `min(200, ceiling)`, its raise at most the ceiling;
the orchestrator lowers a waiting job's hold to the ceiling in force at start. A type package's task says nothing about
cost (its old `size` is ignored). The person is charged only what is used; Stop ends a job at any time. Quick asks
(§11) and try mode (§6) keep their own per-call holds. Details and the gateway's realistic per-call bound:
agent-runtime-v3 §24.

## 5. Units (A-4)

One credit has a price in USD (`credit_prices(version, usd_per_credit,
from)`, operator-set). The gateway reports cost in USD; `capture` converts
with the price in force at the hold.

## 6. Demo budget (A-6)

A `demo-budget` account per month, funded by the operator through
`credit_grant`. Try mode holds against it with the per-browser and
per-network limits of design §11.5.

## 7. Claims

| Claim | What |
|---|---|
| L.1 | entries are append-only for every role, including the table owner (trigger) |
| L.2 | property test over random operation sequences: balance = sum of unexpired lot remainders − debt, and equals grants + top-ups + transfers − captures − expiries − refunds-out + refunds-in |
| L.3 | concurrent holds and quick asks on one account never take more than the balance (**real Postgres**, many connections) |
| L.4 | hold, capture, release, refund are idempotent; a repeated capture key with a different cost alerts and is not applied |
| L.5 | an overrun beyond hold + margin goes to debt; debt blocks new holds |
| L.6 | a late capture after release is charged |
| L.7 | lot order: earliest-expiring granted first; release into an expired lot expires it; expiry never touches paid lots |
| L.8 | the allowance takes paid credit only, and returns unused at month end |
| L.9 | cohort add is operator-only, once per (grant, user), and creates nothing after the grant ended or expired |
| L.10 | members can't insert, update or delete any ledger table; they read only their own account |
| L.11 | functions check the actor themselves (owner, operator); no route passes a body-supplied user id (scan) |
| L.12 | Stripe: unsigned or unpaid events refused; refund or dispute reduces credit or creates debt |
| L.13 | gateway callbacks without a valid signature, or with another job's key, are refused |
| L.14 | the orphan sweep releases holds of dead jobs |
| L.15 | total outstanding margin per account ≤ 5 credits |
| L.16 | AI calls on the ledger fail closed (`ai.ts` fail-open path removed for them) |
| L.18 | the gateway fails closed when a call's usage can't be written: quick retries, then the job is refused further calls until a background retry writes and charges it; the numbers are logged meanwhile (G8 M1) |
| L.19 | a try-mode call still running when the browser gave up is charged to the run's hold (released only after a settle delay longer than the gateway's longest call); a small debt on a demo budget or workshop pool doesn't refuse later visitors (balance − debt vs the estimate) (G8 M2) |
| L.20 | month end nets the allowance's debt against what is left; a shortfall becomes the course owner's debt; late usage after the return is moved the same way (G8 M3) |
| L.21 | month end returns each allowance lot to the account that funded it (`lot_origins`), not to the current owner (G8 M4) |
| L.22 | amounts enter the ledger rounded **up** to 4 decimals: hold and extend estimates, and the gateway's credits (live and retry paths) (G8 L2, L6) |
| L.23 | a course that can't be settled at month end (e.g. no owner) is skipped and recorded in `ledger_problems` (shown on /admin/credit); the run goes on, and the problem clears when it settles or has nothing left to settle (G8 L4, round 2 L-C) |
| L.24 | `extend` re-reads the hold under the account lock and returns false unless it is still open (G8 L5) |
| L.25 | a deputy's draft is charged to the owner only if the owner opted in — **not built yet**; strict expected-failure test (G8 L7, §10) |
| L.26 | a try run that ended normally (the pipeline finished and every model call came back 2xx, no SDK retry, none pending) gives its hold back at once (`try_finish(job, true)`); an error, abort or timeout keeps the settle delay of L.19 (G8 round 2 M-A) |
| L.27 | a refund of a call's overrun gives back what is still owed as less debt and what a later lot already paid as a paid lot; only the rest returns to the hold's lots (G8 round 2 L-A) |
| L.28 | the gateway logs and journals unrecorded usage (local file, synced) before its first retry; at startup it replays the journal through the same record + charge path, before serving, without charging twice (G8 round 2 L-B) |
| L.29–L.32 | quick asks on the ledger: see §11 |
| L.33 | every assistant job holds the one ceiling or the person's free credit, whichever is lower, never more; under 5 free nothing starts; a conversation's default is min(200, ceiling) and its raise stops at the ceiling; only the service role writes the setting (§4.2; JC-1…4, JC-S1…S5) |
| L.34 | the gateway's per-call bound is an upper bound built only from the request itself, Anthropic's count and the same job's previous call (compared by hash, never trusted from the caller); the production step (16.1 credits left) is allowed at ≈ 3 credits; a crafted request gets no cached-prefix discount (agent-runtime §24; GB-1…GB-8) |

## 8. Review resolutions (G7 round 1)

| Finding | Resolution |
|---|---|
| L-1 concurrency | §1 account-row lock in every function; L.3 on real Postgres |
| L-2 sign error | §1 lots hold the money; §3.4 overruns from lots, then margin, then debt |
| L-3 capture after release | §3.4 late usage charged; nightly reconciliation |
| L-4 idempotency of hold and release | §3.4, §3.6 |
| L-5 refunds | §3.4 per-call, capped, idempotent, platform-decided |
| L-6 expiry and held credit | §1 lots, lot order; §3.4 expired-lot rule |
| L-7 allowance laundering | §3.3 paid credit only; month-end return |
| L-8 cohorts | §3.1 |
| L-9 duplicate accounts | §1 partial unique indexes, kind check |
| L-10 grants and RLS | §2 |
| L-11 actor | §2 |
| L-12 Stripe | §3.2 |
| L-13 key namespace | §3.6 |
| L-14 callbacks | §3.5 |
| L-15 margin | §3.4 per-account cap |
| L-16 orphan holds | §3.4 sweep |
| L-17 append-only | §2 trigger |
| L-18 fail-open path | §4 |
| L-19 | §1 checks; rounding up |
| A-4, A-5, A-6 | §5, §3.4 extend, §6 |

## 9. Round 2 resolutions (G7 round 2) — these rules take precedence

1. **The margin is not money (H1).** Any capture beyond what the hold drew
   from lots goes **straight to debt**. The margin only says how far into
   debt a job may run before it is stopped; it is never a source of credit.
   (Replaces "then from the margin" in §3.4.)
2. **Jobs are capped (H2).** The job's gateway key has a spending cap of
   `drawn + margin`. When it is reached, the orchestrator calls `extend`;
   if `extend` fails, the job stops at a safe point and the session gets
   `paused:budget`. Claim L.17.
3. **Refunds never touch `captured` (H3).** A refund returns the refunded
   cost to the lots it came from; a part that went to debt reduces debt
   instead. `release` uses `drawn − captured` as before, so nothing is
   returned twice. L.2 covers refund-then-release sequences.
4. **Transfers keep their origin (H4).** `fund_allowance` records the
   source top-up lot of each credit it moves. A Stripe refund or dispute
   takes credit back first from the allowance lot it funded (unused part),
   then from the owner's lots, then to the owner's debt. While the owner has
   debt, `fund_allowance` and holds on that owner's allowances are refused.
5. **Hold takes the payer from the job (H5).** `hold(actor, job, estimate)`
   reads `jobs.payer_account_id` and checks it against the actor with the
   §4 rules (requester's own account; the course allowance only for
   automatic or checkpoint jobs of a course where the actor is a member; the
   owner's account for a deputy's draft only if the owner enabled it; the
   demo budget only for try-mode jobs). There is no account parameter.
   L.11 covers it.
6. **Debt is cleared first (L-12).** Every new lot (top-up, month-end
   return, grant) pays off debt before it becomes spendable.
7. **Month-end return** is idempotent (`return:<package>:<month>`).
   Releases or refunds landing on an allowance after its month ended go
   straight back to the owner.
8. **Cohort pools** are accounts of kind `cohort-pool`. Only the members
   of the cohort spend from it, and only for their own requests (the payer
   rule in item 5).
9. **`extend` failing** ends the step and pauses the job (`paused:budget`);
   the job resumes when credit is available and `extend` succeeds. The
   runtime spec's "the next step needs a new hold" means `extend` on the
   job's single hold (C1).

## 10. Open items

- **Deputy-draft billing opt-in (L.25, G8 L7).** §4 says the owner pays a
  deputy's "approve and draft materials" only if the owner turned that on.
  There is no such setting yet, and `ledger_hold` charges a deputy-draft job
  to the owner whenever the actor is a deputy and the payer the owner. No job
  of kind `deputy-draft` is created anywhere yet, so nothing is charged this
  way today. When the deputy feature ships: add the owner's opt-in (per
  course), check it in `ledger_hold`, and turn the `it.fails` test into `it`.
- **Transfers (E3) and the month-end return (L.21).** The return now follows
  `lot_origins` to the funder. When E3 adds person-to-person transfers, a
  transferred lot must record its origin the same way, or its unused part
  falls back to the course owner.
- **Quick asks need the ledger wherever `/edit` is served (§11, round 1
  M1).** Production has no `DATABASE_URL`, `TRY_GATEWAY_URL`, credit price
  or migrations past its v2 set; there is no fallback to the old Gemini /
  LiteLLM governor path. Production needs all four (and migrations through
  0093) before `phase5/workspace-v3` reaches it, or every AI ask there fails
  closed. Its v2 cut-over (A1) is expected to supply them
  ([Deployment.md](../../Deployment.md) §2).

## 11. Quick asks on the ledger (2026-11-13)

The ledger audit found `apps/web/src/lib/ai.ts` still running every
workspace AI action through the old governor (rate limit and token budget,
both failing open) and charging nobody. This section moves them onto the
ledger with the machinery try mode and agent jobs already use: an `ai_jobs`
row, `ledger_hold`, a per-job gateway key (`mintGatewayKey`), the gateway's
own capture, and a finish that releases per the settle rule (L.26).
Migration `0093_v3_quick_asks.sql`.

**Inventory (every caller of `lib/ai.ts`, 2026-11-13).** Each is one server
action making one single-shot text call (`generateText`: system + prompt,
no tools), except `draftSection` (two calls in a row). Each call is
streamed through the gateway (round 1, M2).

| Caller | Kind (routing) | Reached from |
|---|---|---|
| `edit/edit-actions.ts` `proposeEditAction` | `editor-ai-edit` or the op's `routingKind` | **live:** the classic editor (`/edit`, v2 courses): hosted in-file editors' AI menu, the AI popover, selection asks |
| `ai-actions.ts` `draftSectionAction` | `draft-section` | **removed 2026-11-15** (no caller) |
| `integrity-actions.ts` `proofreadChapterAction` | `spelling-grammar` | **removed 2026-11-15** (no caller) |
| `agent-actions.ts` `runCoherenceAgentAction` | `coherence-agent` | **removed 2026-11-15** (no caller) |
| `a11y-actions.ts` `suggestA11yFixAction` | `a11y-fix` | **removed 2026-11-15** (no caller) |
| `asset-actions.ts` `suggestStructureAltTextAction` | `a11y-fix` | `ketcher-editor.tsx`, itself imported nowhere; **removed 2026-11-15** with it |
| `import-actions.ts` `restructureImportAction` | `import-blocks` | **removed 2026-11-15** (no caller) |
| `planning-actions.ts` `outlineFromPlanAction` | `draft-section` | **removed 2026-11-15** (no caller) |
| `assessment-actions.ts` `generateItemsAction` | `assessment-item` | **removed 2026-11-15** (no caller) |

Only `proposeEditAction` remains: the eight without a caller were removed on 2026-11-15
(their files `ai-actions.ts`, `integrity-actions.ts`, `agent-actions.ts` and
`ketcher-editor.tsx` deleted; the others keep their non-AI actions).

v3 courses have no quick asks yet (the carriers' `hooks.ai` is absent until
C4 §7 wires it). The worker's contact triage uses `providerFromEnv`
directly; it is operator work, not a quick ask, and is not changed here.

**Design.**

1. **One call = one quick ask = one job.** Each model call of an action is
   its own `ai_jobs` row (kind `quick-ask`, `invoker_id` = the asker,
   `package_id` = the course if it exists), its own hold and its own key
   (that model only, 15 minutes). The gateway runs one call per job, so a
   two-call action is two asks in a row.
2. **The asker pays (§4).** `quick_ask_start(actor, package, usd)` takes
   the payer from the actor (`ledger_user_account(actor)`), never from the
   request, and holds through `ledger_hold`, whose §9.5 rule requires the
   payer's account to be the actor's own. No course allowance: §4 and §9.5
   give the allowance only to automatic and checkpoint jobs.
3. **The estimate is the call's worst case,** computed per ask the way the
   gateway checks it: (request bytes + 1,000) × the model's highest input
   rate + `max_tokens` × its output rate, in credits at the current price
   (`credit_prices`), rounded up. So the hold always covers what the gateway
   lets through, and what isn't used comes back when the ask ends. Per kind,
   the model and `max_tokens` are configuration in `@alembic/ai-assist`
   (`quickAskModel`, `quickAskMaxTokens`): the routing's strong kinds
   (draft-section, editor-ai-edit, worksheet, import-blocks, coherence-agent,
   assessment-item) use Sonnet 5.5, the rest Haiku 5.5 (owner, 2026-11-02:
   Haiku by default, Sonnet when the task needs it); `max_tokens` 4,096 for
   Haiku kinds, 8,192 for Sonnet kinds, unless the workflow sets its own (a
   whole-file edit asks for about the file's size). No sampling parameters
   are sent (the 5-generation models refuse `temperature`). Example: an edit of a
   20 kB chapter on Sonnet 5.5 holds about $0.30 and is charged about
   $0.05.
4. **Fail closed (L.16).** No direct database, no gateway URL, or no credit
   price → no call ("The AI assistant isn't available on this site right
   now."). The hold is placed before the key exists; if it is refused, no
   key is minted and nothing is sent. The governor's rate limit and token
   budget (`recent_ai_invocation_count`, `AI_TOKEN_BUDGET`) are removed from
   `lib/ai.ts`; so are the Gemini and OpenAI-compatible fallbacks for
   workspace asks (every ask goes through the metered gateway, design
   §11.1). Kept: the account approval check (`can_use_ai`, already fail
   closed), the `ai` entitlement, and the `ai_invocations` usage row (no
   prompt or answer) that /admin reads. The SQL functions behind the old
   checks stay in the database, unused; dropping them is a later cleanup.
5. **What the person sees without credit.** Plain words and one click:
   "You're out of AI credit. Add credit to keep asking." with an **Add
   credit** link to `/workspace/credit` next to the message (the classic
   editor's AI popover and selection asks; the hosted editors show the
   sentence). A balance owed: "Your account has a balance owed. Add credit
   to keep asking.", with the same link. Four asks already running: "You
   have several AI asks running. Wait for them to finish, then ask again."
   (L.33). Too long for one ask, refused before or cut off at `max_tokens`:
   "That request was too long for one ask. Try a smaller selection." (L.34,
   L.35). Nothing else in the workspace changes (design §8.7
   #33: editing, saving and Publish keep working).
6. **Failure and settling.** `quick_ask_finish(job, settled)` ends the job,
   revokes its keys, and releases the hold at once when the call ended
   normally (the gateway's 2xx stream was read to its end: the gateway
   charges a streamed call before it closes the stream), otherwise 11
   minutes later through the orphan sweep: the same rule and the same
   `callTracker` (`lib/try/calls.ts`) as try mode, with the guard around
   the whole stream (`messages.stream(...).finalMessage()`), not just its
   headers. No retries. **Time:** one action's asks share 270 s
   (`QUICK_ASK_ACTION_MS`, inside the page's 300 s); each call's deadline is
   what is left. Before anything is held, an ask whose worst time (15 s +
   `max_tokens` at the model's floor speed, `QUICK_ASK_MIN_TOKENS_PER_SECOND`:
   Sonnet 5.5 50/s, Haiku 5.5 100/s, configuration) exceeds what is left is
   refused (L.34): a call cut off by the page would still be charged at the
   gateway, and asking again would be charged again. A whole-file edit fits
   up to about 23 kB; larger files are edited by selection. **What is
   charged:** what the gateway records. A call refused before it reaches
   Anthropic (bad key, 4xx from the gateway's own checks) costs nothing and
   its hold comes back whole. A call Anthropic answered is charged for its
   usage even if the asker never got the answer (an upstream error mid-stream,
   a cut-off at the deadline, the browser gone): the gateway keeps reading to
   learn the usage, or charges all of `max_tokens` when it can't; the hold
   keeps the settle delay so that charge lands on it. An answer cut off at
   `max_tokens` is charged and released at once, and the person gets the
   plain message, not a partial text (L.35). A finish that itself fails
   leaves the hold to the orphan sweep (1 hour).
7. **At most 4 asks running per person** (L.33). `quick_ask_start` refuses
   a fifth while 4 of the actor's quick-ask jobs are running (serialized per
   actor with an advisory lock). A job whose finish never ran stops counting
   after 15 minutes (its key's lifetime).

**Claims.**

| Claim | What | Test |
|---|---|---|
| L.29 | a quick ask is a `quick-ask` job paid by the asker's own account; the hold is the worst case at today's price, rounded up; no price → refused; another person's account can't be named | `quick-asks.sql.test.ts` |
| L.30 | the hold covers the gateway's own worst-case check for the same request (estimate ≥ the gateway's, using the gateway's price table) | `lib/ai.test.ts` |
| L.31 | no credit, a balance owed, or no ledger → no key minted, no model call; the person gets the plain message and the Credit page link | `lib/ai.test.ts`, `edit-actions.ai.test.ts` |
| L.32 | an ask whose answer came back 2xx releases at once (the capture stays charged); a failed, timed-out or thrown call keeps the settle delay; finish refuses a job that isn't a quick ask; both functions are service-role only | `quick-asks.sql.test.ts`, `lib/ai.test.ts` |
| L.16 | `lib/ai.ts` has no fail-open path: the old rate-limit and budget RPCs are never called | `lib/ai.test.ts` |
| L.33 | at most 4 quick asks running per person: a fifth is refused with nothing held and the plain message; a finished or stale (15 min) job stops counting | `quick-asks.sql.test.ts`, `lib/ai.test.ts` |
| L.34 | an action's asks end within 270 s together: streamed, the settle guard spans the whole stream, a call still running at the deadline is cut off and keeps the settle delay, and an ask that can't finish in the time left (a too-large whole-file edit, a second call late in the action) is refused before any hold | `lib/ai.test.ts`, `ai-assist quick-ask.test.ts` |
| L.35 | an answer cut off at `max_tokens` gives the plain message, never a partial text; it was charged, so released at once | `lib/ai.test.ts` |

## Round entry — G8 round 1 (2026-11-13)

Independent audit of the ledger (SQL 0039–0059, gateway, try mode).
Migration `0091_v3_ledger_audit_fixes.sql`. Tests moved from the audit's
reproductions into the repo, each failing before the fix and passing after.

**Found and changed**

| Finding | Change | Claim, test |
|---|---|---|
| M1 the gateway answered and freed the job when `recordUsage` threw: the call ended up free and the job could keep spending | Quick retries (250 ms, 1 s, 3 s). Then the job **keeps its lock**: further calls get 503 until a background retry (every 30 s) writes and charges the usage, which frees it. An `UNRECORDED_USAGE {…}` log line keeps the numbers (no prompts) in case the process dies first. Chosen as the simplest fail-closed design: no new table, no new path for the worker | L.18, `apps/gateway/src/gateway.test.ts` |
| M2 try mode: `try_finish` released at once, so a call still in flight when the browser gave up was charged as debt on the demo budget, and any debt refused every later visitor | `try_finish` revokes the keys and marks the hold `release_after = now() + 11 min` (the gateway's longest call is 10); `ledger_sweep_orphans` releases it after that. For `demo-budget` and `cohort-pool` accounts `ledger_hold` no longer refuses on debt; it compares balance − debt with the estimate | L.19, `try-mode.sql.test.ts` |
| M3 month-end return ignored the allowance's debt (stranded) | `ledger_allowance_settle` pays the debt from the lots first; the rest of the debt moves to the owner (`transfer-in` on the allowance, `overrun` on the owner, so L.2 still holds). Late usage after the return is moved by the next run | L.20, `ledger-sweeps.sql.test.ts` |
| M4 month-end return paid the current owner, not the funder | Small enough to do now: each allowance lot returns to the account of its `lot_origins` source (the owner only for a lot with no recorded origin) | L.21, `ledger-sweeps.sql.test.ts` |
| L1 two Stripe refunds in the same second: the second ignored | Same `as_of`: the larger refund total wins. Disputes: same `as_of`, a reinstatement wins over a withdrawal (funds are withdrawn before they are reinstated; an amount tie-break means nothing there) | L.12, `stripe-topups.sql.test.ts` |
| L2 `ledger_hold` / `ledger_extend` didn't round the estimate (a 0.00005 hold could release 0.0001) | Rounded up to 4 decimals on entry | L.22, `ledger.sql.test.ts` |
| L3 `ledger_refund` made a new never-expiring paid lot (granted credit escaped its expiry) | Refunds return to the hold's lots in reverse lot order with the expired-lot rule, as `release` does. `hold_lots.returned` records what each lot got back so release + refunds never exceed what the hold took (backfilled for released holds). Only a refund of an overrun whose debt was already paid can exceed that; that part becomes a paid lot, as it is credit the account paid | L.7, `ledger.sql.test.ts` |
| L4 one course without an owner aborted the whole month end | Skipped and recorded in the new `ledger_problems` table (listed on /admin/credit); each course runs in its own sub-block, so any error is recorded the same way; the row is deleted once that course settles | L.23, `ledger-sweeps.sql.test.ts` |
| L5 `ledger_extend` didn't re-check the hold after locking | Re-reads under the lock, false unless open. PGlite is single-connection, so the test checks the function text plus the released-hold case | L.24, `ledger.sql.test.ts` |
| L6 retry path stored credits rounded to nearest | The gateway computes `ceil(credits × 10⁴) / 10⁴` (less 10⁻⁶ of a step for float noise) once, and both `gateway_usage.credits` and the live capture use it | L.22, `gateway.test.ts` |

**Open by choice**

- L7 deputy-draft charging skips the owner's opt-in: not shipped; strict
  expected-failure test `it.fails` (L.25) and §10.

**Dismissed:** none.

**Notes.** A finished try run's hold now stays open up to ~16 minutes (11 +
the 5-minute sweep). The monitoring signal `orphan_holds` (0090) counts an
ended job's open hold after 15 minutes of no ledger activity; it should skip
holds whose `release_after` is still ahead.

## Round entry — G8 round 2 (2026-11-13)

Second independent audit of the round-1 fixes (probes `/tmp/ledger-audit2`).
Still migration `0091_v3_ledger_audit_fixes.sql` (not applied anywhere yet,
so edited in place). Each probe became a repo test of the correct behaviour,
failing before the fix and passing after.

**Found and changed**

| Finding | Change | Claim, test |
|---|---|---|
| M-A (regression from M2) every finished try run kept its whole estimate held 11–16 min: a 30-credit workshop pool at estimate 3 served ~10 runs, not ~100 | `try_finish(job, settled boolean default false)`: settled releases at once; otherwise the settle delay. The route passes `settled` only when `runTry` finished **and** a `callTracker` (`lib/try/calls.ts`, the SDK client's `fetch` + a guard around each call) saw every attempt come back 2xx with none pending. A failed or timed-out attempt (the SDK's own retry included, whose first attempt may still charge at the gateway), a non-2xx answer (e.g. 429 a call in progress), or a call that threw keeps the delay. The gateway charges a non-streamed call before answering it, so a 2xx means it is charged. Deploy the web after 0091 | L.26, `try-mode.sql.test.ts`, `lib/try/calls.test.ts`, `app/api/try/route.test.ts` |
| L-A `ledger_refund` of an overrun whose debt a later top-up had paid put that part into the hold's granted lot (paid credit became expiring credit) | Of `min(overrun, cost)`: what is still owed reduces debt, the already-paid rest becomes a paid lot; only `cost − overrun` goes to `ledger_return_to_lots`. Auditor's P2: granted 0.5, paid 1.0 | L.27, `ledger.sql.test.ts` |
| L-B gateway M1 held only while the process lived | `UNRECORDED_USAGE` logged before the first retry, and appended (fsync) to a journal (`GATEWAY_JOURNAL`, default `./data/unrecorded-usage.jsonl`; testing VM: volume `./gateway-data:/data`, added by `deploy-testing.sh`). At startup, before listening, pending lines are compacted and replayed through the same record + charge path; a still-failing one locks its job as in L.18. Idempotent: `gateway_usage` is unique per `(job_id, call_id)` and the replay never charges a row that was already written (the worker's `gateway_capture_pending` does) | L.28, `apps/gateway/src/gateway.test.ts` |
| L-C (stale row) a course recorded in `ledger_problems` kept its row after it had nothing left to settle | `ledger_month_end` deletes the course's row on the "nothing to settle" path | L.23, `ledger-sweeps.sql.test.ts` |

**Dismissed:** none.

**Open**

- L-C alerting (a `ledger_problems` count in `monitor_signals`): separate
  change, with the monitoring audit (0090/0092 untouched here).
- L-A: if the debt was paid by a granted lot rather than a top-up, the
  refund still comes back as paid credit (the ledger doesn't record which lot
  paid a debt). Small and in the user's favour; accepted.

## Round entry — §11 quick asks round 1 (2026-11-13)

Audit of commit `1cc87a4` (quick asks on the ledger). Migration
`0093_v3_quick_asks.sql` is not applied anywhere, so edited in place. Each
fix has a test bound to its claim, failing before the fix and passing after.

**Found and changed**

| Finding | Change | Claim, test |
|---|---|---|
| M1 the branch removed the Gemini/LiteLLM governor path with nothing in the deployment docs: a deployment serving `/edit` without the ledger fails every ask | Docs only, no code fallback (by choice): Deployment.md §2, LocalSetup.md, PilotReadiness.md list `DATABASE_URL`, `TRY_GATEWAY_URL`, a credit price and migrations through 0093; §10 open item for production | — (docs) |
| M2 a large whole-file edit hit the 240 s timeout but was charged at the gateway; asking again charged again | Calls are streamed (the gateway supports and charges streamed calls: it reads upstream to the end and charges before closing the stream). `callTracker`'s guard spans `finalMessage()`, so the settle rule sees the whole call end. An ask whose worst time can't fit the time left is refused before the hold (whole-file edits up to ~23 kB; larger by selection). §11.6 rewritten on what is charged | L.34, `lib/ai.test.ts`, `quick-ask.test.ts` |
| L1 an answer cut off at `max_tokens` came back as a partial text | `AITooLongError`: "That request was too long for one ask. Try a smaller selection." (charged, released at once) | L.35, `lib/ai.test.ts` |
| L2 nothing bounded how many asks one person could run at once | `quick_ask_start` refuses a fifth running ask (advisory lock per actor; stale after 15 min); web: "You have several AI asks running. Wait for them to finish, then ask again." | L.33, `quick-asks.sql.test.ts`, `lib/ai.test.ts` |
| L3 the balance-owed message claimed a refund or dispute, which isn't always the cause | "Your account has a balance owed. Add credit to keep asking." with the Credit link | L.31, `lib/ai.test.ts` |
| L4 `draftSection`'s two calls at 240 s each could exceed the page's 300 s | One 270 s budget per action (the provider's deadline); each call's deadline is what is left, and a call that can't finish in it is refused unheld | L.34, `lib/ai.test.ts` |

**Dismissed:** none.

**Open**

- The floor speeds (Sonnet 5.5 50 tokens/s, Haiku 5.5 100/s) are
  configuration, set below speeds seen in practice; tune from the gateway's
  measured call times. Too low refuses edits that would have finished; too
  high lets a call be cut off at the deadline (charged, settle delay).
- A stream that ends without its last event (gateway closed after an
  upstream reset) is refused by the SDK and keeps the settle delay, though
  the gateway already charged it; the hold comes back 11 minutes later
  instead of at once. Safe; accepted.
