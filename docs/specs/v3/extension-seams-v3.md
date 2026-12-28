# Extension seams (v3)

Status: **built 2026-11-16** on phase5/workspace-v3 (migration 0099); **part 2 built 2026-11-16** (§5–§9, ES-11…ES-16;
no migration); **audit round 1 fixed 2026-11-16** (§10; 0099 edited in place, not yet applied anywhere; *note 2026-12-27: since applied on testing and production, migrations
now run through 0116*). Why: the owner (2026-11-16) said add-ons that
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
- **Generic card:** an item whose kind the page doesn't know, whose `payload.v` is newer than
  `NEEDS_YOU_PAYLOAD_VERSION`, or whose payload sets `choices` (round 1 L3), shows `payload.title`, `payload.detail` and one button per `payload.choices` (strings,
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

- **Task identity:** `agent_jobs.task_id` (the task's id; an add-on's is `<add-on id>:<task id>`, e.g.
  `course-website:prepare-term`, SITE-TYPE-CONTRACT draft 15) and `agent_jobs.task_source` (`type` = the course type's
  definition, `addon` = reserved for add-ons), both null for a typed request, set together (CHECK). Written by
  `queueAssistantJob` when `startTaskAction` starts a ready-made task (`typeTaskIdentity`). Members may read them.
- **Title:** `jobTaskTitle(job)` names the task from its id (the definition's title); a job from before 0099 falls
  back to reading the request (`readyTaskTitle`, kept only for that). The assistant panel and Needs you ("the update
  has been started") use it.
- **Sizes: retired (owner 2026-12-01, one meter, one rule).** Credit is metered and regulated only by Alembic: every
  job holds one operator-set ceiling or the person's free credit when lower (`packages/package-ops/src/job-credit.ts`,
  ledger-v3 §4.2, agent-runtime-v3 §24). `TASK_SIZES` is removed; a task's `size` is accepted whatever it says (or
  absent) and never read, so old definitions and releases keep loading. (Until then: one table, unknown sizes refused.)
- **Scopes (owner 2026-12-01):** a task may declare `scopes` (content-neutral ids; Alembic knows `chapter` and
  `course`; absent: the whole course only; an unknown id is accepted and not offered, so a newer type package loads).
  The person picks one when a task allows several; the job's request carries one line, `Scope: chapter <slug>
  (<title>)` or `Scope: the whole course` (agent-runtime-v3 §25). A task without `scopes` gets its old request.
- Not changed: the hand-in still recognises the offered task by its composed request
  (`agent-endpoint.ts` `harnessFor`), which the server writes; switching it to `task_id` is a later, separate change.

## §3 Agent event kinds

`EVENT_KINDS` (`packages/package-ops/src/agent-api.ts`) is the database's list
(`agent_session_events.kind`, 0069): `message`, `tool`, `progress`, `question`, `handover-note`. A posted `question`
is a log line and raises no item (the assistant asks through a hand-in's digest, agent-runtime §14.1). A kind a newer
assistant sends (lowercase letters, digits, hyphens, at most 40) is stored as `progress` with `payload.kind`, never
refused and never stored under a kind the database lacks. `payload.line = true` marks a line of `alembic progress`
(its own route and bounds, agent-runtime-v3 §25); the events route strips it.

## §4 Billing classes

`ai_jobs.kind` is a billing class (who pays, under which rules), never a task kind. A new task maps to an existing
billing class; see ledger-v3 §4.1.

## §5 The assistant's commands (part 2)

- **One table:** `AGENT_COMMANDS` (`packages/package-ops/src/agent-commands.ts`), one row per command
  `{ id, usage, helper, guide? }`: `read`, `handin`, `figure`, `status`, `pull`, `push`, `event`, `fetch` (C6),
  `changes`, `progress` (2026-12-01: one short line for the person's progress list, agent-runtime-v3 §25; a core
  command, its arm and usage appended after the old ones). It generates the sandbox's `alembic` helper (`agentHelper`, installed by `prepareScript`), the harness
  guide (`agentGuide`, `HARNESS_GUIDE`) and `--allowedTools` (`agentAllowedTools`). The ids are package-contract's
  `AGENT_TOOL_IDS` (a test keeps them equal). A new command is one row and its id.
- **Grants:** `agentCommandsFor(tools)` selects rows for a task's or add-on's `tools` (§9, reserved). No grant: every
  command, so today's guide, helper and allowedTools are byte-identical (the helper keeps its old arm and usage order,
  round 1 L5). With a grant,
  the core commands (all but `fetch`) stay, `fetch` only when named; allowedTools then names `Bash(alembic <id>:*)` per
  granted command instead of `Bash(alembic:*)`. The helper in the sandbox is shared by every course user and carries
  every command; the server's checks on each request stay the boundary. `launchScript` takes the commands; the
  orchestrator passes the job's recorded grant (`agent_jobs.tools`, §10 M2).
- **Models:** the assistant's model names live in `packages/ai-assist/src/assistant-models.ts` (`ASSISTANT_MODEL`,
  `ASSISTANT_STRONG_MODEL`, `ASSISTANT_MODELS`; CLAUDE.md rule 6); the orchestrator's harness settings and the
  worker's gateway-key allowance read them.

## §6 Every course follows its own type (part 2)

- **Resolution:** `siteTypeKeyOf(manifest)` (its `type`; none: `DEFAULT_SITE_TYPE`, as every course before types
  were recorded), `siteTypeOf(manifest)` / `definitionOf(manifest)` (package-contract `site-type/index.ts`) and
  `profileFor(manifest)` (`profile/index.ts`, cached per type, with the add-ons' places). A type Alembic doesn't carry
  throws `UnknownCourseType` with a plain sentence (`plain`); it is never read as the default type.
- **Threaded** where a course is in hand: course operations (`applyCourseOp`: parts, licences, details, unit
  problems; `parseCourseOp(raw, def?)` checks against the course's definition when given, else any carried type's,
  and apply re-checks), chapter parts (`chapterParts(profile)`, `chapterPartPath/Text(…, profile)`, `addChapters`),
  course creation (the new course's type, then everything from it), import and bring-in (the package's `type`), the
  adaptation (the copy follows the original's `type`; its harness by that type), Publish (`publish-job`: the
  definition for `unitOf`, `isOnWebsite`; unknown type stops Publish), Door C (`classifyPushedContent`, the worker's
  prefilter and rewrite keep-list), the committer (how a file combines `kindForPath(path, def)`, licence files,
  parts on delete, citation file, restore snapshots), the hand-back (`planHandBack` by the course's type), the
  assistant (orchestrator: release and fetch rules by `packages.manifest->>'type'`; hand-in: the update's release and
  offered task; pull: records folders), handouts (each course's type's release, worker and web), the site builder
  (`courseIndexText` by the public manifest's type), the studio outline, course and publish pages, assets, history
  restore, the update offer, ready-made tasks (`startTaskAction`, assistant view), shared elements (licence openness
  by the element's course type; figure folder by the using course's type).
- **Unknown type:** refused with its plain sentence by course operations, import/bring-in/adaptation, Publish (stops),
  the publish page, the committer (file rows), the orchestrator (the job fails to start before anything is held);
  Door C undoes the whole push; display helpers show nothing of another type (`pageName` names by file,
  `courseOutline` lists files by name, wording stays empty, no tasks, no related pages); the manifest schema lifts no
  details and checks no reserved slugs (now checked on the whole manifest by the course's type).
- **No course in hand (pinned):** `course-type-scan.test.ts` lists every file that may use `activeProfile` or
  `DEFAULT_SITE_TYPE`, with the reason: the contract's path rules (`access.ts`, `contract-v3.ts`, `files.ts`,
  `status.ts`: one placement for every course until the core reads definitions directly, SITE-TYPE-CONTRACT §14), the
  profile and site-type modules, defaults of pure helpers for callers with no course (tests, `tasks.ts`,
  `website.ts`, `publisher.ts`, `chapter-parts.ts`, `upstream-v3.ts`), a new course's type (`course-create-v3.ts`,
  `v3-actions.ts`), the guide and try mode (describe the default type), the client editor's suggested figure folder
  and the studio panel's remembered relation. A new use fails the test until it is listed with a reason.
- **Known remaining defaults (display only):** `pageName`/`namePaths` take the course as an optional third argument;
  most callers still pass none and name pages by the default type's labels. With one type this is identical; the next
  type threads them (the scan doesn't flag a missing optional argument).

## §7 The add-on registry (part 2)

- **Registry:** `ADDONS` (`packages/package-contract/src/site-type/addons.ts`), one `AddonDef` per add-on: `id`,
  `major`, `label`; its places (`rootFiles`, `folders`, `privateSubfolders`, `pathClass`, `owns`); the publish filter
  `allowsPublish(path, m, on)`; `switchOn` (the manifest's other changes and the files it starts); `summary`;
  `outline` (files first among the course's, and its own section); `starters`; `front` (its lines on the website's
  front page). The course website is the first row; `profile-bridge`, `setAddon`, the studio outline, the course
  page and its actions, Publish (`addonsAllowPublish`, replacing `addonAllowsPublish`) and the site builder read it.
- **`setAddon`** accepts any registered id (else refused, as before for anything but the course website).
- **Manifest `addons`:** `[{ id, major }]` (contract §10), or the old `["course-website"]` (= major 1); both are read
  (`addonIds`, `addonOn`, `addonsOn`). An add-on is on only at the major Alembic carries; another major is off (kept,
  never read as this version; round 1 L2). The new shape is written only by an add-on change (`addonsAfter`); every other
  write keeps what the course had. An id Alembic doesn't carry is kept.
- The course website's own panel (terms, exams, its on/off wording) stays its own UI; only its data comes from the row.

## §8 An add-on's own data (part 2)

`addonData: { <add-on id>: <JSON> }` in alembic.json: kept exactly as it is on every write, for add-ons Alembic
doesn't carry too; at most 10 entries, each at most 16 KB of JSON (`MAX_ADDON_DATA_BYTES`). Never public (the public
manifest omits it and refuses it). The working manifest's schema is otherwise unchanged: other unknown keys are still
dropped.

## §9 Reserved names (part 2; SITE-TYPE-CONTRACT draft 15)

Schema `alembic.site-type/1`, optional, no behaviour yet: a task's `tools` (ids from `AGENT_TOOL_IDS`; an unknown id
fails the definition's load) and `rules` on a task and on the type (any declared rule refuses the definition until
Alembic defines their shape: a regulation is never silently ignored). `AddonDef` reserves `tasks` (ids prefixed with
the add-on's id), `tools` and `rules`. The family contract §10 says the same for add-ons.

## §10 Audit round 1 (2026-11-16)

Auditor probes `/tmp/seams-audit/` (sql P1–P11, ts, cmds) against bcc0b18…dc4da20. Each finding is a test that failed
before its fix.

- **M1 Door C judged a second type's files by the default type.** The worker fetches the manifests only when a push
  touches `alembic.json` or removes a file; with both null, `classifyPushedContent` fell back to `DEFAULT_SITE_TYPE`.
  Now the worker passes the course's recorded type (`courseType`, read by `ownFilesOf` from `packages.manifest->>'type'`)
  and it decides; null = none recorded = the default type; a type Alembic doesn't carry undoes the push whole. ES-12m.
- **M2 every job got a fetch key.** `agent_jobs.tools` (0099 §7) records the job's grant, written by
  `queueAssistantJob` as `grantedAgentTools(identity.tools)` (the task's `tools` via `typeTaskIdentity`, else every
  command); the column's default is every command, so a job queued by older code keeps today's grant. The default
  grant keeps `fetch` (C6 gives it to assistant jobs). The orchestrator mints and seals a fetch key only when the grant
  has `fetch` and launches with the granted commands; `sandboxFetchKey` answers `notGranted` (the route: 403) for a job
  without it, whatever its row holds; `fetch_begin` refuses a key whose job lacks it. ES-17a–d.
- **M3** `task_id` allows one `:`-segment (add-on tasks, contract draft 15). ES-4b.
- **L1 the owner could rewrite `packages.manifest`'s `type`** through 0025's column grant (and so pick another type's
  Door C rules and fetch hosts). Trigger `packages_type_unchanged` (0099 §8) refuses a change of the effective type
  (none = `oer-course@1`) by `authenticated`/`anon`; Alembic's roles may; course creation is an insert. Smallest option:
  no column move, no write-path change. ES-18a.
- **L2** `addonOn` ignored `major`: an unknown major is now off. ES-13f. (Switching the add-on on in Alembic writes the
  carried major in its place; switching off drops it, as before.)
- **L3** an item of a kind outside the code registry (`needs_you_kinds.own_card` false: added as data) or whose payload
  sets `choices` is answered only by `{choice}` (SQL and `rendersGeneric`); `choices` is checked on raise (a list of at
  most 6 short texts) and only the first 6 answer. ES-1a, ES-1k, ES-2c/d.
- **L4** import reads Coursewerk's unversioned `oer-course` as `oer-course@1` through the one alias table
  `IMPORT_TYPE_ALIASES` (package-contract `site-type/index.ts`, `importedSiteTypeOf`; only where a package comes in
  from outside); any other unknown key is refused naming the keys Alembic carries. ES-12n.
- **L5** the helper with no grant is byte-identical to before the table (`HELPER_ARM_ORDER`, `HELPER_USAGE_ORDER`).
  ES-11f.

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
| ES-8a/b (retired 2026-12-01) a task's `size` is accepted whatever it says, or absent, and ignored | `site-type/tasks.test.ts` |
| ES-8c/d requests carry no size and no amount; a size an older form sends is ignored (the hold is the one ceiling, JC-S) | `assistant/actions.test.ts`, `apps/web/src/lib/job-ceiling.sql.test.ts` |
| ES-9a/b task title from the recorded identity, old rows by their request; the job records it | `site-type/tasks.test.ts`, `assistant/actions.test.ts` |
| ES-10a/b email and push fallbacks never say "undefined" | `packages/notify/src/notify.test.ts`, `push.test.ts` |

| ES-11a/b one command table: ids = `AGENT_TOOL_IDS`; helper, usage, guide, allowedTools generated; `alembic fetch` a row | `packages/package-ops/src/agent-commands.test.ts` |
| ES-11c no grant: every command, guide and allowedTools as before | same, `agent-release.test.ts`, `apps/web/src/lib/fetch-proxy.sql.test.ts` (C6.7) |
| ES-11d a grant selects rows (core always; `fetch` only when named) | `agent-commands.test.ts` |
| ES-11e no model names in package-ops or the worker | same |
| ES-12a/b `activeProfile` / `DEFAULT_SITE_TYPE` only in the pinned no-course places | `packages/package-contract/src/profile/course-type-scan.test.ts` |
| ES-12d/e no type or the default: today's profile; an unknown type refused in plain words | `packages/package-contract/src/site-type/course-type.test.ts` |
| ES-12f/g details and reserved slugs by the course's type; parts by its profile | same |
| ES-12h–l operations, licences/details, import, Door C, Publish's unit rules, page names by the course's type; unknown refused | `packages/package-ops/src/course-type.test.ts` |
| ES-13a/b the registry: course website first; places as before; publish filter exactly today's for both shapes | `packages/package-contract/src/site-type/addons.test.ts` |
| ES-13c `addons` both shapes read; new shape written only by an add-on change; unknown ids kept | same; `course-ops.test.ts` (K1.31) |
| ES-13d/e `setAddon` any registered id; untouched courses keep the old shape | `packages/package-ops/src/course-type.test.ts` |
| ES-14a task `tools` (known ids) and `rules` (refused) reserved; schema id unchanged | `packages/package-contract/src/site-type/site-type.test.ts` |
| ES-15a–c `addonData` survives read/write, capped, never public; other unknown keys still dropped | `addons.test.ts` |
| ES-15d `addonData` survives every course operation | `packages/package-ops/src/course-type.test.ts` |
| ES-16 the fetch entry-point inventory lists the editor's AI suggestion (`edit-actions.ts`) with why | `apps/web/src/app/include-fetch-entry-points.test.ts` |

| Claim (audit round 1) | Test |
|---|---|
| ES-1a (r1) registry kinds have `own_card`; data kinds don't | `apps/web/src/lib/extension-seams.sql.test.ts` |
| ES-1k a payload with `choices` renders and answers generic | `packages/package-contract/src/needs-you-kinds.test.ts` |
| ES-2c SECURITY data kinds / items with choices answer only `{choice}` | `extension-seams.sql.test.ts` |
| ES-2d at most 6 choices on raise; only the first 6 answer | same |
| ES-4b add-on task ids `<add-on>:<task>` | same |
| ES-11f no grant: helper byte-identical to before the table | `packages/package-ops/src/agent-commands.test.ts` |
| ES-12m Door C judges by the course's recorded type when no manifest was fetched | `packages/package-ops/src/course-type.test.ts` |
| ES-12n `oer-course` imports as `oer-course@1`; other unknown keys refused naming the expected key | same |
| ES-13f an add-on is on only at its carried major | `packages/package-contract/src/site-type/addons.test.ts` |
| ES-17a a job records its grant; default every command (with fetch); members read, nobody signed in writes | `extension-seams.sql.test.ts` |
| ES-17b SECURITY no `fetch` in the grant: no key minted, route 403, `fetch_begin` refuses | `apps/web/src/lib/fetch-proxy.sql.test.ts`, `apps/web/src/app/api/agent/fetch/route.test.ts` |
| ES-17c a queued job records the task's grant, else every command | `fetch-proxy.sql.test.ts` |
| ES-17d a type task's identity carries its `tools` | `packages/package-contract/src/site-type/tasks.test.ts` |
| ES-18a SECURITY the owner can't change a course's type through `packages.manifest` | `extension-seams.sql.test.ts` |

Deploy: migration 0099 before the web build that selects `task_id`/`task_source`, reads `notify_items.label` and
writes `agent_jobs.tools`, and before the worker whose orchestrator reads `agent_jobs.tools`.
Part 2 needs no migration; it reads `packages.manifest->>'type'` (the projected settings) where only a course's id is
in hand.
