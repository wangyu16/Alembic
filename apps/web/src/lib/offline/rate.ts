/** A simple per-person limit on keeping courses for offline use (one server's memory; audit round 1 L2). */
/** At most this many course readings per person per minute on one server (audit round 1 L2): each may read many files. */
export const SNAPSHOT_PER_MINUTE = 20;
const recent = new Map<string, number[]>();
export function allowSnapshot(userId: string, now = Date.now()): boolean {
  const list = (recent.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= SNAPSHOT_PER_MINUTE) { recent.set(userId, list); return false; }
  list.push(now);
  recent.set(userId, list);
  if (recent.size > 5000) recent.delete(recent.keys().next().value!);
  return true;
}
