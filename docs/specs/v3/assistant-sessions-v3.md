# Assistant sessions (conversations with the course assistant): design note

**Status:** 2026-12-08: **two blind educator checks fixed in code** (§22: fail fast in plain words, prompt release, Continue that shows; §22.5: the recap holds the whole conversation and what became of every change, Markdown replies, plain step words, the balance with its set-aside part, the editor beside a Keep, the phone tray, a sent follow-up shown at once, the working mark and a fast reopen), local, not deployed. 2026-12-07 (night): **the phase 4 attack round fixed in code** (§21: records drafts keepable and shown, flood bounds on the stream/draft/inbox, one live conversation per person, Keep claimed by token, cleanup retried, a conversation job's credits its starter's), local, migration 0114 not applied. 2026-12-07 (evening): **the open problems of the first live run fixed in code** (§20: a kept change no longer comes back after an Undo, archived courses, fewer round trips, the ≈ 48.6k-token call, small UI), local, not deployed, migration 0113 not applied. 2026-12-07: **first live run on testing** (§19). 2026-12-07: **phase 3 (the panel) built**, local, behind `ALEMBIC_ASSISTANT_CONVERSATIONS` (§18). 2026-12-07: **phase 2 code built** (the sandbox side: relay, `alembic sync`, drafts, the course cache, the harness install; local tests, no box; §17 says what still needs the box). Draft 3, 2026-11-29: **phase 1 built** (durable logic, local tests; §16 records what was built and where
it differs from the sections above). Draft 2: Draft 1 (same day, `bf4a9ceb`) went to the owner; the owner approved the direction,
the mock-up and all ten recommended answers (§13), and asked for phase 0. Draft 2 records the answers, adds the
phase 0 spike's results (§14, run locally on a Mac against a stub, see there for what that covers and what it does
not), and adjusts the design where the spike disagreed (§14.3). Still a design only: no code, migration or deploy.

Owner-approved direction (2026-11-29): the assistant should feel like working with Claude Code or Codex in a folder
on your own computer. It is conversational, its replies stream, its steps are visible, a follow-up continues the same
conversation, you can stop and redirect it, its changes show as they happen, and there is no setup on every request.
Owner decisions taken in: a kept change needs an explicit **Keep changes** click (or **Discard**); everything kept
goes through the normal write path and is undoable from History; credits are shown per reply.

Clickable mock-up (scripted, no backend): `output/assistant-sessions-mockup/index.html` in the family root, served
on agentPortal as "Assistant sessions — design mock-up". **Approved by the owner, 2026-11-29.**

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

- **Idle window (owner, Q1, with the warm limit below).** **N = 10 minutes** after the last turn ends, and
  **2 minutes when someone is waiting** for the box. Shown in the panel: "Stays ready while open, and 10 minutes after your last message".
- **Warm limit.** **2 hours** in all; **60 minutes when someone is waiting**. At the limit, the turn in progress
  finishes first.
- **Pre-warm (owner, Q9: yes).** When the panel opens, warm-up starts while the person types, so the cold start (§4)
  is hidden. Warm-up includes **starting the harness process** itself: it waits silently on stdin (phase 0: it prints
  nothing until the first message) and has finished its own start by the time the person sends, which saves
  1.3–2.3 s on the first reply (§14.2). It costs no credit, because nothing calls the AI. If the person closes the
  panel without sending anything, the conversation ends after 2 minutes.
- **One conversation per box** while production has one shared instabox machine, which accepts O22 only with one
  job at a time. Later, with per-course boxes (hosting plan, "Later"), one box per course gives each course its own
  conversation and the busy state disappears. A **course** still has one live conversation at a time: the
  existing unique index. A second editor of the same course sees "Ana is talking with the assistant on this course",
  and nothing of the conversation itself (owner, Q6: a conversation is visible only to the person who started it;
  §7.1).
- **Busy state (mock-up: Mock-up controls → "Another course is using the assistant").** The panel says the assistant
  is busy with another course, that you're next, and that nothing is charged while you wait. You can write your
  request now and it is sent when the box is free; "Tell me when it starts" uses web push (0078). The other
  conversation's holder sees "Someone is waiting: this conversation ends after 2 quiet minutes".
- **Resuming later (owner, Q2: from a summary).** An ended conversation stays in the panel's list, read-only, for its
  starter. **Continue** starts a new warm conversation seeded with a **recap**: a summary of what was shown (the
  messages, the final replies, what was kept or discarded), at most about 8k tokens. The harness's raw session file is
  **not kept** past the conversation, because it contains the text of every file read, private files included; it is
  deleted with the home. (Within one warm conversation the session file is used only for crash recovery, §4.)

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
       --allowedTools "<grant>,Read,Edit,Write" --permission-prompts none --model <ASSISTANT_MODEL>
```

started by a small **relay** (`/usr/local/lib/alembic/relay.mjs`, installed at prepare like `sync.mjs`) as the
course user, with the same `run.sh` environment as today: ulimits, `ANTHROPIC_BASE_URL` = the AI pass-through,
`ANTHROPIC_CUSTOM_HEADERS`, and the quiet settings (which phase 0 showed are **required**, not cosmetic: without
`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` the harness sends eight betas and the gateway would refuse every call). Also
`SHELL=/bin/bash` with no rc file in the fresh home (§14.3, interrupt during a tool) and `DISABLE_AUTOUPDATER=1`.

| | Long-running process (proposed, **verified** in phase 0) | `claude -p --resume <id>` per turn |
|---|---|---|
| Startup per turn | none: harness overhead **40–125 ms** from the message on stdin to the first stream event, beyond the model's own wait (§14.2) | **+1.0–2.0 s** per turn measured (spawn, settings, reloading the transcript) |
| Prompt cache | warm across turns within 5 minutes (the harness asks for the 5-minute cache when it uses an API key, as through the gateway) | also hit within 5 minutes after the reload: measured, a resumed call read 51.5k cached tokens and wrote 27 |
| Stop | `{"type":"control_request","request_id":…,"request":{"subtype":"interrupt"}}` on stdin: acknowledged in 4–32 ms, the turn ends in 29–115 ms, **the process and the session stay** | kill the process; the next turn resumes |
| A follow-up while working | the harness folds it into the running reply at the next tool boundary, or answers it after the reply; **the relay holds it instead** (§14.3) | must wait for the exit |
| Model change ("more careful") | `{"subtype":"set_model","model":…}` control request between turns, no restart (verified) | a flag on the next start |
| Crash or box rest | lose the process → kill its process group, restart with `--resume <session id>` from the kept home: verified, including after a kill **in the middle of a tool** (the harness repairs the open tool call) | the same |
| Needs | the home (with `~/.claude`) kept for the warm conversation | the same |

**SIGINT is not an interrupt**: it ends the process (exit 0 in about 80 ms, no `result` line). Only the control
message stops a turn and keeps the conversation. The process's exit code is not meaningful either (1 after a last
turn that was stopped, 0 otherwise); the relay reads the `result` lines.

Both need the home kept for the life of the conversation instead of the job. That is the same rule, with a
conversation as the unit. Phase 0 confirmed the long-running process on Claude Code **2.1.288** (the version of the
§17 spike) and **2.1.330** (installed on the Mac): same protocol, same timings. Resume per turn stays the recovery
path only.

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

- **Inbound (messages, Stop, Keep's "revert", a Keep that landed (`kept`, §20.1), End).** The relay keeps one long poll open
  (`GET /api/agent/inbox`), authenticated exactly like every agent route today (`sandboxJob`). It returns within
  about 100 ms of a new row (Postgres `LISTEN`/`NOTIFY`, or a 250 ms poll of the turn table), else after 25 s, well
  under Cloudflare's 100 s. The WAF skip rule for `/api/agent/` already exists (§17.1).
- **One message in flight.** The relay writes the next message to the harness's stdin only after the current turn's
  `result`. Phase 0 showed the harness would otherwise fold a message sent between tool calls into the running reply,
  or answer it after a Stop: either blurs the turn's boundary (its credits, its tray, its end line). A message sent
  while working waits in `agent_turns` as `queued` and shows as "Sent after this reply". **Stop** ends the running
  turn and returns any queued messages to the composer. Deliberate steering ("add this to the current reply") is
  possible later with the same protocol; it is not in the first build.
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
| `thinking` (Broadcast only, not stored) | a `content_block_start` of type `thinking` (phase 0: a 2–4 s silent span with Sonnet before the first text; its text arrives as one summarised delta and is never shown) | "Thinking…" on the working line |
| `step` | stream-json `tool_use`, mapped to plain verbs: Read → "Reading Gases — study guide", Edit/Write → "Editing slide 3…", `alembic`/`node assistant/…` → "Running the course type's check" | a step line with an outline icon, its elapsed seconds, and the file path faint |
| `step-done` | the matching `tool_result` (ok, or its error in one plain line) | ✓ on the step; a type package's own words as given |
| `file` | the relay, after any write in `~/course/` (end of each Edit/Write/Bash step: a diff against `pull.json`) | the tray grows (§6) |
| `question` | a digest from the harness (§22 shapes, unchanged) | inline choices in the thread while the panel is open; a Needs-you item for the starter only when it is closed (owner, Q8) |
| `cost` | web, from `gateway_usage` for the turn (§8) | "This reply 4.6 credits · conversation 9.1 of 200" |
| `done` / `stopped` / `error` | relay: the `result` line (`subtype` `success` → done; `error_during_execution` after the relay's own interrupt → stopped; anything else → error), or web (limits) | the turn's end line in plain words |

The stream-json lines the relay reads (phase 0, both versions): `system` (`init`, `status`, `session_state_changed`
running/idle), `stream_event` (`message_start`, `content_block_start/delta/stop`, `message_delta`, `message_stop`),
`assistant` (one per complete content block, so a tool's full input is known here), `user` (tool results),
`control_response`, and one `result` per turn. Text deltas follow the first stream event within 10–25 ms. The
harness's `result.usage` is zero for a stopped turn and its `total_cost_usd` is cumulative per process, so the
credits shown come from the gateway (§8), never from the harness.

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
  - **Leave this file out** (owner, Q3: yes, in addition to Keep all / Discard all) drops one file from the draft and
    reverts it in the working copy. The assistant is told in its next turn's message ("Ana left out
    slides/gases.slides.md"), so it does not redo it.
  - Drafts, private or not, are readable only by the invoker (Q6), and private-file drafts only while they still hold
    `edit.private`. Diffs are served by the server, never by a table read (§7.1).
- **Keep changes** turns the draft into one changeset, through the hand-in path as it is today (`handIn` →
  `queue_insert(kind 'changeset')` → the committer's `permitted()` re-check → one commit "the assistant, for <name>",
  `Alembic-On-Behalf-Of`, history-v3).
  - The typing wait (§19) and both-changed (§15, *bounced* retired) apply unchanged. A file a co-author changed since
    its base lands by the version rule, and only a real conflict raises the usual "both versions kept" item.
  - Course operations remain **proposals** (§11.2). `courseOps` raise Approve items for the owner or deputy, never
    applied by Keep.
  - The working copy's base moves to the kept versions (built after the first live run: the `kept` inbox item, §20.1).
- **Undo.** History already restores a page (history-v3 §5). Because a Keep is one commit, History can offer **"Undo
  this assistant change"**: restore rows for each file of that commit, through the queue, never combined. This is
  additive to History; the build would add it with sessions. Records are append-only (§21, K1.52), so undo never
  rewrites a `.jsonl` log; it is left to the type package.
- **Discard** empties the draft and tells the relay to revert the working copy from the cache plus the base versions.
  The conversation goes on.
- **Unkept at the end (owner, Q7).** When a conversation ends with a draft, the draft stays for **7 days** as one
  Needs-you item "Unsaved changes from the assistant" for the invoker only, with Keep or Discard there. Then it is
  discarded (the payload purged, the row kept as `purged` for History's account).
- **Records and checks (Coursewerk).** Coursewerk's checks are tools the assistant runs in the working copy
  (`node assistant/…`), so they see the draft state. Alembic runs them and shows a step line ("Running the course
  type's check") and their own words. It never counts findings, gates Keep or warns (FD-09/FD-10; agent-runtime
  §22). Their records changes are drafts like any file and land on Keep. Answers to questions keep the `answers[]`
  shape of catch-up, so Coursewerk's `answer`/`approve` tools are unchanged.
- **Background jobs** (ready-made tasks, automatic jobs) keep today's direct landing (owner, Q4): **Keep is for
  conversations**. Their hand-ins still go through the queue, the committer and History as today.

## 7. Safety: what changes from "job" to "conversation"

| Guarantee | Today (job) | Conversation |
|---|---|---|
| No key in the sandbox (§18) | sandbox key + job id + job secret; gateway/fetch keys sealed | **unchanged**: the conversation is the running job; the relay's inbox, stream and draft calls use the same three headers |
| Gateway: running job, open hold, one call at a time, model list, betas, counted bound | per job | **unchanged**, per conversation job; key lifetime = warm limit + 10 min, extended by rests as today |
| Egress: DNS + Alembic host only | per course user | **unchanged** |
| Fresh home (H2) | per job | **per conversation**; the cache is root-owned and read-only |
| Nothing outlives its job (`killScript`) | at job end | at conversation end; after a Stop only the turn is interrupted, the process stays. The relay starts the harness in its own process group and kills the whole group before a `--resume` restart (phase 0: a killed harness left its running tool command alive) |
| Harness version | §17.2 says the orchestrator pins it; **phase 0 found no pin in code** (the box has whatever was installed by hand) | prepare checks `claude --version` against one pinned value named in `packages/ai-assist` and records it in `agent_sessions.harness_version`; a mismatch refuses warm-up with an operator alert; `DISABLE_AUTOUPDATER=1` |
| Write path | hand-ins → queue | drafts are checked on arrival, and **Keep** → the same hand-in → queue → committer re-check. Nothing reaches the course without the person's click. |
| Private files | `canWritePath`, role-filtered reads | unchanged; drafts readable only by the invoker (§7.1); the recap for "Continue" never includes file text |
| Who sees what | the session's events and jobs: every course member | a conversation, its turns, events, Broadcast channel and drafts: **only its starter** (owner, Q6; §7.1). Kept changes: History, for everyone, as any change |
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
- Realtime row-level security: the events and Broadcast channel of a conversation readable only by its starter
  (§7.1), and diffs only through the server.
- Stop and the gateway's one-call lock (§14.3, G-1): a Stop must not leave the conversation locked out of its next
  call, and must not let an abandoned reply be billed without a record.

### 7.1 A conversation is visible only to the person who started it (owner, Q6)

Today every course member can read every row of `agent_session_events`, `agent_jobs` (columns of 0072) and
`agent_changesets` (0069 policies `*_members_read`). For conversations the read rule narrows; for jobs it stays.

| Table / channel | Read policy (authenticated) |
|---|---|
| `agent_conversations` (new) | `invoker_id = auth.uid() and course_role(package_id) is not null` |
| `agent_turns` (new) | through its conversation, with the same predicate |
| `agent_session_events` | **replace** the one policy `agent_session_events_members_read` with one policy (a single permissive policy, so no second one can widen it): `course_role(session's package) is not null and (conversation_id is null or exists (select 1 from agent_conversations c where c.id = conversation_id and c.invoker_id = auth.uid()))`. Job events stay member-readable; conversation events become starter-only. |
| `agent_changesets` | `revoke select` on the table, then `grant select` on every column **except** `pending_payload` (today 0075's payload, up to 50 MB of file text, is readable by any member through the API: harmless today because every member holds `edit.private`, but a draft must not be). Policy: members, `and (status <> 'draft' or invoker_id = auth.uid())`. Draft content and diffs only through `GET …/:id/diff`, which re-checks the invoker and `edit.private` for private paths. |
| `agent_jobs` | unchanged policy. A conversation job's `task` holds a fixed text ("Conversation with the assistant"), never the first message, since `task` is member-readable. `invoker_id` stays readable: it is what the busy line "Ana is talking with the assistant on this course" needs. |
| Realtime `postgres_changes` | applies the table policies above per subscriber (as `doc_versions` does). |
| Realtime Broadcast `assistant:<conversation id>` | a policy on `realtime.messages` like 0058's presence policy: `extension = 'broadcast'`, topic prefix `assistant`, and the conversation's `invoker_id = auth.uid()` with a live course role; **no insert policy** for `authenticated` (only the server broadcasts). |
| Needs-you items (questions while the panel is closed; "Unsaved changes from the assistant") | addressed to the starter only. |

The course owner or a deputy does not read another person's conversation. What they see is what everyone sees: the
busy line, the credits charged to the course when the course pays (automatic jobs only; a conversation is paid by its
starter), and every kept change in History ("the assistant, for Ana"). The 90-day event retention applies unchanged.
Adversarial tests in phase 1: a co-author of the same course, a member of another course, a removed member, and an
anonymous client, each reading conversation rows, draft payloads and the Broadcast channel directly through the API.
- A harness instructed by a page's text to write outside `~/course/`: it can't land anything without Keep and the
  write path, and the relay diffs only `~/course/`.

## 8. Cost and credits

- **The hold is the conversation's budget** (owner, Q5): default **200 credits**, with a one-click raise in the
  panel. Since 2026-12-01 (one meter, one rule; agent-runtime §24) the default is the lower of 200, the operator's
  ceiling for one job and the person's free credit, and a raise stops at the ceiling (no raise is offered there). It is held at warm-up, after prepare (so a resting box holds nothing, as today).
- **A stopped reply** is charged for what the model produced before the Stop, never for the whole reply it would
  have written (§14.3, G-1).
- **Model (owner, Q10).** The default model, with the assistant choosing the stronger one when a task needs it (as
  today: both are on the gateway key's model list), plus a **"More careful"** switch in the panel that the person
  sets. The switch sends `set_model` (strong) to the harness before the next turn and back when turned off; the
  per-reply line says which was used. Both models stay named only in `packages/ai-assist` (CLAUDE.md rule 6).
- **The prompt cache lasts 5 minutes** (the harness's request through an API key asks for the default 5-minute
  cache). A follow-up after 5 quiet minutes, still inside the 10-minute idle window, writes the cache again: about
  the cost of a first reply's prefix (≈ 50k tokens with Claude Code's tools and prompt).
- **Per-turn metering.** One call at a time per key means a conversation's calls are strictly ordered. A turn's
  credits are the `gateway_usage` rows of the conversation's AI job whose call started between `turn.started_at` and
  `turn.ended_at`, so no gateway change is needed. Optionally, the relay could tag a header later. The usage rows are
  written before charging (gateway step 5), so the number is available within a second of the turn's end. It is
  shown as "This reply 4.6 credits · conversation 9.1 of 200 · your balance 742". The final settlement keeps today's
  11-minute rule for requests; a conversation's hold is released a minute after its job ended (§22); the panel says
  "about" until then.
- **Budget reached:** the gateway refuses the next call (worst case > what is left). The turn ends as "Reached this
  conversation's budget", with **Raise to 400** (holds more if the balance allows) or **End**.
- **Balance runs out:** a raise fails, and the person is pointed to the credit page. Nothing past the hold is ever
  spent.
- **Idle costs nothing:** no AI call is made while ready. Pre-warm costs no credit. The prompt cache keeps follow-ups
  cheap within 5 minutes.
- **The cost shown first (R.25)** stays for background jobs. In a conversation, the running per-reply line plus the
  budget replace it, as in Claude Code's own cost line.

## 9. Latency budget per turn (phase 0: harness side measured; the whole path measured live on testing 2026-12-07, §19)

No timings are recorded for today's jobs in Status.md or DecisionLog.md. Phase 0 (§14) measured everything the
harness does, locally on a Mac, against a stub with a fixed 600 ms time to first byte (so the harness's own share is
the measured time minus 600 ms), and a few real Sonnet calls with the Mac's own login, straight to Anthropic. The
hops through Alembic (inbox, relay POST, gateway, Realtime) and the box itself were **not** measured: phase 0 was
not allowed to use an instabox box, the testing or production databases or VMs. They stay estimates (marked *est.*)
until the first warm conversation runs on testing (phase 2, §11).

**Warm turn (the common case):**

| Step | Phase 0 | Source | Measured on testing (2026-12-07, §19) |
|---|---|---|---|
| POST message → row + NOTIFY → inbox long poll returns → relay writes to stdin | 0.1–0.4 s *est.* | not measured | **1.9–2.4 s** from the keypress to the stored `turn-start` (the person's POST alone 1.3–2.1 s; the relay's poll hands it out 0.2–0.6 s after) |
| `alembic sync` before the turn (one `changes` call, usually empty) | 0.2–0.5 s *est.* | not measured | inside the next row (not separable from outside the box) |
| Harness: message on stdin → its request leaves | **0.04–0.13 s** (15 warm turns; median ≈ 0.06 s) | stub | not separable |
| Gateway: key check and **count_tokens** before the call (requests measured at **77 KB** for a first call and **≈ 122 KB** after reading a 39 KB study guide, 21 tools: above the 16 KB threshold, §19) | 0.3–0.5 s *est.* | sizes: stub log | inside the next row |
| Model: time to first stream event, warm process, cache hit (Sonnet, direct) | **1.1–1.75 s** (n = 3) | real | `turn-start` → first call charged (its end): **6.2 s** on a cold cache (23k written); a warm follow-up's first text **4.6 s** after its `turn-start` |
| Harness: first stream event → first text delta | **0.01–0.025 s** | stub, real | not separable |
| First event → relay batch (≤ 250 ms) → POST → Realtime → panel | 0.3–0.7 s *est.* | not measured | a stored event reaches the browser **0.2–0.7 s** after its insert, then the panel's read by cursor (**1.6–1.9 s** a read) shows it: **1.0–2.5 s**. Text deltas come by Broadcast in chunks **every 1.25–1.37 s** (≈ 530 characters each), drawn within 0.1 s of arriving: the relay posts one batch at a time and each `POST /api/agent/stream` takes ≈ 1.3 s (≈ 70 ms to the database, queries in series) |
| **First visible step or text** | **≈ 2–3.5 s** (≈ 1.2–1.9 s of it measured) | | keypress → first step shown **7.8–11.5 s**, first text **7.1 s** (no tool, More careful) to **14–16 s** (after a tool); far above the estimate: see §19.3 |
| Each further step: the tool runs, the next request leaves | **Read 0.02–0.44 s** (0.44 s with the harness's own count_tokens after a 39 KB read), **Write 0.04–0.06 s**, tool result → next request ≈ 0.07–0.12 s; then the model's own time | stub | steps 2–4 s apart (model time dominates) |
| A real two-step turn (Read the study guide, think 4 s, answer), cold | 7.7 s; warm follow-up with a Read: 3.9 s | real | a one-line question with one tool step: **16–18 s** keypress → done |
| A typical edit request (8–15 model calls), e.g. the Gases slides | 30–90 s *est.*, with steps visible throughout | not measured | one-sentence edit (3 calls) **14.8 s**; two-file edit **25 s** |
| **Stop**: control message → acknowledged → turn ended | **4–32 ms → 29–115 ms** (mid-text and mid-tool; real Sonnet: 21 ms → 58 ms); the upstream request is closed at once | stub, real | click → Stop POST back 1.4 s → `stopped` stored **3.4 s** → panel Ready **4.3 s**; the model went on writing ≈ 3.4 s (563 → 1,891 characters) until the interrupt reached it; the stopped call charged as an estimate (1.07 credits, `estimated`), G-1 ✅ |
| Keep → queue → commit landed | 2–10 s *est.* (committer, one commit) | not measured | click → queue row **1.9 s** → commit landed **8.7 s** (committer 6.8 s); the panel says “Saved” at 3.4 s |

**Cold start (first message, no pre-warm):**
- 0 s for the 15 s orchestrator pass, because the claim is triggered by `NOTIFY` (or the pass runs every 2 s while a
  conversation waits);
- `/wake` 0–20 s if idle-paused (minutes if cooling down: shown, nothing charged) *est.*;
- prepare 2–5 s *est.*;
- the cache copy plus `sync`: copying the public General Chemistry repository (17 MB, 257 files) on local disk took
  **0.4 s**; fetching the same files from GitHub took 26 s; `sync` itself *est.* 0.2–1 s. (Draft 1's 63 MB is the
  course with its private repository and figures as `alembic pull` sees it; the public part alone is 17 MB.)
- harness start: **1.4–2.3 s** when the message arrives together with the spawn; **≈ 0.25 s** extra on the first
  reply when the process was started ≥ 3 s earlier (pre-warm). Real Sonnet, spawn and message together: first stream
  event at 2.6 s.
- **Total about 5–12 s with the cache, 20–60 s without** *est.* Pre-warm on panel open hides most of it.
- **Measured on testing (2026-12-07, §19):** the claim **2.2–3.2 s** after the conversation's row (the 2 s quick
  pass); `/wake` of a suspended box **≈ 9 s**; prepare + launch **18.4 s** cold (the first pull of the General Chemistry
  testing copy, 22 MB / 439 files, ≈ 7 s of it, then the cache made as root) and **8.8–12.6 s** on an awake box for a
  small course (8.8 s from the cache + `sync`, 10.0 s with a pull); the harness was already the pin (2.1.288, no
  install); the relay's first poll marks it ready **1.4 s** after the harness starts. Open the panel → **Ready: 33–36 s
  cold, 15–19 s awake** (of which ≈ 3–4.5 s is the panel's route loading before its POST).

**Recovery (crash, rest, box restart): `--resume`.** Spawn → first output line **1.0–1.75 s**; first stream event of
the resumed turn **1.6–2.5 s** with the stub (600 ms of it the stub) and **3.4 s** with real Sonnet; the resumed call
hit the prompt cache (51.5k tokens read, 27 written; $0.005 instead of $0.20 for the first reply). Only within the
cache's 5 minutes; after that the prefix is written again.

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
  narrowed for conversation rows to their starter (§7.1).
- `agent_changesets`: `status 'draft'`, `conversation_id`. The existing `pending_payload` is reused; its column is no
  longer granted to `authenticated` (§7.1).
- `agent_turns.model` (default or strong) and `agent_conversations.careful boolean` for the "More careful" switch.
- `agent_sandboxes`: `holder_conversation_id` and `waiting` (FIFO) for the busy state, and a cache column
  `cache_commits jsonb` (per course user).
- No change to `fetch_*`, `write_queue` or the committer. One change to the gateway's stream path (§14.3, G-1): a
  call whose client went away stops reading upstream, releases the job's lock and charges what was produced.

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
| **0. Spike** ✅ (local, 2026-11-29; §14) | The harness protocol on 2.1.288 and 2.1.330: streaming, follow-ups, Stop, `--resume` after a kill, betas, a base URL with a path prefix and custom headers through a logging pass-through; harness-side timings; cache copy size. **Not done (needs a box):** a relay prototype through the tunnel, Realtime latency, `sync` on the box, prepare and wake times, cooldown behaviour under a held box. Moved to the start of phase 2. | 1 (done) |
| **1. Durable logic** | Migrations (§10) with the starter-only read rule (§7.1) and the column grant on `agent_changesets`; conversation lifecycle and box queue in the orchestrator; conversation job (fixed `task` text), keys and hold; per-turn metering; the draft path in `handIn`; Keep / Keep without a file / Discard → queue; the end-of-conversation draft item (7 days); Realtime publication and policies (`postgres_changes` and the Broadcast channel); the gateway's Stop handling (G-1); the harness version pin and its check at prepare (G-3). Tests, including adversarial ones: another course's inbox and stream, a co-author reading a conversation or a draft through the API, private drafts, a role lost mid-turn, budget, rest, Stop then an immediate next call. | 7–9 |
| **2. Sandbox side** | First, on **testing** (with the owner's go-ahead for the box): the rest of phase 0 (a relay prototype through the tunnel, Realtime, prepare/wake/`sync` timings, a held box and cooldowns). Then `relay.mjs` (stream-json mapping, the closed event list, inbox, one message in flight, Stop by control message, `set_model`, revert, process group); `alembic sync`; the course cache; the draft mode of `handin`/`push`/`figure`; warm-up script that also starts the harness; restart with `--resume` on crash. The relay's protocol handling is tested against the phase 0 stub (no key, no box). | 5–7 |
| **3. Panel** | The chat panel on the overview and pages (slide-over, pinned, phone tab); Realtime and Broadcast; steps, the tray with diffs, Keep/Discard, per-reply credits, busy and waiting, the ended list and Continue. History's "Undo this assistant change". Follows the mock-up and DESIGN.md; layout audit at 390/1024/1440. | 5–7 |
| **4. Closed loop** | An attack round on the new routes and Realtime (§7). A blind critique as an educator (the Gases example end to end, Stop, follow-up, Keep, Undo). Live on testing, then the guide pages last (owner: guide last). | 4–5 |

**Total about 4–6 weeks of agent time**, phases 1 and 2 partly in parallel (disjoint packages).

## 12. Risks

- **instabox cooldowns.** 74 minutes was seen on 2026-11-08. They break "fast": a warm conversation can't dodge a
  provider rest, and holding the box warm may change how often it rests (unknown; phase 0 could not measure it
  without a box: first thing in phase 2, on testing). The plain
  "resting until 7:58" message stays. The real fix is the hosting plan's per-course boxes when a trigger fires.
- **Harness protocol churn.** stream-json input and the interrupt control message are less documented than `-p`.
  Phase 0 found them identical on 2.1.288 and 2.1.330, but the betas already differ between the two
  (`mid-conversation-system` is sent by 2.1.288 only). Mitigations:
  - the version is pinned **and checked** (today it is not: §7, G-3);
  - the relay's protocol tests run against the phase 0 stub, so a version bump is checked on a laptop first;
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
- **Stop through the whole chain.** Phase 0 showed the harness closes its request at once on Stop. Whether the close
  travels through the pass-through (`req.signal`), the Cloudflare tunnel and the gateway to Anthropic was not
  measured; until G-1 is built, a Stop leaves the gateway reading the abandoned reply to its end, holding the
  conversation's one-call lock (the next call is refused with 429 until then) and charging the whole reply.
- **The first shell command.** Claude Code builds a snapshot of the user's login shell at the first Bash call; a heavy
  rc file made that take up to 10 s, and a Stop waited for it (§14.3). The course user's fresh home has no rc file;
  prepare must keep it that way.
- **Cache expiry inside the idle window.** The 5-minute prompt cache is shorter than the 10-minute idle window, so a
  follow-up after 5–10 quiet minutes pays the prefix again (§8).

## 13. Owner answers (2026-11-29)

The owner accepted every recommendation of draft 1 and approved the mock-up. Folded into the sections named.

| # | Question | Answer | Where |
|---|---|---|---|
| 1 | Idle window and limits | **10 minutes** idle (**2** when someone waits); **2 hours** warm (**60 minutes** when someone waits) | §2.1 |
| 2 | Continue a conversation later | From a **summary of what was shown**; the harness's full session file is not kept | §2.1, §7 |
| 3 | Partial Keep | **"Leave this file out"** per file, in addition to Keep all / Discard all | §6 |
| 4 | Background jobs and ready-made tasks | Keep **landing directly**; Keep is for conversations | §6 |
| 5 | Default budget | **200 credits**, one-click raise | §8 |
| 6 | Who sees a conversation | **Only the person who started it**; kept changes show in History for all. The events table's read policy narrows for conversation rows | §7.1 |
| 7 | Unkept changes at the end | Wait **7 days** in Needs you, then discarded | §6 |
| 8 | Questions | **Inline** while the panel is open; Needs you only when it is closed | §5 |
| 9 | Pre-warm | **Yes**: warm the box when the panel opens | §2.1 |
| 10 | Model | The assistant picks the stronger model when needed, plus a **"More careful"** switch the person sets | §8 |

## 14. Phase 0 results (2026-11-29)

### 14.1 What was run, and what was not

- **Where:** locally on the owner's Mac only. No instabox box (production's only box was not touched), no testing or
  production database or VM.
- **Harness:** Claude Code **2.1.288** (the version of the §17 spike and of the gateway's beta list; installed into
  `/tmp` from npm for this) and **2.1.330** (installed on the Mac). **No version is pinned in Alembic's code**: the
  orchestrator runs whatever `claude` the box has (G-3).
- **The "course":** a throwaway copy in `/tmp/as-spike/work` of `alembic.json`, `README.md` and the Gases study guide,
  slides and practice set from the public repository `wangyu16/general-chemistry-ktz790`.
- **The model:** no API key was in the environment (and no `.env*`, `~/alembic-*.env` or `.secrets/` file was
  read), so (a)–(e) ran against a **local stub of the Messages API** (`assistant-sessions-spike/stub-messages-api.ts`)
  that streams SSE exactly as the API does (`message_start`, `content_block_*` with `text_delta` and
  `input_json_delta`, `message_delta`, `message_stop`), with a fixed 600 ms to the first byte, scripted tool calls
  (Read the study guide, Write a summary, a 20 s `sleep`, a 10 s streamed reply), and the API's own refusal of a
  tool call with no result. Separately, a short run with **real Sonnet 5.5** used the Mac's existing Claude login
  straight to Anthropic, **without** any proxy (four turns, a Stop and a resume), only for real latencies.
- **The proxy (e):** `assistant-sessions-spike/logging-proxy.ts`, a pass-through mounted at `/api/agent/ai` like
  Alembic's, forwarding to the stub, logging headers, first-byte times and chunk counts.
- **Scripts:** `assistant-sessions-spike/drive-harness.ts` drives one long-running process the way the relay would
  (scenarios `protocol`, `repeat`, `toolint`, `sigint`, `queue`, `killmid`, `real`). Every timeline is in
  `/tmp/as-spike/out-*` (not kept).

### 14.2 Findings for (a)–(e)

| | Result | Evidence |
|---|---|---|
| **(a) Streams incrementally** | ✅ With `--include-partial-messages`, every text delta arrives as its own `stream_event` within 10–25 ms of the API sending it; a tool's start (`content_block_start` of `tool_use`) arrives as soon as the API sends it, and the complete call as an `assistant` line about 30–50 ms later; tool results as `user` lines; one `result` per turn. Through the proxy, 105 SSE chunks of a 10 s reply arrived as 105 chunks (no buffering). | stub, proxy, real |
| **(b) Follow-up in the same session** | ✅ A second `{"type":"user",…}` line on stdin after `result` is answered in the same process and session; the API request carries the whole conversation (message count grows 2 → 4 → … → 24). A message sent **during** a reply is either folded into it at the next tool boundary (one `result` for both) or, with no tool boundary, answered as the next turn. | stub |
| **(c) Interrupt without killing** | ✅ **Only** with the control message `{"type":"control_request","request_id":"<id>","request":{"subtype":"interrupt"}}` on stdin. Reply: `{"type":"control_response","response":{"subtype":"success","request_id":"<id>","response":{"still_queued":[]}}}` in **4–32 ms**; the turn ends with `result` `subtype: "error_during_execution"`, `is_error: true` in **29–115 ms**, mid-text or mid-tool (a running `sleep 20` is killed; its result reads "The user doesn't want to proceed with this tool use", then "[Request interrupted by user for tool use]"); the API request is closed at once (the stub and the proxy saw the client go). The process stays and the next message is answered normally (same session). Real Sonnet: 21 ms → 58 ms. **SIGINT ends the process** (exit 0 after ≈ 80 ms, no `result`): never use it. A message queued before the Stop is still answered after it. **Exception:** the first Bash call of a process waits for a snapshot of the login shell; with the Mac's heavy `~/.zshrc` that took up to 10 s (it then failed), and a Stop during it took 3.3–9.8 s. With `SHELL=/bin/bash` and no rc file: 39–115 ms every time. | stub, real |
| **(d) `--resume <id>` after a kill** | ✅ After `SIGKILL` (idle, and in the middle of a running tool), a new process with `--resume <session id>` continues the same session id with the whole history; the open tool call is repaired by the harness (no API error). Spawn → first output 1.0–1.75 s; first stream event of the next turn 1.6–2.5 s (stub, 0.6 s of it the stub's) and 3.4 s (real); the prompt cache is hit (51.5k read, 27 written). **The killed process's tool command kept running** (orphaned `sleep 20`): the relay must kill the process group. | stub, real |
| **(e) Through a proxy at `ANTHROPIC_BASE_URL`** | ✅ (against the stub, not the real API: no key in the environment). A base URL with a path (`http://127.0.0.1:8788/api/agent/ai`) works: calls arrive as `/api/agent/ai/v1/messages?beta=true`; `ANTHROPIC_CUSTOM_HEADERS` (two lines) is sent on every call, the count call included; streaming passes chunk by chunk; on Stop the proxy sees the client close and can close upstream. The harness also calls **`/v1/messages/count_tokens`** (beta `token-counting-2024-11-01`) after a large file read; Alembic's pass-through has no such route, and a 404 there was verified harmless (the turn completes). | stub + proxy |

**Betas** (only with the quiet settings): 2.1.330 sends `claude-code-20250219`, `interleaved-thinking-2025-05-14`,
`effort-2025-11-24`; 2.1.288 adds `mid-conversation-system-2026-04-07`. Both are inside the gateway's four. Without
`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` 2.1.330 sends eight (adding `context-management`, `per-turn-control`,
`mid-conversation-tool-changes`, `thinking-token-count`, `advanced-tool-use`, `structured-outputs`,
`thinking-display-updates`) and calls `/api/hello`. **Cache:** with an API key the harness marks its prefix
`{"type":"ephemeral"}` (5 minutes); with a claude.ai login it used the 1-hour cache. **Permissions:** a tool outside
`--allowedTools` is denied and the turn goes on; with stream-json input nothing waits on the host for an answer
(`--permission-prompts none` makes that explicit). Without `--model` the harness picked its own default
(`claude-opus-5-5` here), so the relay always passes `--model`. **`set_model`** as a control request switches the
model for the next call, no restart.

**Measured numbers** are in §9. In short: harness overhead per warm turn 40–125 ms; harness start 1.4–2.3 s
(hidden by starting it at warm-up); Stop 29–115 ms; resume +1.0–2.0 s; real Sonnet first stream event 1.1–1.75 s
warm, 2.6 s cold.

### 14.3 Design changes from the spike

- **Stop = the `interrupt` control message**, never a signal (§4). The relay maps the `result` that follows to
  `stopped`.
- **One message in flight** (§5): the relay holds follow-ups until `result`, so a turn has clean boundaries;
  Stop returns queued messages to the composer.
- **Pre-warm starts the harness process** (§2.1): it waits silently on stdin.
- **Process group** for the harness, killed before a `--resume` restart (§7).
- **The course user's shell:** `SHELL=/bin/bash`, no rc file in the fresh home, so Stop is fast even during the first
  command (§4).
- **Required flags:** `--permission-prompts none`, an explicit `--model`, the quiet settings, `DISABLE_AUTOUPDATER=1`.
- **"More careful"** = `set_model` between turns (§8).
- **`thinking`** becomes a "Thinking…" line (Broadcast only) (§5).
- **G-1. The gateway on Stop (new, small, in phase 1).** Today, when the client goes away mid-stream,
  `apps/gateway/src/gateway.ts` keeps reading upstream "to learn the final usage" and keeps the job's one-call lock
  until the reply ends. In a conversation that means a Stop is followed by 429s for up to a whole reply (up to 8000
  output tokens) and the whole reply is charged. Change: on the client's cancel, cancel upstream, release the lock,
  and charge the input usage from `message_start` (exact) plus the output deltas seen so far with a fixed margin,
  recorded as `estimated`. Today's rule (charge `max_tokens` when no final usage arrives) stays for resets that are
  not the client's own Stop. To be attacked in phase 4 (a client that "stops" to dodge charges still pays for every
  token it received, plus the margin).
- **G-2. No count_tokens route** is needed; the harness's own count calls 404 harmlessly at the pass-through.
- **G-3. Pin the harness for real:** one value in `packages/ai-assist` next to the model names; prepare checks
  `claude --version`, records `agent_sessions.harness_version`, and refuses warm-up on a mismatch (operator alert).
  Upgrades: run the stub tests with the new version on a laptop, then the box.
- **Latency table** (§9) now carries measured numbers where phase 0 could measure.
- **Per-turn metering stays on the gateway** (§8): the harness's own usage is zero for a stopped turn and its cost
  is cumulative per process.

### 14.4 Risks remaining

- Everything between the harness and the person (inbox long poll, relay POSTs, Realtime and Broadcast, the tunnel's
  handling of a closed stream) and the box itself (prepare, wake, `sync` on 63 MB with private files, cooldowns
  while a box is held warm) is unmeasured. First task of phase 2, on testing, with the owner's go-ahead.
- G-1 changes how the gateway charges a stopped call: it needs the owner's nod and an attack round.
- No real-API run went through a proxy (no key). The real-model numbers come from a direct claude.ai login, which
  uses a 1-hour cache and Anthropic's own endpoint; the gateway path adds its count_tokens and hop.
- Harness churn: two minor versions already differ in betas; G-3 makes a bump deliberate.

## 15. Proposed phase 1 scope

Durable logic only (rule 9), no sandbox or panel code; testable with the stub and the local database:

1. **Migrations:** `agent_conversations`, `agent_turns` (with `model`), `agent_jobs.kind/conversation_id`,
   `agent_session_events.conversation_id/turn_id` and the extended kinds, `agent_changesets` `draft` status and
   `conversation_id`, `agent_sandboxes` holder/waiting/cache columns; the **starter-only read policies** and the
   **column grant** on `agent_changesets` (§7.1); `supabase_realtime` publication; the Broadcast policy on
   `realtime.messages`.
2. **Orchestrator:** conversation claim by `NOTIFY`, warm-up (prepare, cache, harness start), idle / warm-limit /
   someone-waiting ends, the FIFO busy queue, end on lost role or handout, the 7-day unsaved-changes item and purge.
3. **Agent endpoints** (§18 auth): `GET /api/agent/inbox` (one message in flight, Stop, `set_model`, revert),
   `POST /api/agent/stream` (batched closed events, limits), `POST /api/agent/draft` (hand-in checks).
4. **Person endpoints:** start/warm, messages, stop, keep (all or without some files), discard, end, raise budget,
   careful switch, diff.
5. **Write path:** drafts in `handIn` (conversation mode), Keep → one changeset → queue → committer; "Undo this
   assistant change" data in History (the button is phase 3).
6. **Gateway G-1** (Stop) and **harness pin G-3**; per-turn metering from `gateway_usage`.
7. **Tests:** adversarial reads of conversations, drafts and Broadcast by a co-author, another course, a removed
   member and anon; another course's inbox and stream; a role lost mid-turn; budget reached and raise; Stop then an
   immediate next call (no 429, charged for what was produced); rest; the relay contract against the phase 0 stub.

Effort 7–9 agent-days (§11). Phase 2 starts with the box measurements phase 0 could not make.

## 16. Phase 1: built (2026-11-29, local; not deployed, migrations not applied)

Owner decisions taken in (2026-11-30): **G-1 approved** (a stopped reply is cancelled upstream at once, the lock freed,
the exact input plus the output seen so far charged with a small margin, marked as an estimate); **G-3** (a real
harness pin, checked at prepare) is part of phase 1. Built and tested locally only: no instabox box, no testing or
production database or VM, no real API call. Claims `AS.*` in `docs/claims/assistant-sessions.toml`.

### 16.1 What was built

| Piece | Where |
|---|---|
| Migrations **0107** (conversations, turns, the relay's inbox, `agent_jobs.kind/conversation_id` with the fixed task, events' `conversation_id/turn_id`, the new kinds, the trigger and the ONE replaced read policy, drafts on `agent_changesets` and its column grant, `agent_sandboxes.cache_commits`, the Broadcast rule and policy, the `unsaved-changes` Needs-you kind, a metering index) and **0108** (`gateway_usage.estimated`) | `supabase/migrations/` |
| Conversation lifecycle, inbox, stream, metering, budget, More careful, End, the 7-day purge | `packages/package-ops/src/agent-conversations.ts` |
| Drafts (merge, leave out, discard), Undo's restore rows | `packages/package-ops/src/agent-drafts.ts` |
| Orchestrator: conversation claim and warm-up (hold = budget, keys for warm limit + one turn + 10 min, the relay launch, no task on stdin), the harness version check (G-3), idle / warm-limit / someone-waiting / hand-out / warming-too-long / relay-exit ends, turn limits and dead-relay Stops, rest (state `resting`, clocks moved on at wake), the purge | `packages/package-ops/src/agent-orchestrator.ts`; worker `agent-loop.ts` (2 s quick pass, one pass at a time) |
| Sandbox scripts (written and unit-tested; run on a box in phase 2): the harness argv and quiet environment, control lines, the conversation launch (`~/conv/<job>/`, `relay.json`, `run.sh` under `setsid` and `timeout`), rc files removed, the process-group kill; the pin `ASSISTANT_HARNESS_VERSION = "2.1.288"` | `packages/package-ops/src/agent-conversation-scripts.ts`; `packages/ai-assist/src/assistant-models.ts` |
| Agent endpoints `GET /api/agent/inbox`, `POST /api/agent/stream`, `POST /api/agent/draft`; inside a conversation `POST /api/agent/changesets` (handin/push) also goes to the draft | `apps/web/src/app/api/agent/…`, `apps/web/src/lib/agent-endpoint.ts` (`draftHandIn`, `landFiles` shared with Keep) |
| Person endpoints `POST /api/assistant/conversations` and `…/:id/{messages,stop,keep,discard,end,budget,careful,seen}`, `GET …/:id/{diff,files}` | `apps/web/src/app/api/assistant/…`, `apps/web/src/lib/assistant-conversations.ts` (Keep, diff, Undo, Broadcast) |
| G-1 in the gateway | `apps/gateway/src/gateway.ts`, `usage.ts`, `index.ts`, `journal.ts` |

### 16.2 Where phase 1 differs from the sections above

1. **The busy queue is derived, not stored** (§10): the FIFO is the `starting` jobs by time (as today) and the holder
   is the running conversation job; `agent_sandboxes` gets only `cache_commits`. No second copy to drift.
2. **Claims within about 2 s by a quick pass, not `NOTIFY`** (§9): the worker runs a pass every 2 s only while a
   conversation waits and nothing runs in the box; `sendMessage` sends `pg_notify('alembic_agent_inbox', …)` for a
   later listener. The inbox long poll polls the inbox every 250 ms (§5 allows either).
3. **Questions inside a conversation are lines of the conversation only** (`question` events, starter-only), never a
   Needs-you item (§5 Q8 says Needs you when the panel is closed): Needs-you rows are read by every member, so a
   question there would show its text to co-authors. Phase 3 raises a content-free item ("The assistant has a question
   for you") when the panel is closed.
4. **The hand-out is still refused while a conversation is warm** (`handout_open`'s `assistant-busy`, 0087, is
   unchanged): the owner ends the conversation first or waits for its idle end. The orchestrator ends a conversation on
   `paused:handout` anyway, keeping its draft (§7). Changing `handout_open` is left for the owner (decision below).
5. **Keep is idempotent per draft id** with a new changeset status `keeping` (claimed from `draft` in one statement):
   a double click keeps once, the second answers with what happened; a refusal while landing (records' budgets, a log
   changed meanwhile, a right lost) puts the draft back. The panel sends the tray's draft id.
6. **A turn's credits** are its AI calls from its start to the NEXT turn's start (not to its own end), because a stopped
   call's usage is written a moment after the Stop (G-1); `credits_final` once a later turn started or the
   conversation ended; `credits_estimated` when any call was charged by estimate. The `cost` event says "about".
7. **"Reached this conversation's budget"** is read from the hold (less than 2 credits left when a turn fails), not
   from the relay's words.
8. **The harness pin is checked only for conversations** (recorded in `agent_sessions.harness_version` for every job):
   a box whose `claude` isn't 2.1.288 would otherwise stop background jobs too on deploy. A mismatch fails warm-up in
   plain words, holds nothing and records the setup problem `assistant_harness` (operators are emailed from the health
   page); the next good warm-up resolves it.
9. **The conversation's job keeps its keys for the warm limit + one turn + 10 minutes (160 minutes)** and `run.sh`'s
   `timeout` is the same, so a turn that started just before the warm limit can finish (the scripts agent's concern).
10. **"Stays ready while open"** needs a sign of the open panel: `POST …/:id/seen` (phase 3's panel calls it); a
    warmed conversation nobody wrote in ends 2 minutes after the later of its warm-up and the panel's last sign.
11. **The draft's "before"** is the version the assistant read (`doc_versions`, recorded by `alembic read`/`pull`);
    diffs only through `GET …/:id/diff`, which re-checks the starter and `canWritePath` now.
12. **Draft hand-ins are bounded** at 600 an hour per conversation and 250 files per draft (besides the column's
    50 MB): a looping script can't rewrite the draft without end.
13. **Undo** is built as data (`undoAssistantChange`: one `restore` row per landed file, from the Keep's
    `result.base`, over the version it wrote; a file it created is removed); the History button is phase 3.
14. **The `unsaved-changes` item** is addressed to the starter but, like every Needs-you item, readable by members:
    it carries only the conversation id, the draft id, the file count and the 7 days, never a name or path.
15. **The relay's message line** follows the spike (`content` a plain string), not an array of blocks.
16. **A session bound to a retired box** (found live on testing 2026-11-30: every new job of such a course waited
    forever, silently): the orchestrator treats a session bound to a retired or unknown box as unbound
    (`PLACEABLE_HERE`, also in the rest path, `someoneWaiting` and the worker's quick pass), rebinds it when its next
    job or conversation starts, logs it and tells the person ("The assistant moved to a new computer; your request
    starts there."); work left running or stopping on a retired box ends in plain words with its keys revoked
    (`endOrphans`, no call to any box). Claim AS.13.

### 16.3 Self-audit round 1 (2026-11-30, independent, privacy policies and G-1)

No HIGH. Every read path of Part A (tables, definer functions, Needs-you payloads, job columns, Broadcast and its
OR with 0058's presence policies, person endpoints) found sound.

| # | Finding | Outcome |
|---|---|---|
| B-M1 | A deliberate Stop on ASCII-dense output (base64, hex, symbol-heavy code: under 2.5 characters a token) was charged at ASCII ÷ 3: about 60 % of the real output, repeatable with prefill | **Fixed:** the text read is counted by Anthropic's free `count_tokens` (taken only when above the old heuristic), waited for ≤ 3 s; without it, every ASCII character counts a whole token (the only bound without a tokenizer). Test AS.10k (base64; count, no count, a hung count) |
| B-L1 | A usage write that hangs (no statement timeout) was never journaled; a restart then lost the charge | **Fixed:** a write over 10 s counts as failed (journaled, retried; a late success is deduplicated by the call's key) |
| B-L2 | A client that stops reading without closing held a handler and buffered the reply | **Fixed:** let go after 60 s without drain (charged by the Stop rule) |
| A-L1 | Supabase Realtime doesn't apply RLS to DELETE events: when a course is deleted, any subscriber could see the ids (`ac-…`, event seq) of cascaded rows, never content | **Accepted:** `publish = 'insert, update'` would change the shared `supabase_realtime` publication for every table (doc_versions too). Owner may prefer a separate publication later. Recommended: Realtime "Allow public access" off in the project |

### 16.4 Left for phase 2 (sandbox side) and phase 3 (panel)

- Phase 2, first on testing with the owner's go-ahead: the measurements phase 0 couldn't make; `relay.mjs` (stream-json
  mapping to the closed events, inbox loop by cursor, one message in flight, Stop by the control message, `set_model`,
  revert, the process group, restart with `--resume`, killing the harness on `timeout`'s SIGTERM); `alembic sync`; the
  course cache (`cache_commits`); `handin`/`push`/`figure` in draft mode (the endpoints already accept them);
  installing the pinned `claude` at prepare.
- Phase 3: the panel (Realtime `postgres_changes` on `agent_session_events`/`agent_conversations`, the Broadcast
  channel, steps, the tray with diffs, Keep/Leave out/Discard, per-reply credits, busy and waiting, the ended list and
  Continue with a recap), the Needs-you card for `unsaved-changes` and the content-free question item, History's
  "Undo this assistant change" button. **Built 2026-12-07: §18.**


## 17. Phase 2 as built (code; 2026-12-07, local, no box)

Built and tested locally only: no instabox box, no testing or production database or VM, no real API call, nothing
deployed or committed. Claims `AS.14`–`AS.33` in `docs/claims/assistant-sessions.toml`. No change to `apps/web` (the
agent endpoints of phase 1 take the relay as it is), no migration.

### 17.1 What was built

| Piece | Where |
|---|---|
| **The relay** (`/usr/local/lib/alembic/relay.mjs`): plain Node, no dependencies, shipped as a string like `sync.mjs` (`RELAY_SCRIPT`, limits spliced in from `RELAY_LIMITS`/`RELAY_TIMING`). Starts the harness at once (pre-warm) with `detached` (its own session and process group); inbox long poll by cursor; one message in flight (a message arriving while one runs is held, a Stop for a held one drops it); Stop = the interrupt control line, and a Stop not answered in 10 s kills the harness's group, ends the turn as stopped and resumes; `set_model` between turns (deferred to the turn's end); revert between turns; stream-json → the closed event list, batched (≤ 40 events, ≤ 200 deltas, ≤ 400 KiB, ≥ 250 ms apart, ≤ 500 stored events a minute, 429 waited out as told, a 400 drops the batch but retries its end lines once); crash → the group killed, the turn an error, `--resume` with the same session (5 restarts in 10 minutes, then it exits 3 and the orchestrator ends the conversation); SIGTERM/end → the group killed, exit. State (`.relay-state.json`: cursor, session id, turn in flight, model, the harness's pgid; nothing secret) survives a relay restart: the old group is killed, the in-flight turn ends as an error, the session resumes. | `packages/package-ops/src/agent-relay.ts` |
| **`alembic sync`** and the relay's **draft** and **revert** (subcommands of `sync.mjs`); `pull --base` keeps each text file as pulled in `.alembic/base/` (line counts, offline revert); `push` inside a conversation (hand-in answered `draft`) doesn't wait or pull again | `packages/package-ops/src/agent-sync.ts` (`SYNC_SCRIPT`, `SYNC_MERGE_RULE`) |
| `alembic sync <folder>` in the helper (the `pull` row's second arm) | `packages/package-ops/src/agent-commands.ts` |
| The working copy and the **course cache** at warm-up (`workingCopyScript`, part of `conversationLaunchScript`): `course/` inside the conversation's folder, copied by the user from `/opt/alembic/courses/<course user>/<commit>/` when the box has the commit `agent_sandboxes.cache_commits` recorded, then `sync --base`; else one `pull --base`. Root refreshes the cache when the head moved (regular files only, the user's tar unpacked by root into a fresh root-owned folder, `root:<course user>` 750, read-only, one commit per course user) and prints `CACHE <commit>`, which the orchestrator records | `agent-conversation-scripts.ts`, `agent-orchestrator.ts` `startOne` |
| The conversation's guide (`CONVERSATION_GUIDE`, appended to CLAUDE.md): the copy in `course/`, every change set aside for the teacher, Alembic's bracketed notes | `agent-conversation-scripts.ts` |
| **G-3 install**: prepare installs `@anthropic-ai/claude-code@<ASSISTANT_HARNESS_VERSION>` globally with npm when `claude --version` isn't the pin (`harnessInstallScript`); never fails prepare; a failed install is retried at most once an hour (marker in `/opt/alembic`); the version check after it still refuses a conversation on a mismatch | `agent-conversation-scripts.ts`, `prepareScript` |
| Prepare installs `relay.mjs` beside `sync.mjs`; `relay.json` gains `course`, `sync`, `sweepUser` (on the box the relay also ends any process of the course user outside its own session after a group kill: a tool that left the group); the worker reads `relay.log` (not `harness.err`) when a conversation's relay ends; launch exec limit 900 s (a full pull), prepare 480 s (an install) | `agent-orchestrator.ts`, `agent-conversation-scripts.ts` |
| Tests: the relay as a process against `agent-relay.fake-harness.mjs` (phase 0's stream-json line shapes and the stub's keywords "summar", "slowtool", "slow", plus crash, malformed, secret, huge, thinking, check, fail) and a stand-in for the agent endpoints with the real bounds (`agent-sandbox.test-support.ts`); `alembic sync`/draft/revert/push; the scripts. **Opt-in** (`ALEMBIC_RELAY_REAL_HARNESS=1`): the relay with the real `claude` against the phase 0 stub Messages API (`assistant-sessions-spike/stub-messages-api.ts`): the laptop check for a harness upgrade | `agent-relay.test.ts`, `agent-sync.conversation.test.ts`, `agent-conversation-scripts.test.ts`, `agent-relay.real-harness.test.ts` |

### 17.2 The merge rule of `alembic sync` (§3.3 made exact)

Per path, with the pull's record (`.alembic/pull.json`) as the base: **unchanged here** → the course's version now
(written, or removed when the course removed it), and that becomes the base; **changed here** (the assistant's unsaved
draft) **and changed in the course** → the draft stays untouched and its base stays the version the assistant read, so
Keep combines the two by the version rule (or keeps both), and the harness is told in the next message ("the course's
copy of X changed since you read it; your unsaved changes there are kept"); **changed here to exactly what the course
has now** (the person kept it) → adopted, no longer a draft; **removed here** → stays removed; removed in both →
forgotten; **new here** → kept. A link, or a folder where a file was, is never written or read through; hidden files
are never part of the course. One `changes` call since the base commit, then each changed file read (`file`; a
teacher's file by `private-file`; a picture from the archive, once); a base commit that is no longer an ancestor, or
too much changed, merges the whole archive by the same rule.

### 17.3 Where phase 2 differs from the sections above

1. **The relay never reads a course file.** Sync, the draft and revert are `sync.mjs` subcommands the relay spawns; the
   relay reads only `relay.json` (once: a later change does nothing) and its own state file; the job's headers come
   from its environment (`run.sh` sources `.alembic-env`). Its events carry paths and counts, never text.
2. **A step's input is reduced in the sandbox, not only on the server.** The relay sends `{tool, input, id}` where
   `input` is at most `{file_path: "/course/<course path>"}` (a file inside the working copy, no hidden part) or
   `{command: <one of RELAY_KNOWN_COMMANDS>}` ("alembic read", "node assistant/", …); everything else is `{}`. The
   server's `stepLine` maps that unchanged, so no endpoint changed. A failed step reads "This step didn't work.", except
   a course type's check (`node assistant/…`), whose first line (≤ 200 characters) is shown as its own words (§5).
3. **Files are set aside by the relay after each step that may write** (Edit, Write, MultiEdit, NotebookEdit, Bash, or
   a result of an unknown tool) **and once more before the turn's end line**, so the tray is whole when the reply ends.
   The relay's draft hand-ins are ordinary `POST /api/agent/draft` hand-ins (ids `rd-…`), split within the hand-in
   limits; a file is sent again only when it changed again (`.alembic/sent.json`); a file back as pulled is sent with
   its pulled text. A refusal becomes a `progress` line for the person and a bracketed note in the next message for the
   harness (the "step-done error the assistant sees" of §6, in a form a direct Edit can get).
4. **Revert** = the base copy when it is still the version pulled, else the course's copy now; a file the assistant
   created goes. Leave-out and Discard both arrive as `revert` (paths, or all) and run between turns.
5. **Line counts on a `file` line** are counted against the base copy (lines added and removed as multisets, not a
   diff); the tray's real diff stays the server's (`GET …/:id/diff`).
6. **The course cache is keyed by the course user only**: today every editor reads the same files (`readable` in
   `agent-endpoint.ts` doesn't depend on the role). If reads ever become role-filtered, the cache must be keyed by the
   role class too.
7. **Installing the pin moves background jobs to it too**: they run the same global `claude`. On deploy, the box's
   hand-installed version (whatever it is) is replaced by 2.1.288 at the first prepare (owner: say if background jobs
   should stay on what the box has; then the install would be for conversations only).
8. **A crashed harness's turn is not retried**: it ends as an error ("You can ask again"), the next message resumes the
   session. A relay restart does the same for the turn it had in flight.

### 17.4 Verified locally

- All of the relay's protocol against the stand-in harness: streaming deltas and stored text, tool steps, a follow-up
  while a reply runs (held, one in flight), Stop mid-tool and mid-text (the tool's command ends, no restart), an
  unanswered Stop, harness crash → `--resume` (the crashed group's tool killed), a harness that keeps crashing, SIGTERM
  (group gone, exit 143), the end, revert, `set_model` (between turns, deferred, per message), inbox cursor resume after
  a relay restart (old group killed, session resumed), 429 backoff, malformed and oversized (17 MB) lines, and the
  adversarial set (no tool input or output, secret, file text, or path outside the copy in any event or draft; links
  never followed; every batch, list and text within bounds; the script's only reads). Two real bugs found and fixed by
  these tests: a text delta appended to a batch already being posted was lost (in-flight items are now sealed); and
  when the relay gave up after repeated crashes, the last turn's end line could be lost (the end now waits for it).
- **With the real harness** (Claude Code **2.1.337** on the Mac, not the pin) against the phase 0 stub: streaming, a
  Read + Write turn set aside in the draft, Stop mid-tool → stopped, a kill mid-tool → `--resume` with the same session.
  `--permission-prompts none` (phase 1's argv) is accepted by 2.1.337 although `--help` doesn't list it.

### 17.5 What still needs the box (testing, with the owner's go-ahead)

- **Measurements phase 0 couldn't make:** the relay through the tunnel (inbox long poll, stream POSTs), Realtime and
  Broadcast to the panel, `/wake` and prepare (now with the npm install check), the warm-up's pull or cache copy plus
  `sync` on General Chemistry (63 MB with private files), a held box and its cooldowns.
- **The scripts running for real:** the launch with the working copy (the cache created and refreshed as root, `cp -R`
  from the read-only cache, GNU `tar --null -T`, `jq` on the box), `npm install -g` of the pin (npm present, registry
  reachable for the login user, where `claude` lands versus the hand-installed one on `PATH`), the relay's sweep
  (`ps -u … -o pid=,sid=` with `hidepid=2`), `timeout`'s SIGTERM reaching the relay, `exit.code` and `relay.log` read by
  the worker.
- **A live conversation end to end** on testing with the real model through the gateway: a first message, a follow-up,
  Stop through the tunnel and the gateway (G-1), More careful, Leave out, Keep, a co-author's save between turns
  (`sync` keeping a draft), a relay restart.
- **The pinned 2.1.288 with the relay**: run `agent-relay.real-harness.test.ts` on a laptop with 2.1.288 installed
  before the box (the local run used 2.1.337).

## 18. Phase 3 (the panel): built (2026-12-07, local; not deployed)

(§17 is left for phase 2's record, built in parallel.) Code and tests only, on `phase5/workspace-v3`: no deploy, no
migration (phase 3 needs none beyond 0107/0108), no box, no testing or production database. Claims `AS.P1`–`AS.P8`
in `docs/claims/assistant-panel.toml` (kept apart from `AS.<n>` so phase 2's claims can grow).

### 18.1 What was built

| Piece | Where |
|---|---|
| **Switch.** `ALEMBIC_ASSISTANT_CONVERSATIONS=1` (web, with v3 courses on; `assistantConversationsEnabled()` next to `v3Enabled()`). Off: the Assistant page is the one-shot request form exactly as before, and every person endpoint answers 503 "The assistant isn't available here." (they were open in phase 1), so production is unchanged until the relay runs. | `apps/web/src/lib/db.ts`, `apps/web/src/app/api/assistant/_person.ts`, `.env.example` |
| **The panel** in the studio's existing side panel (`@panel/(.)assistant`: slide-over, pinned beside the page, the phone's Assistant tab full height) and on the Assistant page: state line and running credits, More careful (switch), End conversation; the thread; the changed-files tray; the composer (scope chip, Send → Stop while working, "Send after this reply" for a follow-up, the lifecycle line). Opening it pre-warms (Q9); the ready-made tasks, a background request ("A long task in the background instead") and the Earlier list sit in its introduction. | `(studio)/assistant/conversation/{conversation-panel,thread,tray,use-conversation}.tsx`, `(studio)/assistant/view.tsx` |
| **The view model** (pure): events → transcript (steps by the fixed verbs with the page's name and seconds, text, questions, end lines, credits), live text from deltas, the tray, the words; the cursor catch-up; single-flight presses. | `apps/web/src/lib/assistant-thread.ts` |
| **Reads for the panel** (server, the starter only): the opening snapshot (own live conversation, someone else's name only, own ended conversations), one conversation by cursor (`GET …/:id/events?after=`: state, turns, events after the cursor ≤ 300 a read with `more`, the draft's file names with their page names and the private mark, the box: another course holds it / resting until / someone waits, balance, ceiling), Continue's recap, the content-free question item, History's kept versions. | `apps/web/src/lib/assistant-panel.ts`; routes `GET /api/assistant/conversations?packageId=`, `GET …/:id/events` |
| **Live updates.** Realtime `postgres_changes` (INSERT on `agent_session_events`, UPDATE on `agent_conversations`, filtered by the conversation) is only a signal to read by cursor; every (re)subscribe reads by cursor too, so anything missed while disconnected is caught up. Text deltas from the private Broadcast channel `assistant:<id>`, shown until the stored block covers them (order-free). Realtime down or not configured: the 2 s poll; up: a 15 s safety read. `seen` every minute while the panel is in front. | `use-conversation.ts` |
| **Needs you.** `unsaved-changes`: "N files the assistant changed … aren't saved yet. They wait here until <date>", Keep changes / Look at them (opens the ended conversation's tray) / Discard (asks once). A question asked while the panel is closed: one `question` item `{from: "conversation", conversationId}`, addressed to the starter, shown as "The assistant has a question for you" + Open the assistant (never its text); raised by the stream route when the batch carries a question and the panel's last sign is older than 90 s; made obsolete by `seen` and by a new message. | `(studio)/needs-you/{conversation-items,view}.tsx`; `raiseQuestionIfAway`/`settleQuestionItem` |
| **History.** "Undo this assistant change" beside a version a conversation's Keep made (`keptChangesBySha`: the changesets with a `conversation_id` whose done queue row's `result.commits` holds the version), a SubmitButton "Undoing…"; History follows the restore row of the page shown (`w=`), as for Restore. | `(studio)/history/{actions.ts,[...path]/page.tsx}` |
| **Continue** with a recap (Q2): `POST /api/assistant/conversations {continueFrom}` starts a new conversation whose first message carries the recap as its note: each message and the last text of its reply (newest first when it doesn't fit), what was kept / discarded / still unsaved; never a file's text, never the page-context line. | `continueConversation`, `buildRecap` |

### 18.2 Where phase 3 differs from the sections above

1. **Small endpoint changes:** the person endpoints are behind the switch (above); `GET …/:id/events` and
   `GET /api/assistant/conversations` added; `POST /api/assistant/conversations` accepts `continueFrom`; `seen` and
   `messages` settle the question item; `POST /api/agent/stream` raises it; `undoAssistantChange` also returns each
   file's restore row (`byPath`).
2. **The recap is at most 3,600 characters** (the note column holds 4,000), not "about 8k tokens" (§2.1): enough for
   the gist of a long conversation. (Changed in §22.5: the whole conversation is told, older turns more briefly, never
   left out; and what became of every changed file.)
3. **A question is answered in the conversation** (a choice is sent as the next message, one click), not through
   `answers[]` (§6): inside a conversation the assistant reads the answer as the person's next message.
4. **The page context** is the one-shot request's own line ("Context: the teacher has <page> (<path>) open[ and
   selected this passage …]."), put before the message when the scope chip says This page (owner 2026-12-05: context,
   never a fence); the bubble shows the message and an "about <page>" mark.
5. **Pinning** keeps the studio panel's existing rule (from 1024 px, `lg`), not 1280 (§2.2): one panel, one rule.
6. **The Earlier list** shows a conversation as "Your conversation with the assistant" (with its credits) to its
   starter and "A conversation with the assistant" to anyone else, nothing more (§7.1); a conversation's job is never
   shown as a request (its Stop would have ended someone else's conversation).
7. **Not built:** "Tell me when it starts" (web push when a waiting conversation starts: the orchestrator sends no
   such push yet); the page preview's "Changed · not saved" outlines (§2.2; needs the in-file editors to show a draft);
   the layout audit at 390/1024/1440 and a run against a live relay (phase 4, on testing, once phase 2's relay runs).

### 18.3 Tests

`assistant-thread.test.ts` (AS.P1–P4: transcript, steps, tray, credits, words, the cursor catch-up after a reconnect,
a double Keep sends once), `assistant-panel.sql.test.ts` (AS.P5–P7 on PGlite with every migration: a co-author's view,
events by cursor in order and paged, the question item, Continue's recap, History's kept versions; a real bug found
and fixed: `order by seq` bound to the text alias, so pages came in text order), `conversation/panel.test.tsx` (AS.P8:
a co-author's rendered panel, the controls' types and busy states, escaped text); `ui-response.test.ts` covers the new
files.

## 19. Live on testing (2026-12-07)

The first live end-to-end run of conversations, on **testing only** (owner's go-ahead 2026-12-07): Alembic `d68dc8c8`
on alembic-test.orz.how with `ALEMBIC_ASSISTANT_CONVERSATIONS=1`, migrations 0107/0108 applied, testing's own box
(instabox `m_agrbrtcdqaxwh5up7y6tvfqpdy`: 4 vCPU, 8 GiB, suspended at the start; auto-suspend after 30 min idle,
120 min run limit), the real model through the gateway, driven in headless Chrome as the owner's testing account, with
the browser's Realtime frames, the worker/web/gateway logs, the box and the database watched. Production and its box
were not touched. Courses: the General Chemistry testing copy (`pkg-general-chemistry-testing-copy-ndc336m7`: it turned
out to be **archived**, so only reading worked there) and a throwaway course made for the run
(`pkg-assistant-live-test-2026-12-07-w8uxm11g`: Gases + Thermochemistry, the new-course stubs).

### 19.1 What worked

- **Warm-up on panel open** from a suspended box (wake, prepare, a first full pull, the course cache created as root
  and then used by the next conversation of the course: `CACHE <commit>` recorded in `agent_sandboxes.cache_commits`),
  the pinned harness 2.1.288 found in place (no install), the relay started, ready on its first poll.
- **Questions, an edit, steps streaming**: replies stream by Broadcast, steps and end lines arrive as rows (Realtime
  as a signal, read by cursor); "Editing Gases · Study guide" with the page's name; the tray with the real diff.
- **A follow-up while it works** ("Send after this reply"): held, answered as the next turn.
- **Stop mid-reply**: stopped through the tunnel, the relay and the gateway; "Stopped by you after 10 s"; the stopped
  call charged as an estimate (G-1).
- **Keep → the normal write path**: one changeset through the queue, one commit, one History entry "Changes by the
  assistant"; **Undo this assistant change** from History restored the page (a third version, "Undid the assistant's
  change").
- **More careful**: the next reply on Opus (`set_model`), marked "· more careful".
- **End** (box freed, home folder and processes gone, nothing left running), **Continue** from the ended list (a
  2,403-character recap in the new conversation's first message; the assistant answered from it).
- **Idle with someone waiting**: another session's conversation queued for the box; this one ended "after a quiet
  while" 2.3 minutes after its last turn (the 2-minute window) and the box went to the other in 2.2 s.
- **Idle with nobody waiting**: with the panel closed, the conversation ended "idle" 10 min 13 s after the panel's last
  `seen` (the 10-minute window plus the 15 s pass); while the panel was open its `seen` every minute kept it alive.
- **Pre-warm costs nothing**: two conversations warmed and never written in were settled at 0 credits.
- **Credits**: each reply's panel figure equals the ledger's captures for its calls exactly (21.9 = 6.41 + 12.19 +
  3.33; 3.2; 2.5; 15.2; 1.4; 1.1 estimated; 14.3; 13.1 on Opus). No errors in the worker, web or gateway logs; the
  relay logged only its start.

### 19.2 Measurements

In the §9 table (column "Measured on testing") and its cold-start list. In short: **open → Ready 33–36 s cold, 15–19 s
on an awake box; keypress → first step 8–12 s, first text 7–16 s; deltas in ≈ 1.3 s chunks; Stop 4.3 s to Ready;
Keep → commit 8.7 s.** The per-call first call of a conversation is the expensive one (a 23k-token cache write).

### 19.3 Failures and findings (root causes)

1. **Leave this file out, Discard (and Keep with files left out) always failed** ("The assistant changed the files
   meanwhile; please try again.", 409). The draft's compare-and-set sends `updated_at::text` back as
   `$n::timestamptz`; postgres.js serialises a parameter the server types timestamptz through a JS `Date`, which keeps
   milliseconds only, so the stamp (`clock_timestamp()`, microseconds) never matched: every try missed. Reproduced
   against the testing database (`…27.683052+00` came back `…27.683+00`). The same compare guards **a second hand-in
   into an existing draft** (`saveToDraft`), which then fails as "the draft changed meanwhile". PGlite passes the
   string as it is, so the SQL tests passed. **Fixed (uncommitted):** `$n::text::timestamptz` at the three compares
   (`agent-drafts.ts`), test `AS.4e2` with a client that serialises as postgres.js does (fails on the old code).
2. **The relay's long poll wrote the conversation's row every ~0.8 s** (`relay_seen_at` on every 250 ms look inside one
   poll): each write is a Realtime UPDATE to the panel, which read its events again each time (a 1.7 s read, back to
   back, for as long as the panel was open). `relay_seen_at` is read nowhere. **Fixed (uncommitted):** marked once per
   poll; test `AS.3a0` (20 marks → 1).
3. **Continue was never offered after a reload**: opening the panel pre-warms a conversation, so the ended list's
   Continue (shown only with no current conversation) disappeared, and the server answered Continue with the existing
   conversation without the recap. **Fixed (uncommitted):** Continue is offered beside an unused (no turn yet)
   pre-warmed conversation, and `continueConversation` gives that conversation the recap (`AS.P7` extended). Verified
   live only through End → Continue (the old path).
4. **A kept change can come back after an Undo (not fixed: design).** Keep landed sentence A; Undo in History removed
   it; the next turn's edit to the same file put A back in the draft (the tray showed A + the new sentence B against the
   course). Cause: Keep never tells the working copy, so the kept file stays "changed here" against its pulled base;
   `alembic sync` before the next turn saw the course back at the base (Keep then Undo cancel out) and kept the file as
   the assistant's unsaved draft; Keep of that draft would silently undo the Undo. The same holds for a co-author's
   edit on top of a kept file. Needs a design change: e.g. on Keep, the kept files' base moves to the kept version
   (an inbox item the relay applies, or `sync` asking which sent files were kept) before the next merge.
   **→ Fixed in code (§20.1).**
5. **A conversation starts on an archived (read-only) course** and the assistant edits its copy; each set-aside is
   refused ("A change couldn't be set aside for you: the course is read-only") only after the work is done. Should say
   so at the start (questions only), or not start. **→ Fixed: it doesn't start (§20.2).**
6. **Latency is dominated by Alembic's own hops, not the harness**: every web request costs 1.3–2.1 s (testing's VM is
   ≈ 70 ms from the database and the routes run their queries in series), so text arrives in ≈ 1.3 s chunks (the relay
   posts one batch at a time) and rows show 1–2.5 s after they are stored. Cuts: §9's "send Broadcast from the relay's
   batch directly" (or broadcast before the batch's inserts), fewer queries in `agentAuth`/`streamBatch`, and (with
   fix 2) no more back-to-back event reads. **→ Done in code, not measured live (§20.3).**
7. **Cost: one ≈ 48.6k-token uncached call per harness process** (12.2 credits, ≈ 10 output tokens, no cache read)
   with the first Bash step of a process, again after a failed step in a later turn; 55–80 % of a first reply's cost.
   Not attributed yet (likely a harness side request with its own prompt); worth a look with the gateway's request log.
   **→ Found: Claude Code's auto-mode safety classifier; fixed with `--permission-mode default` (§20.4).**
8. **Small UX notes**: common `alembic` commands show as "Working…" (only read/handin/push/figure/sync/pull/changes have
   verbs); the state reads "Ready" up to ~2 s before the last text chunk is drawn; History still offers "Undo this
   assistant change" beside a change already undone. **→ All three fixed (§20.5).**

### 19.4 Not covered

A co-author's save between turns (`sync` keeping a draft), a relay restart, the box's 120-minute run limit while held
(instabox suspends it then: a held conversation meets it at its own 120-minute warm limit), the layout audit at
390/1024/1440, the fixes of §19.3 #1–3 on the box (they need a deploy). Total spent: **72.7 credits** of the owner's
testing balance (≈ $0.73 at the list rate).

## 20. Fixes after the first live run (2026-12-07 evening; code + tests, local, not deployed)

On `phase5/workspace-v3` after `3b2daf5d`: code and tests only; nothing deployed, nothing run on testing or production,
migration **0113 not applied**. Claims `AS.34`–`AS.39` (`docs/claims/assistant-sessions.toml`) and `AS.P9`
(`docs/claims/assistant-panel.toml`).

### 20.1 A kept change reaches the working copy (§19.3 #4; data safety, design change)

§6's "the working copy's base moves to the kept versions" was never built: a kept file stayed "changed here" against
the version the assistant first read, so after an Undo (or a co-author's edit on top) `sync` kept it as a draft and the
next Keep reversed the Undo. Now:

1. **Server: a `kept` inbox item** (migration 0113: kind `kept`, one per landing by a unique `payload.key`; an index on
   `agent_changesets.conversation_id`). `noteKept` notices a conversation's changeset whose queue row the committer
   finished (`done`, or `refused`/`failed`/`bounced`) and adds `{changesetId, key, status, commit, files: [{path,
   outcome, kind (text|blob|deleted|other), from, version|blob}]}`: paths and hashes from the queue row's payload and
   the committer's per-file outcomes, never text; in parts of ≤ 48 KiB. It runs at the start of every inbox poll,
   **before a message is handed out** (so the relay always reads a Keep before the next message), before a hand-in is
   folded into the draft, and before Keep and Discard.
2. **Server: the draft follows** until the relay says it applied the item (`?applied=<ids>` on a poll → `payload.applied`):
   draft entries (old and arriving) made over a kept file's earlier version move onto the kept version (`KeptRebase`,
   text files landed exactly as kept; in landing order), so a set-aside that arrives between the landing and the relay's
   next turn boundary is never made over a version an Undo can bring back. An entry whose text then equals its base
   (the kept text again, or a file put back) leaves the draft; a draft left empty goes (`discarded`, "kept meanwhile").
3. **Relay + `sync.mjs kept`** (stdin: the items): per file — *landed*: the kept version is the base; a file still as
   kept is clean (its base copy = the kept text), one changed again is a draft over the kept version (sent again; its
   base copy fetched when the course still has it); a removal or a picture likewise; *combined* (kept with someone's
   edit): a file still as kept takes the course's copy now, one changed again stays as it is (its base can't be a
   version the course never had); *both-changed* and anything else: no new base; *refused*: no new base, its files go
   back to the draft. Each kept file is looked at by the next `sync` even when the changes since the pull's commit
   don't list it (Keep then Undo cancel out in a tree diff: found by the test). Applied once per item (`pull.json`
   `kept`), item by item.
4. **When:** between turns only (never under the harness), **before a revert** (a file kept and then changed again is
   put back to its kept text, never to the first read). A Keep read during a turn waits for its end. The relay's
   `.relay-state.json` now keeps the unapplied kept items, the ids to acknowledge and the pending revert, so a relay
   restart applies them once at its start (before this, a Leave out read during a turn was lost by a restart).
5. **Discard reverts exactly the draft's files** (`{paths}`), never "everything changed here": a file whose Keep is
   still on its way to the course is no draft and must not be put back.
6. Tests: `AS.34a`–`g` (`sync.mjs` against the stand-in, with the real draft fold and a strict version rule for Keep:
   Keep → Undo → the next edit never brings the kept text back, with a control run showing the old behaviour; Keep →
   co-author → another file → Keep leaves the co-author's edit; a landing during the turn; idempotent replay, also after
   a sync took the Undo; refused; combined/both-changed; removal/picture/paths outside), `AS.35` (the relay: applied
   after the turn, acknowledged, a restart before it applies it once; a revert survives a restart), `AS.36` (PGlite:
   the item, its order before the message, the draft's rebase and its end after the acknowledgement, Keep → Undo →
   Keep made over the kept version, refused, Discard's paths), `AS.7f` (the fold).

Residual: a *combined* file the assistant changed again after the Keep keeps its old base (rare: a co-author edited
the same file between the draft and the Keep, and the assistant edited it again before the relay's next turn
boundary); its next Keep is combined or kept as both by the committer, never silent. A Keep made from Needs you after
the conversation ended has no working copy to update (nothing to do).

### 20.2 Archived courses (§19.3 #5)

`startConversation` refuses an archived course (`packages.archived_at`) with 409 "This course is archived: the
assistant can't change it." (`ARCHIVED_WORDS`), so the person endpoint and Continue refuse too. The panel's snapshot
carries `archived`; the panel then shows that line where the composer was (no pre-warm, no Send, no New conversation,
no Continue); ended conversations stay readable. Tests `AS.37`, `AS.P5d`, `AS.P8d`.

### 20.3 Latency: fewer round trips (§19.3 #6; not measured live)

- `POST /api/agent/stream`: one read (the conversation, its turns as one JSON object, the minute's event count), then
  the **Broadcast of the deltas, started before any write** (side by side with the inserts), one insert for the whole
  batch (`jsonb_array_elements … with ordinality`, in order), and a turn's end with its independent queries side by side
  (end and cost lines in one insert). Was: three reads, one insert per event, the Broadcast after everything.
- `agentAuth` (every agent route): **one query** (the sandbox's job with its session, kind, conversation and the asker's
  role; the token path likewise). Was three.
- `GET /api/agent/inbox`: **one query per 250 ms look** (the conversation, whether a queued turn may start, the items
  after the cursor); the relay's mark, the acknowledgement and the Keep check side by side on the first look; handing
  out a turn is one statement (turn, notes, inbox row, `turn-start`), the earlier turns' credits settled beside the next
  look. Was three to four per look and seven to hand out a turn.
- Bound as a test (`AS.38`): auth 1 query; a three-event batch with deltas = select → Broadcast → insert; a turn's end
  ≤ 8 queries; a quiet look 1 query. Still open: the panel's own read by cursor (`conversationView`, 1.6–1.9 s a read
  on testing) was not changed.

### 20.4 The ≈ 48.6k-token call (§19.3 #7)

Claude Code 2.1.288 started with `-p` and no `--permission-mode` runs in **`auto`** mode (its init line says
`"permissionMode":"auto"`): a Bash step outside `--allowedTools` goes to its **auto-mode safety classifier**, a side call
with a ≈ 139k-character system prompt (≈ 35k tokens, marked for the 5-minute cache) plus the transcript, `max_tokens`
64 and a stop sequence (≈ 10 output tokens). Through the gateway its first try (model `claude-sonnet-5`, beta
`context-1m-2025-08-07`) is refused, and the harness retries on the conversation's model without the beta: a ≈ 48.6k
cache write (≈ 12 credits), again whenever a later step outside the grant comes after the cache lapsed. Auto mode also
**widened the grant**: locally the classifier let `python3` run, and edits mode allowed `touch`/`rm -rf` in the folder.
Found by running the real 2.1.288 binary against a logging stub that refuses what the gateway refuses (bundle:
`querySource:"auto_mode"`, `max_tokens:64`, `stop_sequences`). **Fix:** `harnessArgv` passes `--permission-mode default`
(with `--permission-prompts none`): no classifier calls; a step outside the grant is denied at once and the turn goes on
(the harness tells the model what was blocked). The gateway forwards `cache_control` and the allowed betas correctly;
it is unchanged. **Background jobs** (`agent-orchestrator.ts` launch: `claude -p --allowedTools … --output-format json`)
run in the same auto mode, with the same cost and wider grant: not changed here (they are production's), proposed for
the owner. To verify live: the per-reply cost drops by ≈ 12 credits on a first reply with a Bash step; the init line
reads `"permissionMode":"default"`; no `claude-sonnet-5` 400 in the gateway log.

### 20.5 Small UI (§19.3 #8)

- **Step words:** every `alembic` command has its words (read, handin/push, figure, sync/pull, changes, status, fetch,
  event/progress) and the course type's check; the command is recognised past `cd <folder> &&`, `;`, pipes and
  `VAR=value` (the harness often writes `cd ~/course && alembic push .`); the relay and the server share one list
  (`KNOWN_COMMANDS`) and the same parser; still only the known name leaves the sandbox. Test `AS.39`.
- **"Ready" only when drawn:** `settled(turns, events, live)`: no turn working, and every ended turn that streamed has
  its end event and stored text covering what streamed; a stopped reply whose last words are never stored settles
  5 s (`DRAIN_MS`) after the panel saw it end, its words kept on screen. Send/Stop follow the same rule. Test `AS.P9`.
- **History's Undo once:** a change with a `restore` row from its Undo (`undo:<changeset id>:` idempotency key) reads
  "Undoing…" or "Undone" instead of the button; the action re-checks before queueing. Tests `AS.P7c`.

### 20.6 Deploy notes

Apply **0113** after 0112 before the web build that writes `kept` items (an old relay ignores the unknown item; the
new relay without 0113 is never sent one). The relay and `sync.mjs` are installed at prepare, so the next prepare on
the box takes them. Then re-run on testing: Keep → Undo → edit → Keep (the kept text must not return); a co-author's
edit after a Keep; a Keep during a turn; a relay restart with a Keep pending; the latency rows of §9; a first reply's
cost.


### 20.7 Live re-check on testing (2026-12-07 night)

Alembic `7e798e6f` on alembic-test.orz.how (0113 applied, `ALEMBIC_ASSISTANT_CONVERSATIONS=1`), testing's own box, the
throwaway course `pkg-assistant-live-test-2026-12-07-w8uxm11g`, driven in headless Chrome as the owner's testing account,
with the database, the box (`relay.log`, `.relay-state.json`, `pull.json`, the harness transcript) and the logs watched.
Production and its box untouched. Conversation `ac-1afed3744f04` (12 turns, 31 calls): **48.6 credits** (≈ $0.49); two
pre-warmed conversations 0.

**Found first: no job could start (fixed, deployed to testing's worker).** `prepareScript` had grown to **75,798 bytes**
(`sync.mjs` 34 KB + `relay.mjs` 36 KB as heredocs) and instabox's exec refuses a command over 64 KiB (`400 cmd is longer
than 65536 bytes`): every agent job, background jobs included, failed with "couldn't get ready". Fix (uncommitted):
both scripts go in packed (`packedFile`: gzip + base64 through `base64 -d | gunzip | sudo tee`, failing under
`pipefail`): prepare is now **33,783 bytes**. Tests: `AS.31` unpacks both blocks and compares them with the scripts;
`AS.31b` bounds prepare at ¾ of 64 KiB, runs a packed file through bash and checks a corrupt block stops the script,
and bounds the conversation launch. Deployed to testing's worker only (the old bundle kept as `worker.mjs.bak-7e798e6f`).

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Keep → Undo in History → another edit of the same page → Keep | **PASS** | A1 kept (commit `22131674`), the `kept` item applied (`pull.json` kept `draft-4eaf9ec3fbc6:0`); Undo landed (10:31 PM); the next edit's draft had B1 only (tray +2 −0, no A1; the assistant: "The page no longer had the Marker A1 sentence"); Keep → the course has B1, no A1 |
| 2 | Keep, a co-author-style save of the kept file in the editor, the assistant edits another file, Keep | **PASS** | H1 typed in the doc editor, "Save now" → a `sync` row landed (`79baa1c4`); the next turn's `sync` took it (the assistant saw H1); the tray held only thermochemistry; after Keep gases.md = B1 + H1 |
| 3 | Keep while a turn runs | **PASS** | The panel's Keep is disabled ("Waits for this reply to end"). Keep through the endpoint mid-turn (turn 6): queued 04:39:31.6, landed 38.3, `kept` item 51.0 (mid-turn), turn ended 59.9, applied after it; the next draft had only the new sentence (F1) over the kept version, E1 not drafted again |
| 4 | A relay restart with a Keep pending | **PASS** | Turn 7 running, Keep landed, the relay's state held `kept:["draft-dd36c990515a:0"]`; the relay was SIGKILLed (its `run.sh` SIGSTOPped so no `exit.code`) and a copy of `run.sh` started as the course user: "harness started (resumed)", the old harness group killed, the turn in flight ended as an error ("The assistant stopped before it finished this reply. You can ask again."), the item applied once (`pull.json` lists the key once; inbox `applied: true`; state empty); turn 8 then worked normally |
| 5 | Leave out a file / Discard | **PASS** | Two-file draft: Leave out → tray 1 file in 2.4 s, a `revert` item, the working copy's file back (no G2), the assistant told; Discard → tray empty in 3.8 s, gases.md back to the course (B1 + H1, no G1), only the draft's path reverted |
| 6 | Latency (§9 rows) | measured | below |
| 7 | A first reply's cost; `"permissionMode":"default"` | **PASS** | First reply (Read + 2 Bash + Read + Edit): **10.7 credits** over 5 calls, the largest uncached input 2,880 tokens (§19: 21.9, of which 12.19 the classifier). In 31 calls: one model (`claude-sonnet-5-5`), no ≈ 48.6k call, no `claude-sonnet-5` 400 in the logs. `relay.json` argv: `--permission-mode default --permission-prompts none` (the init line itself isn't logged by the relay). A `printf >> file` Bash step was denied at once; the model switched to Edit; `tail`/`cat`/`od` ran |
| 8 | Step words; Ready only after the last text; History Undone | **PASS after a fix** | `alembic changes` → "Looking at what changed in the course", `status` → "Checking on a change", `sync` → "Bringing its copy up to date", `read` → "Reading" (plain `tail`/`cat` stay "Working…" by design). Ready came 1.9–2.4 s after the last delta in every turn, no text drawn after it. **History kept offering "Undo this assistant change" beside undone changes (FAIL on `7e798e6f`):** `queue_insert` stores the key as `<kind>:<idem>` = `restore:undo:<id>:…`, the check matched `undo:<id>:`; AS.P7c inserted rows directly, without the prefix. Fixed (`restore:undo:` in `keptChangesBySha`/`undoStateOf`; AS.P7c now through `queue_insert`, fails on the old code), deployed to testing's web: both undone changes read "Undone", the one not undone still offers Undo |

**Measurements** (compare §9/§19): keypress → `turn-start` stored **1.5–2.1 s** (1.9–2.4; the POST 1.36–1.61 s);
first text, no tool: delta **5.7–6.2 s**, drawn **6.5–7.0 s** (7.1 s); after tools drawn **10.9–14.0 s** (14–16 s);
first step stored 7.7–10.3 s after the keypress (`turn-start` → first step 6.2–8.5 s, the model's first call), drawn
0.7–2.5 s after its insert: ≈ 9–12 s (7.8–11.5 s; unchanged); row insert → browser frame median **0.26 s** (p10 0.03,
p90 0.41); the panel's events read still **1.5–2.1 s** (median 1.78 s; not changed in §20.3), so rows still show
0.7–2.5 s after insert; text chunks every **0.74–0.75 s** median (0.65 min; ≈ 150–300 characters) instead of 1.25–1.37 s;
Stop: click → POST back **1.09 s** → `stopped` stored **2.94 s** → Ready **4.72 s** (1.4 / 3.4 / 4.3 s), the model went
on ≈ 2.4 s (664 → 1,426 characters), 1.20 credits estimated; Keep: click → tray cleared 4.8–5.0 s, queue → landed
6.6–9.0 s; open → Ready 16.5 s on an awake box, 24.6 s after a web restart.

**Notes (not fixed):** (a) a Keep that lands is noticed at the start of the relay's next inbox poll (≤ 25 s) or
before the next message is handed out, never pushed: harmless (applied between turns either way). (b) The turn a
relay restart ends shows "about 0.0 credits" until the next turn settles it (6.8, the stopped call's estimate
captured 70 ms after the error's cost line); the conversation total was right at once. (c) The end's cleanup
(`killScript` + wipe) ignores its exit code: in the restart test the SIGSTOPped `run.sh` also stopped its root `sudo`
parent, the killed shell stayed a zombie, `killScript` failed ("still running") and the home (with the ended job's
revoked secret) stayed until the next launch wiped it; a test artefact, but a failed cleanup is not logged. (d)
Coursewerk's `assistant/CLAUDE.md` calls the course folder `work/`; a conversation's is `course/` (the model coped).

**Owner decision (2026-12-07):** background jobs keep the harness's `auto` permission mode for now (their launch is
unchanged, with the classifier's cost and wider grant, §20.4); conversations use `default`.

## 21. Phase 4 attack round (2026-12-07 night; code + tests, local, not deployed)

On `phase5/workspace-v3` after `ec754035`: code and tests only; nothing deployed, nothing run on testing or production,
migration **0114 not applied**. Claims `AS.40`–`AS.45` (`docs/claims/assistant-sessions.toml`); every new test was run
against the code before the fix (with 0114 applied, which the old code runs with unchanged) and failed there.

### 21.1 Findings and fixes

| # | Finding | Fix | Tests |
|---|---|---|---|
| H1 | A draft holding Coursewerk records (an `alembic handin`'s appends to a `.jsonl` log, or a whole records file) could never be kept and was hidden: the hand-in takes records by `isRecordsPath(p) \|\| canWritePath("agent", p, …)`, but Keep's re-check, the tray, `draftFiles` and the diff used `canWritePath` alone, which is false for every records path. Keep put the draft back ("You can no longer change provenance/…") for good. | One rule for the class: `agentMayWrite(path, invoker)` (package-ops `agent-api.ts`, used by `parseHandIn` too) at Keep (also a move's source); `draftPathShown` (that rule, and a private path only with `edit.private`) for the tray, `draftFiles` and the diff. The tray names a records file "the course type's records" with its path, opens its diff (a log's appended lines; a whole file's Before/After). Undo of a kept change skips records (append-only, §6), so it no longer refuses a change that wrote records. | AS.40a (append + whole file → tray → diff → Keep → the committer lands both), AS.40b, AS.P10a, AS.P8e |
| M1 | Flooding: the stream counted only stored events a minute (a delta-only batch, each a Broadcast, was free and unbounded; event bytes unbounded but per batch); the draft took 600 hand-ins an hour up to the column's 50 MB; any number of inbox long polls could be open for one job. | Server-side, per conversation, in a meter table of its own (`agent_conversation_meters`, 0114; outside the Realtime publication): stream POSTs ≤ 25 in 5 s (delta-only ones count), stored lines ≤ 1 MiB a minute (429, Retry-After to the minute's end) and ≤ 8 MiB a reply (past it the reply's lines are not stored, its end line is), Broadcast text ≤ 2 MiB a minute; every refusal is 429 with `Retry-After` (header and body). Counted in the batch's one read (a CTE) and its one insert, so no extra round trip. Draft: ≤ 120 hand-ins an hour, ≤ 10 MB of draft (a smaller draft is always taken). Inbox: one open long poll per conversation (a claimed slot with a deadline, freed when it answers; a second gets 429 + `Retry-After: 1` at once, never 409; `wait=0` looks are not held back). **Relay:** it already waited out the stream's 429 (now proven to lose no delta-only batch and no end line); its inbox loop now waits `Retry-After` on a 429 (1–30 s, no doubling, no exit); mid-reply it sets files aside at most every 30 s (`draftGapMs`, one timer), always once more before the reply's end line, so it stays under 120 an hour; a refused set-aside is sent again later (never lost). | AS.42a–d; relay AS.27b, AS.27c, AS.15b |
| M2 | Box hogging: one person could hold a live conversation on every course they edit; a pre-warm nobody wrote in, queued first, took the box before waiting work. | 0114: a unique partial index, one non-ended conversation per invoker. `startConversation` ends the person's other conversation when it is unused (no message, no unsaved changes: a pre-warm they walked away from; it held nothing), else answers 409 "You have a conversation with the assistant open in <course>; end it first to start one here." with `elsewhere` (its id, course, title); the panel shows that line with **Open it** and **End it and start here**. The orchestrator's claim orders a conversation with no message after every other waiting job. | AS.41a, AS.41b |
| L1 | The end's cleanup (`killScript` + wiping the home) ignored its exit code (§20.7 note c). | `cleanUp` reads the exit code; a failure is logged, `cleanup_pending` set and kept, retried each pass, cleared only on success (also the start-failure path). | AS.44a |
| L2 | `draftHandIn` didn't count the open-proposal bound (20) the hand-in path has; the tray didn't show proposed course operations. | Checked at the fold (`saveToDraft`'s `openProposals`) and again at Keep (this draft's own raised items not counted twice; over → the draft is put back with plain words). The panel's view carries `proposals` (in the words of Needs you's approve item, `lib/course-op-words.ts`); the tray lists them and shows for a draft of proposals only. | AS.43a, AS.P8e, AS.P10a |
| L3 | A revert with a list over 60 KiB was sent as `{}`, which the relay reads as "everything changed here" (would put back a file whose Keep is on its way); leave-out paths weren't checked against the draft. | `revertItems` splits a list into items of ≤ 250 paths and ≤ 60 KiB, never `{}`; only what actually leaves the draft is reverted (with a move's source); a path the draft doesn't hold reverts nothing. | AS.43b |
| L4 | Discard / Leave out during a reply: the revert waits for the turn's end, but the reply's next set-aside put the file back in the draft. | 409 "The assistant is still writing this reply: you can leave files out or discard after it ends." (`AFTER_THIS_REPLY`) while a turn works; Keep with files left out too. (The panel already disabled the buttons while working; this is the server side.) | AS.43c |
| L5 | Keep claimed the row by status only: a second request finding it `keeping` landed it too. | The claim sets `keep_token`/`keep_claimed_at` (0114) in one statement; only the claimer lands and puts back (`… and keep_token = $token`); a second click answers "keeping"; a claim older than 2 minutes (a request that died) is taken over. | AS.43d |
| Info | `agent_jobs.spent_credits` / `budget_credits` of someone else's conversation job were readable by every member through the API. | 0114 replaces the one read policy on `agent_jobs`: a conversation's job row is its starter's alone; a request's stays every member's. A column rule wasn't possible without breaking the deployed Assistant page (it selects those columns for all its rows; a revoke would fail its whole query) and per-row column masking doesn't exist in RLS; the row rule changes no existing view except one line: the Earlier list's "A conversation with the assistant" for someone else's conversation, which the new page reads on the server (that it happened and when, nothing more). The busy line was already the server's (panel snapshot). | AS.1d (AS.45) |

### 21.2 Notes

- **0114** (additive): the per-person index (with a guard that stops the migration, naming the read-only pre-check,
  if a person has two live conversations), `agent_changesets.keep_token/keep_claimed_at` (no column grant),
  `agent_conversation_meters` (RLS on, no grants), the `agent_jobs` read policy. The old code runs with it: the
  conversation and panel tests of `ec754035` pass with 0114 applied, except the one that asserted a co-author reads a
  conversation's job row (the point of the new rule); its 23505 path answers a second conversation elsewhere as "busy";
  its Earlier list just lacks others' conversations. Deploy: 0114 after 0113, before the new web build.
- **Round trips** (§20.3 bound, AS.38): the stream is still one read → Broadcast → one insert (each now a `with …`
  statement carrying the meter); a long poll adds its claim and its release (two queries per poll).
- The relay's draft gap means the tray can lag a writing step by up to 30 s mid-reply (the step lines and `file`
  counts still stream); the reply's end always sets everything aside first.
- Not changed: the relay's own (lower) limits stay its courtesy, the server's are the guard.

## 22. Blind check (2026-12-08; code + tests, local, not deployed)

A blind educator check of conversations on testing (throwaway course "Blind assistant check 2026-12-08",
`pkg-blind-assistant-check-2026-12-08-pxpu7e1o`, archived at the end). During it testing's gateway container had lost
its network (an infrastructure outage, fixed by restarting it), so every AI call failed; that exposed the product
problems below. Diagnosed read-only from testing's database and the web/gateway/worker logs. On `phase5/workspace-v3`
after `f0d99037`: code and tests only, nothing deployed, **no migration**. Claims `AS.46`–`AS.49`
(`docs/claims/assistant-sessions.toml`) and `AS.P11` (`docs/claims/assistant-panel.toml`); every new server, relay and
gateway test was run against the code before the fix and failed there.

### 22.1 Root causes (evidence)

1. **~4 minutes of "Starting on it…", then the harness's developer text.** The web's pass-through
   (`/api/agent/ai/v1/messages`) could not reach the gateway (`connect EHOSTUNREACH 172.20.0.3:4100` in the web log at
   14:53:14, 14:53:54, 14:54:35: the harness's retries); the unhandled `fetch` error became Next's bodiless 500, and the
   gateway logged nothing (no call reached it). Claude Code 2.1.288 retries a failing call **10 times by default**
   (`CLAUDE_CODE_MAX_RETRIES`, default 10, clamped at 15: read in the pinned binary, `@anthropic-ai/claude-code-darwin-arm64@2.1.288`),
   then writes its own assistant line, model `<synthetic>`: "API Error: 500 status code (no body) · If it persists, check
   your inference gateway (<ANTHROPIC_BASE_URL's host>)", which the relay stored and the panel showed as the reply.
2. **Holds not released.** Four conversations: ended by the person at 14:36:04, 14:48:40, 14:54:48 and idle at 14:58:02;
   their jobs ended 6–13 s later (End works); the holds came back at 14:47:17, 15:00:00, 15:06:15 (the last one 15:09):
   **11 minutes after each job's end, by design** (`SETTLE_AFTER_MINUTES`, the gateway's longest call), not the outage.
   The credit page said "Assistant task, still running" (never "finished — comes back within …") because it read
   `agent_jobs.ai_job_id` through the person's own client, a column members may not read since 0072 (checked in
   testing's column privileges): the read was refused, so every held task looked running. Archiving the course didn't
   end its conversation (the pre-warm there ended by its own 2-minute rule).
3. **Continue "did nothing".** `ac-0318885eaf1c` was made 5 s after the End of `ac-cfc2fafbb4ae`, with an 868-character
   recap as its pending note and no turn: Continue worked on the server. The panel then showed what looked like a fresh
   empty conversation (the recap is only a note for the next message), with the same ended conversation still offering
   Continue: nothing said it had continued. Also: a Continue pressed while the pre-warm's start was on its way got the
   pre-warm's answer (`singleFlight` returned the running promise, dropping `continueFrom`), and Continue's refusals
   went to a notice away from the button. The read view had no Continue.
4. **A follow-up both sent and put back.** `stopTurn` marked the queued turns `stopped` (kept as rows) and returned their
   text to the composer: the thread showed each as a sent message with "Stopped by you", and the box had it again.
5. **Wording/UI:** the Stop line always said "The changes made so far stay in the list below" (even with none); its icon
   was `Square` (reads as an unticked checkbox); the Assistant page's own "Earlier" list repeated every conversation under
   the panel's "Your earlier conversations"; Pin was a bare icon; "Opening…" was a blank panel.
6. **The balance on a reply's cost line** was the balance now (`view.balance`), shown on every old reply as if then.

### 22.2 Fixes

| # | Fix | Tests |
|---|---|---|
| 1 | **Fail fast, plain words.** The harness gets `CLAUDE_CODE_MAX_RETRIES=2` (conversations only, `HARNESS_ENV`; background jobs unchanged). The web pass-through answers an unreachable gateway at once with 503 and Anthropic's error shape (`api_error`, "the AI service can't be reached just now", `Retry-After: 30`), logged once; the gateway answers an upstream it can't reach (DNS, connect, a timeout before headers) with the same 503 instead of throwing, and its outer catch says 503 too (was 502 "upstream failed"); a client that left is still a Stop. **The relay** never passes the harness's API-error line (an assistant line with `error` / `is_api_error_message`, or model `<synthetic>` starting "API Error"/"Request timed out"/"Connection error"): the turn ends as `error` with `reason: "unreachable"`; a 4xx the gateway gave on purpose (not 408/429: the budget, a refused field) stays a plain error (the budget line still comes from the hold). It bounds the model's silence: **45 s** (`RELAY_TIMING.modelWaitMs`) after the message is written, after each tool result, or from the first `system/api_retry`, with no stream event from the model → the interrupt, then (unanswered in 10 s) the harness's group and `--resume`; the turn ends as unreachable. **The server** ends such a turn with one line: "The assistant couldn't reach the AI service just now. Nothing was charged for this reply. Try again in a minute." ("Nothing was charged" only when the turn's calls cost nothing), and drops a harness API-error text an older relay sends (never stored). | AS.46a–d (relay as a process: the API error, a 402, a hang before any output and after a tool step, an interrupt never answered; a Stop stays a Stop; a slow reply isn't cut), AS.46e (env), AS.46f (gateway: DNS down → 503 in < 1 s, nothing charged, lock freed; client gone → thrown), AS.46g (pass-through: refused / EHOSTUNREACH → 503; a 529 passed through), AS.46h (SQL: the line, charged vs not, an old relay's text dropped and read as unreachable, a 402, a reply merely mentioning "API Error" kept) |
| 2 | **Prompt release.** `settle` releases a **conversation's** hold `CONVERSATION_SETTLE_SECONDS` (60) after its job ended, when its cleanup worked (the job ends only after `killScript` killed the harness, so no call of it can start; a call cut by the kill is a Stop to the gateway, charged within seconds); a request keeps 11 minutes, and so does a conversation whose cleanup is pending. A charge that still lands after the release is charged in full as an overrun (ledger_capture), never lost. End → hold back in ≈ 1¼–1½ minutes (the next pass, then 60 s, then a pass). **Archiving** the course ends its live conversation at the next pass (`conversationDue`: reason `role`, "can no longer edit"), a turn in progress too. **The credit page** reads, on the server and only for the person's own account (`lib/credit-tasks.ts`, by the ledger's payer), whether each held task ended, is a conversation, and has a pending cleanup: "Conversation with the assistant, open" while it is; "…, ended — the unused part comes back within about 2 minutes" after; requests as before. | AS.47a (End: open at 30 s, released at 70 s, the charge first, a late charge an overrun; a request not settled at 70 s), AS.47b (cleanup failing → kept; released once clean), AS.47c (archive mid-turn → ended, released), AS.47d (the page's read: own account only, a person ended before the pass counts as ended, a member's own read of `ai_job_id` is 42501), AS.47e–f (the words) |
| 3 | **Continue that shows.** `continueConversation` also sets the new (or unused pre-warmed) conversation's `title` to the earlier one's name (set only by Continue); the view carries `continues`; the panel says "Continues “<name>”. The assistant has a summary of that conversation; write your next message to go on.", and the ended list marks it "· continued". A Continue waits for a start already on its way, then goes; its refusal is said beside the button that was pressed (UI-3). The read view has Continue (or "End your current conversation to continue this one."). | AS.49 (in AS.P7a: the name, the starter only, listed as continued, right after an End, an archived course's refusal in words), AS.P11d |
| 4 | **Stop with a follow-up:** queued turns not yet handed out are **deleted** (never handed out, so nothing of them exists elsewhere) and returned to the box unsent; a follow-up the server already handed out is the turn stopped, shown as sent, not returned (a hand-out racing the Stop wins or loses whole: `for update skip locked` vs the delete). | AS.3b (updated), AS.48a |
| 5 | Stop line mentions unsaved changes only when the tray has some (`stoppedLine`); its icon is `CircleStop` (the composer's Stop a filled square); conversations listed once (the Assistant page's own list keeps only background requests, "Earlier requests in the background"); Pin's title and label "Keep the assistant beside the page" (/ "Let the assistant slide over the page again"; "panel" on other tabs), `aria-pressed`, a visible "Pin beside" from `xl`; opening shows a skeleton. | AS.P11a, b, e |
| 6 | **No balance on a reply's line** ("This reply 4.6 credits · conversation 9.1 of 200"); the balance now is shown once in the state line ("your balance 742", `balanceLine`). Chosen over storing the balance at each turn's settle: no column, nothing to keep in step, and it can't be wrong. | AS.P11c, assistant-thread tests updated |

### 22.3 Deploy notes

No migration. **Web** (pass-through, endpoints, panel, credit page), **worker** (settle, archive end, the harness env in
`relay.json`, the new `relay.mjs` installed at the next prepare: until then an old relay's API-error text is still
dropped and read as unreachable by the server), **gateway** (503 on an unreachable upstream). To verify on testing: a
reply with the gateway stopped ends within ≈ 10 s in the plain line (no host, no status code); End → the credit page
reads "ended — comes back within about 2 minutes" and the hold is released within 2 minutes; Continue from the list
and from the read view shows "Continues …"; a follow-up queued then Stop is back in the box and not in the thread.

### 22.4 Residual

- The 45 s bound can cut a model whose first token takes longer (a very large prompt with a cold cache): it is said as
  "couldn't reach the AI service", nothing lost, the next message goes on (the harness's own first-byte watchdog is
  not used: not in the pinned version's public settings).
- A conversation's settle relies on its cleanup having killed the harness; a call whose usage the gateway journals
  (database down) and writes after the release becomes an overrun on the person's account, as for requests after 11
  minutes today.
- Archive ends a conversation as `role` ("It ended because you can no longer edit this course."): no `archived` end
  reason without a migration.

### 22.5 Second blind check (2026-12-08, on testing at `c3a56570`; code + tests, local, not deployed, no migration)

A second blind educator check of conversations on testing (screenshots kept out of the repo). Ten complaints; each fix
below, claims `AS.50` (`docs/claims/assistant-sessions.toml`) and `AS.P12` (`docs/claims/assistant-panel.toml`).

| # | Complaint | Fix | Tests |
|---|---|---|---|
| 1 | Continue forgot the start ("My notes leave out the first three messages…") and didn't know a change had been kept then undone. | **The recap is the whole conversation** within 3,600 characters (§18.2 #2 changed): oldest first; turns are told more briefly, oldest first, in four levels of detail (message/reply 500/700 → 200/260 → 100/110 → 60/–); past that the first message and the newest stay and the ones between are named by their gist on one line; it never says anything was left out. **Always a "What happened to the changes you made (paths only)" section** (≤ 1,400 characters, each outcome its fair share, "and N more"): kept (each in its History), kept then undone from History, both versions kept, still on its way, refused, left out, discarded, still unsaved; paths and outcomes only, never a file's text. Read by `recapChanges` from the Keeps' queue rows (per-file outcomes, `restore:undo:<id>:` done → undone), the relay's revert items (they now carry `why`: `left-out` / `discarded`; older rows read "left out or discarded") and a discarded draft's paths (a Discard now keeps `pending_paths`, the text still goes). Continue records the earlier conversation in `scope.continues` (no migration: `scope` is words only), so a recap of a continuation counts the chain's changes (5 back, the person's own) and names what it went on from. | `assistant-recap.test.ts` (whole, bounded, 8–400 turns, the start always there), AS.P12n SQL (each outcome from real rows), AS.P7a updated |
| 2 | Replies showed raw Markdown. | The server renders each stored `text` event (`shownPayload`) with `renderChatMarkdown` (@alembic/renderer, `chat.ts`): orz-markdown's own parse (the one parser, empty env: no include), written out by an allowlist of plain elements — raw HTML shown as text, links only `http(s):`/`mailto:` with `target=_blank rel="noopener noreferrer nofollow"` (other addresses leave their words), no image ever loaded (its description as text), math/plugins/containers as their text. The panel shows `html` for a stored block (`.chat-md` styles); the streaming tail stays plain text until its block is stored. | `packages/renderer/src/chat.test.ts`, AS.P12b, AS.P12o |
| 3 | "Working… This step didn't work." then success; steps that only said "Working…" (a continued conversation's `cat`/`ls`/`grep`). | `settleRetries`: a failed step followed by more work (a later step, text, or a done reply) becomes one plain line "A step didn't work; it tried another way." (a run of them, one line); a failure that is the reply's last word keeps its error, and the course type's check keeps its own words (FD-09/FD-10). Step words: any other command is reported by the relay by its **kind** only (`COMMAND_KINDS`: look / arrange / check, spliced into the relay like `KNOWN_COMMANDS`; never the command) → "Looking through the course" / "Arranging files" / "Running a check"; WebFetch/WebSearch "Looking it up", Task "Working on a part of it"; else "Working on it". An older row's "Working…" reads as "Working on it" (`stepVerb`), so live and continued conversations use the same words. | AS.50a (`agent-drafts.test.ts`, relay AS.29 updated: the relay sends `{kind}`), AS.P12c, AS.P12k |
| 4 | The balance dropped by the 200 hold on opening; "about 0.0 of 200 credits"; no word on what a credit is; credit page rows named neither course nor kind. | The view carries `setAside` (the open hold's drawn − max(captured, used)) and `usdPerCredit`. **One balance line**: "Your balance: 30,936 credits, 200 of them set aside for this conversation (what it doesn't use comes back)" (spendable + set aside: opening never seems to take 200); after End, until released, "(the 187.4 set aside … comes back within about 2 minutes)", then the balance alone (the same figure). "1 credit = $0.01 of AI use; you pay only for what it uses." once, from the operator's price (else a line without a figure). Totals: "This conversation: 10 of 200 credits"; a reply: "This reply: under 0.1 credit · this conversation: 10 of 200 credits" (`creditAmount`: 0, under 0.1, one decimal without ".0"; "(estimated)" for a G-1 estimate). The credit page names every task row's course and kind ("Conversation with the assistant · General Chemistry I"), a finished one with its end time (`heldTasks` reads the shown rows, running or not, and the course title, on the server, own account only). | AS.P12j, AS.P12p, AS.P12f |
| 5 | The editor beside the panel lagged ~40 s behind a Keep and could be typed into meanwhile. | Keep tells the tab (`ASSISTANT_KEPT_EVENT`, `lib/assistant-live.ts`) which pages it kept; an open editor on one of them takes no typing (`EmbeddedEditorHandle.hold`, read-only) and says "Bringing in the assistant's change you kept…" until the kept version arrives by its existing live update (`doc_versions` → `applyRemote`, the same path as a co-author's), then "…is in this page now". After 45 s: "This page changed: … Reload to see the page as saved" with **Reload** and **Type here anyway**. A Keep that waits for another person's typing (`pending`) says so without holding; the person's own saves never make a Keep wait (amended 2026-12-08, §22.8). | AS.P12m, AS.54 |
| 6 | Phone diff cramped. | The tray opens on a phone when it lists one file (folded with several, `trayStartsFolded`), that file open on its changes; an open diff gives the tray up to 78 % of the height and the diff up to 55 dvh; the file toolbar is one compact row ("Leave out" on a phone); the Keep bar is sticky and drops its help line while a diff is open; long lines wrap anywhere; the tray's toggle and each file row are ≥ 44 px. | AS.P12g |
| 7 | A follow-up sent during a reply showed nothing until the next read. | The bubble shows at once (`pending`, matched to the turn the server lists by text and count, `pendingShown`; dropped if the send fails, gone after a minute at most) with "Will be sent after this reply" (also the queued turn's words; "Sending…" when no reply runs). | AS.P12d, AS.P12l |
| 8 | Back mid-reply: no sign it went on; reopening was 6–12 s of a blank "Opening…". | The Assistant button (bar and phone tab) shows a pulsing dot while the person's reply runs (`noteWorking` in the tab; with the panel closed, `GET …/:id/state` every 5 s until it ends). Reopening or reloading shows the transcript last seen in this tab at once (sessionStorage, ≤ 400 kB, the person's own; `useConversation` starts from it and reads only after its cursor), under the panel's skeleton while the server reads (`AssistantOpening` in the loading view and the shell's opening placeholder); the panel's snapshot is read alongside the page's other reads. | AS.P12h, AS.P12m, AS.P12q |
| 9 | "More careful" explained only in a tooltip. | One visible line under the header: "More careful: a stronger AI model from your next message on. Slower, and each reply costs more." (`aria-describedby` on the switch). | AS.P12i |
| 10 | An ended conversation already continued by the current one still offered Continue. | The list says "Continued in the current conversation" instead (the view's `continuesId`, and the snapshot's `continuedIn: "current" / "later"` from `scope.continues`); a conversation that continues another is marked "· continues an earlier one". | AS.P12e |

**Deploy notes.** No migration. Web (panel, endpoints, credit page, editor), worker (none beyond the relay script),
and the relay reaches the box at its next prepare (until then an old relay's unknown commands read "Working on it").

**Residual.** A leave-out or discard made on an ended conversation's draft before its 7 days are up (from Needs you)
leaves no revert item: only a whole discard's paths are kept for the recap. The transcript cache is per tab (a new
tab opens with the skeleton only). The editor's hold relies on the Keep being made in the same tab as the editor.

### 22.6 Third blind check (2026-12-08, on testing at `3e1bf899`; code + tests, local, not deployed, no migration)

A browser verification of conversations on testing (throwaway course "Asst verify bv6"); root causes confirmed read-only
from testing's database. Claims `AS.51`, `AS.52` (`docs/claims/assistant-sessions.toml`) and `AS.P13`
(`docs/claims/assistant-panel.toml`); the new server and thread tests fail on the code before the fix.

| # | Finding | Root cause | Fix | Tests |
|---|---|---|---|---|
| 1 | **(data)** Undo from History (another tab) never reached an editor open on the page: it kept the undone section and "Saved to the course" for minutes. | `doc_versions` is keyed by `(package, path, version)` and every landing recorded it `on conflict do nothing`. An Undo (any restore, a revert on GitHub) brings back a text the page **already had**: its version row exists, so nothing was written and Realtime sent nothing (testing: the Undo's commit `6d765dca` has no row; the version's row still names its first commit). The editor listened to INSERT only. Not the editor's "older/own version" guards: they never saw an event. | `recordLandedVersion` (package-ops): the committer's and Door C's landings **move** an existing version row to the new commit (`recorded_at = now()`, only when the commit differs), so the row changes and Realtime sends an UPDATE; the editor listens to INSERT **and** UPDATE (the same handler; its catch-up read follows `recorded_at`). Versions merely seen (reads, hand-outs, offline copies) keep `on conflict do nothing`. Any commit holding a text serves as a merge base (readers check the hash), so moving the row loses nothing; History's "published" mark now sits on the newest commit holding the published text. **A stale editor** (typed before the update arrived): its save is from the kept version, so the version rule combines it over the Undo (the section stays out) or, typed inside the undone section, keeps both (the typist's text on top, the Undo's version kept below, the usual Needs-you item); never landed silently. The editor now says so: `ownLandedVersion` marks a Both-changed outcome with this text on top (`both`), and the editor shows "This page changed elsewhere meanwhile (someone's edit, or an earlier version brought back in History). Your text is saved on top and the other version is kept too: Needs you asks which to keep." | `undo-reaches-editor.sql.test.ts` (AS.51a–e: the Undo is an UPDATE event at its commit; the old statement as a control sends nothing; the editor and both worker paths; stale typing elsewhere → combined without the section; inside it → both kept, `both: true`), `own-landing.test.ts` |
| 2 | The assistant wasn't told of an Undo: in the conversation it said the undone section "was never kept"; after Continue, "either undone … or discarded … I can't tell which". | The live conversation had no note of an Undo (only Keep left one). The recap's undo key matching was right (`restore:undo:<id>:`): its "What happened" section said kept / kept-then-undone / discarded, but by path only, and all three were the same page. | **Undo note:** `undoAssistantChange` leaves the person's live conversation, the one the change was kept in or one continuing it (`scope.continues`, 5 back, their own), a note the next message carries (as Keep's): "You kept a change to <paths>; <name> then undid it from History, so that page is back as before that change (your copy follows before this message). Don't make it again unless they ask" — paths and a name, never text. **Recap:** each change is told with the reply it came after (`after your reply 3`, by the Keep's queue time, the revert item's or the discard's time against the turns' start times) or "in an earlier conversation". | AS.52a (note, handed out with the next message, no text), AS.52b (continuation told; another person's or an unrelated conversation not), AS.P12r (three changes to one page, each with its reply) |
| 3 | "End conversation": no response for ~2 s. | It was a BusyButton, but its busy state ended when the POST answered (fast); the ended state appeared only at the panel's next read (1.5–2 s). | Busy ("Ending…", disabled) until the panel has read the ended state (`await refresh()`). | AS.P13g |
| 4 | Phone tap targets under 44 px (Close 28, More careful 24, End 24, the tasks summary 24, Working on 24, Send 36, the tabs 32, tray buttons 35–37, Changes/Before/After 36). | Compact sizes with no touch size. | `components/tap.ts`: `TAP` (`max-sm:min-h-11 pointer-coarse:min-h-11`) and `TAP_SQ` (also the width) on every control of the panel, its tabs, Pin and Close, the thread's Raise/End/choices, the tray's buttons and toggles; Send and Stop 44 px squares. | AS.P13f |
| 5 | Desktop: Back straight after sending showed no working dot (phone worked). | The mark was set only by the panel's effect once its read showed the turn running (1.5–2 s after Send); Back before that left none (testing: turns 7 and 12 ran during the shots without a dot; turn 6, seen running, had one). | Sending marks the reply running at once (`noteWorking` on the message's 2xx); a message still waiting to be listed counts as running in the effect. | AS.P13h |
| 6 | Reopening mid-reply opened at the top. | The opening placeholder (the tab's cached transcript) never scrolled; the panel scrolled only on its own updates, not when content grew after them. | `lib/stick-bottom.ts`: the panel and the placeholder go to the newest line on open and follow content changes (a MutationObserver) while the person is at the bottom; a conversation opened again starts at the bottom. | AS.P13e, AS.P13i |
| 7 | "This step didn't work. (didn't work)" for ~4 s mid-reply, then recovered. | `settleRetries` kept a failure as an error until something followed it; the screen-reader suffix repeated the visible words (`sr-only` is in the page's text). | While the reply runs, a failed step with nothing after it reads "A step didn't work; trying another way…" (no error); it becomes "…it tried another way." when work follows, and an error only if the reply ends without recovering (the course type's check keeps its own words). An error says "This step didn't work." once. | AS.P13a, AS.P13j |
| 8 | Older reply lines showed the live conversation total. | `costLine` took `max(cost line's total, live total)`. | Each reply line keeps the total at its own end: its cost line's figure, or the replies' credits through it (counting its own late charge). | AS.P13b (AS.P1f updated) |
| 9 | Enter while the first message was still "Sending…" did nothing. | `send` returned at once while a send was in flight. | `SendLine`: a message written meanwhile waits behind it and is sent next, in order (bubble "Will be sent after this reply"); the box empties at once and a message not sent comes back to it (with the ones behind it). | AS.P13c |
| 10 | After Undo in History, the panel's notice still said "Saved to the course … Undo in History". | The notice was client state only. | The view carries `undone` (this conversation's Keeps whose Undo landed); the notice reads "Saved to the course, then undone: the page is back as before this change. Undone in History"; the panel reads again when its tab comes back into view. | AS.P13d (view and words) |

**Deploy notes.** No migration. **Worker** (committer and Door C record landings with `recordLandedVersion`) and
**web** (editor, panel, endpoints). Until the worker is deployed, an Undo still raises no event. Verify on testing: an
editor open on a page, Undo from History in another tab → the page updates within seconds; typing in a stale editor
inside the undone section → "both kept" notice and a Needs-you item; the next message after an Undo carries the note.

**Residual.** A stale editor that types inside the undone section still puts its text on top (the typist-on-top rule
for Both changed, unchanged): it is said and offered in Needs you, never silent. The Undo note is left when the Undo is
queued (it nearly always lands; a refused restore is shown in History). The working dot after Back relies on the
message's request having answered before the page changed.

### 22.7 Live re-check of §22.6 #1 (2026-12-08, on testing at `f7601965`; code + tests, local, not deployed, no migration)

The browser check of §22.6 #1 (course "BV7 sync test", `study-guide/gases.md`; write_queue rows 1225–1230) failed and
lost data: tab A saved the page (V1), the assistant's change was kept from B (A got it), B's History "Undo this assistant
change" → A never updated; B saved (A showed B's edit *and* the undone paragraph); B restored V1 → A never updated; A typed
one word and saved → the course held the undone paragraph and the text the Restore removed, no conflict. Claim `AS.53`.

| # | Finding | Root cause (from testing's rows) | Fix | Tests |
|---|---|---|---|---|
| 1 | Undo and Restore never showed in A. | Not Realtime: `doc_versions` is in `supabase_realtime` (update published, replica identity default, members' select policy) and the worker's `recordLandedVersion` moved V1's row (`f767…`) to the Undo's and then the Restore's commit (`dc2783bf`). Both UPDATEs reached A. The Undo (and the Restore) brought back **V1, the text A had itself saved last**, and `applyRemote` took any text equal to `lastSent` as A's own echo: it moved the base to V1 and left the screen on V2. | `remote-version.ts` (`takeRemote`, `noteSent`, `adoptOwn`; the editor's rule, pure): a text equal to our last save is our echo only while no one else's version came in after it; taking another version clears it, a save on its way while one came in neither marks its echo nor adopts its version (counted, so an A→B→A Undo is not "nothing came in"). | AS.53a, AS.53c |
| 2 | A's save landed whole over the Undo and the Restore. | Consequence of #1: the base the editor sent (`baseVersion` `f767…` = V1, row 1230) named the restored text while the screen held V2 + B's edit (B's save had been merged against base text V1, so the paragraph became "A's own change"). Base = head, so the version rule landed it as written: correct for the claim, the claim was false. The committer can't tell (a version names a text, not a moment). | #1's fix: the base always names a text the screen is in step with. | AS.53a (the editor's payload through the real committer), AS.53b (control: the f7601965 rule reproduces the live rows) |

**Why §22.6's tests passed.** AS.51d/e wrote the stale editor's save by hand with `baseVersion` = the kept version; no test
ran the editor's own rule on the events, and their page's first text was seeded, never saved from the editor, so the
Undo never brought back the editor's `lastSent`. PGlite was not the gap (testing's Realtime delivered the UPDATEs).

**Production (`e5a883d6`).** Landings record `on conflict do nothing` and the editor listens to INSERT only, so an Undo or
Restore raises no event: an open editor stays stale (§22.6 #1 as found), but its base stays the version on its screen and
its next save is merged over the Undo (or kept as both). The echo rule is the same there, but no event brings back an
earlier text, so the silent overwrite needs `f7601965`'s UPDATE events. Deploy: **web** only.

### 22.8 Save speed: the Keep's typing wait (2026-12-08; owner-approved low-risk batch; code + tests, local, not deployed)

Measured on testing: a Keep made in another tab of a page its person had just saved waited ~32 s. `landFiles`'
`someoneTyping()` counted the keeper's **own** `sync` rows of the last 2 minutes as "someone typing" (`TYPING_QUIET_MINUTES`),
so the Keep went `pending`; `promotePending` ran only in the 15 s agent pass.

- **A Keep is never held by its own person's saves.** `someoneTyping(sql, course, paths, { exceptActor })` leaves out the
  rows of `exceptActor`; Keep passes its person (`landFiles(…, { keptBy })`), and `promotePending` does the same for a
  pending Keep (a changeset with `conversation_id`). Their open page is held by the kept event instead (§22.5 #5), so no
  typing there is lost to it. Another person's typing still holds a Keep (AS.4d), and hand-ins from a job still wait for
  anyone's typing, its own asker's included (agent-runtime §4.1).
- **The promotion runs on the 2 s quick pass too** (`promoteOnly`, under the same one-pass-at-a-time rule), so a Keep or
  hand-in that waited goes in within about 2 s of the quiet instead of up to 15 s.
- Its save then lands within the committer's own time (write-path-v3 §13: woken at once, fewer GitHub requests).

Claim AS.54 (`assistant-conversations.sql.test.ts` AS.54a/b, `agent-loop.rest.test.ts`). No migration for this part.

