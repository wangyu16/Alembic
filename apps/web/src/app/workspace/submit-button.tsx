"use client";

import { useFormStatus } from "react-dom";

/** A submit button that shows progress and can't be pressed twice while the action runs. */
export function SubmitButton({ children, pending, className, formAction, disabled = false }: { children: React.ReactNode; pending: string; className?: string; formAction?: (form: FormData) => void | Promise<void>; disabled?: boolean }) {
  const { pending: busy } = useFormStatus();
  return (
    <button type="submit" disabled={busy || disabled} aria-busy={busy} className={className} formAction={formAction}>
      {busy ? pending : children}
    </button>
  );
}
