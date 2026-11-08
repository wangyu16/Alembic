/** Pure: no "server-only", so the sign-out route and its test can use it without the GitHub connection code. */

/** The adaptation waiting while the person connects GitHub (blind round A H1): which course, and the title they typed. */
export const PENDING_ADAPT_COOKIE = "alembic-adapt";

/** The waiting adaptation, only for the person who started it (audit round 3 LOW: one browser, two people). */
export function pendingAdapt(raw: string | undefined, userId: string): { id: string; title: string } | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { id?: unknown; title?: unknown; uid?: unknown };
    if (v.uid !== userId) return null;
    return typeof v.id === "string" && /^pkg-[a-z0-9-]{1,60}$/.test(v.id) ? { id: v.id, title: typeof v.title === "string" ? v.title.slice(0, 200) : "" } : null;
  } catch { return null; }
}
