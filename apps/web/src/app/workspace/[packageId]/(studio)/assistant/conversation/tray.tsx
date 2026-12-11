"use client";

import { TAP, TAP_SQ } from "@/components/tap";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, FileText, Lock, Pencil, ScrollText, Undo2 } from "lucide-react";
import { BusyButton } from "@/components/busy-button";
import type { Tray } from "@/lib/assistant-thread";

type DiffLine = { op: "same" | "add" | "remove"; text: string } | { op: "fold"; count: number };
interface Diff { path: string; kind: "text" | "figure" | "log"; before: string | null; after: string | null; added: number; removed: number; lines: { ok: true; lines: DiffLine[] } | { ok: false; reason: string } | null }

/**
 * The changed-files tray (assistant-sessions-v3 §6, the mock-up): what the assistant changed and nobody kept yet.
 * Each file opens to Changes / Before / After (read from the server, which re-checks the person, §7.1) and can be left
 * out; Keep changes saves the rest as one change (undoable from History); Discard asks once. While a reply works the
 * buttons wait for it. On a phone the tray starts folded when it lists several files; with one file it starts open on
 * that file's changes (§22.5), and an open diff gets most of the panel's height (the Keep bar stays, compact).
 */
export function ChangesTray({ conversationId, tray, working, ended, onKeep, onDiscard, onLeaveOut }: {
  conversationId: string; tray: Tray; working: boolean; ended: boolean;
  onKeep: () => Promise<unknown>; onDiscard: () => Promise<unknown>; onLeaveOut: (path: string) => Promise<unknown>;
}) {
  const n = tray.files.length;
  const [folded, setFolded] = useState(false);
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const small = window.matchMedia("(max-width: 639px)").matches;
    setPhone(small);
    if (small && trayStartsFolded(n)) setFolded(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [confirm, setConfirm] = useState(false);
  // How many files show their changes: an open diff on a phone gives the tray most of the height (§22.5).
  const [openFiles, setOpenFiles] = useState(0);
  const k = tray.proposals.length;
  const waits = working || tray.keeping;
  const what = [n ? `${n} ${n === 1 ? "file" : "files"} changed` : "", k ? `${k} ${k === 1 ? "course change" : "course changes"} proposed` : ""].filter(Boolean).join(" · ");
  return (
    <section className={`flex max-h-[46%] shrink-0 flex-col border-t border-edge bg-surface ${openFiles && !folded ? "max-sm:max-h-[78%]" : "max-sm:max-h-[52%]"}`} aria-label="Changed files" data-testid="conversation-tray">
      <button type="button" className="flex min-h-11 w-full items-center gap-2 px-4 py-2 text-left text-sm" aria-expanded={!folded} onClick={() => setFolded(!folded)} data-testid="conversation-tray-toggle">
        <Pencil aria-hidden className="size-3.5" />
        <span className="font-semibold">{what}</span>
        <span className="text-faint">· {tray.keeping ? "saving…" : working ? "still working" : "not saved yet"}</span>
        <span className="ml-auto text-xs text-accent">{folded ? "Show" : "Hide"}</span>
      </button>
      {folded ? null : (
        <div className="min-h-0 overflow-auto px-2.5 pb-1.5">
          {tray.files.map((f) => <FileEntry key={f.path} conversationId={conversationId} f={f} disabled={waits || ended} onLeaveOut={onLeaveOut}
            startOpen={phone && n === 1} onOpenChange={(o) => setOpenFiles((k) => Math.max(0, k + (o ? 1 : -1)))} />)}
          {k ? (
            <div className="border-t border-edge-soft px-1.5 py-2 text-sm" data-testid="conversation-tray-proposals">
              <p className="text-xs text-muted">Proposed course changes: Keep sends them to the course owner or deputy to approve.</p>
              <ul className="mt-1 list-disc pl-5">{tray.proposals.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </div>
          ) : null}
        </div>
      )}
      {tray.reason ? <p className="px-4 pb-1 text-xs text-warn" role="status">{tray.reason}</p> : null}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-edge-soft bg-surface px-4 py-2.5 max-sm:py-1.5">
        <BusyButton className={`btn btn-primary btn-sm ${TAP}`} pending="Saving…" disabled={waits} onClick={onKeep} testId="conversation-keep"
          title={working ? "Waits for this reply to end" : undefined}>
          <Check aria-hidden className="size-3.5" />Keep changes
        </BusyButton>
        {confirm ? (
          <span className="flex basis-full flex-wrap items-center gap-2 text-sm">
            <span>Discard {n === 0 ? "the proposed course changes" : n === 1 ? "the changed file" : `${n} changed files`}? The pages stay as they are.</span>
            <BusyButton className={`btn btn-danger btn-sm ${TAP}`} pending="Discarding…" disabled={waits} onClick={async () => { await onDiscard(); setConfirm(false); }} testId="conversation-discard-yes">Discard</BusyButton>
            <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => setConfirm(false)}>Cancel</button>
          </span>
        ) : (
          <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} disabled={waits} onClick={() => setConfirm(true)} data-testid="conversation-discard">Discard</button>
        )}
        <span className={`basis-full text-xs text-faint ${openFiles ? "max-sm:hidden" : ""}`}>Kept changes are saved like anyone’s edit, checked the usual way, and can be undone from History.</span>
      </div>
    </section>
  );
}

/** Does the tray start folded on a phone? Only with several files: one file starts open on its changes (§22.5). */
export const trayStartsFolded = (files: number) => files > 1;

function FileEntry({ conversationId, f, disabled, onLeaveOut, startOpen = false, onOpenChange }: { conversationId: string; f: Tray["files"][number]; disabled: boolean; onLeaveOut: (path: string) => Promise<unknown>; startOpen?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpenState] = useState(false);
  const openRef = useRef(false);
  const changeRef = useRef(onOpenChange);
  changeRef.current = onOpenChange;
  const setOpen = (o: boolean) => { if (o === openRef.current) return; openRef.current = o; setOpenState(o); changeRef.current?.(o); };
  useEffect(() => () => { if (openRef.current) changeRef.current?.(false); }, []);
  useEffect(() => { if (startOpen) setOpen(true); }, [startOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<"changes" | "before" | "after">("changes");
  const [diff, setDiff] = useState<Diff | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Read when opened, and again when the file's counts change (the assistant changed it again).
  const key = `${f.added ?? ""}:${f.removed ?? ""}`;
  useEffect(() => {
    if (!open) return;
    let gone = false;
    setErr(null);
    void (async () => {
      try {
        const r = await fetch(`/api/assistant/conversations/${encodeURIComponent(conversationId)}/diff?path=${encodeURIComponent(f.path)}`, { cache: "no-store" });
        const j = (await r.json().catch(() => null)) as { ok?: boolean; diff?: Diff; message?: string } | null;
        if (gone) return;
        if (!r.ok || !j?.diff) setErr(j?.message ?? "The changes can't be shown right now.");
        else setDiff(j.diff);
      } catch { if (!gone) setErr("The changes can't be shown right now."); }
    })();
    return () => { gone = true; };
  }, [open, conversationId, f.path, key]);
  const added = diff?.added ?? f.added;
  const removed = diff?.removed ?? f.removed;
  return (
    <div className="border-b border-edge-soft last:border-b-0" data-testid="conversation-tray-file">
      <button type="button" className="flex min-h-11 w-full items-center gap-2 px-1.5 py-2 text-left text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`} />
        {f.records ? <ScrollText aria-hidden className="size-3.5 shrink-0 text-muted" /> : f.private ? <Lock aria-hidden className="size-3.5 shrink-0 text-muted" /> : <FileText aria-hidden className="size-3.5 shrink-0 text-muted" />}
        <span className="min-w-0 flex-1 truncate"><span>{f.label}</span> <span className="font-mono text-[11.5px] text-faint">{f.path}</span></span>
        {f.private ? <span className="shrink-0 rounded-full border border-edge px-1.5 text-[11px] text-muted">Instructors only</span> : null}
        {added !== null && removed !== null ? <span className="shrink-0 font-mono text-xs"><span className="text-ok">+{added}</span> <span className="text-danger">−{removed}</span></span> : null}
      </button>
      {open ? (
        <div className="pb-2">
          {/* One compact row (§22.5: on a phone the toolbar took the diff's room). */}
          <div className="flex items-center gap-1 border-t border-edge-soft px-2 py-1">
            <span className="inline-flex overflow-hidden rounded-md border border-edge" role="group" aria-label="Show">
              {(["changes", "before", "after"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
                  className={`min-h-[26px] px-2 text-xs ${TAP_SQ} ${mode === m ? "bg-[var(--accent-soft)] text-ink" : "text-muted"}`}>{m === "changes" ? "Changes" : m === "before" ? "Before" : "After"}</button>
              ))}
            </span>
            <span className="flex-1" />
            <BusyButton className={`btn btn-ghost btn-sm shrink-0 max-sm:px-2 ${TAP}`} pending="Leaving it out…" disabled={disabled} onClick={() => onLeaveOut(f.path)} title="Drops this file from the changes and puts it back as it was in the assistant's copy; the assistant is told.">
              <Undo2 aria-hidden className="size-3.5" /><span className="max-sm:hidden">Leave this file out</span><span className="sm:hidden">Leave out</span>
            </BusyButton>
          </div>
          {err ? <p className="px-2 text-xs text-warn" role="status">{err}</p> : !diff ? <p className="px-2 text-xs text-muted" role="status">Reading the changes…</p> : <DiffView d={diff} mode={mode} />}
        </div>
      ) : null}
    </div>
  );
}

function DiffView({ d, mode }: { d: Diff; mode: "changes" | "before" | "after" }) {
  if (d.kind === "figure") return <p className="px-2 text-xs text-muted">A picture: it shows in the page once kept.</p>;
  // Long lines wrap anywhere (a URL or a formula with no space never pushes the diff sideways, §22.5); on a phone the
  // diff takes the room it is given.
  const box = "max-h-72 overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-xs leading-[1.55] max-sm:max-h-[55dvh]";
  if (d.kind === "log") return <pre className={`${box} px-2`}>{d.after}</pre>;
  if (mode !== "changes") {
    const t = mode === "before" ? d.before : d.after;
    return t === null ? <p className="px-2 text-xs text-muted">{mode === "before" ? "(nothing: this file is new)" : "(removed)"}</p> : <pre className={`${box} px-2`}>{t}</pre>;
  }
  if (!d.lines || !d.lines.ok) return <p className="px-2 text-xs text-muted">Too large to compare here: see Before and After.</p>;
  return (
    <div className={box} data-testid="conversation-diff">
      {d.before === null ? <p className="px-2 font-sans text-faint">(nothing before: this file is new)</p> : null}
      {d.lines.lines.map((l, k) => l.op === "fold"
        ? <div key={k} className="px-2 font-sans text-faint">… {l.count} unchanged {l.count === 1 ? "line" : "lines"} …</div>
        : (
          <div key={k} className={`flex px-2 ${l.op === "add" ? "bg-[color-mix(in_oklab,var(--ok)_14%,transparent)]" : l.op === "remove" ? "bg-[color-mix(in_oklab,var(--danger)_14%,transparent)]" : ""}`}>
            <span aria-hidden className={`w-4 shrink-0 select-none ${l.op === "add" ? "text-ok" : l.op === "remove" ? "text-danger" : "text-faint"}`}>{l.op === "add" ? "+" : l.op === "remove" ? "−" : " "}</span>
            <span className="sr-only">{l.op === "add" ? "added: " : l.op === "remove" ? "removed: " : ""}</span>
            <span className="min-w-0">{l.text || " "}</span>
          </div>
        ))}
    </div>
  );
}
