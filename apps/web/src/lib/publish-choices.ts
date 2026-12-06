/**
 * The Publish dialog's choices as the request carries them (course-map-v3 V5, §6.1): the first-time files it showed,
 * and those left unticked (held back in this Publish; listed again at the next one). Only valid course paths count;
 * a tick for a file the dialog didn't show is ignored (the job publishes no first-time file it didn't show). Pure.
 */
import { normalizePath } from "@alembic/package-contract";

const paths = (values: readonly unknown[]): string[] => {
  const out = new Set<string>();
  for (const v of values) { try { out.add(normalizePath(String(v))); } catch { /* skipped */ } }
  return [...out];
};

export function publishChoices(shownValues: readonly unknown[], tickedValues: readonly unknown[]): { visibility: 2; shown: string[]; hold: string[] } {
  const shown = paths(shownValues);
  const ticked = new Set(paths(tickedValues));
  return { visibility: 2, shown, hold: shown.filter((p) => !ticked.has(p)) };
}
