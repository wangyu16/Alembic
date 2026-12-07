/**
 * What the Publish page says about the course website, from the latest
 * committed run (publish_runs.status / results.site, written by the worker).
 */
export type SiteView =
  | { kind: "none" }
  | { kind: "building" }
  | { kind: "live"; url: string; note: string | null; leftOut: string[]; settingsIgnored: boolean; frontPageFallback?: boolean }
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
  if (run.status === "site-built" && url) return { kind: "live", url, note: typeof site["pagesNote"] === "string" ? site["pagesNote"] : null, leftOut, settingsIgnored: site["settingsIgnored"] === true, ...(site["frontPageFallback"] === true ? { frontPageFallback: true } : {}) };
  return { kind: "updated" };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The quiet line for a chapter where nothing will change: its pages on the website, and its planning pages (public, not listed). */
export function allLiveLine(live: number, planning: number): string {
  const up = live === 0 ? "No pages for the website" : live === 1 ? "1 page on the website" : `All ${live} pages on the website`;
  return `✓ ${up}${planning ? ` (${plural(planning, "planning page", "planning pages")}: public · not listed)` : ""}`;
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

/**
 * How the most recent Publish ended, after "Published <time>" (G9 re-check B4): a run that changed nothing on the
 * website says why, when a page was kept at its published version because it is a draft ("nothing had changed" read
 * as if an edit had been lost).
 */
export function publishedSuffix(unchanged: boolean, kept: number): string {
  if (!unchanged) return "";
  return kept ? ": the website stayed as it was" : " (nothing had changed)";
}

/** The pages a Publish kept at their published version, and why: "1 page stayed as published: it's a draft (…)". */
export function keptLine(names: ReadonlyArray<string>): string | null {
  const n = names.length;
  if (!n) return null;
  const shown = names.slice(0, 3).join(", ") + (n > 3 ? `, and ${n - 3} more` : "");
  return `${plural(n, "page", "pages")} stayed as published: ${n === 1 ? "it's a draft" : "they're drafts"} (${shown}). Mark ${n === 1 ? "it" : "them"} completed to put the newer version up.`;
}

/**
 * Whether Publish has nothing new to put up (G9 critic 4: the button invited a Publish that would change nothing, or
 * "put up 0 pages and update 2 other files" before any page was completed): no page goes up or comes off, and no other
 * file changes for pages already on the website. A website whose last build failed may always be published again.
 */
export function nothingNew(i: { goingUp: number; comingOff: number; otherChanges: number; onWebsite: number; siteFailed: boolean; detailsChanged?: boolean; chaptersChanged?: boolean; frontPageChanged?: boolean }): boolean {
  if (i.siteFailed || i.goingUp || i.comingOff) return false;
  // The course's title or details changed since the last Publish (owner 2026-11-26): Discover, the course page and the
  // website show them only after a Publish, so one is offered once anything is on the website. So for the chapters'
  // titles and order (owner 2026-11-27): the website's chapter list and its Previous / Next follow them.
  // So for the website's front page (owner 2026-11-28: Course options → Front page).
  if ((i.detailsChanged || i.chaptersChanged || i.frontPageChanged) && i.onWebsite > 0) return false;
  return i.otherChanges === 0 || i.onWebsite === 0;
}

/**
 * Whether the course's title or details differ from what the last Publish put up (its public settings, recorded with
 * the run as `publish_runs.public_manifest`). `lastPublic`: undefined when it couldn't be read (nothing is claimed);
 * null for a run recorded without it (before Discover listed this kind of course): changed when there are details to
 * show. Empty details count as none; their order doesn't matter. Pure.
 */
export function detailsChangedSincePublish(working: { title: string; details?: Record<string, string> | undefined }, lastPublic: unknown): boolean {
  const norm = (d: unknown) => {
    const out: Record<string, string> = {};
    if (d && typeof d === "object" && !Array.isArray(d)) for (const [k, v] of Object.entries(d as Record<string, unknown>)) if (typeof v === "string" && v.trim()) out[k] = v;
    return out;
  };
  const mine = norm(working.details);
  if (lastPublic === undefined) return false;
  if (lastPublic === null || typeof lastPublic !== "object" || Array.isArray(lastPublic)) return Object.keys(mine).length > 0;
  const pub = lastPublic as { title?: unknown; details?: unknown };
  if (pub.title !== working.title) return true;
  const theirs = norm(pub.details);
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  return [...keys].some((k) => mine[k] !== theirs[k]);
}

/**
 * Whether the chapters on the website are named or ordered differently now (owner 2026-11-27: rename and move from
 * the overview). Compares the chapters the last Publish put up (its public settings' `units`, recorded with the run)
 * with the same chapters in the course now: a title changed, or their order. A chapter removed or added isn't counted
 * here (its pages coming off or going up are). `lastPublic`: undefined or not readable: nothing is claimed. Pure.
 */
export function chaptersChangedSincePublish(working: { units: ReadonlyArray<{ slug: string; title: string }> }, lastPublic: unknown): boolean {
  if (!lastPublic || typeof lastPublic !== "object" || Array.isArray(lastPublic)) return false;
  const units = (lastPublic as { units?: unknown }).units;
  if (!Array.isArray(units)) return false;
  const pub = units.filter((u): u is { slug: string; title: string } => !!u && typeof u === "object" && typeof (u as { slug?: unknown }).slug === "string" && typeof (u as { title?: unknown }).title === "string");
  const now = new Map(working.units.map((u) => [u.slug, u.title]));
  const was = pub.filter((u) => now.has(u.slug));
  const published = new Set(was.map((u) => u.slug));
  const same = working.units.filter((u) => published.has(u.slug));
  return was.some((u, k) => same[k]!.slug !== u.slug || same[k]!.title !== u.title);
}

/** Said under "Published" while the website is being built (G9 critic 4): when it changes, and that the link follows. */
export const SITE_BUILDING_LINE = "The website updates in about a minute; its link shows here as soon as it is live (this page checks by itself).";

/**
 * The line beside Publish. While a status change (or another course operation) is still being saved, Publish waits
 * and says why; the list below may still show the pages as they were, so no counts are given (G9 re-check: "Saving
 * 1 change…" beside "✓ … goes up" for a page just set back to draft). Drafts count the website's pages in chapters,
 * as the overview and the outline do, and name the whole-course ones apart (G9 re-check: About this course).
 */
export function publishSummary(i: { saving: number; goingUp: number; comingOff: number; otherChanges: number; chapterDrafts: number; courseDrafts: ReadonlyArray<string>; onWebsite?: number; detailsChanged?: boolean; chaptersChanged?: boolean; frontPageChanged?: boolean }): string {
  if (i.saving > 0) {
    return `Publish waits until ${i.saving === 1 ? "a change to this course is" : `${i.saving} changes to this course are`} saved (a few seconds); until then the list below may show the pages as they were. This page updates by itself.`;
  }
  const ch = i.chapterDrafts, course = i.courseDrafts;
  const front = i.frontPageChanged;
  const what = !nothingNew({ ...i, onWebsite: i.onWebsite ?? 1, siteFailed: false })
    ? !i.goingUp && !i.comingOff && !i.otherChanges && (i.detailsChanged || i.chaptersChanged || front)
      ? !i.detailsChanged && !i.chaptersChanged ? "Publish will update the website’s front page."
        : (i.detailsChanged && i.chaptersChanged ? "Publish will update the course’s details and its chapters’ titles and order on the website"
          : i.detailsChanged ? "Publish will update the course’s details on Discover, its public page and its website"
          : "Publish will update the chapters’ titles and order on the website") + (front ? ", and its front page." : ".")
      : `Publish will put up ${plural(i.goingUp, "page", "pages")}${i.comingOff ? `, take ${i.comingOff} off` : ""}${i.otherChanges ? ` and update ${plural(i.otherChanges, "other file", "other files")}` : ""}${i.detailsChanged ? ", with the course’s new details" : ""}${i.chaptersChanged ? `${i.detailsChanged ? " and" : ", with"} the chapters’ new titles and order` : ""}${front ? `${i.detailsChanged || i.chaptersChanged ? " and" : ", with"} the new front page` : ""}.`
    : ch || course.length ? "Mark pages completed first: only completed pages go up."
    : "Everything completed is already on the website.";
  let drafts = "";
  if (ch && course.length) drafts = ` Drafts: ${plural(ch, "page", "pages")} in chapters, and ${course.join(", ")}.`;
  else if (ch) drafts = ` ${ch === 1 ? "1 page in chapters is a draft" : `${ch} pages in chapters are drafts`}.`;
  else if (course.length) drafts = ` ${course.join(", ")} ${course.length === 1 ? "is a draft" : "are drafts"}.`;
  return what + drafts;
}
