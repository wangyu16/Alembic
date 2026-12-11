"use client";

import Link from "next/link";
import { Columns2 } from "lucide-react";
import type { Related } from "@/lib/related-docs";

/**
 * Open a related page beside this one (workspace UI v3 §7): its plan, what it plans, its pair, as the course type
 * relates them. One related page: one button; several: a short menu.
 */
const WORD: Record<Related["relation"], string> = { plan: "Its plan", planned: "What it plans", pair: "Its pair" };

export function BesideMenu({ packageId, from, related }: { packageId: string; from: string; related: Related[] }) {
  if (!related.length) return null;
  const href = (r: Related) => `/workspace/${packageId}/beside?from=${encodeURIComponent(from)}&show=${encodeURIComponent(r.path)}`;
  if (related.length === 1) {
    const r = related[0]!;
    return (
      <Link prefetch={false} href={href(r)} className="btn btn-ghost btn-sm hidden shrink-0 gap-1.5 md:inline-flex" title={`${WORD[r.relation]}, beside this page`} data-testid="beside-open">
        <Columns2 aria-hidden className="size-4" /><span className="hidden xl:inline">{r.label}</span><span className="sr-only xl:hidden">{r.label} beside</span>
      </Link>
    );
  }
  return (
    <details className="relative hidden shrink-0 md:block" data-popover data-testid="beside-menu">
      <summary className="btn btn-ghost btn-sm cursor-pointer list-none gap-1.5 [&::-webkit-details-marker]:hidden" title="Open a related page beside this one">
        <Columns2 aria-hidden className="size-4" /><span className="hidden xl:inline">Beside</span><span className="sr-only xl:hidden">Beside</span>
      </summary>
      <div className="panel absolute right-0 z-50 mt-1 flex w-64 flex-col gap-0.5 p-1.5 text-sm shadow-lg">
        {related.map((r) => (
          <Link key={r.path} prefetch={false} href={href(r)} className="rounded-md px-2 py-1.5 text-ink hover:bg-elevated">
            <span className="block text-xs text-muted">{WORD[r.relation]}</span>{r.label}
          </Link>
        ))}
      </div>
    </details>
  );
}
