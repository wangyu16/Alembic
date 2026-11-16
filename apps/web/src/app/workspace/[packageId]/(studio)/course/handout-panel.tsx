"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Since } from "../handout-banner";

type Page = { title: string; path: string; kind: "add" | "change" | "delete"; both: boolean };
type Result = {
  changed?: number; added?: number; removed?: number; records?: number; keptPictures?: number; keptParts?: string[];
  pages?: Page[]; bothCount?: number; settingsChanged?: boolean; sourcesFolderIgnored?: boolean;
  leftOut?: Array<{ path: string; why: string }>; leftOutText?: string[]; leftOutCount?: number;
};
type Line =
  | { stage: "checking" | "records" | "saving" }
  | { stage: "landing"; done: number; total: number }
  | { done: true; ok: true; preview: true; sha: string | null; late: boolean; repeat: boolean; summary: Result }
  | { done: true; ok: true; preview?: undefined; status: "done" | "landing"; late: boolean; repeat: boolean; result: Result; bothChanged?: Array<{ path: string; title: string; item?: string }> }
  | { done: true; ok: false; message: string; problems?: string[] };

/** What the panel says after an action (it stays when the page refreshes underneath). */
type CourseState = "in" | "out" | "returning";
/** `forState`: the course's state the note was written for; when the page reads another (another tab acted), it goes. */
export type Notice = { text: string; link?: { href: string; label: string }; tone: "ok" | "danger"; forState?: CourseState };

type State =
  | { at: "idle" }
  | { at: "uploading"; percent: number | null }
  | { at: "sending" | "checking" | "records" | "saving" | "landing" }
  | { at: "failed"; message: string; problems: string[] }
  | { at: "ready"; sha: string; late: boolean; summary: Result };

const NOW = { sending: "Sending the folder…", checking: "Checking the folder…", records: "Checking the course's review history…", saving: "Saving the changes…", landing: "Putting the changes in…" } as const;
/** Links, toggles and small buttons in the panel: at least 24 px tall, a comfortable tap on a phone. */
const TAP = "cursor-pointer min-h-6 py-0.5";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pages = (n: number) => plural(n, "page", "pages");

/** "2 pages changed, 1 added, 1 removed" (what bringing it back would do, or did). */
function whatChanges(r: Result, late: boolean): string {
  const parts = [
    r.changed ? `${pages(r.changed)} changed` : "",
    r.added ? `${pages(r.added)} added` : "",
    r.removed ? `${pages(r.removed)} removed` : "",
    !late && r.records ? "the course's review history" : "",
  ].filter(Boolean);
  return parts.join(", ");
}

/** The pages, by title, collapsed past ten. */
function PageList({ list }: { list: Page[] }) {
  if (!list.length) return null;
  const word = (p: Page) => (p.kind === "add" ? "new" : p.kind === "delete" ? "removed" : "changed");
  const item = (p: Page) => (
    <li key={p.path} className="break-words">{p.title} <span className="text-muted">({word(p)})</span>{p.both ? <span className="text-warn"> · also changed here: will need your choice if the changes meet</span> : null}</li>
  );
  return list.length <= 10
    ? <ul className="list-disc pl-5">{list.map(item)}</ul>
    : (
      <details><summary className={TAP}>{list.length} pages</summary><ul className="list-disc pl-5">{list.map(item)}</ul></details>
    );
}

/**
 * Choose the zipped folder: it is sent and checked at once, nothing changes, and the page says what bringing it back
 * would do; one click on "Bring it back" does it (the zip isn't sent twice unless the server lost it). What happened
 * is said by the panel (`onDone`), so it stays when the page refreshes to its new state.
 */
function BringBack({ packageId, maxBytes, maxLabel, late, onDone }: { packageId: string; maxBytes: number; maxLabel: string; late: boolean; onDone: (n: Notice, expect?: CourseState) => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<State>({ at: "idle" });
  const input = useRef<HTMLInputElement | null>(null);
  const busy = state.at === "uploading" || state.at === "sending" || state.at === "checking" || state.at === "records" || state.at === "saving" || state.at === "landing";
  const reset = () => { setFile(null); setState({ at: "idle" }); if (input.current) input.current.value = ""; };

  const finished = (line: Extract<Line, { ok: true; preview?: undefined }>) => {
    const r = line.result;
    const what = whatChanges(r, line.late);
    let text: string;
    let link: Notice["link"];
    if (line.repeat && line.status === "done") text = "This folder was already brought back; nothing changed.";
    else if (line.status === "landing") text = `Bringing it back${what ? ` (${what})` : ""}: it goes on by itself, and this page shows when it's back.`;
    else {
      const both = line.bothChanged ?? [];
      text = line.late
        ? `Brought in${what ? `: ${what}` : ": nothing changed"}, as changes made elsewhere. The course's review history stays as it was.`
        : `Brought back${what ? `: ${what}` : ": nothing had changed on the computer"}.`;
      if (r.keptPictures) text += ` ${plural(r.keptPictures, "picture", "pictures")} removed on the computer ${r.keptPictures === 1 ? "is" : "are"} still here: remove ${r.keptPictures === 1 ? "it" : "them"} in Alembic if you meant to.`;
      if (both.length) {
        text += ` ${both.length === 1 ? `“${both[0]!.title}” was` : `${both.length} pages were`} changed in both places: choose which version to keep.`;
        // Straight to the page's own item when there is one; the list otherwise (blind round H2, U2).
        link = both.length === 1 && both[0]!.item
          ? { href: `/workspace/${packageId}/needs-you#item-${both[0]!.item}`, label: "Choose" }
          : { href: `/workspace/${packageId}/needs-you`, label: "Choose for each" };
      }
    }
    onDone({ text, ...(link ? { link } : {}), tone: "ok" }, line.status === "done" ? "in" : "returning");
    reset();
    router.refresh();
  };

  const post = (step: "check" | "go", body: File | null, sha: string | null) => {
    setState(body ? { at: "uploading", percent: 0 } : { at: "sending" });
    const r = new XMLHttpRequest();
    let read = 0, done = false;
    const take = () => {
      const text = r.responseText;
      let nl: number;
      while ((nl = text.indexOf("\n", read)) >= 0) {
        const raw = text.slice(read, nl);
        read = nl + 1;
        let line: Line;
        try { line = JSON.parse(raw) as Line; } catch { continue; }
        if ("stage" in line) setState({ at: line.stage });
        else if (line.ok && line.preview) {
          done = true;
          if (line.repeat || !line.sha) { onDone({ text: "This folder was already brought back; nothing changed.", tone: "ok" }); reset(); }
          else setState({ at: "ready", sha: line.sha, late: line.late, summary: line.summary });
        } else if (line.ok) {
          done = true;
          finished(line);
        } else {
          done = true;
          setState({ at: "failed", message: line.message, problems: line.problems ?? [] });
          router.refresh(); // another tab may have changed the course meanwhile (taken it back): the panel says so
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
      if (r.status === 200) { take(); if (!done) setState({ at: "failed", message: "The answer was cut short. Reload the page to see whether the course is back; if not, send the same zip again.", problems: [] }); return; }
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

  const summary = state.at === "ready" ? state.summary : null;
  const what = summary ? whatChanges(summary, state.at === "ready" && state.late) : "";
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-2" data-testid={late ? "hand-back-late-form" : "hand-back-form"}>
      <label className="flex min-w-0 flex-col gap-1 text-sm">
        The zipped course folder <span className="text-muted">(zip the course folder itself; your sources’ folder beside it isn’t needed; at most {maxLabel}). Nothing changes until you confirm.</span>
        <input ref={input} type="file" accept=".zip,application/zip" disabled={busy} className="input w-full min-w-0 max-w-full" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
      </label>
      {busy ? (
        <span role="status" className="text-sm text-muted">
          {state.at === "uploading" ? `Sending the folder…${state.percent !== null ? ` ${state.percent}%` : ""}` : NOW[state.at as keyof typeof NOW]}
        </span>
      ) : null}
      {summary && state.at === "ready" ? (
        <div className="notice flex min-w-0 flex-col gap-2 text-sm" data-testid="hand-back-summary">
          <p className="font-medium">{what ? `Bringing it back would bring: ${what}.` : "Nothing changed on the computer."}{state.late ? " Only page changes come in; the course's review history stays as it is." : ""}</p>
          <PageList list={summary.pages ?? []} />
          {summary.bothCount ? <p>{summary.bothCount === 1 ? "One page was" : `${summary.bothCount} pages were`} also changed here since you handed the course out: where the changes meet, both versions are kept and you choose.</p> : null}
          {summary.keptParts?.length ? <p className="text-muted">Not removed (a chapter’s pages go only with the chapter): {summary.keptParts.slice(0, 5).join(", ")}{summary.keptParts.length > 5 ? ", …" : ""}</p> : null}
          {summary.settingsChanged ? <p className="text-muted">Changes to the course’s settings (chapters, title) aren’t brought back: make them in Alembic.</p> : null}
          {summary.sourcesFolderIgnored ? <p className="text-muted">Your sources folder isn’t brought back: sources stay as they are.</p> : null}
          {summary.leftOutText?.length ? (
            <details className="text-muted"><summary className={TAP}>Left out ({summary.leftOutCount})</summary>
              <ul className="list-disc pl-5">{summary.leftOutText.map((t, k) => <li key={k} className="break-words">{t}</li>)}</ul>
            </details>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => post("go", null, state.sha)} data-testid="hand-back-confirm">{late ? "Bring in its page changes" : "Bring it back"}</button>
            <button type="button" className={`underline ${TAP}`} onClick={reset}>Choose another zip</button>
          </div>
        </div>
      ) : null}
      {state.at === "failed" ? (
        <div role="alert" className="text-sm text-danger">
          <p>{state.message}</p>
          {state.problems.length ? <ul className="mt-1 list-disc pl-5">{state.problems.map((p, k) => <li key={k} className="break-words">{p}</li>)}</ul> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Work on the course on my computer (design §7.5 b), for the owner: hand it out (one click: the folder downloads),
 * download it again, bring it back, or take it back without the computer. Each action says what happened at once.
 */
export function HandoutPanel({ packageId, out, lateOk, maxBytes, maxLabel, takeBack }: {
  packageId: string;
  out: { at: string; returning: boolean } | null;
  /** How the last hand-out ended, when its folder may still be brought in: taken back here, or brought back. */
  lateOk: "taken-back" | "back" | null;
  maxBytes: number;
  maxLabel: string;
  takeBack: () => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // The course's state as the page reads it; a note written for another state is gone (another tab brought the course
  // back or took it back, and this one re-read it on refocus).
  const serverState: CourseState = out ? (out.returning ? "returning" : "out") : "in";
  const say = (n: Notice, forState: CourseState = serverState) => setNotice({ ...n, forState });
  useEffect(() => { setNotice((n) => (n?.forState && n.forState !== serverState ? null : n)); }, [serverState]);
  // What the page will say after its refresh, shown at once: handed out just now / taken back just now.
  const [local, setLocal] = useState<{ out: { at: string; returning: boolean } | null; since: number } | null>(null);
  const [taking, startTaking] = useTransition();
  const shown = local && Date.now() - local.since < 60_000 ? local.out : out;
  // Back to this tab: read the course's state again (it may have been taken back or brought back elsewhere).
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") { setLocal(null); router.refresh(); } };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [router]);

  const download = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await fetch(`/api/hand-out/${encodeURIComponent(packageId)}`, { method: "POST" });
      if (!r.ok || !(r.headers.get("content-type") ?? "").includes("zip")) {
        let message = "The course couldn't be handed out. Please try again.";
        try { message = ((await r.json()) as { message?: string }).message ?? message; } catch { /* not ours */ }
        setError(message);
        return;
      }
      const again = r.headers.get("x-alembic-handout") === "again";
      const blob = await r.blob();
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? "course.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (!again) setLocal({ out: { at: new Date().toISOString(), returning: false }, since: Date.now() });
      say({ text: again ? `Downloaded again: ${name}, the same folder as before.` : `The course is on your computer now: ${name} is in your downloads. Unzip it and work on it there; bring it back here when you're done.`, tone: "ok" }, "out");
      router.refresh();
    } catch {
      setError("Couldn't reach Alembic. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const doTakeBack = () => startTaking(async () => {
    setError(null);
    const r = await takeBack();
    if (r.ok) { setLocal({ out: null, since: Date.now() }); say({ text: r.message, tone: "ok" }, "in"); }
    else say({ text: r.message, tone: "danger" });
    router.refresh();
  });

  const takeBackBox = (returning: boolean) => (
    <details className={returning ? "mt-3 min-w-0 text-sm" : "min-w-0 flex-1 basis-56"}>
      <summary className={`${TAP} text-muted`}>{returning ? "Taking too long? Take it back without the computer…" : "Take it back without the computer…"}</summary>
      <div className="mt-2">
        <p>{returning ? "Bringing it back stops; what already came in stays, and the assistant can work on the course again." : "The course stays as it is here, and the assistant can work on it again. If you bring the folder back later, only its page changes come in."}</p>
        <button type="button" className="btn btn-ghost btn-sm mt-2" onClick={doTakeBack} disabled={taking} aria-busy={taking} data-testid={returning ? "take-back-returning" : "take-back"}>{taking ? "Taking it back…" : "Take it back"}</button>
      </div>
    </details>
  );

  return (
    <section id="on-my-computer" className="panel min-w-0 p-4 lg:col-span-2" data-testid="handout-panel">
      <h2 className="font-medium">{shown ? (shown.returning ? "Being brought back from your computer" : <>On your computer since <Since at={shown.at} /></>) : "Work on it on your computer"}</h2>
      {notice ? (
        <p role="status" className={`mt-2 break-words text-sm ${notice.tone === "ok" ? "text-ok" : "text-danger"}`} data-testid="handout-notice">
          {notice.text}{notice.link ? <> <a className="underline" href={notice.link.href}>{notice.link.label}</a></> : null}
        </p>
      ) : null}
      {!shown ? (
        <>
          <p className="mt-1 text-sm text-muted">
            Hand the course to your computer to work on it there, in your own editor or with your course type’s tools. You get one zipped folder, with the
            sources you uploaded beside it. Everyone can keep editing here; the assistant waits until the course comes back.
          </p>
          <button type="button" className="btn btn-primary btn-plain-phone btn-sm mt-3" onClick={download} disabled={busy} aria-busy={busy} data-testid="hand-out">{busy ? "Preparing the folder…" : "Hand to my computer"}</button>
        </>
      ) : shown.returning ? (
        <>
          <p className="mt-1 text-sm text-muted">Its changes are going in. This finishes by itself.</p>
          {takeBackBox(true)}
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted">When you’re done there, bring it back: what changed only on your computer comes in; a page changed in both places keeps both versions for you to choose.</p>
          <BringBack packageId={packageId} maxBytes={maxBytes} maxLabel={maxLabel} late={false} onDone={(n, expect) => { say(n, expect); if (expect === "in") setLocal({ out: null, since: Date.now() }); }} />
          <div className="mt-4 flex min-w-0 flex-wrap items-start gap-3 border-t border-edge-soft pt-3 text-sm">
            <button type="button" className="btn btn-ghost btn-sm" onClick={download} disabled={busy} aria-busy={busy} data-testid="hand-out-again">{busy ? "Preparing the folder…" : "Download the folder again"}</button>
            {takeBackBox(false)}
          </div>
        </>
      )}
      {error ? <p role="alert" className="mt-2 break-words text-sm text-danger">{error}</p> : null}
      {!shown && lateOk ? (
        <details className="mt-4 min-w-0 border-t border-edge-soft pt-3 text-sm">
          {/* Said for the case it is for (blind read 2): the folder of the last hand-out, after it ended. */}
          <summary className={`${TAP} text-muted`}>{lateOk === "taken-back"
            ? "Took the course back here while it was on your computer? Bring in that folder’s page changes"
            : "Kept working in the folder after bringing it back? Bring in its page changes"}</summary>
          <p className="mt-1 text-muted">Only its page changes come in, as changes made elsewhere; the course’s review history stays as it is.</p>
          <BringBack packageId={packageId} maxBytes={maxBytes} maxLabel={maxLabel} late onDone={(n) => say(n, "in")} />
        </details>
      ) : null}
    </section>
  );
}
