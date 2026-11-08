"use client";

import { useFormStatus } from "react-dom";

/**
 * A submit button that shows progress and can't be pressed twice while the action runs. With `name` (several
 * buttons in one form), only the button pressed shows its busy words; the others are just disabled (blind round 4).
 */
export function SubmitButton({ children, pending, className, formAction, disabled = false, name }: { children: React.ReactNode; pending: string; className?: string; formAction?: (form: FormData) => void | Promise<void>; disabled?: boolean; name?: string }) {
  const { pending: busy, data } = useFormStatus();
  const pressed = busy && (!name || !data || !data.has("pressed") || data.get("pressed") === name);
  return (
    <button type="submit" disabled={busy || disabled} aria-busy={pressed} className={className} formAction={formAction} {...(name ? { name: "pressed", value: name } : {})}>
      {pressed ? pending : children}
    </button>
  );
}
