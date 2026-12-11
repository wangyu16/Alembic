/**
 * Menus and panels that drop down (`<details data-popover>`: the studio's More menu, Share…, a page's status) behave
 * like menus: a click elsewhere (also into the editor, which takes the focus away from this window), Esc, or choosing
 * an item closes them; opening one closes the other.
 */
import { useEffect } from "react";

/** A click on one of these inside a drop-down chooses it: the drop-down closes. */
export const CHOOSES = "details[data-popover] a, details[data-popover] [data-close]";

/** Close every open drop-down except the one holding `inside`. */
export function closePopovers(inside?: Node | null): void {
  document.querySelectorAll<HTMLDetailsElement>("details[data-popover][open]").forEach((d) => { if (!inside || !d.contains(inside)) d.open = false; });
}

/**
 * Did this click choose a drop-down's item? Read from the event's path as it was when the click began: the item may
 * have redrawn itself by the time the click reaches the document (the theme switch swaps its icon, so the clicked
 * icon is no longer in the page and has no menu around it; G9 re-check: More stayed open after switching the theme).
 */
export function choseMenuItem(e: Pick<Event, "composedPath" | "target">): boolean {
  const path = typeof e.composedPath === "function" ? e.composedPath() : [];
  const at = path.length ? path : [e.target];
  return at.some((t) => !!t && typeof (t as Element).matches === "function" && (t as Element).matches(CHOOSES));
}

/** The menus' behaviour for the whole page (installed once, by the studio). */
export function usePopoverMenus(): void {
  useEffect(() => {
    const down = (e: PointerEvent) => closePopovers(e.target as Node);
    const blur = () => closePopovers();
    const click = (e: MouseEvent) => { if (choseMenuItem(e)) closePopovers(); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const d = document.querySelector<HTMLDetailsElement>("details[data-popover][open]");
      if (!d) return;
      e.stopPropagation();
      closePopovers();
      d.querySelector<HTMLElement>("summary")?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("click", click);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("click", click);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
}
