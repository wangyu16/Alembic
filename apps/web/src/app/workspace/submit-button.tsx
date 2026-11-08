"use client";

import { useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";

/**
 * A submit button that shows progress and can't be pressed twice while the action runs. With `name` (several
 * buttons in one form), only the button pressed shows its busy words; the others are just disabled (blind round 4).
 * The pressed button marks its form when clicked: a button with its own `formAction` isn't in the form's data
 * (blind round 4 T2), so the data alone can't say which one it was.
 */
export function SubmitButton({ children, pending, className, formAction, disabled = false, name }: { children: React.ReactNode; pending: string; className?: string; formAction?: (form: FormData) => void | Promise<void>; disabled?: boolean; name?: string }) {
  const { pending: busy } = useFormStatus();
  const ref = useRef<HTMLButtonElement>(null);
  const marked = ref.current?.form?.dataset.pressed;
  // Not marked (Enter in a field, or no names): every button shows its busy words, as before.
  const pressed = busy && (!name || !marked || marked === name);
  useEffect(() => {
    if (!busy && ref.current?.form?.dataset.pressed) delete ref.current.form.dataset.pressed;
  }, [busy]);
  return (
    <button ref={ref} type="submit" disabled={busy || disabled} aria-busy={pressed} className={className} formAction={formAction}
      onClick={name ? (e) => { const f = e.currentTarget.form; if (f) f.dataset.pressed = name; } : undefined}>
      {pressed ? pending : children}
    </button>
  );
}
