"use client";

import { useState } from "react";
import { clearOfflineDevice, markSigningOut, sendOwnChanges, unsentCount } from "@/lib/offline/browser";
import { browserSupabase } from "@/lib/supabase/browser";
import { devicePerson } from "@/lib/device-save/store";
import { SEND_NOW_EVENT, markReloadingSafely } from "@/lib/device-save/send-sync";
import { clearGotoSession } from "@/lib/goto-live";
import { forgetStoredSignIn, storedSessionUser } from "@/lib/offline/stored-session";

const SEND_FOR_MS = 6000;

/**
 * Sign out (Door F stage 2). On the way:
 * - the offline page stops showing this person's courses at once (a flag set before anything else);
 * - online, their changes kept on this device are sent first (for a few seconds at most);
 * - if some remain only on this device, it says so plainly and signs out on the next click: they stay on this device
 *   for this person alone and go when they sign in here again (audit round 1 H1);
 * - the courses kept for offline use are cleared, and Go to…'s lists kept in this tab;
 * - with no connection (the installed app, Door F) it signs out on this device only: the stored sign-in is removed and
 *   the offline page opens (empty). The sign-in isn't on this device any more; on the server it simply runs out.
 */
export function SignOutForm({ className, children }: { className?: string; children: React.ReactNode }) {
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  return (
    <form
      action="/auth/signout" method="post" className={className}
      onSubmit={(e) => {
        const form = e.currentTarget;
        if (form.dataset["ready"] === "1") return;
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        void (async () => {
          let remaining = 0;
          // No connection (the installed app on a train, Door F): signing out happens on this device only (below).
          const offline = !navigator.onLine;
          try {
            // Who is signed in: offline from the stored sign-in only (asking the sign-in service would wait on the network).
            const me = offline ? storedSessionUser() ?? undefined : (await browserSupabase().auth.getSession()).data.session?.user.id;
            // The open editor sends what it holds first (audit round 2 LOW), then the rest kept on this device.
            const waits: Promise<unknown>[] = [];
            window.dispatchEvent(new CustomEvent(SEND_NOW_EVENT, { detail: { wait: (p: Promise<unknown>) => waits.push(p.catch(() => {})) } }));
            await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, SEND_FOR_MS))]);
            if (me) {
              // Text kept before owners were recorded stays this person's, never the next one's.
              devicePerson(me); // set only when empty, never overwritten
              if (navigator.onLine && left === 0) {
                await Promise.race([sendOwnChanges(me, undefined, new Set()).catch(() => null), new Promise((r) => setTimeout(r, SEND_FOR_MS))]);
              }
              remaining = await unsentCount(me).catch(() => 0);
            }
          } catch { /* sign out anyway */ }
          if (remaining > 0 && left === 0) { setLeft(remaining); setBusy(false); return; } // said once; the next click signs out
          // The confirmed sign-out: from here the offline page shows nothing (round 1 ML2; round 2: only on this pass).
          markSigningOut();
          await clearOfflineDevice();
          clearGotoSession(); // Go to…'s lists kept in this tab are this person's (audit 1 LOW-2)
          if (offline) {
            // Nothing to post to: the stored sign-in is removed from this device, and the offline page shows no one's
            // courses. Changes not yet in a course stay on the device for their owner (design §7.7).
            forgetStoredSignIn();
            markReloadingSafely(); // every change is kept on this device: no "Leave site?" from an open editor
            window.location.replace("/offline");
            return;
          }
          form.dataset["ready"] = "1";
          form.requestSubmit();
        })();
      }}
    >
      {children}
      {left > 0 ? (
        <p className="px-2 py-1.5 text-xs text-warn" role="status" data-testid="signout-unsent">
          Some changes are still only on this device; they will be sent when you sign in here again. Sign out again to continue.
        </p>
      ) : null}
    </form>
  );
}
