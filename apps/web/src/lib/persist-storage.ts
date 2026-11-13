/**
 * Door F, stage 1 (design §7.7): ask the browser once to keep what Alembic stores on this device (the changes kept
 * while offline) instead of clearing it after some days unused. The answer is remembered for this browser.
 */
export type PersistAnswer = "persisted" | "refused" | "unsupported";

const KEY = "alembic.storage.persist";

/**
 * `askAgain`: ask even after an earlier refusal. Used once when Alembic is installed as an app (Door F, offline-v3.md
 * "The installed app"): browsers that refuse a web page often agree for an installed app (Chrome grants it to installed
 * apps; Safari keeps a Home Screen app's storage).
 */
export async function ensurePersistentStorage(nav: Pick<Navigator, "storage"> | undefined = typeof navigator === "undefined" ? undefined : navigator, store: Pick<Storage, "getItem" | "setItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage, opts: { askAgain?: boolean } = {}): Promise<PersistAnswer> {
  const s = nav?.storage;
  if (!s || typeof s.persist !== "function" || typeof s.persisted !== "function") return "unsupported";
  try {
    if (await s.persisted()) { store?.setItem(KEY, "persisted"); return "persisted"; }
    // Asked once; a browser that refused (Safari often does until the app is on the home screen) isn't asked again.
    if (store?.getItem(KEY) === "refused" && !opts.askAgain) return "refused";
    const ok = await s.persist();
    store?.setItem(KEY, ok ? "persisted" : "refused");
    return ok ? "persisted" : "refused";
  } catch {
    return "unsupported";
  }
}
