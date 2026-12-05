"use client";
/**
 * Restore's feedback in History (2026-11-12 hands-on check: 2.5 s after Restore the list still showed the old version as
 * current, with no sign anything was happening, and the restore landed about a minute later). The pressed button says
 * "Restoring…" at once; once the restore is on its way, the page reads itself again every few seconds until it is done,
 * so the list updates on its own.
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** A Restore button that says "Restoring…" the moment it is pressed (the form is sent as before). */
export function RestoreButton({ action }: { action: (fd: FormData) => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className={`btn btn-ghost btn-sm ${busy ? "pointer-events-none opacity-70" : ""}`} formMethod="post" formAction={action}
      aria-busy={busy || undefined} data-testid="restore"
      // Never `disabled` here: a button disabled while its click is handled would not send the form.
      onClick={(e) => { if (busy) { e.preventDefault(); return; } setBusy(true); }}
    >
      {busy ? "Restoring…" : "Restore"}
    </button>
  );
}

/** While a restore is on its way: read the page again every few seconds (for a few minutes at most). */
export function RefreshWhilePending({ everyMs = 2500, forMs = 5 * 60_000 }: { everyMs?: number; forMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => {
      if (Date.now() - started > forMs) { clearInterval(t); return; }
      if (document.visibilityState === "visible") router.refresh();
    }, everyMs);
    return () => clearInterval(t);
  }, [router, everyMs, forMs]);
  return null;
}
