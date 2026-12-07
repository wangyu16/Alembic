/**
 * The section pages' addresses, names, and where the old overview's addresses land (course-map-v3 step 2a). CM2.10–12.
 */
import { describe, expect, it } from "vitest";
import { legacyOverviewTarget, mediaHref, sectionHref, sectionLabel } from "./course-sections";
import { isStudioPath } from "./studio";

describe("[CM2] section pages", () => {
  it("[CM2.10] each section has one address in the studio; a chapter's page is under Chapters; Pictures & media is the assets page", () => {
    expect(sectionHref("c1", "course")).toBe("/workspace/c1/s/course");
    expect(sectionHref("c1", "chapters", "gases")).toBe("/workspace/c1/s/chapters/gases");
    expect(sectionHref("c1", "private/files")).toBe("/workspace/c1/s/private/files");
    expect(mediaHref("c1")).toBe("/workspace/c1/assets");
    for (const s of ["course", "chapters", "semester", "private", "private/pages", "settings", "history"] as const) expect(isStudioPath(sectionHref("c1", s)), s).toBe(true);
    expect(isStudioPath("/workspace/c1/s/chapters/gases")).toBe(true);
  });
  it("[CM2.11] the bar names a section page by the course's own words (its units' name, a chapter's title)", () => {
    expect(sectionLabel("course")).toBe("Course");
    expect(sectionLabel("chapters", "Units")).toBe("Units");
    expect(sectionLabel("chapters/gases", "Chapters", (s) => (s === "gases" ? "Gases" : undefined))).toBe("Chapters › Gases");
    expect(sectionLabel("private/files")).toBe("Private › Files");
    expect(sectionLabel("history")).toBe("History & snapshots");
    expect(sectionLabel("nothing")).toBeUndefined();
  });
  it("[CM2.12] the old overview's tabs and tool panels, by hash or query, land on the section that holds them now; #panel=… stays the studio's", () => {
    expect(legacyOverviewTarget("#options")).toEqual({ section: "settings" });
    expect(legacyOverviewTarget("#course-details")).toEqual({ section: "settings", hash: "course-details" });
    expect(legacyOverviewTarget("#front-page")).toEqual({ section: "settings", hash: "front-page" });
    expect(legacyOverviewTarget("#page-themes")).toEqual({ section: "settings", hash: "page-themes" });
    expect(legacyOverviewTarget("#on-my-computer")).toEqual({ section: "settings", hash: "on-my-computer" });
    expect(legacyOverviewTarget("#snapshots")).toEqual({ section: "history" });
    expect(legacyOverviewTarget("#chapters")).toEqual({ section: "chapters" });
    expect(legacyOverviewTarget("#add-chapters")).toEqual({ section: "chapters", hash: "add-chapters" });
    expect(legacyOverviewTarget("#removed-chapters")).toEqual({ section: "chapters", hash: "removed-chapters" });
    expect(legacyOverviewTarget("#private")).toEqual({ section: "private" });
    expect(legacyOverviewTarget("#instructor-only")).toEqual({ section: "private" });
    expect(legacyOverviewTarget("#this-semester")).toEqual({ section: "semester" });
    expect(legacyOverviewTarget("#course-wide")).toEqual({ section: "course" });
    expect(legacyOverviewTarget("", { o: "1" })).toEqual({ section: "settings" });
    expect(legacyOverviewTarget("", { c: "1" })).toEqual({ section: "chapters" });
    // The hash names the part when both are there (`?o=1#front-page`).
    expect(legacyOverviewTarget("#front-page", { o: "1" })).toEqual({ section: "settings", hash: "front-page" });
    expect(legacyOverviewTarget("#panel=needs-you")).toBeNull();
    expect(legacyOverviewTarget("")).toBeNull();
    expect(legacyOverviewTarget("#something-else")).toBeNull();
  });
});

describe("[CM2b.1] Settings' tabs", () => {
  it("the old anchors land on the right tab; ?tab= is read safely; the address names the tab", async () => {
    const { settingsTabForHash, settingsTabOf, settingsHref, SETTINGS_TABS } = await import("./course-sections");
    expect(SETTINGS_TABS.map((t) => t.label)).toEqual(["Details & licence", "Look", "Website", "Editing", "On your computer"]);
    expect(settingsTabForHash("#course-details")).toBe("details");
    expect(settingsTabForHash("#front-page")).toBe("look");
    expect(settingsTabForHash("#page-themes")).toBe("look");
    expect(settingsTabForHash("#on-my-computer")).toBe("computer");
    expect(settingsTabForHash("#panel=needs-you")).toBeNull();
    expect(settingsTabForHash("#%E0%A4%A")).toBeNull();
    expect(settingsTabOf("look")).toBe("look");
    expect(settingsTabOf("../x")).toBe("details");
    expect(settingsTabOf(undefined)).toBe("details");
    expect(settingsHref("c1", null, "front-page")).toBe("/workspace/c1/s/settings?tab=look#front-page");
    expect(settingsHref("c1", "website")).toBe("/workspace/c1/s/settings?tab=website");
    expect(settingsHref("c1", null, "course-details")).toBe("/workspace/c1/s/settings#course-details");
    // Every old overview anchor that lands on Settings names a part one of its tabs holds.
    for (const h of ["course-details", "front-page", "page-themes", "on-my-computer"]) {
      const to = legacyOverviewTarget(`#${h}`);
      expect(to?.section).toBe("settings");
      expect(settingsTabForHash(to!.hash!), h).not.toBeNull();
    }
  });
});
