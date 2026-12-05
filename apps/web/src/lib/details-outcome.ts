/**
 * The course's details in Course options (owner 2026-11-26): where they show, and what the person's last save did.
 * Discover, the course's public page (/p/{id}) and the website's front page all read the details from what Publish
 * put up (the public copy of the course's settings), never from the working course: so a saved change shows there
 * after the next Publish, and only through Publish's checks. Pure.
 */

export const DETAILS_AFTER_PUBLISH = "They show on Discover, on the course's public page and on its website after your next Publish.";

/** Under the Save button. */
export const DETAILS_SAVE_HINT = "Shows on Discover after your next Publish.";

/** How long the last save's line stays under Course details after it ends. */
export const DETAILS_OUTCOME_MS = 10 * 60_000;

export function detailsOutcomeLine(
  row: { status: string; result: unknown; finished_at: string | null } | null,
  now: number = Date.now(),
): { text: string; tone: string } | null {
  if (!row) return null;
  if (row.status === "queued" || row.status === "processing" || row.status === "retry") return { text: "Saving the course details…", tone: "text-muted" };
  if (!row.finished_at || now - Date.parse(row.finished_at) > DETAILS_OUTCOME_MS) return null;
  const r = (row.result ?? {}) as { summary?: unknown; reason?: unknown };
  if (row.status === "done") {
    const said = typeof r.summary === "string" && r.summary ? r.summary : "Course details updated";
    return { text: `${said}. ${DETAILS_SAVE_HINT}`, tone: "text-ok" };
  }
  if (row.status === "refused") return { text: `Nothing was saved: ${typeof r.reason === "string" && r.reason ? r.reason : "the details couldn't be saved"}.`, tone: "text-muted" };
  return { text: "The course details couldn't be saved. Nothing was changed; please try again.", tone: "text-danger" };
}
