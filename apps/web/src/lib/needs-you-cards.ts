/**
 * The cards of a list (blind read 2, Blind U: dozens of near-identical "Two versions of …"): a page's two-version items
 * are one card, the newest on top and the earlier ones folded under it; the card sits where the page's first item was.
 * Every other item is a card of its own. Only how the list is laid out; each item keeps its own words and buttons.
 */
export function cardsOf<T extends { id: string; kind: string; created_at: string; payload: { path?: string; action?: { op?: string } } | null }>(list: T[]): Array<{ lead: T; earlier: T[] }> {
  const byPage = new Map<string, T[]>();
  const key = (i: T) => (i.kind === "both-changed" && i.payload?.path && i.payload.action?.op !== "restoreChapter" ? i.payload.path : null);
  for (const i of list) { const k = key(i); if (k) byPage.set(k, [...(byPage.get(k) ?? []), i]); }
  const out: Array<{ lead: T; earlier: T[] }> = [];
  const done = new Set<string>();
  for (const i of list) {
    const k = key(i);
    if (!k) { out.push({ lead: i, earlier: [] }); continue; }
    if (done.has(k)) continue;
    done.add(k);
    const [lead, ...earlier] = [...byPage.get(k)!].sort((a, b) => b.created_at.localeCompare(a.created_at));
    out.push({ lead: lead!, earlier });
  }
  return out;
}

/**
 * The Needs-you bar's count (G9): what waits for this person's answer. A set of questions counts each question not
 * yet answered (at least 1 while open); a grouped question (family FC-16 v1 §3) is one question, however many places
 * it names. Every other item counts 1.
 */
export type NeedForCount = { addressed_to: string[]; payload: { digest?: boolean; questions?: Array<{ id: string }> } | null; answer: { answers?: Record<string, unknown> } | null };
export function needsYouCount(needs: readonly NeedForCount[], userId: string): number {
  return needs
    .filter((n) => n.addressed_to.length === 0 || n.addressed_to.includes(userId))
    .reduce((sum, n) => sum + (n.payload?.digest && n.payload.questions?.length ? Math.max(1, n.payload.questions.filter((q) => !(n.answer?.answers && q.id in n.answer.answers)).length) : 1), 0);
}
