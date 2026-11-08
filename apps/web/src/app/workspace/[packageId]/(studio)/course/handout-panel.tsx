"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Since } from "../handout-banner";

type Result = { changed?: number; added?: number; removed?: number; records?: number; keptPictures?: number; keptParts?: string[]; leftOut?: Array<{ path: string; why: string }>; leftOutCount?: number };
type Line =
  | { stage: "checking" | "records" | "saving" }
  | { stage: "landing"; done: number; total: number }
  | { done: true; ok: true; preview: true; sha: string | null; late: boolean; repeat: boolean; summary: Result }
  | { done: true; ok: true; preview?: undefined; status: "done" | "landing"; late: boolean; repeat: boolean; result: Result }
  | { done: true; ok: false; message: string; problems?: string[] };

type State =
  | { at: "idle" }
  | { at: "uploading"; percent: number | null }
  | { at: "checking" | "records" | "saving" }
  | { at: "landing"; done: number; total: number }
  | { at: "failed"; message: string; problems: string[] }
  | { at: "ready"; sha: string; late: boolean; summary: Result }
  | { at: "back"; text: string; leftOut: Array<{ path: string; why: string }>; more: number };

const NOW = { checking: "Checking the folder…", records: "Checking the course's records…", saving: "Saving the changes…" } as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "12 pages changed, 3 removed, 340 records, 2 left out" (what bringing it back would do). */
function whatChanges(r: Result, late: boolean): string {
  const parts = [
    r.changed ? plural(r.changed, "page changed", "pages changed") : "",
    r.added ? `${r.added} added` : "",
    r.removed ? `${r.removed} removed` : "",
    !late && r.records ? plural(r.records, "record", "records") : "",
    r.leftOutCount ? `${r.leftOutCount} left out` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "nothing changed on the computer";
}

function describe(r: Result, late: boolean, repeat: boolean, landing: boolean): string {
  if (repeat && !landing) return "This folder was already brought back; nothing changed.";
  const pages = whatChanges(r, late);
  if (landing) return `It is going in (${pages}). It finishes by itself; this page shows when it's back.`;
  if (late) return `The page changes came in (${pages}), as changes made elsewhere. The course's records stay as they were.`;
  return `The course is back in Alembic: ${pages}.${r.keptPictures ? ` ${plural(r.keptPictures, "picture", "pictures")} removed on the computer ${r.keptPictures === 1 ? "is" : "are"} still here: remove ${r.keptPictures === 1 ? "it" : "them"} in Alembic if you meant to.` : ""}`;
}

/**
 * Choose the zipped folder: it is sent and checked at once, nothing changes, and the page says what bringing it back
 * would do; one click on "Bring it back" does it (the zip isn't sent twice unless the server lost it).
 */
function BringBack({ packageId, maxBytes, maxLabel, late }: { packageId: string; maxBytes: number; maxLabel: string; late: boolean }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<State>({ at: "idle" });
  const input = useRef<HTMLInputElement | null>(null);
  const busy = state.at === "uploading" || state.at === "checking" || state.at === "records" || state.at === "saving" || state.at === "landing";

  const post = (step: "check" | "go", body: File | null, sha: string | null) => {
    setState(body ? { at: "uploading", percent: 0 } : { at: "saving" });
    const r = new XMLHttpRequest();
    let read = 0, finished = false;
    const take = () => {
      const text = r.responseText;
      let nl: number;
      while ((nl = text.indexOf("\n", read)) >= 0) {
        const raw = text.slice(read, nl);
        read = nl + 1;
        let line: Line;
        try { line = JSON.parse(raw) as Line; } catch { continue; }
        if ("stage" in line) setState(line.stage === "landing" ? { at: "landing", done: line.done, total: line.total } : { at: line.stage });
        else if (line.ok && line.preview) {
          finished = true;
          if (line.repeat || !line.sha) setState({ at: "back", text: "This folder was already brought back; nothing changed.", leftOut: [], more: 0 });
          else setState({ at: "ready", sha: line.sha, late: line.late, summary: line.summary });
        } else if (line.ok) {
          finished = true;
          const leftOut = line.result.leftOut ?? [];
          setState({ at: "back", text: describe(line.result, line.late, line.repeat, line.status === "landing"), leftOut, more: Math.max(0, (line.result.leftOutCount ?? leftOut.length) - leftOut.length) });
          setFile(null);
          if (input.current) input.current.value = "";
          router.refresh();
        } else {
          finished = true;
          setState({ at: "failed", message: line.message, problems: line.problems ?? [] });
        }
      }
    };
    r.open("POST", `/api/hand-back/${encodeURIComponent(packageId)}?step=${step}`);
    r.setRequestHeader("content-type", "application/zip");
    if (sha) r.setRequestHeader("x-alembic-bundle", sha);
    if (body) {
      r.upload.onprogress = (ev) => setState({ at: "uploading", percent: ev.lengthComputable ? Math.round((ev.loaded / ev.total) * 100) : null });
      r.upload.onload = () => setState((st) => (st.at === "uploading" ? { at: "checking" } : st));
    }
    r.onprogress = () => { if (r.status === 200) take(); };
    r.onload = () => {
      if (r.status === 200) { take(); if (!finished) setState({ at: "failed", message: "The answer was cut short. Reload the page to see whether the course is back; if not, send the same zip again.", problems: [] }); return; }
      let reply: { message?: string; resend?: boolean } = {};
      try { reply = JSON.parse(r.responseText) as typeof reply; } catch { /* a front-door page */ }
      // The server no longer has the checked zip: send it again, same click.
      if (r.status === 409 && reply.resend && file && step === "go") { post("go", file, sha); return; }
      setState({ at: "failed", message: reply.message ?? (r.status === 413 ? `That zip is larger than ${maxLabel}, the most that can be brought back at once.` : "The course couldn't be brought back. Please try again."), problems: [] });
    };
    r.onerror = () => setState({ at: "failed", message: "Couldn't reach Alembic. You still have the zip; try again.", problems: [] });
    r.send(body);
  };

  const choose = (f: File | null) => {
    setFile(f);
    if (!f) { setState({ at: "idle" }); return; }
    if (f.size > maxBytes) { setState({ at: "failed", message: `That zip is ${(f.size / (1024 * 1024)).toFixed(1)} MB; at most ${maxLabel} can be brought back at once.`, problems: [] }); return; }
    post("check", f, null);
  };

  return (
    <div className="mt-3 flex flex-col gap-2" data-testid={late ? "hand-back-late-form" : "hand-back-form"}>
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        The zipped course folder <span className="text-muted">(zip the course folder itself; your sources&apos; folder beside it isn&apos;t needed; at most {maxLabel}). Nothing changes until you confirm.</span>
        <input ref={input} type="file" accept=".zip,application/zip" disabled={busy} className="input" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
      </label>
      {busy ? (
        <span role="status" className="text-sm text-muted">
          {state.at === "uploading" ? `Sending the zip…${state.percent !== null ? ` ${state.percent}%` : ""}` : state.at === "landing" ? `Putting the changes in… (${state.done} of ${state.total})` : NOW[state.at as keyof typeof NOW]}
        </span>
      ) : null}
      {state.at === "ready" ? (
        <div className="notice flex flex-col gap-2 text-sm" data-testid="hand-back-summary">
          <p><span className="font-medium">Bringing it back would change:</span> {whatChanges(state.summary, state.late)}.{state.late ? " Only page changes come in; the course's records stay as they are." : ""}</p>
          {state.summary.keptParts?.length ? <p className="text-muted">Not removed (a chapter&apos;s parts go only with the chapter): {state.summary.keptParts.slice(0, 5).join(", ")}{state.summary.keptParts.length > 5 ? ", …" : ""}</p> : null}
          {state.summary.leftOut?.length ? (
            <details className="text-muted"><summary className="cursor-pointer">Left out ({state.summary.leftOutCount})</summary>
              <ul className="list-disc pl-5">{state.summary.leftOut.map((x) => <li key={x.path} className="break-all">{x.path}: {x.why}</li>)}</ul>
            </details>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => post("go", null, state.sha)} data-testid="hand-back-confirm">{late ? "Bring in its page changes" : "Bring it back"}</button>
            <button type="button" className="underline" onClick={() => { setFile(null); setState({ at: "idle" }); if (input.current) input.current.value = ""; }}>Choose another zip</button>
          </div>
        </div>
      ) : null}
      {state.at === "failed" ? (
        <div role="alert" className="text-sm text-danger">
          <p>{state.message}</p>
          {state.problems.length ? <ul className="mt-1 list-disc pl-5">{state.problems.map((p, k) => <li key={k}>{p}</li>)}</ul> : null}
        </div>
      ) : null}
      {state.at === "back" ? (
        <div role="status" className="text-sm">
          <p className="text-ok">{state.text}</p>
          {state.leftOut.length ? (
            <>
              <p className="mt-1 text-muted">Left out:</p>
              <ul className="list-disc pl-5 text-muted">{state.leftOut.map((x) => <li key={x.path} className="break-all">{x.path}: {x.why}</li>)}</ul>
              {state.more ? <p className="text-muted">…and {state.more} more.</p> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Work on the course on my computer (design §7.5 b), for the owner: hand it out (one click: the folder downloads),
 * download it again, bring it back, or take it back without the computer.
 */
export function HandoutPanel({ packageId, out, lateOk, maxBytes, maxLabel, takeBack }: {
  packageId: string;
  out: { at: string; returning: boolean } | null;
  lateOk: boolean;
  maxBytes: number;
  maxLabel: string;
  takeBack: () => Promise<void>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/hand-out/${encodeURIComponent(packageId)}`, { method: "POST" });
      if (!r.ok || !(r.headers.get("content-type") ?? "").includes("zip")) {
        let message = "The course couldn't be handed out. Please try again.";
        try { message = ((await r.json()) as { message?: string }).message ?? message; } catch { /* not ours */ }
        setError(message);
        return;
      }
      const blob = await r.blob();
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "course.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      router.refresh();
    } catch {
      setError("Couldn't reach Alembic. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="on-my-computer" className="panel p-4 lg:col-span-2" data-testid="handout-panel">
      <h2 className="font-medium">{out ? (out.returning ? "Being brought back from your computer" : <>On your computer since <Since at={out.at} /></>) : "Work on it on your computer"}</h2>
      {!out ? (
        <>
          <p className="mt-1 text-sm text-muted">
            Hand the course to your computer to work on it there with Coursewerk. You get one zipped folder, with the
            sources you uploaded beside it. Everyone can keep editing here; the assistant waits until the course comes back.
          </p>
          <button type="button" className="btn btn-primary btn-sm mt-3" onClick={download} disabled={busy} aria-busy={busy} data-testid="hand-out">{busy ? "Preparing the folder…" : "Hand to my computer"}</button>
        </>
      ) : out.returning ? (
        <>
          <p className="mt-1 text-sm text-muted">Its changes are going in. This finishes by itself.</p>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted">Taking too long? Take it back without the computer…</summary>
            <form action={takeBack} className="mt-2">
              <p>Bringing it back stops; what already came in stays, and the assistant can work on the course again.</p>
              <button className="btn btn-ghost btn-sm mt-2" data-testid="take-back-returning">Take it back</button>
            </form>
          </details>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted">When you&apos;re done there, bring it back: what changed only on your computer comes in; a page changed in both places keeps both versions for you to choose.</p>
          <BringBack packageId={packageId} maxBytes={maxBytes} maxLabel={maxLabel} late={false} />
          <div className="mt-4 flex flex-wrap items-start gap-3 border-t border-edge-soft pt-3 text-sm">
            <button type="button" className="btn btn-ghost btn-sm" onClick={download} disabled={busy} aria-busy={busy} data-testid="hand-out-again">{busy ? "Preparing the folder…" : "Download the folder again"}</button>
            <details className="min-w-0 flex-1">
              <summary className="cursor-pointer text-muted">Take it back without the computer…</summary>
              <form action={takeBack} className="mt-2">
                <p>The course stays as it is here, and the assistant can work on it again. If you bring the folder back later, only its page changes come in.</p>
                <button className="btn btn-ghost btn-sm mt-2" data-testid="take-back">Take it back</button>
              </form>
            </details>
          </div>
        </>
      )}
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
      {!out && lateOk ? (
        <details className="mt-4 border-t border-edge-soft pt-3 text-sm">
          <summary className="cursor-pointer text-muted">Bring in a folder you took back without the computer</summary>
          <p className="mt-1 text-muted">Only its page changes come in, as changes made elsewhere; the course&apos;s records stay as they are.</p>
          <BringBack packageId={packageId} maxBytes={maxBytes} maxLabel={maxLabel} late />
        </details>
      ) : null}
    </section>
  );
}
