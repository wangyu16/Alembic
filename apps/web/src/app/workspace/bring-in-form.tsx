"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Line =
  | { stage: "checking" | "creating" }
  | { done: true; ok: true; packageId: string; title: string; chapters: number; files: number; leftOut: Array<{ path: string; why: string }>; suggested: number }
  | { done: true; ok: false; message: string; problems?: string[] };

type State =
  | { at: "idle" }
  | { at: "uploading"; percent: number | null }
  | { at: "checking" }
  | { at: "creating" }
  | { at: "failed"; message: string; problems: string[] }
  | { at: "made"; packageId: string; title: string; leftOut: Array<{ path: string; why: string }> };

const NOW: Record<"uploading" | "checking" | "creating", string> = {
  uploading: "Sending the zip…",
  checking: "Checking the course…",
  creating: "Making the course… (a minute or two for a large one)",
};

/**
 * Bring in a course from my computer (design §7.5a): choose the zipped course folder; it is sent, checked and made
 * into a new course, each step shown as it happens; every problem is listed at once when it can't be brought in.
 */
export function BringInForm({ maxBytes, maxLabel }: { maxBytes: number; maxLabel: string }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [state, setState] = useState<State>({ at: "idle" });
  const xhr = useRef<XMLHttpRequest | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const busy = state.at === "uploading" || state.at === "checking" || state.at === "creating";
  const tooLarge = !!file && file.size > maxBytes;

  const pick = (f: File | null) => {
    setFile(f);
    setState(f && f.size > maxBytes
      ? { at: "failed", message: `That zip is ${(f.size / (1024 * 1024)).toFixed(1)} MB; at most ${maxLabel} can be brought in at once. Leave out large videos or sources and zip it again.`, problems: [] }
      : { at: "idle" });
  };

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || tooLarge || busy) return;
    setState({ at: "uploading", percent: 0 });
    const r = new XMLHttpRequest();
    xhr.current = r;
    let read = 0;
    let finished = false;
    // The answer comes as JSON lines: each stage as it starts, then the result.
    const take = () => {
      const text = r.responseText;
      let nl: number;
      while ((nl = text.indexOf("\n", read)) >= 0) {
        const raw = text.slice(read, nl);
        read = nl + 1;
        let line: Line;
        try { line = JSON.parse(raw) as Line; } catch { continue; }
        if ("stage" in line) setState({ at: line.stage });
        else if (line.ok) {
          finished = true;
          // The course list below gains the new course at once (it would otherwise show it only after a reload).
          // Done: the form empties, so a second click can't make the same course twice (blind round E2).
          if (line.leftOut.length) { setState({ at: "made", packageId: line.packageId, title: line.title, leftOut: line.leftOut }); setFile(null); setTitle(""); if (fileInput.current) fileInput.current.value = ""; router.refresh(); }
          else router.push(`/workspace/${line.packageId}/course`);
        } else {
          finished = true;
          setState({ at: "failed", message: line.message, problems: line.problems ?? [] });
        }
      }
    };
    r.open("POST", "/api/bring-in");
    r.setRequestHeader("content-type", "application/zip");
    r.setRequestHeader("x-alembic-title", encodeURIComponent(title.trim()));
    try { r.setRequestHeader("x-alembic-tz", encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)); } catch { /* the server uses UTC */ }
    r.upload.onprogress = (ev) => setState({ at: "uploading", percent: ev.lengthComputable ? Math.round((ev.loaded / ev.total) * 100) : null });
    r.upload.onload = () => setState((s) => (s.at === "uploading" ? { at: "checking" } : s));
    r.onprogress = () => { if (r.status === 200) take(); };
    r.onload = () => {
      if (r.status === 200) { take(); if (!finished) setState({ at: "failed", message: "The answer was cut short. Look in Your courses below: if the course isn't there, try again.", problems: [] }); return; }
      let message = r.status === 413 ? `That zip is larger than ${maxLabel}, the most that can be brought in at once.` : "The course couldn't be brought in. Please try again.";
      try { message = (JSON.parse(r.responseText) as { message?: string }).message ?? message; } catch { /* a front-door page, not ours */ }
      setState({ at: "failed", message, problems: [] });
    };
    r.onerror = () => setState({ at: "failed", message: "Couldn't reach Alembic. You still have the zip; try again.", problems: [] });
    r.send(file);
  };

  return (
    <form onSubmit={send} className="mt-3 flex flex-col gap-3" data-testid="bring-in-form">
      <p className="text-sm text-muted">
        Made a course on your computer? Zip the course folder and bring it in as a new course: every file is checked,
        and every page starts as a draft. At most {maxLabel} in all; a single file over 4 MB is left out.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          Zipped course folder
          <input ref={fileInput} type="file" accept=".zip,application/zip" required disabled={busy} onChange={(e) => pick(e.target.files?.[0] ?? null)} className="input" data-testid="bring-in-file" />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          Course title <span className="text-muted">(optional: the folder&apos;s own title otherwise)</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} disabled={busy} className="input" data-testid="bring-in-title" />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={busy || !file || tooLarge} aria-busy={busy} data-testid="bring-in-submit">
          {busy ? "Bringing in…" : "Bring in"}
        </button>
        {busy ? (
          <span role="status" className="text-sm text-muted" data-testid="bring-in-progress">
            {NOW[state.at as keyof typeof NOW]}{state.at === "uploading" && state.percent !== null ? ` ${state.percent}%` : ""}
          </span>
        ) : null}
      </div>
      {state.at === "failed" ? (
        <div role="alert" className="text-sm text-danger" data-testid="bring-in-problems">
          <p>{state.message}</p>
          {state.problems.length ? <ul className="mt-1 list-disc pl-5">{state.problems.map((p, k) => <li key={k}>{p}</li>)}</ul> : null}
        </div>
      ) : null}
      {state.at === "made" ? (
        <div role="status" className="text-sm" data-testid="bring-in-made">
          <p className="text-ok">“{state.title}” is in your courses. {state.leftOut.length} {state.leftOut.length === 1 ? "file was" : "files were"} left out:</p>
          <ul className="mt-1 list-disc pl-5 text-muted">{state.leftOut.slice(0, 100).map((x) => <li key={x.path}>{x.path}: {x.why}</li>)}</ul>
          {state.leftOut.length > 100 ? <p className="text-muted">…and {state.leftOut.length - 100} more.</p> : null}
          <p className="mt-2"><a className="btn btn-primary btn-sm" href={`/workspace/${state.packageId}/course`}>Open the course</a></p>
        </div>
      ) : null}
    </form>
  );
}
