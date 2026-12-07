/**
 * The course's details in Course options (owner 2026-11-26): the editor's wiring (owner or deputy, the type's fields,
 * the server-side check, one course operation), its outcome line, and Publish offering a Publish when only the details
 * changed. Claims CD.6–CD.8.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DETAILS_AFTER_PUBLISH, DETAILS_SAVE_HINT, detailsOutcomeLine } from "./details-outcome";
import { detailsChangedSincePublish, nothingNew, publishSummary } from "./publish-view";

const course = (f: string) => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/course", f), "utf8");
/** Settings (course-map-v3 step 2a: Course options moved here from the overview, unchanged). */
const settingsPage = () => readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/course/course-settings.tsx"), "utf8");

describe("the outcome line under Course details (CD.6)", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  it("[CD.6] on its way; done with History's line and when it shows; refused with the reason; gone after ten minutes", () => {
    expect(detailsOutcomeLine({ status: "queued", result: null, finished_at: null }, now)).toEqual({ text: "Saving the course details…", tone: "text-muted" });
    expect(detailsOutcomeLine({ status: "done", result: { summary: "Course details updated (description)" }, finished_at: "2026-11-26T11:59:00Z" }, now))
      .toEqual({ text: "Course details updated (description). Shows on Discover after your next Publish.", tone: "text-ok" });
    expect(detailsOutcomeLine({ status: "refused", result: { reason: "the course details are already as given" }, finished_at: "2026-11-26T11:59:00Z" }, now)!.text)
      .toBe("Nothing was saved: the course details are already as given.");
    expect(detailsOutcomeLine({ status: "done", result: {}, finished_at: "2026-11-26T11:49:00Z" }, now)).toBeNull();
    expect(detailsOutcomeLine(null, now)).toBeNull();
    expect(DETAILS_SAVE_HINT).toBe("Shows on Discover after your next Publish.");
    expect(DETAILS_AFTER_PUBLISH).toMatch(/after your next Publish/);
  });
});

describe("the editor's wiring (CD.7)", () => {
  it("[CD.7] owner or deputy only; fields from the type (detailFields), checked on the server (checkCourseDetails), saved as one setCourseDetails operation", () => {
    const actions = course("actions.ts");
    const save = actions.slice(actions.indexOf("export async function saveCourseDetailsAction"), actions.indexOf("/** The course-website add-on"));
    expect(save).toMatch(/can\(role, "edit\.course-files"\)/);
    expect(save).toMatch(/checkCourseDetails\(def, given, was\)/);
    expect(save).toMatch(/queueCourseOp\(packageId, user\.id, \{ op: "setCourseDetails", details: changed \}, "details"\)/);
    // No second write path: the only write is the queued course operation.
    expect(save).not.toMatch(/commit|writeFile|enqueueSync|directDb/);
    const page = settingsPage();
    // Settings → Details & licence (step 2b): everyone sees the details; only the owner or deputy gets the form.
    // (step 3: a detail taken from a page, once switched, is shown read-only instead of in the form)
    expect(page).toMatch(/const detailRows = detailFields\(def, details\)(?:\.filter\(\(d\) => !fromPage\.has\(d\.id\)\))?;/);
    expect(page).toMatch(/mayLead \? <CourseDetailsForm fields=\{detailRows\}/);
    expect(page).toMatch(/hint=\{DETAILS_SAVE_HINT\}/);
    const form = course("course-details-form.tsx");
    expect(form).toMatch(/name=\{`was:\$\{f\.id\}`\}/);
    expect(form).toMatch(/f\.type === "text" \?/);
  });
});

describe("Publish offers a Publish when only the details changed (CD.8)", () => {
  const working = { title: "Chem", details: { description: "New.", subject: "Chemistry" } };
  it("[CD.8] compared with what the last Publish put up: title and details, order and empty values aside", () => {
    expect(detailsChangedSincePublish(working, { title: "Chem", details: { subject: "Chemistry", description: "New." } })).toBe(false);
    expect(detailsChangedSincePublish(working, { title: "Chem", details: { description: "Old.", subject: "Chemistry" } })).toBe(true);
    expect(detailsChangedSincePublish(working, { title: "Chem", details: { description: "New.", subject: "Chemistry", level: "" } })).toBe(false);
    expect(detailsChangedSincePublish({ title: "Chem" }, { title: "Chem", details: { description: "Old." } })).toBe(true);
    expect(detailsChangedSincePublish(working, { title: "Chemistry", details: working.details })).toBe(true);
    // A run recorded before the public settings were kept: changed when there are details to show; unknown: nothing claimed.
    expect(detailsChangedSincePublish(working, null)).toBe(true);
    expect(detailsChangedSincePublish({ title: "Chem" }, null)).toBe(false);
    expect(detailsChangedSincePublish(working, undefined)).toBe(false);
  });
  it("[CD.8] the button is offered once something is on the website, and the line says what Publish does", () => {
    const n = { goingUp: 0, comingOff: 0, otherChanges: 0, onWebsite: 3, siteFailed: false };
    expect(nothingNew(n)).toBe(true);
    expect(nothingNew({ ...n, detailsChanged: true })).toBe(false);
    expect(nothingNew({ ...n, onWebsite: 0, detailsChanged: true })).toBe(true);
    const s = { saving: 0, goingUp: 0, comingOff: 0, otherChanges: 0, chapterDrafts: 0, courseDrafts: [], onWebsite: 3 };
    expect(publishSummary({ ...s, detailsChanged: true })).toBe("Publish will update the course's details on Discover, its public page and its website.");
    expect(publishSummary({ ...s, goingUp: 2, detailsChanged: true })).toBe("Publish will put up 2 pages, with the course's new details.");
    expect(publishSummary({ ...s, goingUp: 2 })).toBe("Publish will put up 2 pages.");
  });
});
