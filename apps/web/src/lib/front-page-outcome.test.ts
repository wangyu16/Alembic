/**
 * Course options → Front page (owner 2026-11-28): the panel's wiring (owner or deputy, the type's kinds, one
 * setFrontPage operation, the shared config for the preview), its outcome line, and Publish offering a Publish when
 * only the front page changed. Claims FP.4, FP.5, FP.7.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FRONT_PAGE_AFTER_PUBLISH, frontPageOutcomeLine } from "./front-page-outcome";
import { nothingNew, publishSummary, siteView } from "./publish-view";

const course = (f: string) => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/course", f), "utf8");
/** Settings (course-map-v3 step 2a: Course options moved here from the overview, unchanged). */
const settingsPage = () => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/course/course-settings.tsx"), "utf8");

describe("the outcome line under Front page (FP.7)", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  it("[FP.7] on its way; done with History's line and when it shows; refused with the reason; gone after ten minutes", () => {
    expect(frontPageOutcomeLine({ status: "processing", result: null, finished_at: null }, now)).toEqual({ text: "Saving the front page…", tone: "text-muted" });
    expect(frontPageOutcomeLine({ status: "done", result: { summary: "Front page: Cards template; Chapters list study guides and slides" }, finished_at: "2026-11-28T11:59:00Z" }, now))
      .toEqual({ text: "Front page: Cards template; Chapters list study guides and slides. It shows on the website after your next Publish.", tone: "text-ok" });
    expect(frontPageOutcomeLine({ status: "refused", result: { reason: "the front page is already set like that" }, finished_at: "2026-11-28T11:59:00Z" }, now)!.text)
      .toBe("Nothing was saved: the front page is already set like that.");
    expect(frontPageOutcomeLine({ status: "done", result: {}, finished_at: "2026-11-28T11:49:00Z" }, now)).toBeNull();
    expect(FRONT_PAGE_AFTER_PUBLISH).toMatch(/after your next Publish/);
  });
});

describe("the panel's wiring (FP.7)", () => {
  it("[FP.7] owner or deputy only; the shape checked on the server; saved as one setFrontPage operation; nothing else written", () => {
    const actions = course("actions.ts");
    const save = actions.slice(actions.indexOf("export async function saveFrontPageAction"), actions.indexOf("/** The live preview's facts"));
    expect(save).toMatch(/can\(role, "edit\.course-files"\)/);
    expect(save).toMatch(/parseFrontPage\(raw\)/);
    expect(save).toMatch(/queueCourseOp\(packageId, user\.id, \{ op: "setFrontPage", template: fp!\.template, blocks: fp!\.blocks \}, "frontpage"\)/);
    expect(save).not.toMatch(/commit|writeFile|enqueueSync|directDb/);
    const facts = actions.slice(actions.indexOf("export async function frontPagePreviewAction"), actions.indexOf("export async function saveCourseDetailsAction"));
    expect(facts).toMatch(/can\(role, "edit\.course-files"\)/);
    const page = settingsPage();
    // In Course options (owner or deputy), the kinds from the course's type, the stored choice as the panel shows it.
    expect(page).toMatch(/const frontKinds = chapterKinds\(def\);/);
    expect(page).toMatch(/initial=\{frontPageChoice\(def, settings\.options\?\.frontPage\)\}/);
    const panel = course("front-page-panel.tsx");
    // The preview: orz-site's own browser entry, with the shared config (renderFrontPagePreview → frontPageSiteConfig).
    expect(panel).toMatch(/import\("orz-site"\)/);
    expect(panel).toMatch(/renderFrontPagePreview\(/);
    expect(readFileSync(join(__dirname, "front-page-preview.ts"), "utf8")).toMatch(/frontPageSiteConfig\(facts\.def, choice/);
    expect(panel).toMatch(/\(shown once the About page is published\)/);
  });
});

describe("Publish offers a Publish when only the front page changed (FP.5)", () => {
  it("[FP.5] the button is offered once something is on the website, and the line says what Publish does", () => {
    const n = { goingUp: 0, comingOff: 0, otherChanges: 0, onWebsite: 3, siteFailed: false };
    expect(nothingNew(n)).toBe(true);
    expect(nothingNew({ ...n, frontPageChanged: true })).toBe(false);
    expect(nothingNew({ ...n, onWebsite: 0, frontPageChanged: true })).toBe(true);
    const s = { saving: 0, goingUp: 0, comingOff: 0, otherChanges: 0, chapterDrafts: 0, courseDrafts: [], onWebsite: 3 };
    expect(publishSummary({ ...s, frontPageChanged: true })).toBe("Publish will update the website’s front page.");
    expect(publishSummary({ ...s, detailsChanged: true, frontPageChanged: true })).toBe("Publish will update the course’s details on Discover, its public page and its website, and its front page.");
    expect(publishSummary({ ...s, goingUp: 2, frontPageChanged: true })).toBe("Publish will put up 2 pages, with the new front page.");
    // As before without it.
    expect(publishSummary({ ...s, detailsChanged: true })).toBe("Publish will update the course’s details on Discover, its public page and its website.");
    expect(publishSummary({ ...s, chaptersChanged: true })).toBe("Publish will update the chapters’ titles and order on the website.");
  });
  it("[FP.5] a front page the website couldn't use is said on Publish (the simple list was built)", () => {
    const v = siteView({ status: "site-built", results: { site: { url: "https://x.github.io/y/", frontPageFallback: true } } });
    expect(v).toMatchObject({ kind: "live", frontPageFallback: true });
    expect(siteView({ status: "site-built", results: { site: { url: "https://x.github.io/y/" } } })).not.toHaveProperty("frontPageFallback");
  });
});
