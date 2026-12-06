"use client";

import { useEffect, useState } from "react";
import { SubmitButton } from "../../../submit-button";
import { startAssistantAction } from "./actions";
import { MAX_TASK } from "./limits";
import type { JobCredit } from "@/lib/job-credit";

/**
 * Asking the assistant. It works on the whole course and reads the teacher's private files (owner 2026-12-05: "the
 * agent should be granted the access to the whole course package all the time"); the page open and a passage selected
 * in it travel as context, never as a limit. The cost is one plain line (owner 2026-12-01): it pays
 * only for what it uses, up to the one ceiling for a job (or the free credit when lower), and can be stopped any time.
 */
export const selectionKey = (packageId: string) => `alembic.selection.${packageId}`;

export function AskForm({ packageId, from, fromLabel, credit, panel = false }: { packageId: string; from: string | null; fromLabel: string | null; credit: JobCredit; panel?: boolean }) {
  const [passage, setPassage] = useState<string | null>(null);
  const [task, setTask] = useState("");
  // The page's name as the studio shows it ("The Periodic Table · Slides"), when this tab knows it.
  const [label, setLabel] = useState(fromLabel);
  useEffect(() => {
    try { const h = JSON.parse(sessionStorage.getItem(`alembic.here.${packageId}`) ?? "null") as { path: string; label: string } | null; if (h && h.path === from) setLabel(h.label); } catch { /* none */ }
  }, [packageId, from]);
  useEffect(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem(selectionKey(packageId)) ?? "null") as { path: string; text: string } | null;
      if (s && from && s.path === from && s.text.trim()) setPassage(s.text);
    } catch { /* none */ }
  }, [packageId, from]);
  const short = credit.limit === null;
  const pointsAtText = !passage && from && /\bth(is|at|ese)\s+(paragraph|sentence|passage|bit|part|list|table|example|definition)s?\b/i.test(task);
  // The whole course, always (owner 2026-12-05): the page open and the selection are context the request carries.
  return (
    <form action={startAssistantAction} className="panel space-y-4 p-4" data-testid="assistant-ask">
      {panel ? <input type="hidden" name="panel" value="1" /> : null}
      <input type="hidden" name="packageId" value={packageId} />
      {from ? <input type="hidden" name="from" value={from} /> : null}
      {from ? <input type="hidden" name="path" value={from} /> : null}
      {from && passage ? <input type="hidden" name="passage" value={passage.slice(0, 3000)} /> : null}
      <label className="block">
        <span className="font-medium">What should the assistant do?</span>
        <textarea
          name="task" required maxLength={MAX_TASK} rows={4} value={task} onChange={(e) => setTask(e.target.value)} className="input mt-2 w-full"
          placeholder={passage ? "e.g. Make this clearer for first-year students." : from ? "e.g. Add two worked examples here, then draft this chapter's practice questions." : "e.g. In chapter 6, add two worked examples on Hess's law."}
        />
      </label>
      <p className="text-sm text-muted" data-testid="assistant-scope">
        It can work on the whole course, and read your private files.{from ? <> It knows you're on <span className="text-ink">{label ?? "this page"}</span>{passage ? " and what you selected" : ""}.</> : null}
      </p>
      {passage ? (
        <div className="flex items-start gap-2">
          <blockquote className="max-h-24 flex-1 overflow-auto rounded-md border-l-2 border-accent bg-elevated px-3 py-2 text-xs text-muted">{plainExcerpt(passage)}</blockquote>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPassage(null)} title="Don't send the selection">Leave out</button>
        </div>
      ) : null}
      {pointsAtText ? (
        <p className="text-sm text-muted" role="status">To point at a passage, select it in the page first and open the assistant again, or say which one (for example, “the paragraph after 5.3”).</p>
      ) : null}
      <p className={`text-sm ${short ? "text-warn" : "text-muted"}`} role={short ? "status" : undefined} data-testid="assistant-cost">
        {credit.line}{short ? <> <a className="underline" href="/workspace/credit">Add credit</a></> : null}
      </p>
      <SubmitButton className="btn btn-primary" pending="Starting…" disabled={short}>Start</SubmitButton>
    </form>
  );
}

/** The selected passage as it reads (marks of emphasis, code and markers left out), shortened. */
function plainExcerpt(t: string): string {
  const s = t.replace(/\{\{[^{}]*\}\}/g, "").replace(/\*\*|__|`/g, "").replace(/^\s*[#>]+\s*/gm, "").replace(/\s+/g, " ").trim();
  return s.length > 600 ? `${s.slice(0, 600)}…` : s;
}
