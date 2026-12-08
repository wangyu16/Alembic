"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { buildThread } from "@/lib/assistant-thread";
import { lastCached, type CachedConversation } from "@/lib/assistant-live";
import { Thread } from "./thread";
import { Opening } from "./conversation-panel";
import { followBottom } from "@/lib/stick-bottom";

const none = async () => undefined;

/**
 * The assistant panel while its page is read on the server (assistant-sessions-v3 §22.5, second blind check
 * 2026-12-08: reopening or reloading mid-reply was 6–12 s of a blank "Opening…"): the conversation last shown on this
 * course in this tab, at once and read-only (nothing to press), with the opening skeleton above it; the skeleton alone
 * when none is kept. The live panel replaces it as soon as it is ready.
 */
export function AssistantOpening({ packageId }: { packageId?: string }) {
  const params = useParams<{ packageId?: string }>();
  const pkg = packageId || (typeof params?.packageId === "string" ? decodeURIComponent(params.packageId) : "");
  const [cached, setCached] = useState<CachedConversation | null>(null);
  useEffect(() => { if (pkg) setCached(lastCached(pkg)); }, [pkg]);
  const turns = useMemo(() => (cached ? buildThread(cached.view.turns, cached.events) : []), [cached]);
  // The newest line in view, as the live panel opens (§22.6 #6: a reopen mid-reply showed the top of the conversation).
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => (box.current && turns.length ? followBottom(box.current, () => true) : undefined), [turns]);
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="assistant-opening">
      <p className="shrink-0 border-b border-edge-soft px-4 py-2 text-xs text-muted" role="status">Opening the assistant…</p>
      <div ref={box} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4" data-testid="assistant-opening-thread">
        {cached && turns.length ? (
          <Thread turns={turns} conv={{ credits: cached.view.conversation.credits, budget: cached.view.conversation.budget, state: "ended" }} changes={false}
            working onAnswer={none} onRaise={none} onEnd={none} />
        ) : <Opening />}
      </div>
    </div>
  );
}
