import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gotoPlaces, matchPlaces, score } from "./goto-places";
import { mediaHref, sectionHref } from "./course-sections";

const id = "p1";

describe("Go to…'s places (course-map-v3 §2)", () => {
  it("lists the course home and every section page with its address, in the panel's order", () => {
    const list = gotoPlaces(id, { semester: true });
    expect(list.map((p) => [p.label, p.href])).toEqual([
      ["Course home and settings", `/workspace/${id}/course`],
      ["Course", sectionHref(id, "course")],
      ["Chapters", sectionHref(id, "chapters")],
      ["This semester", sectionHref(id, "semester")],
      ["Earlier semesters", `${sectionHref(id, "semester")}#terms`],
      ["Pictures & media", mediaHref(id)],
      ["Private", sectionHref(id, "private")],
      ["History & snapshots", sectionHref(id, "history")],
    ]);
  });

  it("This semester only while the course website is on; the type's word for chapters", () => {
    const off = gotoPlaces(id, { semester: false, unitsLabel: "Units" });
    expect(off.map((p) => p.label)).not.toContain("This semester");
    expect(off.find((p) => p.href === sectionHref(id, "chapters"))?.label).toBe("Units");
    expect(matchPlaces(off, "semester")).toEqual([]);
  });

  it("found by typed words, in any order; a name starting with them first; other words find it too", () => {
    const list = gotoPlaces(id, { semester: true });
    expect(matchPlaces(list, "hist")[0]!.label).toBe("History & snapshots");
    expect(matchPlaces(list, "snapshots")[0]!.label).toBe("History & snapshots");
    expect(matchPlaces(list, "media pictures")[0]!.label).toBe("Pictures & media");
    // Settings is on the course home (owner 2026-12-06): no place of its own; its words find the course home.
    expect(list.map((p) => p.label)).not.toContain("Settings");
    expect(matchPlaces(list, "set")[0]!.label).toBe("Course home and settings");
    expect(matchPlaces(list, "licence").map((p) => p.label)).toEqual(["Course home and settings"]);
    for (const w of ["options", "details", "look", "themes", "front page", "editing", "computer"]) expect(matchPlaces(list, w)[0]?.href, w).toBe(`/workspace/${id}/course`);
    expect(matchPlaces(list, "syllabus").map((p) => p.label)).toEqual(["This semester"]);
    expect(matchPlaces(list, "course").map((p) => p.label).slice(0, 2)).toEqual(["Course home and settings", "Course"]);
    expect(matchPlaces(list, "   ")).toEqual([]);
    expect(matchPlaces(list, "zzz")).toEqual([]);
  });

  it("ranks: a matching name ranks with the best pages (4…6); found only by other words, below every page", () => {
    const list = gotoPlaces(id, { semester: true });
    expect(matchPlaces(list, "settings")[0]!.s).toBeGreaterThan(6);
    expect(matchPlaces(list, "licence")[0]!.s).toBeLessThan(4);
    expect(score("History & snapshots", "snap")).toBe(2);
    expect(score("History & snapshots", "hist")).toBe(3);
  });

  it("the palette uses them (and opens a place at its address)", () => {
    const src = readFileSync(join(__dirname, "../app/workspace/[packageId]/(studio)/goto-palette.tsx"), "utf8");
    expect(src).toMatch(/gotoPlaces\(packageId, \{ semester: !!outline\?\.semester/);
    expect(src).toMatch(/matchPlaces\(places, query\)/);
    expect(src).toMatch(/window\.location\.assign\(e\.href\)/);
  });
});
