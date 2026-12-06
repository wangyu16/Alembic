import { describe, expect, it } from "vitest";
import { clearGotoSession, noteLivePage, noteSavedPage, withNewest, type GotoIndex } from "./goto-live";

const c1 = { packageId: "c1", person: "u1" };
const c2 = { packageId: "c2", person: "u1" };

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
};
const INDEX: GotoIndex = [
  { path: "study-guide/gases.md", title: "Gases", sections: ["Pressure"] },
  { path: "slides/gases.slides.md", title: "Gases", sections: ["Objectives"] },
];

describe("Go to… with the newest headings (2026-11-12: a heading saved moments ago was not found)", () => {
  it("lists the open page as it is on screen, and forgets it once closed", () => {
    noteLivePage(c1, "study-guide/gases.md", "# Gases\n\n## Pressure\n\n## Partial pressure, typed just now\n");
    const got = withNewest(c1, INDEX, 1000, 2000, memory());
    expect(got?.find((p) => p.path === "study-guide/gases.md")?.sections).toEqual(["Pressure", "Partial pressure, typed just now"]);
    expect(withNewest(c2, INDEX, 1000, 2000, memory())).toBe(INDEX); // another course: untouched
    noteLivePage(c1, "study-guide/gases.md", null);
    expect(withNewest(c1, INDEX, 1000, 2000, memory())).toBe(INDEX);
  });

  it("lists a page saved since the index was read, also after a reload (kept for the session)", () => {
    const store = memory();
    noteSavedPage(c1, "slides/gases.slides.md", "{{nyml\ntitle: Gases\n}}\n\n## Objectives\n\n## $E = mc^2$\n", 5000, store);
    const got = withNewest(c1, INDEX, 4000, 6000, store);
    expect(got?.find((p) => p.path === "slides/gases.slides.md")?.sections).toEqual(["Objectives", "E = mc²"]);
    // An index read well after the save has it already: the index wins.
    expect(withNewest(c1, INDEX, 5000 + 3 * 60_000, 5000 + 3 * 60_000, store)).toBe(INDEX);
  });

  it("adds a page that is new since the index", () => {
    const store = memory();
    noteSavedPage(c1, "practice/new.md", "# New practice\n\n## First\n", 5000, store);
    const got = withNewest(c1, INDEX, 4000, 6000, store);
    expect(got?.at(-1)).toEqual({ path: "practice/new.md", title: "New practice", sections: ["First"] });
  });

  it("drops what was saved long ago", () => {
    const store = memory();
    noteSavedPage(c1, "practice/new.md", "# New\n\n## First\n", 5000, store);
    expect(withNewest(c1, INDEX, 4000, 5000 + 31 * 60_000, store)).toBe(INDEX);
  });

  it("is one person's: another person in the same tab sees none of it, and sign-out clears it all", () => {
    const store = memory();
    store.setItem("alembic.goto.v3.u1.c1", "{}");
    store.setItem("alembic.other", "kept");
    noteSavedPage(c1, "private/key.md", "# Key\n\n## Answer\n", 5000, store);
    noteLivePage(c1, "private/key.md", "# Key\n\n## Answer\n");
    expect(withNewest({ packageId: "c1", person: "u2" }, INDEX, 4000, 6000, store)).toBe(INDEX);
    clearGotoSession(store);
    expect(store.getItem("alembic.goto.v3.u1.c1")).toBeNull();
    expect(store.getItem("alembic.other")).toBe("kept");
    expect(withNewest(c1, INDEX, 4000, 6000, store)).toBe(INDEX);
  });
});
