"use client";
/**
 * Installing Alembic as an app (Door F, offline-v3.md "The installed app"): the browser's own install prompt where it
 * exists (Chrome, Edge, Android), short steps on an iPhone or iPad (and Safari on a Mac). Offered in one plain place,
 * "Install as an app" (the courses home's account links and the course's More menu), and once, gently, on the courses
 * home from the third day. The rules are lib/app-install/install.ts.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { answered, dayOf, installSteps, installWay, isIos, noteVisit, readSuggest, shouldSuggest, SUGGEST_KEY, whyNoInstall, type InstallWay } from "@/lib/app-install/install";
import { ensurePersistentStorage } from "@/lib/persist-storage";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/* ---------- One store per page: the browser's prompt, kept from the moment it comes ---------- */

let deferred: InstallPromptEvent | null = null;
/** The one-time suggestion is on screen: the account link steps aside meanwhile (hands-on check: two stacked offers). */
let suggesting = false;
const setSuggesting = (on: boolean) => { if (suggesting !== on) { suggesting = on; emit(); } };
function useSuggesting(): boolean {
  return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, () => suggesting, () => false);
}
const listeners = new Set<() => void>();
const noop = () => () => {};
const emit = () => listeners.forEach((f) => f());
/** Ask the browser to keep Alembic's storage, once more now that it is an app; a refusal is said by the calm note. */
export async function askToKeepStorageAsApp(): Promise<void> {
  await ensurePersistentStorage(undefined, undefined, { askAgain: true });
}

function suggestDone(): void {
  try { localStorage.setItem(SUGGEST_KEY, JSON.stringify(answered(readSuggest(localStorage.getItem(SUGGEST_KEY))))); } catch { /* storage off */ }
}

// Listened for as soon as this file loads (before any component mounts): the browser offers its prompt once per page.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // Alembic offers it in its own place, not a bar over the page
    deferred = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    suggestDone();
    emit();
    void askToKeepStorageAsApp();
  });
}

export function runningAsApp(): boolean {
  if (typeof window === "undefined") return false;
  const ios = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return ios || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

let cached: { way: InstallWay; ipad: boolean } = { way: "none", ipad: false };
function snapshot(): { way: InstallWay; ipad: boolean } {
  const f = { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints ?? 0, standalone: runningAsApp(), promptReady: deferred !== null };
  const way = installWay(f);
  const ipad = way === "ios-steps" && !/iPhone|iPod/.test(f.userAgent) && isIos(f);
  if (way !== cached.way || ipad !== cached.ipad) cached = { way, ipad };
  return cached;
}
const NONE = { way: "none" as InstallWay, ipad: false };

/** How this browser installs Alembic; "none" on the server and where nothing can be offered. */
export function useInstallWay(): { way: InstallWay; ipad: boolean } {
  return useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, snapshot, () => NONE);
}

/** The browser's prompt. "failed": it couldn't be shown (the button then shows the browser-menu steps instead). */
async function promptInstall(): Promise<"accepted" | "dismissed" | "failed"> {
  const e = deferred;
  if (!e) return "failed";
  deferred = null; // a prompt can be shown once
  emit();
  try {
    await e.prompt();
    const choice = await Promise.race([e.userChoice, new Promise<null>((r) => setTimeout(() => r(null), 60_000))]);
    return choice ? choice.outcome : "failed";
  } catch {
    return "failed";
  }
}

/* ---------- The steps (iPhone, iPad, Safari on a Mac) ---------- */

function StepsDialog({ way, ipad, onClose }: { way: InstallWay; ipad: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const steps = installSteps(way, ipad);
  return createPortal(
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}
      className="panel m-auto w-[min(26rem,calc(100vw-2rem))] p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="install-steps" aria-labelledby="install-steps-title">
      <div className="p-5">
        <h2 id="install-steps-title" className="font-serif text-xl text-ink">Install Alembic as an app</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-ink">
          {steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
        <div className="mt-4 flex justify-end">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => ref.current?.close()}>OK</button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

/**
 * "Install as an app": nothing when it can't be offered (already the app, or a browser without a way). `look`: a menu
 * row (the course's More menu), a link (the courses home's account links) or the suggestion's button. `onDone` runs
 * once the person chose.
 */
export function InstallAppButton({ look, onDone }: { look: "menu" | "link" | "primary"; onDone?: () => void }) {
  const { way, ipad } = useInstallWay();
  // The steps shown, and which (the prompt that couldn't open falls back to the browser's own menu): every click shows
  // something (hands-on re-check 2026-11-12: a click that showed nothing).
  const [steps, setSteps] = useState<InstallWay | null>(null);
  // The browser's own install prompt is open: the button waits and can't open it twice (UI-1).
  const [busy, setBusy] = useState(false);
  const suggestionShown = useSuggesting();
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  // Where install would be offered but this browser has no way (and this isn't the app already): one short line says
  // so, rather than the place being silently empty (blind read 2026-11-15).
  if (way === "none" && !steps && look !== "primary" && mounted && !runningAsApp()) {
    return (
      <p className={look === "menu" ? "px-2 py-1.5 text-xs text-muted" : "py-1 text-xs text-muted"} data-testid="install-unavailable">
        {/* Said plainly when this browser can't install apps at all, with what to do (blind read 2). */}
        {whyNoInstall({ userAgent: navigator.userAgent, standalone: false }) === "cannot"
          ? "Install as an app: this browser can’t install apps. To install Alembic, open it in Chrome or Edge, or in Safari on an iPhone, iPad or Mac. Alembic works the same here."
          : "Install as an app: this browser doesn’t offer it right now (it may be installed already). Alembic works the same here."}
      </p>
    );
  }
  if ((way === "none" || (look === "link" && suggestionShown)) && !steps) return null;
  const click = async () => {
    if (way === "prompt") {
      setBusy(true);
      const r = await promptInstall().finally(() => setBusy(false));
      if (r === "failed") { setSteps("menu-steps"); return; }
      suggestDone();
      onDone?.();
    } else {
      setSteps(way);
    }
  };
  const cls = look === "menu" ? "w-full rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated"
    : look === "primary" ? "btn btn-primary btn-sm"
    : "inline-block py-1 underline";
  return (
    <>
      <button type="button" className={cls} onClick={() => void click()} disabled={busy} aria-busy={busy} data-testid="install-app" {...(look === "menu" ? { "data-close": "" } : {})}>{busy ? "Installing…" : "Install as an app"}</button>
      {steps ? <StepsDialog way={steps} ipad={ipad} onClose={() => { setSteps(null); suggestDone(); onDone?.(); }} /> : null}
    </>
  );
}

/**
 * The gentle one-time suggestion on the courses home, from the third day Alembic is used in this browser, only where
 * installing is possible. Install or Not now, and it never comes back (the account link stays).
 */
export function InstallSuggestion() {
  const { way } = useInstallWay();
  const [state, setState] = useState<ReturnType<typeof readSuggest> | null>(null);
  useEffect(() => {
    try {
      const next = noteVisit(readSuggest(localStorage.getItem(SUGGEST_KEY)), dayOf(new Date()));
      localStorage.setItem(SUGGEST_KEY, JSON.stringify(next));
      setState(next);
    } catch { /* storage off: never suggested */ }
  }, []);
  const showing = Boolean(state && shouldSuggest(state, way));
  useEffect(() => { setSuggesting(showing); return () => setSuggesting(false); }, [showing]);
  if (!state || !showing) return null;
  const close = () => { suggestDone(); setState(answered(state)); };
  return (
    <section className="notice flex flex-col gap-2 text-sm sm:flex-row sm:items-center sm:justify-between" data-testid="install-suggestion" aria-label="Install Alembic">
      <p className="text-ink">Install Alembic as an app? It opens like any other app, and the courses kept on this device open even without a connection.</p>
      <div className="flex shrink-0 items-center gap-2">
        <InstallAppButton look="primary" onDone={close} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={close}>Not now</button>
      </div>
    </section>
  );
}
