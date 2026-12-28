# Write path v3 (sync, version rule, kept versions, per-course queue) — mini-spec

**Status:** draft 2 for gate G0 (queue details superseded by `queue-and-jobs-v3.md`), 2026-10-27 (draft 1 reviewed; findings
W-1…W-10, H-1…H-6, F-1…F-3 resolved here, see §10). Modules A4 (+A5 blocks
adapter, A6 outage handling). Design source: `ALEMBIC-WORKSPACE-DESIGN.md`
§7.1, §7.6, §8.8 #37, §18.1, §18.4.

## 1. What exists and is kept

- `writeThrough` (`packages/package-ops/src/write-through.ts`):
  validate → commit → project; a failed commit changes nothing. **Kept** as
  the per-change core, called only by the course committer (§3).
- `GitHubClient` (`packages/github-bridge/src/client.ts`): Git Data API
  commits with `base_tree`, a non-force ref PATCH, a bounded HTTP retry.
  **Extended** with `commitChain` (§5) and an expected-head check (§3.4).
- The web app reaches Postgres only through supabase-js (each `.rpc()` is its
  own transaction), so **no database lock is held across GitHub calls from
  Vercel**. Committing moves to the worker.

## 2. Entry points (the web app, fast, no GitHub calls; on Vercel when written, on the VM since 2026-11-25)

```ts
sync(input: { packageId; docPath; baseVersion: string | null; text; actor; fromOpenEditor: boolean; syncId: uuid })
  → { writeId, status: 'queued' }            // result arrives via Realtime / poll
handOver(changeset: AgentChangeset)          // C4; same queue, kind 'changeset'
applyOutside(change: OutsideChange)          // B1; same queue, kind 'outside'
```

**Amended 2026-10-29 (package-contract-v3 §11, §13):**
- `upload(file)` is the one entry point that calls GitHub. It creates the
  blob after its checks, records it in `course_blobs`, then queues a
  blob-reference row. It is online only.
- `courseOp(op)` queues kind `courseop`: an operation and its arguments,
  applied at the head by the committer.
- File entries may be text, a blob reference, a delete or a move
  (package-contract-v3 §11.2).

Each call validates its input (path rules, `can()`, size) and inserts **one
row** into `write_queue(package_id, seq, kind, payload, idem_key, status,
result, created_at)` in a single fast transaction. `idem_key` (`syncId`,
`changesetId`, or the push's head SHA) is unique per course; a repeat
returns the existing row (H-1, H-2: idempotency is decided *before* any
commit).

The client keeps its text on the device ("Saved") and shows "Synced" when
the row's result arrives. It adopts the returned `version` as its new base
(W-6).

## 3. The course committer (worker)

### 3.1 One consumer per course

The worker (Fly in production; the VPS in testing) has a direct Postgres
connection. It takes the course's lowest non-terminal row in strict order
(`queue-and-jobs-v3.md` §2.3) inside a **per-course claim**: a row in `course_committer(package_id,
holder, fence, lease_until)` taken with a short transaction and renewed
every 10 s. A worker only processes courses it holds the lease for, and
every database write it makes is conditional on its `fence` (a stale holder
can't record anything after losing the lease).

### 3.2 Processing one queue row

1. Read the working repo head `H` (commit SHA and tree) **from GitHub**.
2. For each file, `current` = the blob at `H` (W-2), compared as sha256 of
   its bytes. A `sha256 → git blob sha` cache avoids repeated blob reads
   (F-2).
3. Apply the version rule (§4) and build the commit(s) on parent `H`.
4. Move the branch with a compare-and-swap: GraphQL `createCommitOnBranch`
   with `expectedHeadOid = H`, or a non-force PATCH preceded by an
   `H`-still-head check (H-4). On mismatch (Door C push, force-push), go
   back to step 1 for this row — at most 3 times, then mark the row
   `retry` with backoff. `RemoteChangedError` never reaches a caller (H-3).
5. Record the result on the row, `doc_versions`, items (fenced).
   **Crash between 4 and 5:** on restart the committer finds rows
   `processing`, scans the recent head history for the row's
   `Alembic-Write` trailer, and records the found result instead of
   committing again (H-1, H-2).

### 3.3 Waiting and latency

A row is normally committed within a few seconds (one worker loop + one
GitHub commit). Sync cadence (design §7.1) keeps the volume low.

### 3.4 Publishing

Publish is a worker **job** (one per course at a time), not a queue row; its
working-repo writes are ordinary queue rows (`queue-and-jobs-v3.md` §5).

## 4. The version rule (per file)

0. `sha(incoming) === current` → **landed**, no commit for that file
   (H-1: a replay or a duplicate is harmless).
1. `base === current` → **landed**.
2. **Base text unavailable** (no blob for `base` in the recent history or
   the cache) → **both-changed** (W-1).
3. **Delete or move** (W-3):
   - delete with `base === current` → landed delete;
   - delete with `base !== current` (someone edited it) → refused as a
     delete; a Both changed item "X deleted this, Y changed it" with the
     current file kept;
   - edit against a file deleted since `base` → the edit is committed back
     as a kept version, and an Edited elsewhere item offers to restore it;
   - move: treated as delete-old + create-new under the same rules; a
     create on a path that now exists → both-changed.
   - a move by blob (`movedFrom` + `baseBlob`, the file drive's and the page
     move's) keeps the file's ending and its kind, or — between two kinds kept
     as they are, never text — the committer checks its bytes as the new kind
     (file-drive-v3 D2). A change may hold up to 1000 entries when at most 50
     carry bytes (`MAX_SYNC_TREE_ENTRIES`, D7), so a folder of 500 files moves
     as one commit with one History line.
3b. **Only the settings changed meanwhile** (2026-11-26, a course theme applied
   while the page was open): the current text differs from `base` only in its
   header (the leading `{{nyml}}` settings, read by the kit) and the incoming
   text has `base`'s header → **combined**: the incoming body under the current
   header, byte for byte; nothing in the body is combined, so it applies to
   every kind, plan files too. A changed body on both sides, or incoming
   settings that changed too, go on to the rules below.
4. **Course-plan files** (`concepts/*`, `assessment-support/*`) → never
   combined. The incoming version is committed as a kept version; current
   stays on top regardless of `fromOpenEditor` (the plan's approved text
   must not change by a race); an Approve item shows both and a combined
   proposal if one exists (W-4).
5. **Other text files:** split base/current/incoming into blocks (§4.1,
   A5). Three-way merge at block level, defined as:
   - a block is identified by its key (the fingerprint of its canonical
     form, which carries its FC-02 id), and placed by its position among
     unchanged neighbours (anchor = the previous unchanged block);
   - changes are disjoint if no block is changed, deleted or has an insert
     at the same anchor in both sides, nor an insert bordering the other
     side's change;
   - reorders count as changes to every moved block: a block one side
     deletes and re-inserts elsewhere is moved by it, and any change of it
     by the other side (an identical deletion, a different move) is a
     conflict; only the same move on both sides is the same change. An
     edited block moved to two places (both sides delete or replace the same
     base block and both insert the same new block, in different places) is a
     conflict too (A5 audit M1/M2); a plain insertion of the same block by
     both sides in different places (a blank slide, an "Answer:" stub) is
     not, and gives two copies (A5 audit round 2 M1);
   - among repeated blocks (blank slides, identical sections) a change is
     placed at the copy it replaces: a one-for-one replacement that keeps
     every unchanged block in place is preferred to an insertion here and a
     deletion of another copy further on, so each side filling a different
     blank keeps the rest (A5 audit round 2 M2);
   - the FC-18 header is one block; the preamble before the first block is
     one block (W-8).
   Disjoint → combined text (each side's own bytes, §4.1), re-split check,
   format-validate → **combined**. Otherwise → **both-changed**.
6. **Binary files** → base ≠ current → both-changed.
7. **Records** under `private/coursewerk/` → only from `changeset` rows of
   the harness; refused elsewhere.
8. **`alembic.json`** → not writable through `sync`; only the course
   operations (package-contract-v3 §13: `courseop` rows applied at the head;
   amended 2026-10-29, replacing `updateManifest`) (W-10).

### 4.1 Blocks (A5, orz-markdown 2.8.0)

Blocks are orz-markdown's (`splitBlocks`, `canonicalize`, `blockFingerprint`
from `orz-markdown/carrier`; FC-02 "Stability limits", orz-markdown CLAIMS
B.1–B.10). Alembic scans no Markdown itself (RULES §2.4). Code:
`package-ops/src/version-rule.ts` (`blockKind`, `textParts`, `mergeText`).

- **Which files, cut how.** The definition's `edits` decides (contract §5):
  `sections` splits into `##` sections (as `md`: `unit: 'section', depth:
  2`; headings of level 1–2 start a block, the header and a preamble are
  their own blocks); `blocks` (added 2026-11-14, additive) splits a Markdown
  file (`*.md`) by the kind its name gives (FC-18 `kindFromFilename`): `md`
  and `paged` into `##` sections, `slides` one block per slide; a file that
  is not Markdown is one block. `whole` stays one block (a concurrent change
  keeps both versions), `keep-both` never combines, figures never combine.
  The bundled course type is unchanged: study guides and practice are
  `sections`, slides and the README `whole`; a type adopting `blocks` for
  more of its documents is the type owner's decision. (Before A5, `sections`
  cut at `##` lines outside backtick/tilde fences, by Alembic's own scan.)
  **This semester's form pages** (`current/<term>/<kind>.md` of the five form
  kinds, the course-website add-on's, `termFormPathKind`; 2026-12-10) are
  `constructs`: one block per top-level construct (orz-markdown `unit:
  'block'`: each paragraph, list, table, heading), so the forms' fields and
  entries, each its own block (course-map-v3 §5), combine one by one; a table
  stays one block.
- **Inside a section** (2026-12-10, BV12 D1: two people editing neighbouring paragraphs of one study-guide section
  always got a Needs you item, because a whole `##` section was one block). A block cut by `##` sections (`sections`,
  and `blocks` for `md` and `paged`; not slides) that both sides changed in place (one-for-one, moved by neither, no
  other change of either side bordering it) is combined inside, by the same rule at construct level (orz-markdown
  `unit: 'block'`: each paragraph, list, table, heading its own block, as `constructs`). Combined inside → that block
  is the combined text, and the whole result is split again as below; otherwise the section is a conflict as before.
  So a paragraph, a list or a table changed by both, or a paragraph added next to the other's edit, still keeps both
  versions; neighbouring paragraphs, a heading and a paragraph of its section, combine. A slide both changed keeps both
  (A5.2). The editor's own merge of a co-author's version (`mergeRemote`) is line by line, so finer than this: two
  changes to different items of one list or rows of one table combine on screen but keep both versions here.
- **Keys.** A block's merge key is the fingerprint of its canonical form
  (`canonicalize` per block, cached): line endings, blank-line runs,
  trailing spaces, table padding, bullet and emphasis markers never make
  two versions of a block differ. A block changed on neither side by key
  is written from the current version, or from the incoming one when only
  that side changed its bytes. Each side's own block text is written; the
  combined text is not canonicalized. So an edit that does not change the
  render loses its bytes to the other side's edit of the same block: against
  a real edit, the real edit's bytes are written; when both sides' versions
  of a block render the same (same key), current's bytes are written and
  incoming's are dropped (A5 audit L1).
- **Joins.** A block followed in the result by one it did not precede in
  its own version ends with a blank line first (a last block without a
  final newline gets one).
- **Boundaries (B.3).** Edits that change where blocks start (a broken
  heading or slide marker, an unclosed fence, `$$`, `:::` or comment that
  swallows what follows) show as one changed block covering all it
  swallowed, so a change by the other side to any of them is a conflict.
  The combined text is split again: if its blocks are not exactly the blocks
  written, the result is **both-changed** (`block-boundaries`); an FC-02 id
  carried twice in the result that neither side carried twice is
  **both-changed** (`same-block`).
- **Study-guide sections** (`parseStudyGuide`, package-contract) take their
  boundaries and ids from the same `splitBlocks`: a section starts at a
  top-level ATX `##` heading the parser reads (not inside code, a container,
  a list or a quote; a CR LF line ends a line); `#` and setext headings stay
  in the text around them, as before. The title keeps the tolerant marker
  stripping; the parser's id wins, else a well-formed marker's; a
  well-formed marker that is not the parser's (a heading with two) stays in
  the title, so no id is dropped by a re-parse (A5 audit L3). A fork re-mints
  the id of every line it reads as a section heading (`fork-remint.ts` rule
  1), and what is code to it is the parser's too (rule 6: fenced and
  indented code blocks from the same orz-markdown parse, at any depth, and
  inline code spans inside that parse's inline ranges and table cells only;
  A5 audit L2, round 2 L2).
- **Unclosed constructs.** An unclosed `:::`, `<!--` or `$$` (like an
  unclosed fence) folds every later section into the open one until it is
  closed: no text is lost (it is that section's body), but id-keyed features
  (adaptation lineage, upstream updates, permalinks to a later section) do
  not find those sections meanwhile, and find them again once it is closed.
- **Adaptation drift after A5.** Upstream-change detection compares a hash
  of the source section's title and body recorded at adaptation time. For a
  document with `##` lines inside containers, lists, quotes or unusual fences
  (an indented closer, a longer fence holding a shorter one), the sections
  read since A5 differ from those read before, so a hash recorded before A5
  can differ once: a one-time spurious "source changed" offer, which taking
  or keeping clears. Comparing canonical text instead would not prevent it
  (the section boundaries changed, not the whitespace) and would change
  every stored hash, so the comparison stays as it is (A5 audit L4).
- **Client bundles.** orz-markdown (markdown-it, KaTeX, …) stays out of
  them: `parseStudyGuide` is exported only as
  `@alembic/package-contract/block-parse` (not from the index), and client
  components import package-ops through client-safe subpaths
  (`@alembic/package-ops/collections`, `/package-size`), not its index.
  Measured with the production build: with the parser in the contract's
  index every route grew by about 855 kB; as built, no route's first-load
  JS grows and the client chunks total 7.29 MB (7.83 MB before A5).
- **Where it applies** (for kinds whose type chooses `sections` or
  `blocks`): the write path's version rule (two people editing
  one document), accepting a suggestion and taking an update (queued syncs
  with a base version, adapt-suggest-update-v3 §3–§4), and Door C's edited
  elsewhere (a push to the working repo is current; the next sync is
  decided by this rule).

| Claim | Test |
|---|---|
| A5.1 study guides: on the existing fixtures (the type package's starter, the fork fixture, the version-rule fixture, a rich guide with header, fence, math, container, table), every pair of section edits, deletions and insertions that combined before A5 combines to the identical text; none that conflicted before loses text (both kept, or combined only where the old split glued header and title into one block); the `##` cut points are the same | `version-rule.a5.test.ts` [A5.1] |
| A5.2 a type that chooses `blocks`: slides combine slide by slide (same slide on both sides → both kept), README and paged by section, non-Markdown text one block; `whole` keeps its meaning (slides and Markdown included: both kept); plan files never combine; the bundled course type is unchanged | `version-rule.a5.test.ts` [A5.2]; `version-rule.test.ts` |
| A5.3 whitespace-only differences (trailing spaces, blank-line runs, CR LF) never conflict with a real edit of the same block; whitespace-only edits of different blocks are both written | `version-rule.a5.test.ts` [A5.3] |
| A5.4 a change of block boundaries is a conflict: an unclosed fence or a broken heading against an edit of a swallowed or joined block → both kept; an id that would be carried twice → both kept; a non-final block always ends with a blank line before the other side's block | `version-rule.a5.test.ts` [A5.4] |
| A5.5 never lose text (property, 600 random concurrent edit pairs: edits, deletions, insertions, moves, duplicates, whitespace, broken headings, unclosed fences; every other pair over repeated blocks, empty `## Notes` or "Answer:" sections, filled, copied, deleted, moved): a combined result holds every change either side still has and every base section neither deleted, and per block key has current + incoming − base copies, or deduped identical changes (the same deletion or insertion of a repeated block on both sides counts once): then between that and each side's own count, never more than the most nor fewer than the least; edits only on both sides give as many blocks as the base (no copy comes back); one plain insertion on each side at different places always combines; a move never undoes the other side's deletion, two different moves never write a block twice; a conflict keeps both versions | `version-rule.a5.test.ts` [A5.5], [A5.5][R2-M1], [A5.5][R2-M2] |
| IN.1–IN.3 a section both changed combines inside, construct by construct (BV12 D1): neighbouring paragraphs, a heading and a paragraph, a paragraph added at the end; the section's id once; paged too. Still both kept: the same paragraph, list or table; an insertion next to the other's edit; a slide; `whole`. Property: 400 random pairs of paragraph edits, insertions, deletions in one section: combined keeps every change, every untouched paragraph once, no deleted one, the same `##` sections | `version-rule.inside.test.ts` [IN.1]–[IN.3]; two open editors: `two-editors.bv12.test.ts` (D1) |
| A5.6 study-guide sections are the parser's (`##` in a container/list/quote/fence is not one; indented closing fences close; CR LF headings; `{{attrs[id="…"]}}`); titles as before; a heading with two well-formed markers keeps both ids; parsing costs one orz-markdown split (no more than twice its time); a fork re-mints ids on those headings, and its code is the parser's (links after an indented closer are rewritten, markers in a longer fence are not) | `block-source.test.ts`, `block-source.r5.test.ts`, `fork.r5.test.ts`, `fork.r4.test.ts` [A5.6] |

## 5. Both changed

- **On top:**
  - a `sync` from an open editor (`fromOpenEditor`) puts the incoming text
    on top, **unless** the document already has an open Both changed item
    involving another person (H-5): then current stays on top and that
    person's autosync for the document pauses until the item is resolved;
  - everything else (Replace, offline sync, agent, outside, and any row
    processed after an outage) keeps current on top.
- **Commits:** if current stays on top, one commit whose tree = H's tree
  plus the incoming file is the **kept** commit, followed by a commit
  restoring current's bytes; both built with `commitChain(H, [treeKept,
  treeH])` and one ref move (F-3). If incoming goes on top, current is
  already in history (it is `H`): a single ordinary commit, with the item
  pointing at `H` as the kept version (W-5).
- **Several both-changed files in one row:** one kept commit containing all
  their incoming versions, then one top commit.
- **Trailers** on every Alembic commit: `Alembic-Write: <row id>`,
  `Alembic-Actor`, `Alembic-On-Behalf-Of`, `Alembic-Door`, `Alembic-Base`,
  and `Alembic-Kept: true` on kept commits.

## 6. Agent changesets

- **All or nothing** means: one row, one commit chain; per-file outcomes
  are reported, and a file that is both-changed is still committed (as kept
  or on top per §5). Nothing in a changeset is half-applied.
- **Records** in the changeset are committed only if every content file
  landed or was combined; otherwise the row's result is `bounced` with the
  records returned. The agent resubmits them in a **new** changeset (new
  `changesetId`) after catching up (W-7).
- **`dependsOn`:** the committer processes a row only when its dependency
  row is `done`. If the dependency was bounced or refused, the dependent is
  bounced too ("depends on a bounced change"). An unknown id or a cycle
  → refused at insert (W-7).

## 7. GitHub unavailable (A6)

- **Outage** (5xx, timeouts): rows stay `queued` / `retry` with exponential
  backoff (1 min → 15 min). The queue *is* the outbox; nothing else is
  needed. Clients show "Synced to Alembic — waiting for GitHub".
- **Revoked access** (401/403 from the installation): not an outage. The
  owner gets "Reconnect GitHub" at once; rows wait (H-6).
- **Agent:** pauses when the course's oldest row is older than 10 min.
- **Bound:** 14 days undrained → the course becomes read-only with an
  explanation; members can download their queued text.
- At drain time `fromOpenEditor` is ignored (current stays on top), because
  the editor may be long gone (H-6).

## 8. Interfaces this adds

- `RepoClient.commitChain(coords, parent, trees[], messages[], expectedHead)`
  in `@alembic/github-bridge`.
- `write_queue`, `course_committer` tables; `doc_versions` as before.
- Worker loop `courseCommitter` in `apps/worker`.

## 9. Claims (bound to tests)

| Claim | Test |
|---|---|
| A4.1 landed / A4.0 no-op on identical text | fake GitHub with ref CAS |
| A4.2 combined: disjoint block edits merge; property test over generated edit pairs | pure |
| A4.3 current-on-top: two commits, one ref move, head bytes = current, the kept commit is head~1; incoming-on-top: one commit | fake GitHub |
| A4.4 course-plan never combined, current always on top, Approve item | pure + fake |
| A4.5 concurrency: N writers, several worker processes, **real Postgres** (Docker or Supabase local; not PGlite); commits strictly serial per course; no lost text | integration |
| A4.6 idempotency: same `syncId`/`changesetId` twice → one result, one commit; crash after the ref move → trailer scan records it, no second commit | fake GitHub with injected crash |
| A4.7 Door C push between head read and ref move → re-decided, no overwrite, no error leaks | fake GitHub |
| A4.8 force-push between head read and ref move → refused by CAS, re-read | fake GitHub |
| A4.9 lease lost mid-row → fenced recording rejected, row reconciled by trailer | real Postgres |
| A4.10 delete vs edit, move vs edit, base unavailable | pure + fake |
| A4.11 two open editors → no ping-pong (second party paused) | fake |
| A4.12 dependsOn: bounced dependency, unknown id, cycle | pure + fake |
| A4.13 records refused outside harness changesets; records bounce with content | fake |
| A4.14 every Alembic commit has the trailers; `doc_versions` rebuilds from them | fake |
| A4.15 no write-queue entry point writes the public repo; only the Publish job and the site-build job do (scan + runtime assert) | scan |

## 10. Review resolutions (G0 round 1)

| Finding | Resolution |
|---|---|
| F-1 lock across GitHub calls impossible from Vercel | §2–§3: queue rows + one worker consumer per course with a fenced lease; GitHub CAS for correctness |
| W-1 base text, W-2 current source, W-3 delete/move | §4 rules 2, 3; current read from the head's blob |
| W-4 course-plan vs typist | §4 rule 4 |
| W-5 A4.3, chain shape | §5 |
| W-6 canonical form | §2 client adopts returned version |
| W-7 dependsOn, records resubmission | §6 |
| W-8 block semantics | §4 rule 5 |
| W-9 lock holders | §3.4 |
| W-10 manifest | §4 rule 8 |
| H-1, H-2 idempotency and crash | §2 idem key at insert; §3.2 step 5 trailer scan |
| H-3, H-4 Door C and force-push mid-commit | §3.2 step 4 |
| H-5 ping-pong | §5 |
| H-6 revoked install, drain staleness | §7 |
| F-2 version identity | §3.2 step 2 |
| F-3 chain commits | §5, §8 |
| A4.5 untestable on PGlite | §9: real Postgres |

## 11. A5 audit round 1 (2026-11-14)

Audit of A5 (`7182b48`, `33287cd`); probes in `/tmp/a5-audit/`. Each finding
is a repo test bound to a claim, failing before the fix.

| Finding | Resolution | Test |
|---|---|---|
| M1 a move on one side undid the other side's deletion (the deleted block came back): the identical deletion was deduped as "the same change" | `mergeKeys`: a base block a side deletes and re-inserts is moved by it; a hunk of the other side touching it (an identical deletion included) is not deduped, so it conflicts, unless both sides made the same move (§4 rule 5) | `version-rule.a5.test.ts` [A5.5][M1] |
| M2 two different moves of the same block wrote it twice | as M1; and a block inserted by both sides in different ways is a conflict | `version-rule.a5.test.ts` [A5.5][M2]; property [A5.5] now checks result = current + incoming − base per key over moves, deletions, duplicates |
| L1 when both sides' edits render the same, one side's bytes are dropped silently | stated in §4.1 Keys (current's bytes when render-equal; a real edit beats a render-neutral one) | doc |
| L2 `fork-remint.ts` read fences by the pre-A5 column-0 rule (`PARSER_FENCE`/`PARSER_H2`): after an indented closer the rest of the file was code (links to re-minted ids not rewritten), and a longer fence holding a shorter one ended early (markers in real code re-minted) | code blocks come from the same orz-markdown parse (`kitParser` block tokens: `fence`, `code_block`, any depth); inline code spans as before, outside them; rule 6 comment rewritten. The round-5 differential test of the old container-fence scan is removed with the scan (P5.B.1.ad keeps its timing and quote/list-fence tests); two cases of the r4 test that expected the old reading of `~~~~ … ~~~` and an under-indented list fence now expect orz-markdown's (code, untouched) | `fork.r5.test.ts` [A5.6][L2] ×2; `fork.r4.test.ts` [P5.B.1.z] |
| L3 a heading with two well-formed markers lost the tolerant one's id when the parser read the other | the unread well-formed marker stays in the title (serialize writes it back; a re-parse gives the same block) | `block-source.test.ts` [A5.6][L3] |
| L4 unclosed `:::`/`<!--`/`$$`, and pre-A5 drift hashes | documented in §4.1 (Unclosed constructs; Adaptation drift after A5); canonical comparison not adopted (it would not help, and would change every stored hash) | doc |

Note: `fork.r4.test.ts` [P5.B.1.ab] (2 MB fork under 1 s) runs at about
0.9–1.0 s since A5 (the orz-markdown section split of the 2 MB text is most
of it); L2's parse is skipped for a text with no possible code block, and
adds no measurable time there.

## 12. A5 audit round 2 (2026-11-15)

Audit of round 1 (`47d8985`); probes in `/tmp/a5-audit2/` (`abs`, `cmp`,
`text`, `slides`, `blank`, `fork`, `perf*`). Each finding is a repo test
bound to a claim, failing before the fix.

| Finding | Resolution | Test |
|---|---|---|
| M1 the round-1 "inserted by both" rule made plain insertions of the same block in different places conflict (7.8% of disjoint edits in duplicate-heavy documents: two people each adding a blank slide or an "Answer:" stub) | `mergeKeys`: a block both sides insert in different places is a conflict only when both sides also delete or replace a base block (the edited-block-moved-to-two-places shape of round-1 M2); otherwise both copies are written. §4 rule 5 reworded | `version-rule.a5.test.ts` [A5.5][R2-M1] ×2; property [A5.5] (one plain insertion per side at different places → combined) |
| M2 a repeated block came back: a deck with three blank slides, each side fills a different one → 5 slides. The LCS alignment placed one side's fill as an insertion before one blank and a deletion of a later blank; both sides then "deleted" the same last blank, deduped as the same change | `align` prefers a one-for-one replacement where it loses no match (`lcs[i+1][j+1] === lcs[i][j]`), so a fill replaces the blank it fills; the result is 4 slides (Yours, Mine, blank). The alternative (refusing to dedup a pure deletion beside an identical base block) was not needed: with the alignment fix, the auditor's 60 000-case duplicate-heavy oracle and text fuzz find no duplicate | `version-rule.a5.test.ts` [A5.5][R2-M2]; property [A5.5] (edits only → as many blocks as the base) |
| L1 the A5.5 oracle (result = current + incoming − base, "or the count both sides agree on") did not state deduped identical changes, and the generator had no repeated blocks | oracle restated in A5.5 (deduped identical changes: a count between the sum and each side's own); every other round of the property is over repeated blocks (empty `## Notes`, "Answer:" stubs: filled, copied, deleted, moved), with the two checks above that fail on M1 and M2 before the fix | `version-rule.a5.test.ts` [A5.5] |
| L2 `fork-remint` read inline code spans over blank-line paragraphs of its own: a backtick in a `$$` math block, on a `:::` line, in an HTML comment or in another table cell opened a span, and a link after it was left pointing at the source's id | inline code spans are read only inside the inline ranges (paragraphs, headings) of the orz-markdown block parse that already finds code blocks, and per table cell (cells split as the parser splits them); the line-class regexes are gone. The parse now runs for any text with a backtick, reusing the parser's own line offsets | `fork.r5.test.ts` [A5.6][R2-L2] ×2 |
| L3 `definedBlockIds` deduped ids with `out.includes` (quadratic: 10 000 ids took about 9 s) | a Set | `fork.r5.test.ts` [A5.6][R2-L3] |
| `fork.r4.test.ts` [P5.B.1.ab] ran at 0.9–1.1 s against its 1 s bound: the first fork pays orz-markdown's parser set-up and the first compilation of the scans | the test forks once on a text of the same shape (not the same text: a text's section split is cached) before the timed call; the 1 s bound holds for the timed call (about 0.5–0.8 s) | `fork.r4.test.ts` [P5.B.1.ab] |

## 13. Save speed, low-risk batch (2026-12-08; owner-approved; code + tests, not deployed; migration 0115)

Measured on testing: a save took 13–19 s from the click to "Saved to the course": ~1–1.5 s to the action, 0–3 s for the
worker's poll, ~6.5 s in the committer (about 12 sequential GitHub requests, among them a new installation token per
pass and a second read of the head's commit, and ~20 sequential database statements), 3–5 s for the editor to learn it
(a fixed 600 ms, then 1 s polls of a server action, then another action for the version, and its own live update read
back from GitHub). Nothing below changes what is decided or recorded; only the waiting.

- **Woken at once** (queue-and-jobs-v3 §11): an insert into `write_queue` notifies the worker, which runs a pass at once;
  the 3 s poll stays as the fallback. Passes never overlap.
- **GitHub per save** (§3.2 steps 1–4): the committer keeps one installation token source per installation and
  repository across passes (`courseTokens`, as the web's `clientForCourse`), refreshed ahead of expiry and after a 401.
  The head's tree, read with the head, is remembered by the working-repo adapter (`workingRepo`) and given to
  `buildChain`/`commitChain`, so the build doesn't read the head commit again. A pass reads a file at a commit once
  (`readOnceAtCommit`; small texts only): a save's base text is usually the page at the head. A row's text decisions ask
  for their reads together (`prefetchTexts`: each file's current text, its base text, the course's settings), and the
  tree with the settings; the decisions use them in the same order as before. The trailer scan (§3.2 step 5) is
  unchanged (second batch). A one-file save: 9 requests once the token is kept (was ~13 with the token), 8 of them one after another (was 13).
- **The editor's confirmation** (§2: "Synced" when the row's result arrives): one plain request,
  `GET /workspace/[packageId]/sync?id=&path=&have=`, waits on the server (every 250 ms, at most 10 s; asked again while
  still on its way, up to the editor's 60 s) and answers the row's status with the page's version because of it
  (`lib/own-landed.ts`, the person's own sync only, members only). GitHub is asked only when the database can't say: a
  Both-changed outcome whose version isn't recorded at that commit, or whether a co-author's newer commit is already
  past this one. The older polls (`syncStatusAction`) and `ownLandedVersionAction` stay as the fallback when the request
  fails. The editor takes its own latest save's live update without reading it back (`ownEcho`: its version is that
  save's and nothing of anyone else's came in since it was sent; the text is the one sent, so `applyRemote`'s echo rule,
  assistant-sessions-v3 §22.7, decides exactly as before). "Saved to the course" still waits for the course (RC.13).
- **Where the time goes:** a committer row over 2 s logs one `[slow]` line (token, each GitHub request by kind, the
  database statements and their total, the version record, in ms); the save route logs one over 2 s too.

Expected: a save ≈ 4–7 s instead of 13–19 s (wake 0–3 s, GitHub ~1.5–2.5 s, confirmation ~2–3 s saved). Claims SP.2–SP.5
(`docs/claims/save-speed.toml`).

**Second batch (2026-12-09; owner-approved; code + tests, not deployed; migration 0116).** Measured on testing after the
first: a committer row ~5.5 s = 9–10 GitHub requests one after another (3.2–3.6 s; the move ~950 ms, the commit
450–1100 ms, the tree ~350 ms, each read 150–400 ms, among them the 100-commit trailer scan) and 12–18 database
statements one after another at ~140 ms each (1.7–2.9 s); an Undo or Restore read the history page twice. What changes
(nothing decided or recorded differs; queue-and-jobs-v3 §3.1 has the proof):

- **The trailer scan** (§3.2 step 5) is not asked for a row without planned commits (the GitHub adapter recognises a
  landed row only by them): both scans, before deciding and right before the move. A row with planned commits is
  scanned as before. An Undo or Restore (not batched) loses both of its scans.
- **The head's tree is remembered across passes** per course (a commit's tree never changes): a save right after
  Alembic's own commit reads only the ref, not the commit.
- **An Undo or Restore reads the course's settings with its texts** (it always needs them for the page's status), not
  after its decision.
- **Database:** the lease is renewed and the next row claimed in one statement (0116 `committer_take`); a row is
  finished and the versions it landed recorded in one (0116 `committer_finish_landed`); the outage mark comes back with
  the claim; the planned commits are recorded by the fenced function without a separate claim check before it (and
  none before building the commits: the gate is the record); all of a batch's claims are checked in one statement;
  the lease is renewed only when less than the next step needs is left (§3.1); the actor's role is read while the
  head and texts are read.

Expected: GitHub per one-file save 9 → 7 (6 one after another; 8 the first save of a pass after another writer's
commit), ≈ -0.5 to -0.8 s; an Undo/Restore 10 → 7; database 20 → 11 statements per one-file save (≈ 9 one after
another), ≈ -1.2 to -1.5 s. A row ≈ 3–3.5 s instead of ~5.5 s. Claims SP.6–SP.9. One self-audit round (queue-and-jobs-v3
§3.1): no HIGH; the lease is renewed before a one-by-one row's record too, a combined text's read back waits at most
10 s before the finish, a failed version insert never undoes a finish, and a batch decided again keeps a row it found
landed (that last one predates this batch).

## 14. Two open tabs after a conflict (BV12, 2026-12-10; code + tests, not deployed)

Found live on testing (5cd956e7); both also on production's code (6953f808), shown by the same replay on both trees.

- **D1** (§4.1 "Inside a section"): neighbouring paragraphs of one section combine.
- **D2:** after both changed, the tab whose text the course kept on top showed the OTHER tab's text, with "Your text is
  saved on top…" and "Saved to the course", until reload; its next save put that text back (a new Needs you item each
  time). Cause: the page takes live versions as their text comes in. Its own version's text is known at once (its echo,
  or the save's answer adopts it), another person's is read from the course (seconds, tried again). The other tab's
  version, recorded first and announced first, came back after this tab's newer one and was merged over it as if newer
  (`takeRemote` merged from the newer base: the screen became the older text, the base its version). Now (`LiveOrder`,
  live-read.ts): a version is taken only while no version announced after it is in; one whose read was on its way while
  this tab's own save was adopted is asked again, so the server's older-commit check sees that save's commit
  (`onOwnVersion` gives it before anything else runs).
- **The other version on top** (H-5: the page already had a Needs you item with someone): the server's wait now says
  `kept` (the text was kept beside the version on top). The editor merges the course's version from the text it sent
  (that text is safe in Needs you), so the page shows the course's text, keeping only what was typed since, says so
  (`OTHER_KEPT_ON_TOP`), and its next save goes from the course's version: no second item.
- **Invariant** (tests): once the saves have settled and every announced version is in, each tab shows exactly the
  course's text; the tab on top says "Your text is saved on top…", a tab kept beside says so, none otherwise.
- **Save words:** after a form's change (Save mine, a link's own Save) the words said "Saved to the course" for 50–80 ms
  while the change was being kept (the sign-in check before keeping): a change being kept now reads as kept on this
  device at once (`keptNow`), and the words reach the form before the screen is drawn.

| Claim | Test |
|---|---|
| BV12.1 D1 through two open editors: alternating, simultaneous, 20 seeds × 10 rounds with versions read back late and out of order: never a Needs you item, both show the course's text | `two-editors.bv12.test.ts` (D1) |
| BV12.2 D2: study guide and Schedule table, alternating and simultaneous, other's read back in order, last, 20 random orders: the tab on top shows its own text with its line, the other shows the course's text; the next save lands; the other version on top: the page shows the course's text with its line, nothing left to send; combined: no line | `two-editors.bv12.test.ts` (D2); `live-read.test.ts` (LiveOrder); `own-landed.sql.test.ts` [BV12 D2] |
| BV12.3 no "Saved to the course" while a change is being kept | `device-status.test.ts` (keptNow) |
