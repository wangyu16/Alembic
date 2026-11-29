# Assistant sessions (conversations with the course assistant): design note

**Status:** draft 1, 2026-11-29, for the owner. A design only: no code, migration or deploy. Owner-approved direction
(2026-11-29): the assistant should feel like working with Claude Code or Codex in a folder on your own computer. It
is conversational, its replies stream, its steps are visible, a follow-up continues the same conversation, you can
stop and redirect it, its changes show as they happen, and there is no setup on every request. Owner decisions taken
in: a kept change needs an explicit **Keep changes** click (or **Discard**); everything kept goes through the normal
write path and is undoable from History; credits are shown per reply.

Clickable mock-up (scripted, no backend): `output/assistant-sessions-mockup/index.html` in the family root, served
on agentPortal as "Assistant sessions — design mock-up".

Builds on [agent-runtime-v3.md](agent-runtime-v3.md) (the job model, §16–§23), [queue-and-jobs-v3.md](queue-and-jobs-v3.md),
[write-path-v3.md](write-path-v3.md), [history-v3.md](history-v3.md), [workspace-ui-v3.md](workspace-ui-v3.md) §5,
[extension-seams-v3.md](extension-seams-v3.md) and [production-hosting-plan.md](production-hosting-plan.md).
Mechanism only (FD-09/FD-10): nothing here reads, judges or gates content. Coursewerk's checks run as tools the
assistant calls, and their words reach the person unchanged.

---

## 1. Today: one request, one job

| Step | What happens | Where |
|---|---|---|
| Ask | The person writes one request (≤ 4000 characters) and sees the cost first. A row in `agent_jobs` is created (`starting`). | `apps/web/src/app/workspace/[packageId]/(studio)/assistant/ask-form.tsx`, `view.tsx`; `agent_jobs` (0069) |
| Wait | The worker's orchestrator pass runs **every 15 s**. It claims one waiting job when the sandbox has room (`agent_sandboxes.max_jobs = 1`). | `apps/worker/src/agent-loop.ts`, `packages/package-ops/src/agent-orchestrator.ts` `startOne` |
| Prepare | Each instabox command is a REST `/exec` preceded by a `/wake`, and has no streaming. The pass prepares the course's Linux user, its egress rule and the `alembic` helper (idempotent). It then holds credit, mints a gateway key (sealed) and a fetch key, gives the job a secret, **wipes the home** (a fresh home for every job), links the course type's release and writes `task.txt` and `CLAUDE.md`. Last, it starts `claude -p --output-format json` in the background under a 30-minute limit. | `agent-orchestrator.ts` `prepareScript`, `launchScript`, `releaseScript`; `instaboxSandbox` in `agent-loop.ts` |
| Work | The harness reads files through `alembic read`, or downloads the **whole course** with `alembic pull`: one tree listing plus one archive, 63 MB for General Chemistry. It hands changes in (`alembic handin`/`push`), and those **land directly** through the queue and the committer. The only progress the person sees is `alembic event progress` lines, picked up by a page that reloads every 4 s. | agent-runtime §20–§21; `apps/web/src/lib/agent-endpoint.ts` `handIn`, `pullCourse`, `postEvent`; `RefreshWhile everyMs={4000}` in `view.tsx` |
| Questions | The harness asks only through a hand-in's digest, which raises one Needs-you item. Answers come back through `alembic changes`, but only in the session's **next** job. | agent-runtime §14.1, §15, §22 |
| End | The next pass reads `exit.code` and `result.json`. The result becomes the job's summary. The home is deleted, the key revoked and the hold released; credit settles 11 minutes later (`SETTLE_AFTER_MINUTES`). | `agent-orchestrator.ts` `checkRunning`, `settle` |

**Why it feels slow and complicated.**
- Every request pays for: waiting up to 15 s for a pass, the wake, prepare and launch commands, starting the harness
  cold, reading or pulling the course again, and up to 15 s more before the end is seen.
- There is no conversation. The harness's own session is thrown away with the home.
- Nothing streams.
- Changes land with no review.
- A question takes a trip through Needs you and a new job.

**What stays good and must be kept:**
- The sandbox never holds a key (§18): sandbox key, job id and job secret; the gateway and fetch keys are sealed and
  injected server-side.
- Per-course users with egress limited to the Alembic host.
- The gateway: one call at a time per key, holds, the counted bound, usage recorded before it is charged
  (`apps/gateway/src/gateway.ts`).
- Hand-in checks equal to a person's: `canWritePath`, records rules, `storeFigure`, the typing wait.
- The committer's re-check at execution, rest handling (0089), and the plain words shown to the person.

## 2. The shape: a conversation holds the box, a reply is a turn

The educator-facing word is **conversation**. ("Session" is already taken: `agent_sessions` is the course's
assistant state, one per course, which carries the `paused:owner` and `paused:handout` states.)

- **A conversation** belongs to one person and one course. It starts when the person opens the panel, or sends a
  first message. It holds the sandbox while it is **warm**.
- **A turn** is one message and the reply to it: the steps, the text, the changes, and its credits.
- **Under the hood, a warm conversation is one long `agent_jobs` row** (`kind = 'conversation'`). That keeps every
  existing guarantee keyed on "the session's running job" without new auth: `sandboxJob`, the gateway key, the fetch
  key, the hold, and the unique index of one live job per session. The job's
  time limit becomes the conversation's warm limit. Turns are rows under it.

### 2.1 Lifecycle

| State | Entered when | Box | Charged |
|---|---|---|---|
| **warming** | The panel opens (pre-warm) or the first message is sent | Claimed. Prepare, working copy, harness started. | Nothing: no AI call yet |
| **ready** | Warm-up done, or a turn ended | Held | Nothing while idle |
| **working** | A message is being answered | Held | The turn's AI calls |
| **waiting** | Another conversation holds the box (production has one) | Not held. Queued FIFO. | Nothing |
| **resting** | instabox cooldown (0089 rules unchanged) | Not reachable | Nothing; the clocks wait |
| **ended** | **End conversation**; idle for N minutes; the warm limit is reached; the person loses edit rights; course handed out | Freed. Processes and home removed. | Hold released |

- **Idle window.** **N = 10 minutes** after the last turn ends, and **2 minutes when someone is waiting** for the
  box. Shown in the panel: "Stays ready while open, and 10 minutes after your last message".
- **Warm limit.** **2 hours** in all; **60 minutes when someone is waiting**. At the limit, the turn in progress
  finishes first.
- **Pre-warm.** When the panel opens, warm-up starts while the person types, so the cold start (§4) is hidden. It
  costs no credit, because nothing calls the AI. If the person closes the panel without sending anything, the
  conversation ends after 2 minutes.
- **One conversation per box** while production has one shared instabox machine, which accepts O22 only with one
  job at a time. Later, with per-course boxes (hosting plan, "Later"), one box per course gives each course its own
  conversation and the busy state disappears. A **course** still has one live conversation at a time: the
  existing unique index. A second editor of the same course sees "Ana is talking with the assistant on this course"
  and can read along (see open question Q6).
- **Busy state (mock-up: Mock-up controls → "Another course is using the assistant").** The panel says the assistant
  is busy with another course, that you're next, and that nothing is charged while you wait. You can write your
  request now and it is sent when the box is free; "Tell me when it starts" uses web push (0078). The other
  conversation's holder sees "Someone is waiting: this conversation ends after 2 quiet minutes".
- **Resuming later.** An ended conversation stays in the panel's list, read-only. **Continue** starts a new warm
  conversation seeded with a **recap**: the visible transcript (messages, final replies, what was kept or
  discarded), at most about 8k tokens. The harness's raw session file is not kept, because it contains the text of
  every file read, private files included. See Q2.

### 2.2 Where the panel lives

- The **course overview** has scope "Whole course". A **page** has scope "This page · Gases slides". The visible scope
  chip from workspace-ui §5 changes the scope with one click. The page context reaches the harness as a line in the
  turn's message (as the `Scope:` line does today), never as a permission.
- **Desktop:** the panel slides over from the right (440 px) and can be pinned beside the page from 1280 px. On a
  page, the assistant's unsaved changes are shown outlined in the page preview ("Changed · not saved").
- **Phone:** the Assistant tab (DESIGN.md: bottom tabs Course · Page · Assistant · Needs you) opens it full height.
  The changed-files tray starts folded.
- Panel parts, top to bottom:
  - the state (Ready / Working / Waiting its turn) and the conversation's running credit total;
  - the thread;
  - the **changed-files tray** with **Keep changes / Discard**;
  - the composer: the scope chip, Send, which becomes **Stop** while working, and the lifecycle line.

## 3. The live working copy in the sandbox

**Today:** a fresh home per job; `alembic pull` fetches the whole course through the Alembic host (§21: a GitHub
tree listing plus an archive, refused over 200 MB). There is no git in a job and no GitHub egress.

**Proposed:** check out once per conversation, update incrementally, and keep a per-course cache.

1. **Course cache.** A root-owned, read-only snapshot per course, `/opt/alembic/courses/<course user>/<commit>/`,
   mode 750, group = the course user. It is laid out like the release cache (`releaseScript`, which is already
   root-owned and read-only). The cache is never writable by the course user, so a previous conversation can't plant
   anything in it. That keeps the reason the home is wiped (attack round 2, H2).
2. **Working copy at warm-up.** The home is wiped as today, then the cache is copied to `~/course/`, a few hundred ms
   for 63 MB on local disk. `.alembic/pull.json` is written for the cache's commit. Then the copy is brought up to the
   head with **`alembic sync`**, a new subcommand built from existing parts: `alembic changes <commit>`, which lists
   files changed since a commit with permission filtering, the two-repo mapping and private files by role
   (`catchUp`), then `alembic read` for each changed file and the blob for each changed figure. No cache, or a cache
   whose commit is no longer an ancestor of the head: one full `alembic pull`, which then refreshes the cache.
3. **Between turns:** `alembic sync` runs before each turn (one `changes` call; usually nothing changed). A
   co-author's saves therefore reach the working copy before the assistant reads again. A file the assistant has
   changed but not kept is never overwritten: §21's rule. It is marked "changed by Ana since the assistant read it",
   shown in the tray (mock-up: "A co-author edits the slides meanwhile").
4. **Why not git fetch with the App token?**
   - The installation token is a GitHub credential. Giving it to the sandbox breaks "no key in the sandbox", and
     the sandbox can't reach github.com anyway.
   - A server-side git proxy that injects the token is possible, but it brings git into the job (§20 says none).
   - It would need two repositories (public and private) and their path mapping. The private repo would have to be
     filtered by the invoker's role, which `catchUp` already does and git can't.
   - `changes` + `read` gets the same incremental update with the guarantees already tested.
5. **Tools are preinstalled** at prepare: `claude` at the pinned version, `node`, `jq`, the `alembic` helper and
   `sync.mjs`, as today. The course type's release is linked as `assistant/` at warm-up, from the existing checksum
   cache.

## 4. The harness: kept running, resumed when needed

**Proposed: one long-running process per warm conversation**, with resume as the recovery path.

```
claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages \
       --allowedTools "<grant>,Read,Edit,Write" --model <ASSISTANT_MODEL>
```

started by a small **relay** (`/usr/local/lib/alembic/relay.mjs`, installed at prepare like `sync.mjs`) as the
course user, with the same `run.sh` environment as today: ulimits, `ANTHROPIC_BASE_URL` = the AI pass-through,
`ANTHROPIC_CUSTOM_HEADERS`, and the quiet settings.

| | Long-running process (proposed) | `claude -p --resume <id>` per turn |
|---|---|---|
| Startup per turn | none | ≈ 2–4 s (node start, settings, reloading the transcript) |
| Prompt cache | warm across turns within 5 minutes | also hit within 5 minutes (same prefix), after the reload |
| Stop | native interrupt (a control message on stdin); the conversation continues | kill the process; the next turn resumes |
| A follow-up while working | queued on stdin, answered after the current reply (as in Claude Code) | must wait for the exit |
| Crash or box rest | lose the process → restart with `--resume <session id>` from the kept home | the same |
| Needs | the home (with `~/.claude`) kept for the warm conversation | the same |

Both need the home kept for the life of the conversation instead of the job. That is the same rule, with a
conversation as the unit. Resume per turn is simpler, but it adds 2–4 s to every turn and makes Stop a kill. The
long-running process gives the "Claude Code in a folder" feel. **Phase 0 must verify on the pinned version**:
stream-json input over several turns, the interrupt control message, `--resume` after a kill, and that only the four
billing-neutral betas are sent (§17.2).

## 5. Streaming: harness → relay → Alembic → panel

The sandbox can only reach the Alembic host, outbound on 443. instabox `/exec` is a request with no streaming
(`instaboxSandbox`). So the stream has to leave **from inside the sandbox**, and messages come back **by the sandbox
asking**. The worker is not in the path of a turn at all.

```
panel ──POST /api/assistant/conversations/:id/messages──▶ web ──insert agent_turns + NOTIFY──┐
                                                                                               ▼
relay ◀──GET /api/agent/inbox?wait=25 (long poll, sandbox key + job + secret, §18)──────────── web
relay ──stdin──▶ claude (stream-json) ──stdout──▶ relay ──POST /api/agent/stream (batched)──▶ web
web ──insert agent_session_events (durable kinds)──▶ Supabase Realtime (postgres_changes) ──▶ panel
web ──Realtime Broadcast (text deltas only, private channel)──────────────────────────────────▶ panel
```

- **Inbound (messages, Stop, Keep's "revert", End).** The relay keeps one long poll open
  (`GET /api/agent/inbox`), authenticated exactly like every agent route today (`sandboxJob`). It returns within
  about 100 ms of a new row (Postgres `LISTEN`/`NOTIFY`, or a 250 ms poll of the turn table), else after 25 s, well
  under Cloudflare's 100 s. The WAF skip rule for `/api/agent/` already exists (§17.1).
- **Outbound.** The relay maps stream-json to the **closed event list** below, coalesces text deltas, and POSTs at
  most about 4 batches a second. The 120-per-minute event limit of §4.4 becomes a per-batch limit, with the same
  64 KiB cap per event.
- **To the panel.**
  - Durable events become rows in `agent_session_events`, with new columns `conversation_id` and `turn_id`.
    The table is added to the `supabase_realtime` publication, as `doc_versions` was (0056). The panel subscribes
    the way `doc-editor.tsx` already subscribes to `doc_versions`.
  - Text deltas are **not stored** row by row. They go over Realtime **Broadcast** on a private channel per
    conversation; realtime authorization is already used for presence (`doc-editor.tsx`, `private: true`). When a
    text block completes, it is stored as one `text` row, so a reload or a second device sees the whole reply.
  - This keeps the free plan's 500 MB database (hosting plan) safe: a turn writes tens of rows, not thousands.
- **Fallback.** If Realtime is down, the panel polls the events endpoint every 2 s (today it reloads every 4 s).

**Event kinds** (added to the 0069 CHECK; extension-seams §3 keeps unknown kinds as `progress`):

| Kind | From | Shown as |
|---|---|---|
| `turn-start` | web | the person's message bubble |
| `text` (+ Broadcast deltas) | stream-json `assistant` text blocks | streamed reply text |
| `step` | stream-json `tool_use`, mapped to plain verbs: Read → "Reading Gases — study guide", Edit/Write → "Editing slide 3…", `alembic`/`node assistant/…` → "Running the course type's check" | a step line with an outline icon, its elapsed seconds, and the file path faint |
| `step-done` | the matching `tool_result` (ok, or its error in one plain line) | ✓ on the step; a type package's own words as given |
| `file` | the relay, after any write in `~/course/` (end of each Edit/Write/Bash step: a diff against `pull.json`) | the tray grows (§6) |
| `question` | a digest from the harness (§22 shapes, unchanged) | inline choices in the thread; Needs you if the panel is closed |
| `cost` | web, from `gateway_usage` for the turn (§8) | "This reply 4.6 credits · conversation 9.1 of 200" |
| `done` / `stopped` / `error` | relay (`result` message), or web (limits) | the turn's end line in plain words |

Tool calls are never shown raw. A step's verb comes from a fixed map in Alembic; unknown tools read "Working…".
Bash commands, arguments and keys never reach the panel: the same rule as `harness.err`, which goes to the worker's
log only.

## 6. Changes: drafts until Keep

**The rule.** During a conversation, nothing the assistant writes lands in the course. Every file it changes is a
**draft** until the person clicks **Keep changes**, which also means no typing wait or both-changed outcome
mid-turn. Owner decision.

- **Draft store: the existing changeset registry.**
  - `agent_changesets` gains `status = 'draft'` and a `conversation_id`.
  - It holds **one rolling draft changeset per conversation**. Its `pending_payload` (0075, ≤ 50 MB) carries the
    files as the write path's entries (`{path, baseVersion, text}`, figure blob references, appends for `.jsonl`
    records, deletes and moves under §11's rules).
- **How drafts arrive.**
  - The relay sends each changed file, after the step that changed it, to `POST /api/agent/draft` (§18 auth).
  - Inside a conversation, `alembic handin`, `push` and `figure` also write to the draft instead of the queue.
    So **Coursewerk's scripts work unchanged**: their hand-ins become drafts.
  - Figures still go through `storeFigure` at once: the checks, the GitHub blob and the `course_blobs` row. An unkept
    blob is a harmless unreferenced blob.
  - Each draft entry is checked when it arrives, with the hand-in's checks (`canWritePath` with the invoker's rights,
    records paths, limits, kinds). A refusal is a `step-done` error the assistant sees, as today.
- **The tray** (mock-up). It lists the files changed, each with its page name, path, +/− counts and an "Instructors
  only" mark for private paths. It grows during the turn.
  - Each file opens to **Changes / Before / After**. The diff is computed server-side from the draft text and the
    base version (the projection), so it needs no sandbox call and works after the box is gone.
  - **Leave this file out** drops one file from the draft and reverts it in the working copy. Whether to offer this
    at all is Q3.
  - Private-file drafts are readable only by the invoker, and only while they still hold `edit.private`.
- **Keep changes** turns the draft into one changeset, through the hand-in path as it is today (`handIn` →
  `queue_insert(kind 'changeset')` → the committer's `permitted()` re-check → one commit "the assistant, for <name>",
  `Alembic-On-Behalf-Of`, history-v3).
  - The typing wait (§19) and both-changed (§15, *bounced* retired) apply unchanged. A file a co-author changed since
    its base lands by the version rule, and only a real conflict raises the usual "both versions kept" item.
  - Course operations remain **proposals** (§11.2). `courseOps` raise Approve items for the owner or deputy, never
    applied by Keep.
  - The working copy's base moves to the kept versions.
- **Undo.** History already restores a page (history-v3 §5). Because a Keep is one commit, History can offer **"Undo
  this assistant change"**: restore rows for each file of that commit, through the queue, never combined. This is
  additive to History; the build would add it with sessions. Records are append-only (§21, K1.52), so undo never
  rewrites a `.jsonl` log; it is left to the type package.
- **Discard** empties the draft and tells the relay to revert the working copy from the cache plus the base versions.
  The conversation goes on.
- **Unkept at the end.** When a conversation ends with a draft, the draft stays for **7 days** as one Needs-you item
  "Unsaved changes from the assistant" for the invoker, with Keep or Discard there. Then it is purged. See Q7.
- **Records and checks (Coursewerk).** Coursewerk's checks are tools the assistant runs in the working copy
  (`node assistant/…`), so they see the draft state. Alembic runs them and shows a step line ("Running the course
  type's check") and their own words. It never counts findings, gates Keep or warns (FD-09/FD-10; agent-runtime
  §22). Their records changes are drafts like any file and land on Keep. Answers to questions keep the `answers[]`
  shape of catch-up, so Coursewerk's `answer`/`approve` tools are unchanged.
- **Background jobs** (ready-made tasks, automatic jobs) keep today's direct landing at first. Whether they also
  stage for Keep is Q4.

## 7. Safety: what changes from "job" to "conversation"

| Guarantee | Today (job) | Conversation |
|---|---|---|
| No key in the sandbox (§18) | sandbox key + job id + job secret; gateway/fetch keys sealed | **unchanged**: the conversation is the running job; the relay's inbox, stream and draft calls use the same three headers |
| Gateway: running job, open hold, one call at a time, model list, betas, counted bound | per job | **unchanged**, per conversation job; key lifetime = warm limit + 10 min, extended by rests as today |
| Egress: DNS + Alembic host only | per course user | **unchanged** |
| Fresh home (H2) | per job | **per conversation**; the cache is root-owned and read-only |
| Nothing outlives its job (`killScript`) | at job end | at conversation end; after a Stop only the turn is interrupted, the process stays |
| Write path | hand-ins → queue | drafts are checked on arrival, and **Keep** → the same hand-in → queue → committer re-check. Nothing reaches the course without the person's click. |
| Private files | `canWritePath`, role-filtered reads | unchanged; private drafts readable only by the invoker; the recap for "Continue" never includes file text |
| Who may act | the invoker must be an editor at every request | unchanged, re-checked on each inbox poll; losing the role ends the conversation |
| Time limit 30 min | per job | per turn 30 min (the same), warm limit 2 h |
| One job per sandbox (O22) | `max_jobs = 1` | one warm conversation per box; others wait; idle holders are let go fast when someone waits |
| Paused states | `paused:owner`, `paused:handout` refuse work | refuse new turns and Keep; a handout ends the conversation, keeping the draft (Q7) |
| Fetch proxy (§23) | key per job | key per conversation, same policy and quotas (300 per job → per conversation) |
| Log retention | events 90 days | the same; Broadcast deltas never stored |

New attack surface to cover in the attack round:
- The inbox long poll: it must refuse anything but its own running conversation, with the same predicate as
  `sandboxJob`.
- Stream batches: bounded size and rate. Text is shown as untrusted plain text, as the report is today (`ReportText`).
- The draft endpoint: the same checks as a hand-in.
- Realtime row-level security: the events and Broadcast channel of a conversation readable only by course members
  (Q6), and private-file diffs only through the server.
- A harness instructed by a page's text to write outside `~/course/`: it can't land anything without Keep and the
  write path, and the relay diffs only `~/course/`.

## 8. Cost and credits

- **The hold is the conversation's budget**: default **200 credits**, changeable in the panel. It is held at
  warm-up, after prepare (so a resting box holds nothing, as today).
- **Per-turn metering.** One call at a time per key means a conversation's calls are strictly ordered. A turn's
  credits are the `gateway_usage` rows of the conversation's AI job whose call started between `turn.started_at` and
  `turn.ended_at`, so no gateway change is needed. Optionally, the relay could tag a header later. The usage rows are
  written before charging (gateway step 5), so the number is available within a second of the turn's end. It is
  shown as "This reply 4.6 credits · conversation 9.1 of 200 · your balance 742". The final settlement keeps today's
  11-minute rule; the panel says "about" until then.
- **Budget reached:** the gateway refuses the next call (worst case > what is left). The turn ends as "Reached this
  conversation's budget", with **Raise to 400** (holds more if the balance allows) or **End**.
- **Balance runs out:** a raise fails, and the person is pointed to the credit page. Nothing past the hold is ever
  spent.
- **Idle costs nothing:** no AI call is made while ready. Pre-warm costs no credit. The prompt cache keeps follow-ups
  cheap within 5 minutes.
- **The cost shown first (R.25)** stays for background jobs. In a conversation, the running per-reply line plus the
  budget replace it, as in Claude Code's own cost line.

## 9. Latency budget per turn (estimates, to be measured in phase 0)

No timings are recorded for today's jobs in Status.md or DecisionLog.md; the figures below are estimates from the
code paths and should be replaced by phase 0's measurements.

**Warm turn (the common case):**

| Step | Estimate |
|---|---|
| POST message → row + NOTIFY → inbox long poll returns → relay writes to stdin | 0.1–0.4 s |
| `alembic sync` before the turn (one `changes` call, usually empty) | 0.2–0.5 s |
| First AI call through the pass-through and gateway: key check, **count_tokens** (each Claude Code request is ≈ 170 KB, above the 16 KB threshold, §19), Anthropic time to first token with a cache hit | 1.0–2.5 s (count_tokens ≈ 0.3–0.5 s of it) |
| First event → relay batch (≤ 250 ms) → POST → Realtime → panel | 0.3–0.7 s |
| **First visible step or text** | **≈ 1.5–4 s** |
| Each further step (one model call + tool) | 1–4 s each |
| A typical edit request (8–15 model calls), e.g. the Gases slides | 30–90 s, with steps visible throughout |
| Keep → queue → commit landed | 2–10 s (committer, one commit) |

**Cold start (first message, no pre-warm):**
- 0 s for the 15 s orchestrator pass, because the claim is triggered by `NOTIFY` (or the pass runs every 2 s while a
  conversation waits);
- `/wake` 0–20 s if idle-paused (minutes if cooling down: shown, nothing charged);
- prepare 2–5 s;
- the cache copy plus `sync` 1–3 s (a cold full pull of 63 MB: 10–30 s);
- harness start 2–4 s.
- **Total about 6–15 s with the cache, 20–60 s without.** Pre-warm on panel open hides most of it.

**Today, for comparison:** up to 15 s before a pass claims the job, the same wake, prepare and launch costs
**every** request, often a full pull, no streaming (4 s page reloads), and up to 15 s after the end before the
result shows.

Cuts available if needed:
- cache the counted bound per prompt prefix, or use the measured bytes-per-token ratio (§17.4 open point), to drop
  count_tokens from most calls;
- send Broadcast from the relay's batch directly instead of through a database insert.

## 10. Data model (all additive)

- `agent_conversations(id 'ac-…', session_id, package_id, invoker_id, job_id, state, scope jsonb, title,
  budget_credits, started_at, last_turn_at, ended_at, end_reason)`. Its states are those of §2.1.
- `agent_turns(id, conversation_id, seq, message text ≤ 8000, status: queued|working|done|stopped|failed,
  started_at, ended_at, credits numeric, summary)`.
- `agent_jobs`: `kind text default 'request'` (`'conversation'` added), `conversation_id`.
- `agent_session_events`: `conversation_id`, `turn_id`; kinds extended (§5); added to `supabase_realtime`. Policy:
  course members today; see Q6.
- `agent_changesets`: `status 'draft'`, `conversation_id`. The existing `pending_payload` is reused.
- `agent_sandboxes`: `holder_conversation_id` and `waiting` (FIFO) for the busy state, and a cache column
  `cache_commits jsonb` (per course user).
- No change to `gateway_*`, `fetch_*`, `write_queue` or the committer.

**Endpoints** (web; the person's Supabase session):
- `POST /api/assistant/conversations` (start or warm);
- `…/:id/messages`, `…/:id/stop`, `…/:id/keep`, `…/:id/discard`, `…/:id/end`;
- `GET …/:id/diff?path=`.

**Endpoints** (agent, §18 auth): `GET /api/agent/inbox`, `POST /api/agent/stream`, `POST /api/agent/draft`. The
existing ones are unchanged.

The worker's orchestrator gains conversation claims, warm-up, idle and limit ends, and queue promotion. It is no
longer on a turn's path.

## 11. Migration path and phases

Jobs stay. Ready-made tasks (`tasksFor`), automatic jobs and long whole-course work ("check every unit tonight")
keep running as jobs on the same box queue. A conversation is a new kind of job with a relay and drafts. The
assistant page's "Earlier" list shows both. Later, a ready-made task can also open as a conversation's first message.

| Phase | What | Effort (agent-days) |
|---|---|---|
| **0. Spike** (testing box) | The pinned Claude Code in stream-json input mode for several turns: interrupt, `--resume` after a kill, betas. A relay prototype with the long poll and batched POSTs through the tunnel. Measure §9 (warm and cold, with and without count_tokens), cache copy and `sync` on General Chemistry. | 2–3 |
| **1. Durable logic** | Migrations (§10); conversation lifecycle and box queue in the orchestrator; conversation job, keys and hold; per-turn metering; the draft path in `handIn`; Keep/Discard → queue; the end-of-conversation draft item; Realtime publication and policies. Tests, including adversarial ones: another course's inbox and stream, private drafts, a role lost mid-turn, budget, rest. | 6–8 |
| **2. Sandbox side** | `relay.mjs` (stream-json mapping, the closed event list, inbox, Stop, revert); `alembic sync`; the course cache; the draft mode of `handin`/`push`/`figure`; warm-up script; restart with `--resume` on crash. | 5–6 |
| **3. Panel** | The chat panel on the overview and pages (slide-over, pinned, phone tab); Realtime and Broadcast; steps, the tray with diffs, Keep/Discard, per-reply credits, busy and waiting, the ended list and Continue. History's "Undo this assistant change". Follows the mock-up and DESIGN.md; layout audit at 390/1024/1440. | 5–7 |
| **4. Closed loop** | An attack round on the new routes and Realtime (§7). A blind critique as an educator (the Gases example end to end, Stop, follow-up, Keep, Undo). Live on testing, then the guide pages last (owner: guide last). | 4–5 |

**Total about 4–6 weeks of agent time**, phases 1 and 2 partly in parallel (disjoint packages).

## 12. Risks

- **instabox cooldowns.** 74 minutes was seen on 2026-11-08. They break "fast": a warm conversation can't dodge a
  provider rest, and holding the box warm may change how often it rests (unknown; measure in phase 0). The plain
  "resting until 7:58" message stays. The real fix is the hosting plan's per-course boxes when a trigger fires.
- **Harness protocol churn.** stream-json input and the interrupt control message are less documented than `-p`.
  Mitigations:
  - the version is pinned (§17.2);
  - the relay is the one adapter (C5);
  - `coursewerk-agent` (§16) implements the same relay contract: messages in, closed events out.
- **One shared box (O22).** One conversation at a time; a long conversation blocks others. The shortened idle
  window and the 60-minute limit when someone waits bound this; the busy state keeps it honest.
- **Database on the free plan.** Durable events are tens of rows per turn, and deltas are not stored. Drafts are
  bounded by `pending_payload`'s 50 MB and purged after Keep, Discard or 7 days. Watch the 300 MB trigger.
- **Realtime limits on free** (concurrent connections, messages per month) are ample for a handful of authors. The
  2 s polling fallback covers outages.
- **Cloudflare and the long poll.** 25 s is well under the 100 s limit; the tunnel and WAF skip rule are already in
  place for `/api/agent/`.
- **Drafts versus edits by people.** A long conversation's base can age. `sync` before each turn plus the version
  rule at Keep keep it safe, and the tray shows "changed by Ana since" before Keep.

## 13. Open questions for the owner

1. **Idle window and limits:** 10 minutes idle (2 when someone waits), 2 hours warm (60 minutes when someone waits)?
2. **Continue a conversation later:** from a recap of the visible transcript (proposed: nothing private stored), or
   keep the harness's full session file, which holds every file read, private ones too, encrypted and kept 7 days?
3. **Partial Keep:** offer "Leave this file out" per file (in the mock-up), or only Keep all / Discard all?
4. **Background jobs and ready-made tasks:** should they also wait for Keep (consistent, but a nightly job then waits
   for a person), or keep landing directly as today?
5. **Default budget per conversation:** 200 credits, with a one-click raise?
6. **Who sees a conversation:** only the person who started it, or every editor of the course (the events table is
   member-readable today)? Private-file diffs stay with the invoker either way.
7. **Unkept changes at the end:** wait 7 days in Needs you (proposed), or discard at once?
8. **Questions:** inline in the conversation while the panel is open, and Needs you only when it is closed
   (proposed)?
9. **Pre-warm on panel open:** fine to hold the box while someone has the panel open but hasn't typed (2-minute
   bound)?
10. **Model:** keep the default model with the strong one chosen by the assistant (as today), or offer the person a
    "more careful" switch per conversation?
