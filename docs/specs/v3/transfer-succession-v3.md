# Ownership transfer and succession (E3) — draft 1

Status: **draft 1, 2026-11-07**, for the owner. Not built. Behaviour: family design `ALEMBIC-WORKSPACE-DESIGN.md`
§10.4 (owner approved, R23). This draft maps it onto the v3 course model and lists what must be confirmed on GitHub
with test accounts first (build plan V4).

## What a v3 course is, for this purpose

A working repository in the owner's GitHub account (always), a public repository created at the first Publish (the
website), the Alembic Publisher app installed on the owner's account with access to both, the course's row and members
in Alembic, and its sources on R2 (stored per uploader).

## Transfer (owner → a co-author who accepts)

1. **Start** (owner, from People): choose a co-author; Alembic records one transfer operation and makes the course
   **read-only** for everyone (saves wait on the device, jobs and Publish refused with "the course is moving").
2. **Receiver accepts in Alembic**, and makes sure the Alembic Publisher app is installed on their account (one click,
   as at sign-up).
3. **Move each repository**: Alembic asks GitHub to transfer the working repo, then the public one. On GitHub a
   transfer to another person needs that person to accept on GitHub; Alembic shows both people the remaining steps
   ("1 of 2 moved: accept the second on GitHub") and checks GitHub every few minutes.
4. **Re-point and reopen**: when both repos are in the receiver's account and the app can reach them, Alembic records
   the new owner and repositories, makes the old owner a co-author (unless they chose to leave), and reopens the course.
   Links `/p/…` and `/d/…` don't change; the website address changes with the account (the course page shows the new
   one; GitHub Pages redirects where it can).
5. **Cancel** (either person, until step 4): Alembic guides any moved repository back and reopens the course as it was.
   An open transfer reminds both after 14 days. Every step is resumable after a crash (the operation records which
   repo is where).
- Sources stay with their uploaders: the new owner gets the pointers (shared ones stay shared), not the files.
- Credit: the course allowance (if any) stays with the course; personal credit stays personal.

## Succession (operator)

1. A co-author asks (People → "The owner can't be reached"). After 90 days without the owner's activity, the request
   reaches the operator's page.
2. The operator contacts the owner through GitHub and email (recorded); after a further 30 days without an answer, and
   with the evidence recorded, the operator makes the co-author the owner **in Alembic**.
3. Alembic **copies** the course into a new working repo in the successor's account (reading the original through the
   original owner's app install, if it is still there), first version "continued from <original> on <date>". Sources
   are not copied. The original repos and website stay as they are; the original course page links to the
   continuation. If the install is gone, only the published copy can be continued (as an Adapt, E4).

## To confirm on GitHub first (test accounts, before building the moves)

- Can a GitHub App with Administration: write transfer a user-owned repository to another user (or must the owner do
  it on GitHub, Alembic guiding)? Does the receiver's acceptance arrive as an email/notification only?
- After a transfer, does the app installation on the receiver's account see the repo automatically ("all
  repositories") or must it be added ("selected repositories")?
- GitHub Pages after a transfer: is the site rebuilt and does the old address redirect?
- Do Door C's webhooks follow the moved repository?

## Owner decisions

- Transfer only to an existing co-author (proposed, as the design) — or also to anyone by GitHub name?
- Read-only during the move (proposed) — the alternative, saving to the old repo and syncing after, risks loss.
- Succession timings 90 + 30 days (design) — keep?
- A second test GitHub account for the transfer checks (also useful for sign-out checks of Block F).

## Probe plan (2026-11-16, S5)

Four GitHub behaviours (B1–B4) decide the shape of the move. What GitHub's docs and Alembic's code already settle is
marked **known**; the rest is checked once with throwaway repos (`s5-probe-…`) between fishdream25 (giver) and
manyu26 (receiver), both with the testing App on "All repositories". Script:
`apps/web/scripts/s5-transfer-probe.ts` (testing only; refuses any repo not named `s5-probe-…`).

| | Behaviour | Known from docs / code | Live probe |
|---|---|---|---|
| B1 | Who can start the move | **Known:** `POST /repos/{o}/{r}/transfer` lists token type **UAT only** under Administration: write ([permissions for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps), Administration table): the App's installation token cannot start it; a GitHub App *user* token (the giver authorises the App once) or the giver on github.com can. **Known:** user-to-user always needs the receiver's acceptance, by an emailed link that **expires after one day** ([transfer endpoint](https://docs.github.com/en/rest/repos/repos#transfer-a-repository); [transferring a repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository)). No API accepts a transfer. Alembic's sign-in is a separate identity-only OAuth app (docs/LocalSetup.md §2), so Alembic holds no user token today. | `try-transfer` (expect 403 "Resource not accessible by integration"); owner notes whether github.com shows the pending request anywhere besides the email, and whether GitHub asks for a password/2FA when starting |
| B2 | Does the receiver's App reach the moved repo | **Known:** an install on "All repositories" covers repos the account owns; a "selected" install needs them added by the receiver ([installed apps](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps)). **Code:** `clientForCourse` mints tokens on `course_installations.installation_id`, scoped by repo **name** under `private_repo.owner` (apps/web/src/lib/github.ts, github-scope.ts) — after the move both must be re-pointed or every call fails. Repo id is kept across a transfer (to confirm). | `check`: which installation lists each repo id; giver-scoped token refused / receiver-scoped minted; repo id unchanged; old name answers 301; collaborators after the move (docs: the giver stays a collaborator) |
| B3 | GitHub Pages | **Known:** "we don't redirect GitHub Pages" — `<giver>.github.io/<repo>/` breaks; git and web links to the repo do redirect ([transferring a repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository)). **Code:** the site address is derived from `public_repo.owner` (apps/web/src/lib/upstream.ts, shared-element.ts), so re-pointing changes it; discovery rows store `site_url`/`public_repo_url` and need updating. | `check`: Pages still enabled on the moved repo, its latest build, old address status, new address status (does it serve without a new Publish?) |
| B4 | Webhooks (Door C) | **Known:** App webhooks belong to the App, not the repo; `repository.transferred` is sent only to the **new** owner's installation, and only if the App subscribes to "Repository" events ([webhook events](https://docs.github.com/en/webhooks/webhook-events-and-payloads#repository)). **Code:** the webhook route records every event with `repo_full_name`/`installation_id` (apps/web/src/app/api/github/webhook/route.ts); Door C matches courses by **full name** (apps/worker/src/door-c-loop.ts `courseOfRepo`, sweep query), so pushes after the move are ignored until re-pointed — hence read-only during the move is required, not optional. | `setup` prints the App's subscribed events; `check` pushes a commit through the receiver and lists the `github_events` rows for the probe repos (push with the new name and receiver installation? a `repository` transferred row?) |

### Owner steps (about 15 minutes, once)

1. Terminal, in `~/Documents/orz-family/Alembic`:
   `set -a; . ~/alembic-testing.env; set +a`
   then `npx tsx apps/web/scripts/s5-transfer-probe.ts setup`. It prints the two repo names
   (`s5-probe-<stamp>-work`, private; `s5-probe-<stamp>-site`, public with Pages). Wait 2 minutes, then
   `npx tsx apps/web/scripts/s5-transfer-probe.ts try-transfer`. If it says HTTP 202, the site repo's request has
   already been sent: skip it in step 2.
2. Browser signed in as **fishdream25**, for each of the two repos: open
   `https://github.com/fishdream25/<name>/settings` → scroll to **Danger Zone** → **Transfer** → under "New owner" choose
   **Specify a user or organization** (or type) `manyu26` → type `fishdream25/<name>` to confirm → **I understand,
   transfer this repository**. Note if GitHub asks for your password or 2FA, and whether the dialog offers a new name.
3. Browser signed in as **manyu26** (another browser or a private window): before opening email, look at the bell
   (notifications) and the home dashboard: note if the pending transfer shows there. Then open manyu26's email:
   two messages "fishdream25 requested to transfer … to you"; open each link and accept. Note the subject line and
   what the page asks. (Do this within a day; the requests lapse.)
4. Back in the terminal (same window, env still loaded), within 5 minutes:
   `npx tsx apps/web/scripts/s5-transfer-probe.ts check` — paste the output into the session. Run `check` again after
   10 minutes (Pages may build late); paste again.
5. `npx tsx apps/web/scripts/s5-transfer-probe.ts cleanup` (deletes only the two `s5-probe-` repos).

### E3 build plan (outline; finalised after the probe)

Spec deltas:
- **Transfer step 3 rewritten (B1):** the App can't start a move. Either (a) the giver starts each move on GitHub,
  Alembic opening the exact page with the receiver's name shown, or (b) the giver approves a one-time GitHub
  authorisation for the App (user token, used for the two requests and discarded), so one click in Alembic sends both.
  Both: the receiver accepts two GitHub emails. **Owner decision.** (b) needs the App's user-authorisation callback
  and client secret on the server; (a) needs nothing new.
- **Expiry (B1):** GitHub's request lapses after one day, so the 14-day reminder becomes: lapse detected → "the
  request ran out — send it again" (one click); an operation idle 7 days is cancelled and the course reopens.
- **Arrival detection (B2/B4):** a repo counts as arrived only when the receiver's installation mints a token for it
  **and its GitHub repo id equals the id recorded at Start** (never by name: a same-named repo must not be adopted).
  Driven by the `repository` transferred webhook if subscribed, else a poll every few minutes.
- **Pre-checks at Start:** receiver has the App installed (else the one-click install); install is "All repositories"
  (else "add these two" link) — or, if B2 shows no auto-access, always the add step; no repo of the same name in the
  receiver's account (checked through the receiver's installation).
- **Re-point (one transaction):** `packages.private_repo/public_repo` owner, `course_installations.installation_id`,
  `transfer_owner()` (permissions §4.3), discovery `site_url`/`public_repo_url`, Door C `course_watch` kept (SHAs are
  unchanged). Then reopen.
- **Website (B3):** the old address stops working (known). After re-point Alembic checks Pages on the new repo
  (`enablePages`) and, if the probe shows no automatic build, runs a server-side republish of the last published
  version (no educator approval needed: same content, already approved — confirm with owner, rule 8).
- **Giver after the move:** GitHub leaves them as a collaborator; if they chose to leave, Alembic removes it (B2
  probe confirms).
- **Cancel after a repo moved:** the reverse move needs the same GitHub steps from the other side.
- Store both repos' GitHub ids on the course (new column or `course_installations`) at creation and at Start.

Claims (E3.n, bound to tests): one open transfer per course; read-only enforced at queue execution, jobs and Publish
("the course is moving"); only to an existing co-author; operation resumable from its recorded per-repo state after a
crash; arrival requires id match and receiver token; re-point is atomic and keeps exactly one owner (A2.5); cancel
restores owner and reopens; a lapsed request never re-points; Door C ignores nothing after re-point (push through
receiver recorded and matched); succession: request visible to operator only after 90 days of owner inactivity,
promotion only ≥30 days after a recorded contact, continuation never writes to the original repos.

Minimal UI (plain words): People → "Hand this course to…" (co-authors only) → "While it moves, nobody can save. It
needs a step on GitHub from each of you; it usually takes a few minutes." Receiver: notice "<name> wants to hand you
<course> — Accept". Progress card for both: "1 of 2 moved", "Open GitHub to send it" (giver), "Accept the emails
from GitHub — they run out after a day" (receiver), "Send again", "Cancel". Done: "You now own <course>. Its website
is now at <new address>." Succession: People → "The owner can't be reached"; operator page: requests with dates,
"Record contact", "Make <co-author> the owner" (enabled only when the timings are met).

Depends on the probe: B1 (whether any GitHub step can be removed), B2 (whether the receiver needs an "add repos"
step), B3 (whether Alembic must republish after the move), B4 (event-driven or polled arrival; subscribing the App to "Repository" events is an App setting, and only a new
permission would need each install to accept it, docs/GitHubAppSetup.md).
