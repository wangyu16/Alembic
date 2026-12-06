/**
 * History's line for a restore (blind read 2: "Restored the version of Introduction · Study guide" didn't say which).
 * Stored with the restored version's date in a fixed form; History shows that date in the reader's own time.
 */
const DATED = /^Restored the version of .+ from (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)$/;
const UNDATED = /^Restored the version of .+$/;

/** The stored line: the page's name, and the restored version's date when known. */
export function restoredLine(pageName: string, versionDate: string | null): string {
  const t = versionDate ? Date.parse(versionDate) : Number.NaN;
  // The page name is cut so the date always fits History's 200-character line.
  const name = pageName.length > 120 ? `${pageName.slice(0, 119)}…` : pageName;
  return `Restored the version of ${name}${Number.isFinite(t) ? ` from ${new Date(t).toISOString()}` : ""}`;
}

/** A stored restore line read back: the restored version's date, or "undated" for lines written before it was kept. */
export function readRestored(summary: string): { at: string } | "undated" | null {
  const m = DATED.exec(summary);
  if (m) return { at: m[1]! };
  return UNDATED.test(summary) ? "undated" : null;
}
