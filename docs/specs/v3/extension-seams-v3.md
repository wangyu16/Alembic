# Extension seams (v3)

Status: **built 2026-11-16** on phase5/workspace-v3 (migration 0099). Why: the owner (2026-11-16) said add-ons that
regulate task types or provide task tools, Coursewerk revisions and display changes come later and must plug in
**additively, without changing the existing design**. An extensibility review found five places where a new kind,
task or size meant editing several hard-coded lists (and one where forgetting a list was a security hole). This spec
makes each of them a table.

## The rules

1. **New kinds, tasks and sizes are data.** One row in one table (TypeScript in `packages/package-contract`; the
   database copy seeded from it and checked against it by a test). No code list elsewhere names them.
2. **Unknown fails closed.** A kind, size or payload version the running code doesn't know is decided by the owner or
   deputy, shown generically, refused, or kept as the most neutral existing value; never answered by anyone, never
   read as another value, never `undefined` on a screen, in an email or on a lock screen.
3. **Never change an existing meaning.** An existing row keeps its id, decider and answers. A change of meaning is a
   new row (or a new `payload.v`), and the old one is kept so old rows still read.

## §1 Needs-you kinds

- **Registry:** `NEEDS_YOU_KINDS` in `packages/package-contract/src/needs-you-kinds.ts`, one row per kind:
  `{ id, label, rank, pushWords, decider, answers[] }`. `decider` is `member` (anyone on the course), `lead` (owner
  or deputy) or `owner`. `rank` is the one order of design §6.3: 0 approvals, 1 blockers, 2 questions,
  3 information.
- **Database:** `public.needs_you_kinds (id, label, rank, decider)`, seeded from the registry. `needs_you.kind` is a
  foreign key to it (the fixed CHECK list of 0040 is dropped), so a kind is added by inserting a row. Signed-in people
  may read it; only the database owner writes it.
- **Readers:** `needs_you_answer` (role floor), `needs_you_checkpoint` (rank), `notify_items` (email: `can_decide`,
  plus `label` and `rank` columns) and `push_pending` (`can_decide`) read the table through
  `needs_you_decider(kind)` / `needs_you_role_decides(kind, role)`. In TypeScript the email (`labelOfKind`,
  `rankOfKind`), the push (`pushWordsOf`) and the Needs-you page (`mayDecideKind`, `needsYouKind`) read the registry.
- **Unknown kind:** decider `lead`; label "Needs your decision" (or the database's label for a kind added as data);
  rank 3; push words "something that needs you"; no one-click email link.
- **Generic card:** an item whose kind the page doesn't know, or whose `payload.v` is newer than
  `NEEDS_YOU_PAYLOAD_VERSION`, shows `payload.title`, `payload.detail` and one button per `payload.choices` (strings,
  at most 6; "OK" when there are none) and answers `{ choice }`. The server action checks the choice against the
  item's own choices (`genericAnswer`) and `needs_you_answer` checks it again; a refusal is said on the page,
  never dropped silently.
- **Payload version:** `needs_you_raise` stamps `payload.v = 1` when the raiser gives none; a missing `v` reads as 1.
  A raiser that changes a payload's shape incompatibly sets a higher `v`; older code then shows the generic card.
- **Security fix:** before 0099, `needs_you_answer` let **any member** answer a kind missing from its owner/deputy
  list. Now a kind without a decider is the owner's or deputy's. Deciders of all 13 existing kinds are unchanged; the
  email and the push no longer offer a deputy the owner-only `method-version`.
- **Ranks aligned:** before, the checkpoint and the email disagreed on `to-confirm`, `credit`, `review`, `ready` and
  `method-version`. Now: approve 0; to-confirm, problem, both-changed, reconnect, credit 1; question, review 2;
  edited-elsewhere, suggestion, update, ready, method-version 3.
- **`method-version` vs the update offer:** design §6.3/§5.8 planned a "New method version" kind, owner-only. The
  owner's later decision (course-type-upgrades.md, 2026-11-05: "the owner and deputy start updates") built it as kind
  `update` with `payload.from = "course-type"` (`lib/update-offer.ts`), decider `lead` (= matrix `update.take`).
  That is the rule. `method-version` is never raised; it stays registered (`legacy`), owner-only, so its meaning
  never changes. permissions-v3 carries the amendment.
- **Adding a kind:** add a row to `NEEDS_YOU_KINDS`, and the same row in a new migration
  (`insert into public.needs_you_kinds …`). Until the page has its own card, it gets the generic card.

## §2 Ready-made tasks and sizes

- **Task identity:** `agent_jobs.task_id` (the task's id) and `agent_jobs.task_source` (`type` = the course type's
  definition, `addon` = reserved for add-ons), both null for a typed request, set together (CHECK). Written by
  `queueAssistantJob` when `startTaskAction` starts a ready-made task (`typeTaskIdentity`). Members may read them.
- **Title:** `jobTaskTitle(job)` names the task from its id (the definition's title); a job from before 0099 falls
  back to reading the request (`readyTaskTitle`, kept only for that). The assistant panel and Needs you ("the update
  has been started") use it.
- **Sizes:** one table, `TASK_SIZES` in `packages/package-contract/src/task-sizes.ts` (ids `TASK_SIZE_IDS`). The type
  package's task schema (`site-type/schema.ts`) takes its ids from it; the web's `assistant/sizes.ts` re-exports it.
  An unknown size is refused (`taskSize()` returns null): the request form says "Choose a size", a task with an
  unknown size isn't started or offered, and the combine path throws. Before, it silently became `small`.
- Not changed: the hand-in still recognises the offered task by its composed request
  (`agent-endpoint.ts` `harnessFor`), which the server writes; switching it to `task_id` is a later, separate change.

## §3 Agent event kinds

`EVENT_KINDS` (`packages/package-ops/src/agent-api.ts`) is the database's list
(`agent_session_events.kind`, 0069): `message`, `tool`, `progress`, `question`, `handover-note`. A posted `question`
is a log line and raises no item (the assistant asks through a hand-in's digest, agent-runtime §14.1). A kind a newer
assistant sends (lowercase letters, digits, hyphens, at most 40) is stored as `progress` with `payload.kind`, never
refused and never stored under a kind the database lacks.

## §4 Billing classes

`ai_jobs.kind` is a billing class (who pays, under which rules), never a task kind. A new task maps to an existing
billing class; see ledger-v3 §4.1.

## Claims and tests

| Claim | Test |
|---|---|
| ES-1a the database's kinds are the registry's | `apps/web/src/lib/extension-seams.sql.test.ts` |
| ES-1b every existing kind keeps its decider (owner, deputy, co-author), as `mayDecideKind` says | same |
| ES-1c an unregistered kind can't be raised; a kind added as data is owner/deputy unless its row says otherwise | same |
| ES-1d SECURITY: the decider fails closed; API roles can't call the helpers or write the table | same |
| ES-1e the checkpoint uses the table's ranks | same |
| ES-1f/g registry complete (the 13 kinds of 0040) and equal to 0099's seed | `packages/package-contract/src/needs-you-kinds.test.ts` |
| ES-1h deciders agree with matrix rows `suggestion.decide`, `update.take`; method-version owner-only | same |
| ES-1i/j unknown kind fallback; generic card choices and answers | same |
| ES-2a `{choice}` checked against the item's choices in SQL | `extension-seams.sql.test.ts` |
| ES-2b `payload.v` stamped | same |
| ES-3a email feed: decider-based `can_decide`, label, rank | same |
| ES-4a `task_id`/`task_source` together; members read them | same |
| ES-5a 0099 upgrades a database with items of every kind; CHECK list replaced by the reference | same |
| ES-6a–d generic answers in the server action; refusals said, never silent | `needs-you/actions.test.ts` |
| ES-7 event kinds = the database's; newer kinds kept as progress; a question event raises no item | `packages/package-ops/src/agent-api.test.ts`, `apps/web/src/lib/agent-endpoint.sql.test.ts` (K1.41) |
| ES-8a/b one size table; unknown sizes refused (schema and lookup) | `packages/package-contract/src/task-sizes.test.ts` |
| ES-8c/d jobs hold their size's amount; unknown or missing size refused | `assistant/actions.test.ts` |
| ES-9a/b task title from the recorded identity, old rows by their request; the job records it | `site-type/tasks.test.ts`, `assistant/actions.test.ts` |
| ES-10a/b email and push fallbacks never say "undefined" | `packages/notify/src/notify.test.ts`, `push.test.ts` |

Deploy: migration 0099 before the web build that selects `task_id`/`task_source` and reads `notify_items.label`.
