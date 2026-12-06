/**
 * Course options → Front page (owner 2026-11-28): what the person's last save did, in words, for ten minutes after it
 * ends. The website shows a saved front page after the next Publish (the choice travels with the run). Pure.
 */

export const FRONT_PAGE_AFTER_PUBLISH = "It shows on the website after your next Publish.";

/** How long the last save's line stays under Front page after it ends. */
export const FRONT_PAGE_OUTCOME_MS = 10 * 60_000;

export function frontPageOutcomeLine(
  row: { status: string; result: unknown; finished_at: string | null } | null,
  now: number = Date.now(),
): { text: string; tone: string } | null {
  if (!row) return null;
  if (row.status === "queued" || row.status === "processing" || row.status === "retry") return { text: "Saving the front page…", tone: "text-muted" };
  if (!row.finished_at || now - Date.parse(row.finished_at) > FRONT_PAGE_OUTCOME_MS) return null;
  const r = (row.result ?? {}) as { summary?: unknown; reason?: unknown };
  if (row.status === "done") {
    const said = typeof r.summary === "string" && r.summary ? r.summary : "Front page saved";
    return { text: `${said}. ${FRONT_PAGE_AFTER_PUBLISH}`, tone: "text-ok" };
  }
  if (row.status === "refused") return { text: `Nothing was saved: ${typeof r.reason === "string" && r.reason ? r.reason : "the front page couldn't be saved"}.`, tone: "text-muted" };
  return { text: "The front page couldn't be saved. Nothing was changed; please try again.", tone: "text-danger" };
}
