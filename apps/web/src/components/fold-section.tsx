"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";

/**
 * A section that folds (owner 2026-12-05: the Private tab's Pages and Files, and This semester's sections, can be
 * collapsed, as private-file folders are). Its heading stays; a person's own opening or closing is remembered in this
 * browser under `memory` (per course); until then it is `defaultOpen`. A plain <details>: the keyboard and screen
 * readers know it.
 */
export function FoldSection({ title, count, memory, defaultOpen = true, children, className = "", testId }: {
  title: React.ReactNode;
  /** Shown after the title in small type, e.g. "3 files". */
  count?: string;
  /** localStorage key for this section's open/closed state, e.g. `alembic.fold.<packageId>.private-pages`. */
  memory: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    try { const v = localStorage.getItem(memory); if (v === "1" || v === "0") setOpen(v === "1"); } catch { /* storage off */ }
  }, [memory]);
  return (
    <details open={open} className={`group/fold ${className}`} data-testid={testId}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now === open) return; // the browser's own toggle as the page sets it
        setOpen(now);
        try { localStorage.setItem(memory, now ? "1" : "0"); } catch { /* storage off */ }
      }}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 hover:text-accent pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{title}</span>
        {count ? <span className="text-xs text-muted">{count}</span> : null}
        <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-muted transition-transform duration-200 group-open/fold:rotate-180" strokeWidth={1.75} aria-hidden />
      </summary>
      {children}
    </details>
  );
}
