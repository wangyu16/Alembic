# Web push for Needs you (C8, second half) — draft 1

Status: **approved 2026-11-05** (both proposals: the limits as written; also "the assistant finished"); built on phase5/workspace-v3 (migration 0078, `packages/notify/src/push.ts`, `apps/worker/src/push-job.ts`, `push-sw.js`, the settings switch). The weekly Needs-you email exists (`@alembic/notify`,
migration 0046); this adds an optional, immediate nudge in the browser or the installed app.

## What the person sees

- On their settings page (where the email choice is), one switch: **Tell me on this device when something needs me.**
  Turning it on asks the browser's permission once; the switch says plainly if the browser refused or can't do it
  (an iPhone only once Alembic is added to the home screen).
- A notification says only *what kind* and *which course*: "General Chemistry: a question from the assistant",
  "General Chemistry: 3 things need you". Never course text, never a file name (the lock screen is public).
  Tapping it opens the course with Needs you beside it.
- At most **one notification per course per hour**, bundled ("3 things need you"); none between 21:00 and 07:00 in
  the person's time zone (held and sent in the morning). Only items addressed to the person (or to everyone, for kinds
  they may decide) count, as the email decides now.
- Turning it off, signing out on that device, or the browser expiring the subscription removes it; a subscription the
  push service rejects is dropped at once.

## How it works

- **Keys:** a VAPID key pair per environment (testing first), the private key a server secret like the others.
- **Subscriptions:** table `push_subscriptions (user_id, endpoint, keys, created_at, last_ok_at)`, a person's own rows
  only (RLS), at most 10 devices a person.
- **Sending:** the worker's Needs-you schedule (already hourly for email) gains a short-interval pass: new items since
  the person's last push, per course, rate-limited as above; payload encrypted per the Web Push standard (a small
  library, no third-party service).
- **Service worker:** shows the notification and opens the course on tap; it caches nothing (offline is B3's).

## Verification

Claims: a payload never carries course text or paths; at most one per course per hour; quiet hours held; a rejected
subscription is deleted; a person sees and removes only their own. Blind block: turn on, receive, tap through, turn
off, on laptop Chrome and on a phone (an iPhone only with the home-screen app).

## Owner decisions

- Accept the above (quiet hours 21:00–07:00, one per course per hour)?
- Also notify for "the assistant finished your request"? (Proposed: yes, same limits.)
