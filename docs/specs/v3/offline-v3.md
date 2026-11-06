# Offline courses in the installed app (Door F, stage 2) — draft 1

Status: **approved 2026-11-06** (owner: the limits, with room to keep more when the device nears them; instructor files only when turned on per course). Not built yet. Design: family `ALEMBIC-WORKSPACE-DESIGN.md` §7.7 (R22).
Stage 1 is built (`ad293e2`, `c40e9e0`): a change kept on the device asks the browser to keep it, and says "for now"
where it won't.

## What the person gets

- The **last five courses opened** on this device are kept on it automatically; any other can be marked **Keep on
  this device** from its More menu. A line in the More menu says what is kept and how much room it takes.
- **Offline**, a kept course opens on a plain offline page (the studio's outline, the page list, the editor and
  preview), from the course as it was when last opened online. The bar says **Offline** once, plainly.
- **What works offline:** reading every page, editing and previewing text pages, Download. Changes are kept on the
  device exactly as today (one pending change per page, with its base version).
- **What says "offline" instead:** the assistant, Needs you, Publish, Share, History beyond the kept version,
  Sources, Replace, People.
- **Back online:** the course opens as usual and every kept change goes to the course through the normal version
  rule; the bar's result line says "3 pages saved, 1 has both changes: compare". Nothing new is invented for
  conflicts: the existing Both-changed path handles them.
- **Private material:** instructor files are kept only if the person turns it on for that course; Sources never.
  Signing out clears the device; losing access to a course clears it at the next connection.

## How it works (why not "cache the pages")

The studio's pages are rendered on the server for each request, with security headers bound to that request, so
caching them for offline use is fragile. Instead:

1. **A course snapshot in the browser's database (IndexedDB):** when a course opens online, its page texts and its
   outline are stored (pictures through the browser's cache, up to a size limit), at most five courses, oldest
   dropped first. Records, sources and server-only files are never stored.
2. **One offline page (`/offline`)**, kept by the service worker together with the editor's pinned script files: it
   reads the snapshot and mounts the same editor with the same device saving, so edits made offline are the same
   pending changes the online editor already sends.
3. **The service worker** sends a studio address to `/offline` only when the network fails (online, it never answers
   from its store), and keeps nothing else.

## Limits (proposed)

- At most five automatic courses and **100 MB** in all on a device by default; a course larger than 40 MB is kept
  without its pictures (pages still work; a picture shows its description instead).
- **Room to keep more** (owner 2026-11-06): when what is kept reaches about 80% of the allowance, Alembic asks once,
  in the More menu's offline line and as a quiet notice: "Keep more courses on this device?", offering a larger
  allowance sized from what the browser says it can spare (its storage estimate), for example 250 MB or 500 MB. Saying
  no keeps 100 MB and drops the oldest course as before; the question comes back only after the allowance changes.
- A snapshot older than 30 days is dropped unless the course is marked Keep on this device.

## Verification

Claims: a studio page offline opens the kept course; an edit offline is sent on reconnect through the version rule
and a both-changed case shows the existing compare; nothing private is stored unless chosen; signing out empties the
store; the service worker never answers online. Blind block on testing: laptop Chrome with the network switched
off, and a phone with the home-screen app in airplane mode.

## Owner decisions (2026-11-06)

- The limits as proposed, with the room-to-keep-more question near the allowance.
- Instructor files kept offline only when turned on per course.
