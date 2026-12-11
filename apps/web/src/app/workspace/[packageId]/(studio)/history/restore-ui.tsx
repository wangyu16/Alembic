"use client";
/**
 * Restore's feedback in History (2026-11-12 hands-on check: 2.5 s after Restore the list still showed the old version as
 * current, with no sign anything was happening, and the restore landed about a minute later). The pressed button says
 * "Restoring…" at once; once the restore is on its way, the page reads itself again every few seconds until it is done,
 * so the list updates on its own.
 */
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";

/** A Restore button that says "Restoring…" the moment it is pressed (the form is sent as before). */
export function RestoreButton({ action }: { action: (fd: FormData) => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  // Disabled only once the form is on its way (useFormStatus): a button disabled while its click is handled would
  // not send the form; until then the click itself is refused a second time.
  const { pending } = useFormStatus();
  return (
    <button
      type="submit" disabled={pending}
      className={`btn btn-ghost btn-sm ${busy ? "pointer-events-none opacity-70" : ""}`} formMethod="post" formAction={action}
      aria-busy={busy || undefined} data-testid="restore"
      onClick={(e) => { if (busy) { e.preventDefault(); return; } setBusy(true); }}
    >
      {busy ? "Restoring…" : "Restore"}
    </button>
  );
}

/**
 * History's Compare, for the GET form `form` names (outside it, beside the table): says "Comparing…" while the next
 * page loads, and can't be pressed again. Disabled just after the click (the form has been sent by then); back to
 * itself when the browser shows this page again from its cache.
 */
export function CompareButton({ form, className, children }: { form: string; className?: string; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const back = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);
  return (
    <button type="submit" form={form} className={className} disabled={busy} aria-busy={busy || undefined}
      onClick={() => { setTimeout(() => setBusy(true), 0); }}>
      {busy ? "Comparing…" : children}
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
