"use client";

import { useRef, useState } from "react";

/**
 * A button whose click waits on something (a server action called from code, a fetch): from the click until it
 * settles it shows its busy words, is disabled and can't run twice (owner 2026-12-05, rule UI-1 in
 * docs/specs/ui-response.md). A button inside a form that submits uses `SubmitButton` instead.
 */
export function BusyButton({ onClick, children, pending, className, disabled = false, title, ariaLabel, testId }: {
  onClick: () => unknown;
  children: React.ReactNode;
  /** What it says while it works, e.g. "Saving…". */
  pending: string;
  className?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  testId?: string;
}) {
  const [busy, setBusy] = useState(false);
  // A second click before React re-renders (a double click) is refused here, not only by `disabled`.
  const running = useRef(false);
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await onClick();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <button type="button" className={className} disabled={busy || disabled} aria-busy={busy} title={title} aria-label={ariaLabel}
      data-testid={testId} onClick={() => void run()}>
      {busy ? pending : children}
    </button>
  );
}
