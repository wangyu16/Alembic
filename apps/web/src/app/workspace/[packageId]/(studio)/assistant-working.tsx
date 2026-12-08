"use client";

import { useEffect, useState } from "react";
import { ASSISTANT_WORKING_EVENT, noteWorking, workingConversation, workingKey } from "@/lib/assistant-live";

/** How often the button looks whether the reply still runs, while it thinks one does (and the page is in front). */
export const WORKING_LOOK_MS = 5000;

/**
 * Is the person's own assistant reply running on this course (assistant-sessions-v3 §22.5, second blind check
 * 2026-12-08: going Back mid-reply left no sign that it went on)? The panel notes it in this tab while it shows the
 * conversation; once the panel is closed, a small read now and then says when the reply ended.
 */
export function useAssistantWorking(packageId: string): boolean {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setId(workingConversation(packageId));
    read();
    const onEvent = (e: Event) => { if ((e as CustomEvent<{ packageId?: string }>).detail?.packageId === packageId) read(); };
    const onStorage = (e: StorageEvent) => { if (e.key === workingKey(packageId)) read(); };
    window.addEventListener(ASSISTANT_WORKING_EVENT, onEvent);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(ASSISTANT_WORKING_EVENT, onEvent); window.removeEventListener("storage", onStorage); };
  }, [packageId]);
  useEffect(() => {
    if (!id) return;
    let gone = false;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`/api/assistant/conversations/${encodeURIComponent(id)}/state`, { cache: "no-store" });
        const j = (await r.json().catch(() => null)) as { ok?: boolean; working?: boolean } | null;
        if (gone) return;
        // Ended, gone or not running any more: the mark goes (the panel sets it again if it sees a reply run).
        if (r.status === 404 || (r.ok && j?.working === false)) noteWorking(packageId, null);
      } catch { /* offline: look again later */ }
    };
    const t = setInterval(() => { void look(); }, WORKING_LOOK_MS);
    return () => { gone = true; clearInterval(t); };
  }, [id, packageId]);
  return id !== null;
}

/** The Assistant button's working mark: a pulsing dot, and words for a screen reader. */
export function AssistantWorkingDot({ packageId, className = "" }: { packageId: string; className?: string }) {
  const on = useAssistantWorking(packageId);
  if (!on) return null;
  return (
    <span className={`inline-flex items-center ${className}`} data-testid="assistant-working-dot" title="The assistant is working on a reply">
      <span aria-hidden className="inline-block size-2 rounded-full bg-accent motion-safe:animate-pulse" />
      <span className="sr-only">(working on a reply)</span>
    </span>
  );
}
