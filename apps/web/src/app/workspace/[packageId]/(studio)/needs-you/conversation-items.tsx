"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BusyButton } from "@/components/busy-button";
import { singleFlight } from "@/lib/assistant-thread";

/**
 * Needs-you cards of a conversation with the assistant (assistant-sessions-v3 §6 Q7, §5 Q8; phase 3). Both are
 * addressed to the conversation's starter alone and carry no content (Needs-you rows are read by every member): the
 * unsaved changes say how many files and until when, with Keep and Discard here and a link to look at them in the
 * assistant; the question says only that there is one, and opens the assistant.
 */
async function post(conversationId: string, action: "keep" | "discard", body: Record<string, unknown>): Promise<{ ok: boolean; message?: string; status?: string; reason?: string }> {
  try {
    const r = await fetch(`/api/assistant/conversations/${encodeURIComponent(conversationId)}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; message?: string; status?: string; reason?: string } | null;
    return { ok: r.ok && j?.ok !== false, ...(j?.message ? { message: j.message } : {}), ...(j?.status ? { status: j.status } : {}), ...(j?.reason ? { reason: j.reason } : {}) };
  } catch {
    return { ok: false, message: "Alembic can't be reached right now. Please try again." };
  }
}

export function UnsavedChangesItem({ packageId, conversationId, changesetId, files, until }: { packageId: string; conversationId: string; changesetId: string; files: number; until: string | null }) {
  const router = useRouter();
  const [said, setSaid] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState(false);
  const [keep] = useState(() => singleFlight(async () => {
    const r = await post(conversationId, "keep", { draftId: changesetId });
    if (!r.ok || r.status === "refused") { setSaid({ tone: "warn", text: r.reason ?? r.message ?? "That couldn't be kept. Please try again." }); return; }
    setDone(true);
    setSaid({ tone: "ok", text: `Saved to the course: ${files} ${files === 1 ? "file" : "files"}, one entry in History. Nothing is published until someone publishes.` });
    router.refresh();
  }));
  const [discard] = useState(() => singleFlight(async () => {
    const r = await post(conversationId, "discard", {});
    if (!r.ok) { setSaid({ tone: "warn", text: r.message ?? "That couldn't be discarded. Please try again." }); return; }
    setDone(true);
    setConfirm(false);
    setSaid({ tone: "ok", text: "Discarded. The pages stay as they are." });
    router.refresh();
  }));
  return (
    <div className="mt-1 text-sm" data-testid="unsaved-changes">
      <p className="text-muted">
        {files} {files === 1 ? "file" : "files"} the assistant changed in your conversation {files === 1 ? "isn't" : "aren't"} saved yet.
        {until ? <> They wait here until {new Date(until).toLocaleDateString(undefined, { month: "long", day: "numeric" })}, then are discarded.</> : null}
      </p>
      {done ? null : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <BusyButton className="btn btn-primary btn-sm" pending="Saving…" onClick={keep} testId="unsaved-keep">Keep changes</BusyButton>
          <Link className="btn btn-ghost btn-sm" prefetch={false} href={`/workspace/${packageId}/assistant?c=${encodeURIComponent(conversationId)}`}>Look at them</Link>
          {confirm ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>Discard {files === 1 ? "it" : `all ${files}`}? The pages stay as they are.</span>
              <BusyButton className="btn btn-danger btn-sm" pending="Discarding…" onClick={discard} testId="unsaved-discard-yes">Discard</BusyButton>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(false)}>Cancel</button>
            </span>
          ) : (
            <button type="button" className="link-action" onClick={() => setConfirm(true)} data-testid="unsaved-discard">Discard</button>
          )}
        </div>
      )}
      {said ? <p className={`mt-2 ${said.tone === "ok" ? "text-ok" : "text-warn"}`} role="status">{said.text}</p> : null}
    </div>
  );
}

/** "The assistant has a question for you": raised while the panel was closed; the question itself is in the panel. */
export function ConversationQuestionItem({ packageId }: { packageId: string }) {
  return (
    <div className="mt-1 text-sm" data-testid="conversation-question">
      <p className="text-muted">It’s in your conversation with the assistant, which waits for your answer.</p>
      <p className="mt-2"><Link className="btn btn-primary btn-sm" prefetch={false} href={`/workspace/${packageId}/assistant`}>Open the assistant</Link></p>
    </div>
  );
}
