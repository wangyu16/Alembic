/**
 * Where the focus goes when a file drive dialog closes (file-drive-v3 §5). Apart from the component so it can be
 * tested without a browser (it only reads `document`).
 */
import type { RefObject } from "react";

/**
 * Focus back after a dialog (file-drive-v3 §5, 2026-12-10 browser check: after Delete's or the make-public question's
 * Keep or confirm, the focus fell to the list). The opening button, found by its key after React has put the page back
 * (a Delete asked of the server first was disabled while it asked, so the focus at the opening was nowhere); still busy,
 * waited for (≤ 60 s); gone: the first fallback there.
 */
export function returnFocus(returnTo: string | undefined, opener: HTMLElement | null, fallback: ReadonlyArray<RefObject<HTMLElement | null>>, until = Date.now() + 60_000, delay = 0): void {
  setTimeout(() => {
    const free = !document.activeElement || document.activeElement === document.body;
    if (!free) return; // the person has put the focus somewhere: it stays there
    const button = (returnTo ? document.querySelector<HTMLElement>(`[data-return-focus="${returnTo}"]`) : null) ?? (opener?.isConnected ? opener : null);
    if (button && !(button as HTMLButtonElement).disabled) { button.focus(); return; }
    if (button && Date.now() < until) { returnFocus(returnTo, opener, fallback, until, 100); return; }
    fallback.map((r) => r.current).find((el) => el?.isConnected)?.focus();
  }, delay);
}
