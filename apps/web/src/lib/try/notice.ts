/**
 * What the visitor reads when try mode shows the ready-made sample instead of writing one (blind round G9, C1): that
 * the sample is a ready-made chapter about its actual topic, why no new one is written, and when it is likely back.
 * The reason comes from `try_start`'s refusal (migration 0055: the month's demo budget, the hourly cap, the daily caps
 * per browser and per network); anything else is told as "can't right now", never in the server's words.
 */
import type { SaveStatus } from "@/lib/orz-editor/kit";
import { EXAMPLE_TOPIC } from "./examples";

/**
 * Credit held from the month's demo budget while one sample chapter is written (released down to its cost after): the
 * budget needs at least this much left, else try mode rests (ledger_hold's "Not enough credit").
 */
export const TRY_HOLD_CREDITS = 3;

export function tryNotice(refusal: string, topic: string): string {
  const asked = topic.trim();
  const other = asked && asked.toLowerCase() !== EXAMPLE_TOPIC.toLowerCase() ? ` (not about “${asked}”)` : "";
  const sample = `Below is a ready-made sample chapter about ${EXAMPLE_TOPIC}${other}, so you can still see each part and open it in the editor.`;
  if (/hourly limit/i.test(refusal)) return `Many people are trying this right now, so new chapters are paused for a while. ${sample} Try your own topic again in about an hour.`;
  if (/daily limit/i.test(refusal)) return `You've made today's sample chapters: each browser and each network can make a few a day. ${sample} You can make new ones again tomorrow.`;
  if (/demo budget|not enough credit/i.test(refusal)) return `Try mode is resting: the budget for writing sample chapters this month has run out. ${sample} It is usually back at the start of next month.`;
  return `Try mode can't write a new chapter right now. ${sample} Please try again later.`;
}

/** The demo editor's save words (FC-19 `hooks.saveStatus`): never "Saved", since nothing is kept here (G9 C1). */
export function trySaveStatus(): SaveStatus {
  return { text: "Not kept", tone: "pending" };
}

/**
 * The demo editor's own words (FC-19 2.9.0 `setWords`, family D-149): its Save button downloads the visitor's copy and
 * says so, not "Save now" (G9 re-check), and the toast after it never says "Saved." (nothing is kept here). Replaces the
 * stopgap that renamed the button inside the editor's shadow root.
 */
export const TRY_WORDS = { save: "Download a copy", saved: "Download started." } as const;
