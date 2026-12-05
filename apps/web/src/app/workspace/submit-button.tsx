"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { THIS_BUILD, newVersionReady } from "@/lib/app-install/update";

/** A press still busy after this long asks whether Alembic was updated while the page was open (owner 2026-12-03). */
export const STALE_CHECK_MS = 12_000;

/**
 * A submit button that shows progress and can't be pressed twice while the action runs. With `name` (several
 * buttons in one form), only the button pressed shows its busy words; the others are just disabled (blind round 4).
 * The pressed button marks its form when clicked: a button with its own `formAction` isn't in the form's data
 * (blind round 4 T2), so the data alone can't say which one it was.
 * A press still busy after STALE_CHECK_MS asks the site which version it runs: a page opened before a deploy can wait on
 * its answer forever (owner 2026-12-03, a Quick check's Start stayed "Starting…" while the job ran and finished), so it
 * says so, with Reload (the press itself already reached the site).
 */
export function SubmitButton({ children, pending, className, formAction, disabled = false, name }: { children: React.ReactNode; pending: string; className?: string; formAction?: (form: FormData) => void | Promise<void>; disabled?: boolean; name?: string }) {
  const { pending: busy } = useFormStatus();
  const ref = useRef<HTMLButtonElement>(null);
  const marked = ref.current?.form?.dataset.pressed;
  // Not marked (Enter in a field, or no names): every button shows its busy words, as before.
  const pressed = busy && (!name || !marked || marked === name);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!busy && ref.current?.form?.dataset.pressed) delete ref.current.form.dataset.pressed;
    if (!busy) { setStale(false); return; }
    if (!pressed) return;
    let gone = false;
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/app-version", { cache: "no-store" });
        const j = (await r.json().catch(() => null)) as { build?: unknown } | null;
        if (!gone && newVersionReady(THIS_BUILD, j?.build)) setStale(true);
      } catch { /* offline or unreachable: nothing to say */ }
    }, STALE_CHECK_MS);
    return () => { gone = true; clearTimeout(t); };
  }, [busy, pressed]);
  return (
    <>
      <button ref={ref} type="submit" disabled={busy || disabled} aria-busy={pressed} className={className} formAction={formAction}
        onClick={name ? (e) => { const f = e.currentTarget.form; if (f) f.dataset.pressed = name; } : undefined}>
        {pressed ? pending : children}
      </button>
      {stale && busy ? (
        <span role="status" className="inline-flex flex-wrap items-center gap-2 text-sm text-gray-700" data-testid="submit-stale">
          Alembic was updated while this page was open.
          <button type="button" className="btn btn-primary btn-sm" onClick={() => window.location.reload()}>Reload</button>
        </span>
      ) : null}
    </>
  );
}
