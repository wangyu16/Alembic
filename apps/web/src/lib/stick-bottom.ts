/**
 * A conversation's scrolling box keeps its newest line in view while the person is there (third blind check, §22.6 #6:
 * reopening the panel mid-reply showed the conversation from its top). Pure enough to test without a browser: the box
 * is anything with the three scroll numbers, and the watcher is passed in.
 */
export interface ScrollBox { scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number }

/** Within this many pixels of the end counts as "at the newest line". */
export const NEAR_BOTTOM_PX = 60;

export const nearBottom = (el: ScrollBox): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;

export function toBottom(el: ScrollBox): void { el.scrollTop = el.scrollHeight; }

type Watch = (el: never, onChange: () => void) => () => void;
/** The browser's watcher: any change inside the box (a block drawn, text streamed, a reply's rendered Markdown). */
const domWatch = ((el: Node, onChange: () => void) => {
  if (typeof MutationObserver === "undefined") return () => {};
  const mo = new MutationObserver(onChange);
  mo.observe(el, { childList: true, subtree: true, characterData: true });
  return () => mo.disconnect();
}) as Watch;

/**
 * Go to the newest line now, and again whenever the content changes while `follow()` says the person is still there
 * (they scrolled up: it stays where they are). Returns the stop.
 */
export function followBottom<T extends ScrollBox>(el: T, follow: () => boolean, watch: (el: T, onChange: () => void) => () => void = domWatch as never): () => void {
  if (follow()) toBottom(el);
  return watch(el, () => { if (follow()) toBottom(el); });
}
