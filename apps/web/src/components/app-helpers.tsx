"use client";
/**
 * The installed app's quiet helpers (Door F, offline-v3.md "The installed app" and "Updating the app"), mounted once
 * in the root layout:
 * - on workspace pages and in the installed app, Alembic's helper (service worker) is registered and keeps the offline
 *   page, so a launch with no connection opens the courses kept on this device (not only after a course was opened);
 * - launched as the app, it asks the browser once more to keep Alembic's storage, with plain words if it refuses;
 * - when a new version is deployed, "A new version is ready" with Reload: it waits until typing stops, never takes the
 *   keyboard, never reloads by itself, and reloading first lets open editors send what they hold (nothing is lost).
 */
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { THIS_BUILD, newVersionReady, noticeMayShow, reloadSafely, shouldCheck, QUIET_MS, CHECK_EVERY_MS } from "@/lib/app-install/update";
import { SEND_NOW_EVENT, markReloadingSafely } from "@/lib/device-save/send-sync";
import { keepOfflinePage } from "@/lib/offline/browser";
import { isStudioPath } from "@/lib/studio";
import { SIGNED_OUT_FLAG, isSignedOutMark } from "@/lib/offline/stored-session";
import { STORAGE_NOTE_SEEN } from "@/lib/persist-storage";
import { STORAGE_REFUSED_AT_INSTALL, askToKeepStorageAsApp, runningAsApp } from "./app-install";

const ASKED_AS_APP = "alembic.install.storageAsked";
const STORAGE_NOTICE_SEEN = STORAGE_NOTE_SEEN; // one note in all: the courses page's and the installed app's

/** Pages where Alembic works for a signed-in person, and the offline page: the update notice and the helper live there. */
const appPage = (p: string) => p.startsWith("/workspace") || p === "/offline";

export function AppHelpers() {
  const pathname = usePathname() ?? "";
  const [asApp, setAsApp] = useState(false);
  useEffect(() => { setAsApp(runningAsApp()); }, []);
  const active = asApp || appPage(pathname);

  // The helper and the offline page it keeps: from the courses home (and every launch of the app), not only a course.
  // The studio asks for itself (offline-line.tsx); asking twice is one keeping (the helper shares it).
  const kept = useRef(false);
  useEffect(() => {
    if (!active || kept.current || pathname === "/offline" || isStudioPath(pathname) || !navigator.onLine) return;
    kept.current = true;
    void keepOfflinePage().catch(() => false);
  }, [active, pathname]);

  // Launched as the app: ask once more to keep Alembic's storage (browsers agree more readily for an installed app).
  useEffect(() => {
    if (!asApp) return;
    try {
      if (localStorage.getItem(ASKED_AS_APP) === "1") return;
      localStorage.setItem(ASKED_AS_APP, "1");
    } catch { return; }
    void askToKeepStorageAsApp();
  }, [asApp]);

  // Signed out in another window of this browser (Door F audit 1 F1): every open Alembic window goes to the signed-out
  // state. Its editors stop keeping at once (they hear the same signal); after a moment (an online sign-out's answer
  // clears the stored sign-in) the page reloads: the offline page shows no one's courses, a workspace page asks to sign in.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const on = (e: StorageEvent) => {
      if (e.key !== SIGNED_OUT_FLAG || !isSignedOutMark(e.newValue)) return;
      if (!(runningAsApp() || appPage(window.location.pathname))) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => { markReloadingSafely(); window.location.reload(); }, SIGNED_OUT_RELOAD_MS);
    };
    window.addEventListener("storage", on);
    return () => { window.removeEventListener("storage", on); if (t) clearTimeout(t); };
  }, []);

  return active ? <><UpdateNotice /><StorageNotice /></> : null;
}

/** How long another window waits before reloading into the signed-out state (an online sign-out takes a moment). */
const SIGNED_OUT_RELOAD_MS = 2_500;

/** Said once when the browser won't keep Alembic's storage even as an installed app. */
function StorageNotice() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const on = () => { try { if (localStorage.getItem(STORAGE_NOTICE_SEEN) !== "1") setShow(true); } catch { setShow(true); } };
    window.addEventListener(STORAGE_REFUSED_AT_INSTALL, on);
    return () => window.removeEventListener(STORAGE_REFUSED_AT_INSTALL, on);
  }, []);
  if (!show) return null;
  const ok = () => { try { localStorage.setItem(STORAGE_NOTICE_SEEN, "1"); } catch { /* storage off */ } setShow(false); };
  return (
    <div role="status" className="panel fixed bottom-3 left-3 right-3 z-[60] flex flex-col gap-2 p-3 text-sm shadow-lg sm:right-auto sm:max-w-sm" data-testid="storage-refused-notice">
      <p className="text-ink">This device didn&apos;t agree to keep Alembic&apos;s storage for good, so it may clear the courses kept here if it runs short of room. Your changes go to the course as soon as you&apos;re online; until then they stay on this device.</p>
      <div className="flex justify-end"><button type="button" className="btn btn-ghost btn-sm" onClick={ok}>OK</button></div>
    </div>
  );
}

/** "A new version is ready" once the site runs a newer build than this page. */
function UpdateNotice() {
  const [ready, setReady] = useState(false);
  const [shown, setShown] = useState(false);
  const [later, setLater] = useState(false);
  const [reloading, setReloading] = useState(false);
  const lastTypedAt = useRef(0);
  const lastCheckAt = useRef(0);
  // Reloading needs the connection (the new version comes from the site): offline the button waits for it.
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    f();
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); };
  }, []);

  // Typing anywhere on the page (the editors included) holds the notice back.
  useEffect(() => {
    const typed = () => { lastTypedAt.current = Date.now(); };
    window.addEventListener("keydown", typed, true);
    window.addEventListener("input", typed, true);
    return () => { window.removeEventListener("keydown", typed, true); window.removeEventListener("input", typed, true); };
  }, []);

  // Ask the site which version it runs: now and then while in view, on coming back into view, and back online.
  useEffect(() => {
    if (!THIS_BUILD) return;
    let gone = false;
    const check = async (reason: "timer" | "shown" | "online") => {
      if (!shouldCheck({ reason, lastCheckAt: lastCheckAt.current, now: Date.now(), visible: document.visibilityState === "visible", online: navigator.onLine })) return;
      lastCheckAt.current = Date.now();
      try {
        const r = await fetch("/api/app-version", { cache: "no-store" });
        const j = (await r.json().catch(() => null)) as { build?: unknown } | null;
        if (!gone && newVersionReady(THIS_BUILD, j?.build)) setReady(true);
      } catch { /* offline or unreachable: ask later */ }
    };
    const shownNow = () => { if (document.visibilityState === "visible") void check("shown"); };
    const onlineNow = () => void check("online");
    const t = setInterval(() => void check("timer"), Math.min(CHECK_EVERY_MS, 60_000));
    // The first question a little after load (not competing with the page's own work).
    const first = setTimeout(() => void check("shown"), 15_000);
    document.addEventListener("visibilitychange", shownNow);
    window.addEventListener("online", onlineNow);
    return () => { gone = true; clearInterval(t); clearTimeout(first); document.removeEventListener("visibilitychange", shownNow); window.removeEventListener("online", onlineNow); };
  }, []);

  // Ready: shown only once typing has paused; then it stays where it is.
  useEffect(() => {
    if (!ready || shown) return;
    const tick = () => { if (noticeMayShow({ ready, lastTypedAt: lastTypedAt.current, now: Date.now() })) setShown(true); };
    tick();
    const t = setInterval(tick, Math.max(1000, QUIET_MS / 5));
    return () => clearInterval(t);
  }, [ready, shown]);

  if (!shown || later) return null;
  const reload = () => {
    setReloading(true);
    void reloadSafely({
      askEditorsToSend: (wait) => window.dispatchEvent(new CustomEvent(SEND_NOW_EVENT, { detail: { wait } })),
      markReloading: markReloadingSafely,
      reload: () => window.location.reload(),
      typedRecently: Date.now() - lastTypedAt.current < 2000,
      typedAt: () => lastTypedAt.current,
    });
  };
  return (
    <div role="status" className="panel fixed bottom-3 left-3 z-[60] flex max-w-[calc(100vw-1.5rem)] items-center gap-2 py-1.5 pl-3 pr-1.5 text-sm shadow-lg" data-testid="update-notice">
      <span className="text-ink">A new version is ready.</span>
      <button type="button" className="btn btn-primary btn-sm" onClick={reload} disabled={reloading || !online} data-testid="update-reload">{reloading ? "Reloading…" : online ? "Reload" : "Reload when you're back online"}</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLater(true)} disabled={reloading}>Later</button>
    </div>
  );
}
