# Every control answers at once (UI response rules)

Owner, 2026-12-05: "Approve" in Needs you showed nothing until it completed, so a person may click it again; the same was
found elsewhere. **Every control that starts work shows it at once and can't start it twice.**

## The rules

- **UI-1. A button that waits shows that it is working, at once, and can't be pressed again until it finishes.**
  - A button that submits a form (a server action) is `SubmitButton` (`app/workspace/submit-button.tsx`): its busy words
    while the action runs, the form's buttons disabled, only the pressed one's words changed (`name`, and `value` when
    several share a name). Never a bare `<button>` that submits.
  - A button whose click waits on code (a server action called from a handler, a `fetch`, any promise) is `BusyButton`
    (`components/busy-button.tsx`), or keeps its own busy state: `disabled` while it runs, and its words or an
    indicator say so.
  - Busy words name the act in progress: "Approving…", "Saving…", "Starting…" (never just "…" or a spinner alone).
- **UI-2. Every `<button>` says what it is.** A button that only acts in the page is `type="button"`; a submitting
  button is `SubmitButton`, or, in a form the page's own code sends (its own busy state), `type="submit"` with
  `disabled` while it is busy. A bare `<button>` defaults to submit and, inside a form, submits by surprise.
- **UI-3. What happened is said where the person looks.** After the work, the page shows its outcome near the control
  (an outcome line, the item gone from the list, the new state), never only after a reload; a list or choice that
  shows the state follows it when the page refreshes (keyed by the state, e.g. Course options' theme rows).
- **UI-4. A wait longer than a few seconds says so.** A job or a queued change shows that it is on its way (a status
  line, progress) and the page refreshes itself until it lands (`RefreshWhile`); a press still busy after 12 s checks
  whether Alembic was updated meanwhile (SubmitButton).

## How they are kept

`apps/web/src/ui-response.test.ts` reads every `.tsx` file of the web app and fails on a bare `<button>` without
`type="button"` (UI-2, so every submitting button is a `SubmitButton`, UI-1), and on a `type="button"` whose click
starts async work without a busy state: an `onClick` with `async`, `await` or `void`, and no `disabled` (UI-1).
Files of the older course model (`edit/`, its chapter navigation, the unused plot editor) are listed there by name and
leave with that model (A1); nothing else may be added to the list without a reason the owner accepted.
