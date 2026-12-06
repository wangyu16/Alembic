/**
 * What the person's last theme change did, in words, for the course overview (owner 2026-11-26): the line the change
 * itself wrote ("Theme “Orchard” for every study guide page: 19 pages now use it; 2 were already on it"), or why
 * nothing changed. Shown while it is on its way and for ten minutes after it ends. Pure.
 */
export const THEME_OUTCOME_MS = 10 * 60_000;

export function themeOutcomeLine(
  row: { status: string; result: unknown; last_error: string | null; finished_at: string | null } | null,
  now: number = Date.now(),
): { text: string; tone: string } | null {
  if (!row) return null;
  if (row.status === "queued" || row.status === "processing" || row.status === "retry") return { text: "Applying the theme…", tone: "text-muted" };
  if (!row.finished_at || now - Date.parse(row.finished_at) > THEME_OUTCOME_MS) return null;
  const r = (row.result ?? {}) as { summary?: unknown; reason?: unknown; files?: unknown };
  if (row.status === "done") {
    if (typeof r.summary === "string" && r.summary) return { text: `${r.summary}.`, tone: "text-ok" };
    // Recognised after a lost answer (no summary kept): count the pages it changed.
    const n = Array.isArray(r.files) ? r.files.filter((f) => (f as { path?: unknown })?.path !== "alembic.json").length : 0;
    return { text: `The theme was applied: ${n === 1 ? "1 page" : `${n} pages`} changed.`, tone: "text-ok" };
  }
  if (row.status === "refused") return { text: `Nothing was changed: ${typeof r.reason === "string" && r.reason ? r.reason : "the theme couldn't be applied"}.`, tone: "text-muted" };
  return { text: "The theme couldn't be applied. Nothing was changed; please try again.", tone: "text-danger" };
}
