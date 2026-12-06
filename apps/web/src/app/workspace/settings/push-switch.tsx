"use client";

import { useEffect, useState } from "react";
import { pushDeviceOnAction, removePushDeviceAction, savePushDeviceAction } from "./push-actions";

/**
 * "Tell me on this device when something needs me" (web-push-v3.md). Asks the browser's
 * permission once, registers the notifications helper (/push-sw.js), subscribes with the
 * site's public key and saves the device; off removes it here and on the server. Says
 * plainly when the browser refused or can't (an iPhone or iPad only from the home screen).
 */

type State =
  | { kind: "checking" }
  | { kind: "off" }
  | { kind: "on" }
  | { kind: "busy"; on: boolean }
  | { kind: "cannot"; message: string }
  | { kind: "refused" };

const SW_URL = "/push-sw.js";

function isAppleMobile(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}
function fromHomeScreen(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Why this browser can't, in plain words; null when it can. */
function cannotReason(publicKey: string | null): string | null {
  if (!publicKey) return "Notifications aren't available on this site yet.";
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isAppleMobile() && !fromHomeScreen()) {
    return "On an iPhone or iPad, add Alembic to your home screen first (Share, then Add to Home Screen), open it from there, and turn this on.";
  }
  if (!supported) return "This browser can't show notifications from Alembic. Try another browser, or use the email above.";
  return null;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

export function PushSwitch({ publicKey }: { publicKey: string | null }) {
  const [state, setState] = useState<State>({ kind: "checking" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const reason = cannotReason(publicKey);
      if (reason) { if (live) setState({ kind: "cannot", message: reason }); return; }
      if (Notification.permission === "denied") { if (live) setState({ kind: "refused" }); return; }
      try {
        const sub = await currentSubscription();
        const on = sub ? await pushDeviceOnAction(sub.endpoint) : false;
        if (live) setState({ kind: on ? "on" : "off" });
      } catch {
        if (live) setState({ kind: "off" });
      }
    })();
    return () => { live = false; };
  }, [publicKey]);

  async function turnOn() {
    setError(null);
    setState({ kind: "busy", on: false });
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? { kind: "refused" } : { kind: "off" });
        if (permission !== "denied") setError("Your browser didn't allow notifications. Turn the switch on again and choose Allow.");
        return;
      }
      const reg = await navigator.serviceWorker.register(SW_URL, { scope: "/" });
      await navigator.serviceWorker.ready;
      const options = { userVisibleOnly: true, applicationServerKey: keyBytes(publicKey!) };
      let sub: PushSubscription;
      try {
        sub = await reg.pushManager.subscribe(options);
      } catch {
        // A subscription made with an earlier key: replace it.
        await (await reg.pushManager.getSubscription())?.unsubscribe();
        sub = await reg.pushManager.subscribe(options);
      }
      const json = sub.toJSON();
      const saved = await savePushDeviceAction({
        endpoint: sub.endpoint,
        p256dh: json.keys?.["p256dh"] ?? "",
        auth: json.keys?.["auth"] ?? "",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (!saved.ok) { setError(saved.message); setState({ kind: "off" }); return; }
      setState({ kind: "on" });
    } catch {
      setError("This browser couldn't turn notifications on. Please try again, or use the email above.");
      setState({ kind: "off" });
    }
  }

  async function turnOff() {
    setError(null);
    setState({ kind: "busy", on: true });
    try {
      const sub = await currentSubscription();
      const removed = await removePushDeviceAction(sub?.endpoint ?? "");
      if (!removed.ok) { setError(removed.message); setState({ kind: "on" }); return; }
      await sub?.unsubscribe().catch(() => false);
      setState({ kind: "off" });
    } catch {
      setError("Couldn't turn it off. Please try again.");
      setState({ kind: "on" });
    }
  }

  const checked = state.kind === "on" || (state.kind === "busy" && !state.on);
  const disabled = state.kind === "checking" || state.kind === "busy" || state.kind === "cannot" || state.kind === "refused";

  return (
    <div>
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-describedby="push-switch-note"
          disabled={disabled}
          onClick={() => void (checked ? turnOff() : turnOn())}
          className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-edge transition-colors disabled:cursor-default disabled:opacity-50 ${checked ? "bg-accent" : "bg-elevated"}`}
        >
          <span aria-hidden className={`inline-block size-4 rounded-full bg-canvas shadow transition-transform ${checked ? "translate-x-6" : "translate-x-1"}`} />
        </button>
        <span>
          <span className="font-medium">Tell me on this device when something needs me</span>
          <span id="push-switch-note" className="block text-sm text-muted">
            {state.kind === "cannot" ? state.message
              : state.kind === "refused" ? "Your browser is blocking notifications from Alembic. Allow them in this site's settings in your browser, then come back here."
              : state.kind === "checking" ? "Checking this device…"
              : "At most one a course each hour, and none between 9 pm and 7 am. They say only which course and what kind of thing, never what it says."}
          </span>
        </span>
      </label>
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
    </div>
  );
}
