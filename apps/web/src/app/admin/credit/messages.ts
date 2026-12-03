/** The admin credit page's status messages, by code (only codes travel in the URL). */
export const ADMIN_CREDIT_MESSAGES = {
  "no-service": "The service key isn't configured.",
  "bad-amount": "Give an amount above 0.",
  "no-user": "No single Alembic user has that GitHub name.",
  "past-expiry": "That expiry date has passed.",
  "no-name": "Give the group a name.",
  "bad-price": "Give a price per credit in US dollars (above 0, at most 100).",
  failed: "That didn't work; the server log has the reason.",
  granted: "Credit granted.",
  "group-created": "Group created.",
  "member-added": "Added; any running group credit was given to them.",
  "group-granted": "Each member of the group got the credit.",
  "grant-ended": "Grant ended; unused credit expired.",
  "price-set": "New price in force for new purchases.",
  "bad-ceiling": "Give the largest single assistant job in whole credits (at least 5, at most 100000).",
  "ceiling-set": "New ceiling in force for assistant jobs that start from now on.",
  "bad-minutes": "Give the longest single assistant job in whole minutes (at least 5, at most 240).",
  "minutes-set": "New time limit in force for assistant jobs that start from now on; jobs already running keep theirs.",
  "bad-file-size": "Give the largest private file in whole MB (at least 1, at most 95: GitHub refuses a file over 100 MB).",
  "file-size-set": "New largest private file in force for files added from now on; files already in courses stay.",
  "bad-workshop": "Give the workshop a name, credit above 0, and 1–90 days.",
  "workshop-created": "Workshop code created. Copy it now: it is shown here for two minutes only, and never again.",
  "workshop-ended": "Workshop code ended; it no longer works.",
  "bad-demo": "Give an amount above 0 and this month or a later one.",
  "demo-funded": "Try mode's budget for that month is funded; visitors get new sample chapters again.",
} as const;

export type AdminCreditMessage = keyof typeof ADMIN_CREDIT_MESSAGES;

/** A new workshop code travels to the page in a short-lived cookie and is shown once (never in the URL). */
export const NEW_WORKSHOP_COOKIE = "alembic_new_workshop_code";
