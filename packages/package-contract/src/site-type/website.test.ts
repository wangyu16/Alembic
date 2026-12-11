import { describe, expect, it } from "vitest";
import { isListed, isOnWebsite, parseSiteType, siteType } from ".";

const def = (mark: (d: any) => void) => { const d = JSON.parse(JSON.stringify(siteType("oer-course@1").definition)); mark(d); const r = parseSiteType(d); if (!r.ok) throw new Error(r.problems.join("; ")); return r.def; };

describe("documents the website does not list (contract draft 19: website:false = public, not listed)", () => {
  it("a document type marked website:false is not listed, unit and course-wide alike; everything else is", () => {
    const d = def((x) => {
      for (const doc of x.documents) if (doc.id === "concept-map" || doc.id === "course-map") doc.website = false;
      x.website.unitLinks = x.website.unitLinks.filter((id: string) => id !== "concept-map" && id !== "assessment-guide");
      x.website.front = x.website.front.filter((e: any) => e.doc !== "course-map");
    });
    const cm = d.documents.find((x) => x.id === "concept-map")!.path.replace("{unit}", "gases");
    const course = d.documents.find((x) => x.id === "course-map")!.path;
    const guide = d.documents.find((x) => x.id === "study-guide")!.path.replace("{unit}", "gases");
    expect(isOnWebsite(cm, d)).toBe(false);
    expect(isOnWebsite(course, d)).toBe(false);
    expect(isOnWebsite(guide, d)).toBe(true);
    expect(isOnWebsite("assets/gases/x.png", d)).toBe(true);
    // The draft-19 name is the same rule.
    expect(isListed(cm, d)).toBe(false);
    expect(isListed(guide, d)).toBe(true);
    expect(isListed).toBe(isOnWebsite);
  });
  it("refuses a definition that links a document it keeps off", () => {
    const d = JSON.parse(JSON.stringify(siteType("oer-course@1").definition));
    for (const doc of d.documents) if (doc.id === "concept-map") doc.website = false;
    if (!d.website.unitLinks.includes("concept-map")) d.website.unitLinks.push("concept-map");
    const r = parseSiteType(d);
    expect(r.ok ? [] : r.problems).toContain('document "concept-map" is kept off the website, so the website can\'t link it');
  });
});
