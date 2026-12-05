import { describe, expect, it } from "vitest";
import { aboutPath, assetOfAbout, readAbout, writeAbout } from "./asset-about";

describe("an asset's description (contract draft 12)", () => {
  it("lives beside its asset", () => {
    expect(aboutPath("assets/u/a.png")).toBe("assets/u/a.png.about.json");
    expect(assetOfAbout("assets/u/a.png.about.json")).toBe("assets/u/a.png");
  });
  it("round-trips its fields in a fixed order, trimmed and bounded, keeping unknown fields", () => {
    const text = writeAbout({ topic: " gas laws ", title: "Barometer", shows: "x".repeat(3000) }, { rightsEvidence: "ok" });
    const parsed = JSON.parse(text);
    expect(Object.keys(parsed)).toEqual(["schema", "title", "shows", "topic", "rightsEvidence"]);
    expect(parsed.shows.length).toBe(2000);
    expect(readAbout(text)).toEqual({ about: { title: "Barometer", shows: "x".repeat(2000), topic: "gas laws" }, rest: { rightsEvidence: "ok" } });
  });
  it("treats a missing file as empty and a broken one as unreadable (never as empty)", () => {
    expect(readAbout(null)).toEqual({ about: {}, rest: {} });
    expect(readAbout("{not json")).toBeNull();
    expect(readAbout("[1,2]")).toBeNull();
    expect(readAbout(JSON.stringify({ title: 5, subject: "Chemistry" }))).toEqual({ about: { subject: "Chemistry" }, rest: {} });
  });
});
