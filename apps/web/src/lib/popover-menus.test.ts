/** G9 re-check: More stayed open after switching the theme (the clicked icon was redrawn before the click reached the page). */
import { describe, expect, it } from "vitest";
import { CHOOSES, choseMenuItem } from "./popover-menus";

/** A stand-in element: `matches` answers for the selector the menus use; a detached one has no ancestors. */
const el = (chooses: boolean, detached = false) => ({
  matches: (sel: string) => sel === CHOOSES && chooses,
  closest: (sel: string) => (sel === CHOOSES && chooses && !detached ? {} : null),
});

describe("choosing a menu item", () => {
  it("a click on the theme switch's icon, already swapped out of the page, still chooses (its path had the item)", () => {
    const icon = el(false, true);      // the Moon icon React replaced with the Sun before the click reached the document
    const button = el(false);          // the switch itself
    const item = el(true);             // <span data-close> around it, in the menu
    const e = { target: icon as unknown as EventTarget, composedPath: () => [icon, button, item] as unknown as EventTarget[] };
    expect(choseMenuItem(e)).toBe(true);
    // The check before: from the target up, which a detached icon can't do.
    expect((e.target as unknown as { closest: (s: string) => unknown }).closest(CHOOSES)).toBeNull();
  });

  it("a click on something that isn't an item doesn't close the menu", () => {
    const e = { target: el(false) as unknown as EventTarget, composedPath: () => [el(false), el(false)] as unknown as EventTarget[] };
    expect(choseMenuItem(e)).toBe(false);
  });
});
