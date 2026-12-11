"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clearOfflineDevice, markSigningOut, sendOwnChanges, unsentCount } from "@/lib/offline/browser";
import { browserSupabase } from "@/lib/supabase/browser";
import { devicePerson } from "@/lib/device-save/store";
import { SEND_NOW_EVENT, markReloadingSafely } from "@/lib/device-save/send-sync";
import { clearGotoSession } from "@/lib/goto-live";
import { forgetStoredSignIn, storedSessionUser } from "@/lib/offline/stored-session";
import { clearPersonNotes, signOutStep, unsentQuestion } from "@/lib/offline/open";

const SEND_FOR_MS = 6000;

/** Whether the sign-out is running, for the form's own button (SignOutButton). */
const SigningOut = createContext(false);

/**
 * Sign out (Door F stage 2). On the way:
 * - the offline page stops showing this person's courses at once (a flag set before anything else);
 * - online, their changes kept on this device are sent first (for a few seconds at most);
 * - if some remain only on this device (counted from the device's store), it asks once, in one dialog shared by every
 *   way to sign out ("1 change hasn't reached the course yet…; Sign out?"): they stay on this device for this person
 *   alone and go when they sign in here again (audit round 1 H1);
 * - the courses kept for offline use are cleared, and Go to…'s lists kept in this tab;
 * - online, the sign-out is posted with fetch; if it can't get through, it signs out on this device as offline;
 * - with no connection (the installed app, Door F) it signs out on this device only: the stored sign-in is removed and
 *   the offline page opens (empty). The sign-in isn't on this device any more; the session on the server isn't ended
 *   (it can't be told offline, and no copy is kept to end it later; offline-v3.md "Known limits").
 */
export function SignOutForm({ className, children }: { className?: string; children: React.ReactNode }) {
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);

  /** Every way to sign out (header, a course's More menu, the offline page) runs this, with the same one question. */
  const run = async (confirmed: boolean) => {
    if (busy) return;
    setBusy(true);
    // No connection (the installed app on a train, Door F): signing out happens on this device only (below).
    const offline = !navigator.onLine;
    if (!confirmed) {
      let remaining = 0;
      try {
        // Who is signed in: offline from the stored sign-in only; online the sign-in service, never waiting long, and
        // the stored sign-in when it doesn't say (hands-on re-check: the question must come from every entry point).
        const asked = offline ? undefined : await Promise.race<string | undefined>([
          (async () => (await browserSupabase().auth.getSession()).data.session?.user.id)().catch(() => undefined),
          new Promise<string | undefined>((done) => setTimeout(() => done(undefined), 3000)),
        ]);
        const me = asked ?? storedSessionUser() ?? undefined;
        // The open editor sends what it holds first (audit round 2 LOW), then the rest kept on this device.
        const waits: Promise<unknown>[] = [];
        window.dispatchEvent(new CustomEvent(SEND_NOW_EVENT, { detail: { wait: (p: Promise<unknown>) => waits.push(p.catch(() => {})) } }));
        await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, SEND_FOR_MS))]);
        if (me) {
          // Text kept before owners were recorded stays this person's, never the next one's.
          devicePerson(me); // set only when empty, never overwritten
          if (navigator.onLine) {
            await Promise.race([sendOwnChanges(me, undefined, new Set()).catch(() => null), new Promise((r) => setTimeout(r, SEND_FOR_MS))]);
          }
          // Counted from the device's own store, not this tab's memory: after a reopened browser too.
          remaining = await unsentCount(me).catch(() => 0);
        }
      } catch { /* sign out anyway */ }
      if (signOutStep(remaining, confirmed) === "ask") { setLeft(remaining); setBusy(false); return; }
    }
    setLeft(0);
    // The confirmed sign-out: from here the offline page shows nothing (round 1 ML2; round 2: only on this pass).
    markSigningOut();
    await clearOfflineDevice();
    clearGotoSession(); // Go to…'s lists kept in this tab are this person's (audit 1 LOW-2)
    clearPersonNotes(); // the recent pages of each course (hands-on check 2026-11-12)
    // Leaving now: every change is kept on this device, so no "Leave site?" from an open editor (hands-on re-check:
    // the browser's blank question came instead of Alembic's own).
    markReloadingSafely(10_000);
    // Nothing to post to, or the post can't get through: the stored sign-in is removed from this device and the
    // offline page shows no one's courses. Changes not yet in a course stay on the device for their owner (§7.7).
    const signOutHere = () => { forgetStoredSignIn(); window.location.replace("/offline"); };
    if (offline) { signOutHere(); return; }
    // Online: the server ends the session (audit 2 M3: sent with fetch, so a post that fails on the way never leaves
    // the device signed in; it signs out here instead). Any answer from the server: done there; the stored sign-in
    // is removed here as well, and the site's home opens as before.
    const answered = await fetch("/auth/signout", { method: "POST", redirect: "manual", credentials: "same-origin", cache: "no-store" }).then(() => true, () => false);
    if (!answered) { signOutHere(); return; }
    forgetStoredSignIn();
    window.location.replace("/");
  };

  return (
    <form
      action="/auth/signout" method="post" className={className}
      // With scripts, signing out is done here; without them the form posts as usual.
      onSubmit={(e) => { e.preventDefault(); void run(false); }}
    >
      <SigningOut.Provider value={busy}>{children}</SigningOut.Provider>
      {left > 0 ? <SignOutQuestion n={left} busy={busy} onSignOut={() => void run(true)} onStay={() => setLeft(0)} /> : null}
    </form>
  );
}

/**
 * The button of a SignOutForm. The form is sent by its own code (onSubmit), so a SubmitButton never sees it busy: this
 * one reads the form's state, says "Signing out…" and can't be pressed again while it runs (UI-1, owner 2026-12-05).
 */
export function SignOutButton({ className, testId, children }: { className?: string; testId?: string; children: React.ReactNode }) {
  const busy = useContext(SigningOut);
  return (
    <button type="submit" disabled={busy} aria-busy={busy} className={className} data-testid={testId}>
      {busy ? "Signing out…" : children}
    </button>
  );
}

/** The one question, asked once, plainly, wherever Sign out was chosen (a dialog: a header or a menu has no room). */
function SignOutQuestion({ n, busy, onSignOut, onStay }: { n: number; busy: boolean; onSignOut: () => void; onStay: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return createPortal(
    <dialog ref={ref} onClose={onStay} onCancel={(e) => { e.preventDefault(); onStay(); }}
      className="panel m-auto w-[min(24rem,calc(100vw-2rem))] p-0 text-sm text-ink shadow-lg backdrop:bg-black/50" data-testid="signout-unsent" aria-labelledby="signout-q">
      <div className="flex flex-col gap-3 p-5">
        <p id="signout-q" className="text-ink">{unsentQuestion(n)}</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onStay} disabled={busy}>Stay signed in</button>
          <button type="button" className="btn btn-primary btn-sm" data-testid="signout-confirm" onClick={onSignOut} disabled={busy}>Sign out</button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
