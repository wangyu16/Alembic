/**
 * A new version of Alembic deployed while a page (or the installed app) is open (Door F, offline-v3.md "Updating
 * the app"). Pure: when to ask the site which version it runs, when the gentle notice may show, and reloading without
 * losing what isn't in the course yet. The browser glue is components/app-updates.tsx.
 */

/** This build's own stamp (next.config.ts sets it; the same value the site reports at /api/app-version). */
export const THIS_BUILD = process.env.NEXT_PUBLIC_ALEMBIC_BUILD ?? "";

/** Ask the site at most this often while the page is in view, and not again sooner on a return to it. */
export const CHECK_EVERY_MS = 10 * 60_000;
export const CHECK_AT_MOST_MS = 60_000;
/** The notice waits until no key has been pressed for this long (it never appears mid-sentence). */
export const QUIET_MS = 5_000;
/** Reloading waits at most this long for open editors to send or keep what they hold. */
export const SEND_BEFORE_RELOAD_MS = 4_000;

/** The site runs a different build than this page: a new version is ready. Unknown on either side: no. */
export function newVersionReady(mine: string, site: unknown): boolean {
  return typeof site === "string" && site.length > 0 && mine.length > 0 && site !== mine;
}

/**
 * Ask now? `reason`: "timer" (every CHECK_EVERY_MS), "shown" (the page came back into view) or "online" (the
 * connection came back). Never while hidden or offline, and never twice within CHECK_AT_MOST_MS.
 */
export function shouldCheck(o: { reason: "timer" | "shown" | "online"; lastCheckAt: number; now: number; visible: boolean; online: boolean }): boolean {
  if (!o.visible || !o.online) return false;
  const since = o.now - o.lastCheckAt;
  return o.reason === "timer" ? since >= CHECK_EVERY_MS : since >= CHECK_AT_MOST_MS;
}

/**
 * May the notice appear now? Only once a new version is ready and the person hasn't typed for QUIET_MS. Once shown it
 * stays where it is (the caller keeps it); it never takes the keyboard's focus and never reloads by itself.
 */
export function noticeMayShow(o: { ready: boolean; lastTypedAt: number; now: number }): boolean {
  return o.ready && o.now - o.lastTypedAt >= QUIET_MS;
}

/**
 * Reload into the new version, nothing lost: every open editor is asked to send what it holds (the same request as
 * signing out; what can't be sent stays kept on this device and the editor resumes it after the reload), for
 * SEND_BEFORE_RELOAD_MS at most, then the page reloads.
 */
export async function reloadSafely(d: {
  /** Ask open editors to send now; each hands its sending to `wait`. */
  askEditorsToSend(wait: (p: Promise<unknown>) => void): void;
  /** Lets an open editor skip the browser's "Leave site?" for this reload (the text is kept on this device). */
  markReloading(): void;
  reload(): void;
  /** Typed just now: the last keystroke's keeping on this device (which first checks who is signed in, ≤ 1.5 s) finishes first. */
  typedRecently?: boolean;
  /**
   * When a key was last pressed, read again after the wait (audit 1 LOW: typing after clicking Reload): a keystroke's
   * keeping that began after the click is also let finish, and the editors asked again (a few rounds at most).
   */
  typedAt?(): number;
  now?(): number;
  sleep?(ms: number): Promise<void>;
}): Promise<void> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? (() => Date.now());
  if (d.typedRecently) await sleep(KEEP_SETTLE_MS);
  const askAndWait = async () => {
    const waits: Promise<unknown>[] = [];
    try { d.askEditorsToSend((p) => waits.push(p.catch(() => undefined))); } catch { /* reload anyway: kept text is on the device */ }
    await Promise.race([Promise.all(waits), sleep(SEND_BEFORE_RELOAD_MS)]);
  };
  await askAndWait();
  for (let round = 0; round < MAX_TYPING_ROUNDS && d.typedAt && now() - d.typedAt() < KEEP_SETTLE_MS; round++) {
    await sleep(KEEP_SETTLE_MS);
    await askAndWait();
  }
  d.markReloading();
  d.reload();
}

/** Typing on after Reload was clicked holds the reload back this many times at most. */
export const MAX_TYPING_ROUNDS = 3;

/** How long the last keystroke's keeping on this device may take (the editor's who-is-signed-in check is ≤ 1.5 s). */
export const KEEP_SETTLE_MS = 1_600;
