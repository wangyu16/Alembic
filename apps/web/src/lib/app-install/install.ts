/**
 * Installing Alembic as an app (Door F, offline-v3.md "The installed app"). Pure: what this browser can offer, and
 * when the gentle one-time suggestion shows. The browser glue is components/app-install.tsx.
 */

/** The installed app's colour: the dark canvas (globals.css `--canvas`), also its splash screen. */
export const APP_BACKGROUND = "#0c0e16";

/** What installing looks like in this browser. */
export type InstallWay =
  /** The browser's own install prompt (Chrome, Edge, Android): one click. */
  | "prompt"
  /** iPhone or iPad: Share, then Add to Home Screen (no prompt exists there). */
  | "ios-steps"
  /** Safari on a Mac (17 and later): File, then Add to Dock. */
  | "mac-safari-steps"
  /** An iPhone or iPad page open inside another app (Gmail, Instagram, …): only Safari (or a real browser) installs. */
  | "ios-open-in-browser"
  /** The browser's prompt was offered but didn't open: its own menu installs (Install Alembic / Add to Home screen). */
  | "menu-steps"
  /** Already installed and running as the app, or nothing to offer in this browser (Firefox on a computer). */
  | "none";

export interface BrowserFacts {
  userAgent: string;
  /** navigator.maxTouchPoints: an iPad says "Macintosh" but has touch. */
  maxTouchPoints: number;
  /** Running as the installed app (display-mode: standalone, or iOS's navigator.standalone). */
  standalone: boolean;
  /** The browser has offered its install prompt (beforeinstallprompt arrived and is unused). */
  promptReady: boolean;
}

export function isIos(f: Pick<BrowserFacts, "userAgent" | "maxTouchPoints">): boolean {
  return /iPhone|iPad|iPod/.test(f.userAgent) || (/Macintosh/.test(f.userAgent) && f.maxTouchPoints > 1);
}

/**
 * A page shown inside another app on an iPhone or iPad (its own web view: Gmail, Instagram, Facebook, the Google app,
 * …), where Add to Home Screen isn't offered. Real browsers there name themselves (Safari's "Safari/", CriOS, FxiOS,
 * EdgiOS); a web view usually doesn't, or names its app.
 */
export function isIosInAppView(f: Pick<BrowserFacts, "userAgent" | "maxTouchPoints">): boolean {
  if (!isIos(f)) return false;
  if (/FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Line\/|MicroMessenger|Twitter|Snapchat|Pinterest|GSA\/|GoogleApp/.test(f.userAgent)) return true;
  return !/Safari\//.test(f.userAgent);
}

function isMacSafari(f: Pick<BrowserFacts, "userAgent" | "maxTouchPoints">): boolean {
  if (!/Macintosh/.test(f.userAgent) || f.maxTouchPoints > 1) return false;
  if (!/Safari\//.test(f.userAgent) || /Chrome|Chromium|CriOS|Edg\/|OPR\/|Firefox|FxiOS/.test(f.userAgent)) return false;
  const v = /Version\/(\d+)/.exec(f.userAgent);
  return v !== null && Number(v[1]) >= 17;
}

/** How this browser installs Alembic, if at all. */
export function installWay(f: BrowserFacts): InstallWay {
  if (f.standalone) return "none";
  // An iPhone or iPad never has a working install prompt: its steps come first, even if the browser announced one
  // (hands-on re-check 2026-11-12: Chrome with an iPhone's identity announced its prompt, which then showed nothing).
  if (isIosInAppView(f)) return "ios-open-in-browser";
  if (isIos(f)) return "ios-steps";
  if (f.promptReady) return "prompt";
  if (isMacSafari(f)) return "mac-safari-steps";
  return "none";
}

/**
 * Where nothing can be offered ("none"), why (blind read 2): "cannot" when this browser can't install web apps at all
 * (Firefox or another non-Chromium browser on a computer, Safari before 17 on a Mac), "maybe-installed" where it can but
 * has no prompt right now (a Chromium browser: usually Alembic is installed already, or was just declined); "app" when
 * this is the installed app.
 */
export function whyNoInstall(f: Pick<BrowserFacts, "userAgent" | "standalone">): "app" | "cannot" | "maybe-installed" {
  if (f.standalone) return "app";
  const ua = f.userAgent;
  // Chromium browsers (Chrome, Edge, Opera, Brave, Samsung Internet) and Firefox on Android can install.
  if (/Chrome\/|Chromium\/|Edg\/|OPR\/|SamsungBrowser\//.test(ua) && !/Firefox\//.test(ua)) return "maybe-installed";
  if (/Android/.test(ua)) return "maybe-installed";
  return "cannot";
}

/** The steps where the browser has no prompt: short, plain, in order. */
export function installSteps(way: InstallWay, ipad = false): string[] {
  if (way === "ios-steps") {
    return [
      `Tap the Share button (the square with an arrow) ${ipad ? "at the top of the screen" : "at the bottom of the screen"}.`,
      "Choose Add to Home Screen, then Add.",
      "Open Alembic from your Home Screen and sign in. While you're online, open the courses you want with you; they are kept there to work on offline.",
    ];
  }
  if (way === "ios-open-in-browser") {
    return [
      "This page is open inside another app, which can't install Alembic.",
      "Open it in Safari: tap the app's ⋯ or Share button, then Open in Safari (or Open in browser).",
      "In Safari, tap Share, then Add to Home Screen.",
    ];
  }
  if (way === "menu-steps") {
    return [
      "Your browser didn't open its install window. Open the browser's menu (⋮ or …).",
      "Choose Install Alembic (on a phone: Add to Home screen).",
    ];
  }
  if (way === "mac-safari-steps") {
    return [
      "In Safari's File menu, choose Add to Dock, then Add.",
      "Open Alembic from the Dock and sign in. While you're online, open the courses you want with you; they are kept there to work on offline.",
    ];
  }
  return [];
}

/* ---------- The gentle one-time suggestion ---------- */

export const SUGGEST_KEY = "alembic.install.suggest";
/** The suggestion shows on the courses home from the third day Alembic is used in this browser. */
export const SUGGEST_AFTER_DAYS = 3;

export interface SuggestState {
  /** Distinct days the courses home was opened in this browser. */
  days: number;
  /** The last of them (YYYY-MM-DD, local). */
  lastDay: string | null;
  /** Shown and answered (Install or Not now), or installed: never again. */
  done: boolean;
}

export const NEW_SUGGEST: SuggestState = { days: 0, lastDay: null, done: false };

export function readSuggest(raw: string | null): SuggestState {
  if (!raw) return NEW_SUGGEST;
  try {
    const v = JSON.parse(raw) as Partial<SuggestState>;
    return {
      days: typeof v.days === "number" && Number.isFinite(v.days) && v.days >= 0 ? Math.floor(v.days) : 0,
      lastDay: typeof v.lastDay === "string" ? v.lastDay : null,
      done: v.done === true,
    };
  } catch {
    return NEW_SUGGEST;
  }
}

/** A local calendar day, YYYY-MM-DD. */
export function dayOf(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** A visit to the courses home: counted once per day. */
export function noteVisit(s: SuggestState, day: string): SuggestState {
  return s.lastDay === day ? s : { ...s, days: s.days + 1, lastDay: day };
}

/** Show the suggestion? Only where installing is possible, from the third day, and once. */
export function shouldSuggest(s: SuggestState, way: InstallWay): boolean {
  return way !== "none" && !s.done && s.days >= SUGGEST_AFTER_DAYS;
}

/** Answered (Install, Not now) or installed: the suggestion never comes back. The menu item stays. */
export function answered(s: SuggestState): SuggestState {
  return { ...s, done: true };
}
