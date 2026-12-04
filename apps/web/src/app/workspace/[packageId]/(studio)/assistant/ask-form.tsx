"use client";

import { useEffect, useState } from "react";
import { SubmitButton } from "../../../submit-button";
import { startAssistantAction } from "./actions";
import { MAX_TASK } from "./limits";
import type { JobCredit } from "@/lib/job-credit";

/**
 * Asking the assistant, with its scope as a visible chip (workspace UI v3 §5): This selection, This page or Whole
 * course, chosen from where the person is, one click to change. A request that clearly reaches further offers Whole
 * course with one tap; the scope is never widened silently. The cost is one plain line (owner 2026-12-01): it pays
 * only for what it uses, up to the one ceiling for a job (or the free credit when lower), and can be stopped any time.
 */
type Scope = "selection" | "page" | "course";
export const selectionKey = (packageId: string) => `alembic.selection.${packageId}`;
const WIDE = /\b(every|all|each|other)\s+(chapters?|units?|modules?|pages?|documents?)\b|\b(whole|entire)\s+course\b|\bacross\s+(the\s+)?(course|chapters)\b/i;

export function AskForm({ packageId, from, fromLabel, credit, panel = false }: { packageId: string; from: string | null; fromLabel: string | null; credit: JobCredit; panel?: boolean }) {
  const [passage, setPassage] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>(from ? "page" : "course");
  const [task, setTask] = useState("");
  const pick = (to: Scope) => setScope(to);
  // The page's name as the studio shows it ("The Periodic Table · Slides"), when this tab knows it.
  const [label, setLabel] = useState(fromLabel);
  useEffect(() => {
    try { const h = JSON.parse(sessionStorage.getItem(`alembic.here.${packageId}`) ?? "null") as { path: string; label: string } | null; if (h && h.path === from) setLabel(h.label); } catch { /* none */ }
  }, [packageId, from]);
  useEffect(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem(selectionKey(packageId)) ?? "null") as { path: string; text: string } | null;
      if (s && from && s.path === from && s.text.trim()) { setPassage(s.text); setScope("selection"); }
    } catch { /* none */ }
  }, [packageId, from]);
  const choices: Array<{ id: Scope; label: string; title: string }> = [
    ...(passage ? [{ id: "selection" as const, label: "This selection", title: passage.slice(0, 200) }] : []),
    ...(from ? [{ id: "page" as const, label: "This page", title: label ?? "" }] : []),
    { id: "course", label: "Whole course", title: "Any page of the course" },
  ];
  const widen = scope !== "course" && WIDE.test(task);
  const short = credit.limit === null;
  const pointsAtText = !passage && scope !== "course" && /\bth(is|at|ese)\s+(paragraph|sentence|passage|bit|part|list|table|example|definition)s?\b/i.test(task);
  return (
    <form action={startAssistantAction} className="panel space-y-4 p-4" data-testid="assistant-ask">
      {panel ? <input type="hidden" name="panel" value="1" /> : null}
      <input type="hidden" name="packageId" value={packageId} />
      <input type="hidden" name="scope" value={scope} />
      {from ? <input type="hidden" name="from" value={from} /> : null}
      {scope !== "course" && from ? <input type="hidden" name="path" value={from} /> : null}
      {scope === "selection" && passage ? <input type="hidden" name="passage" value={passage.slice(0, 3000)} /> : null}
      <label className="block">
        <span className="font-medium">What should the assistant do?</span>
        <textarea
          name="task" required maxLength={MAX_TASK} rows={4} value={task} onChange={(e) => setTask(e.target.value)} className="input mt-2 w-full"
          placeholder={scope === "selection" ? "e.g. Make this clearer for first-year students." : scope === "page" ? "e.g. Add two worked examples after the first section." : "e.g. In chapter 6, add two worked examples on Hess's law."}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2 text-sm" role="radiogroup" aria-label="What it may work on" data-testid="assistant-scope">
        <span className="text-muted">Works on</span>
        {choices.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={scope === c.id} title={c.title} onClick={() => pick(c.id)}
            className={`rounded-full border px-3 py-1 ${scope === c.id ? "border-accent bg-[var(--accent-soft)] text-accent" : "border-edge text-ink hover:bg-elevated"}`}>
            {c.label}{c.id === "page" && label ? <span className="text-muted">: {label}</span> : null}
          </button>
        ))}
      </div>
      {scope === "selection" && passage ? <blockquote className="max-h-24 overflow-auto rounded-md border-l-2 border-accent bg-elevated px-3 py-2 text-xs text-muted">{plainExcerpt(passage)}</blockquote> : null}
      {widen ? (
        <p className="notice flex flex-wrap items-center gap-2 text-sm" role="status">
          This sounds like more than {scope === "selection" ? "the selection" : "this page"}.
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => pick("course")}>Work on the whole course</button>
        </p>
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
