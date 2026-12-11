"use client";

import { TAP, TAP_SQ } from "@/components/tap";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, Columns2, Pin, PinOff, Sparkles, X } from "lucide-react";
import { relatedDocs } from "@/lib/related-docs";

/**
 * The studio's side panel (workspace UI v3 §5): the assistant or Needs you beside the page, which stays as it was.
 * It slides over the page and can be pinned beside it (remembered on this device); ✕ or Esc closes it and the page
 * is where it was left.
 */
const PIN_KEY = "alembic.studio.panelPinned";
/** Which panel is open (on this device), so a pinned panel opens again beside the next page. */
export const OPEN_KEY = "alembic.studio.panelOpen";

export function StudioPanel({ packageId, tab, from, placeholder = false, besideLabel, besidePath = null, wide = false, children }: {
  packageId: string; tab: "assistant" | "needs-you" | "beside"; from: string | null; placeholder?: boolean; besideLabel?: string; besidePath?: string | null; wide?: boolean; children: React.ReactNode;
}) {
  const router = useRouter();
  const [pinned, setPinned] = useState(false);
  useEffect(() => { setPinned(localStorage.getItem(PIN_KEY) === "1"); }, []);
  // While open, the page makes room when pinned (the studio reads this mark).
  useEffect(() => {
    const root = document.querySelector<HTMLElement>("[data-testid=studio]");
    if (!root) return;
    root.dataset.panel = pinned ? (wide ? "pinned-wide" : "pinned") : "over";
    return () => { delete root.dataset.panel; };
  }, [pinned, wide]);
  // Open while mounted; closing it (✕, Esc, ⌘J, Back, another course page) forgets it. Leaving by a full page load
  // keeps it, so a pinned panel comes back beside the next page.
  // "beside" is kept by its relation ("its plan"), so the next page opens its own plan.
  const kept = tab === "beside" ? `beside:${(from && besidePath ? relatedDocs(from, () => true).find((r) => r.path === besidePath)?.relation : null) ?? "plan"}` : tab;
  useEffect(() => { if (placeholder) return; localStorage.setItem(OPEN_KEY, kept); return () => localStorage.removeItem(OPEN_KEY); }, [kept, placeholder]);
  const close = () => router.back();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest("[data-testid=orz-editor-host]") || t.closest("[data-testid=goto]"))) return;
      if (document.querySelector("details[data-popover][open]")) return;
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // Opened from a page that is not a document (the overview, Publish…): the tabs keep saying so.
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => { setAt(new URLSearchParams(window.location.search).get("at")); }, []);
  const q = from ? `?from=${encodeURIComponent(from)}` : at ? `?at=${encodeURIComponent(at)}` : "";
  const what = tab === "assistant" ? "assistant" : "panel";
  const tabClass = (on: boolean) => `flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 ${TAP} ${on ? "bg-elevated text-ink" : "text-muted hover:text-ink"}`;
  return (
    <aside
      aria-label={tab === "assistant" ? "Assistant" : tab === "needs-you" ? "Needs you" : besideLabel ?? "Beside"} data-testid="studio-panel"
      className={`fixed bottom-14 right-0 top-11 z-40 flex w-full flex-col sm:bottom-0 border-l border-edge bg-surface ${wide ? "sm:w-[28rem] lg:w-[min(48rem,48vw)]" : "sm:w-[28rem]"} ${pinned || placeholder ? "" : "shadow-[-4px_0_24px_-8px_rgb(0_0_0/0.35)] motion-safe:animate-[studio-panel_180ms_cubic-bezier(0.16,1,0.3,1)]"}`}
    >
      <div className={`flex shrink-0 items-center gap-1 border-b border-edge-soft px-2 py-1.5 text-sm ${placeholder ? "pointer-events-none" : ""}`}>
        <Link replace prefetch={false} href={`/workspace/${packageId}/assistant${q}`} className={tabClass(tab === "assistant")} aria-current={tab === "assistant" ? "page" : undefined}>
          <Sparkles aria-hidden className="size-4" />Assistant
        </Link>
        <Link replace prefetch={false} href={`/workspace/${packageId}/needs-you${q}`} className={tabClass(tab === "needs-you")} aria-current={tab === "needs-you" ? "page" : undefined}>
          <Bell aria-hidden className="size-4" />Needs you
        </Link>
        {tab === "beside" ? (
          <span className={`${tabClass(true)} min-w-0 shrink`} aria-current="page"><Columns2 aria-hidden className="size-4 shrink-0" /><span className="truncate">{besideLabel}</span></span>
        ) : null}
        <span className="flex-1" />
        {/* What Pin does, in words (blind check 2026-12-08, §22: the bare pin icon wasn't understood). */}
        <button type="button" onClick={() => { const v = !pinned; setPinned(v); localStorage.setItem(PIN_KEY, v ? "1" : "0"); }} className={`hidden items-center justify-center gap-1 rounded p-1.5 text-xs text-muted hover:bg-elevated hover:text-ink lg:inline-flex ${TAP_SQ}`}
          title={pinned ? `Let the ${what} slide over the page again` : `Keep the ${what} beside the page`} aria-pressed={pinned} data-testid="studio-panel-pin">
          {pinned ? <PinOff aria-hidden className="size-4" /> : <Pin aria-hidden className="size-4" />}
          <span className="sr-only">{pinned ? `Let the ${what} slide over the page again` : `Keep the ${what} beside the page`}</span>
          <span aria-hidden className="hidden xl:inline">{pinned ? "Unpin" : "Pin beside"}</span>
        </button>
        <button type="button" onClick={close} className={`inline-flex items-center justify-center rounded p-1.5 text-muted hover:bg-elevated hover:text-ink ${TAP_SQ}`} title="Close (Esc)" data-testid="studio-panel-close">
          <X aria-hidden className="size-4" /><span className="sr-only">Close</span>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}
