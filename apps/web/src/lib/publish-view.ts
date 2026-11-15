/**
 * What the Publish page says about the course website, from the latest
 * committed run (publish_runs.status / results.site, written by the worker).
 */
export type SiteView =
  | { kind: "none" }
  | { kind: "building" }
  | { kind: "live"; url: string; note: string | null; leftOut: string[]; settingsIgnored: boolean }
  | { kind: "updated" }
  | { kind: "failed"; error: string; problems: string[] };

export function siteView(run: { status: string; results: unknown } | undefined): SiteView {
  if (!run) return { kind: "none" };
  const site = ((run.results ?? {}) as { site?: Record<string, unknown> }).site ?? {};
  if (run.status === "committed") return { kind: "building" };
  if (run.status === "site-failed") {
    const problems = Array.isArray(site["problems"]) ? site["problems"].filter((x): x is string => typeof x === "string").slice(0, 20) : [];
    return { kind: "failed", error: typeof site["error"] === "string" ? site["error"] : "the build failed", problems };
  }
  // Only a GitHub Pages address is shown as a link (the worker writes it; never a value from elsewhere).
  const url = typeof site["url"] === "string" && /^https:\/\/[a-z0-9-]+\.github\.io\//i.test(site["url"]) ? site["url"] : null;
  // Pages the website couldn't build are left out (family SITE-TYPE-CONTRACT §8): said as a plain fact.
  const leftOut = Array.isArray(site["leftOut"]) ? site["leftOut"].filter((x): x is string => typeof x === "string").slice(0, 50) : [];
  if (run.status === "site-built" && url) return { kind: "live", url, note: typeof site["pagesNote"] === "string" ? site["pagesNote"] : null, leftOut, settingsIgnored: site["settingsIgnored"] === true };
  return { kind: "updated" };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The quiet line for a chapter where nothing will change: its pages on the website, and those not for it. */
export function allLiveLine(live: number, kept: number): string {
  const up = live === 0 ? "No pages for the website" : live === 1 ? "1 page on the website" : `All ${live} pages on the website`;
  return `✓ ${up}${kept ? ` (${plural(kept, "planning page", "planning pages")} kept private)` : ""}`;
}

/** "1 of 3 chapters has pages on the website". */
export function chaptersOnWebsiteLine(published: number, total: number): string {
  return `${published} of ${plural(total, "chapter", "chapters")} ${published === 1 ? "has" : "have"} pages on the website.`;
}

/** Whether Publish also lists the course on Discover: only with an open licence (discover-v3 §3; no separate step). */
export function discoverLine(open: boolean): string {
  return open
    ? "Because the licence is open, publishing also lists the course on Discover, where other educators can find and adapt it."
    : "This licence isn't open, so the course stays off Discover; publishing puts up its website only.";
}
