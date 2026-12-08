"use client";

import { TAP, TAP_SQ } from "@/components/tap";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Archive, ArrowUp, Check, ChevronRight, Clock, Coins, History, Hourglass, LoaderCircle, Square, Undo2, Wallet } from "lucide-react";
import { BusyButton } from "@/components/busy-button";
import {
  ARCHIVED_LINE, balanceLine, buildThread, CAREFUL_WORDS, conversationLine, creditMeaning, creditWords, endedWhy, lifeLine, pendingKey, pendingShown, settled, singleFlight, stateLine,
  SendLine, trayOf, undoneLine, withContext, type ConversationView, type EndedItem, type PanelSnapshot,
} from "@/lib/assistant-thread";
import { announceKept, noteWorking } from "@/lib/assistant-live";
import { followBottom, nearBottom, toBottom } from "@/lib/stick-bottom";
import { postAction, useConversation } from "./use-conversation";
import { Thread } from "./thread";
import { ChangesTray } from "./tray";

const selectionKey = (packageId: string) => `alembic.selection.${packageId}`;
type Said = { id: number; tone: "ok" | "warn" | "muted"; text: string; history?: string | null; kept?: { changesetId: string; files: number } };

/**
 * The conversation with the assistant (assistant-sessions-v3 §2.2; phase 3; the approved mock-up): the state and the
 * running credits, the thread, the changed-files tray with Keep / Discard, and the composer (the scope chip, Send that
 * becomes Stop while it works, the lifecycle line). Opening it warms the assistant's computer (owner Q9), at no cost
 * until the first message. Only the person who started a conversation ever sees it (owner Q6): a co-author sees only
 * that the course is busy, and by whom. On an archived (read-only) course no conversation starts: the panel says so
 * where the composer would be, and the person's ended conversations can still be read (§19.3 #5).
 *
 * `extras` is the rest of the assistant page (ready-made tasks, a request in the background, earlier requests), shown
 * with the conversation's introduction.
 */
export function ConversationPanel(p: {
  packageId: string;
  from: string | null;
  fromLabel: string | null;
  initial: PanelSnapshot;
  /** A conversation asked for by the address (`?c=`, e.g. from Needs you). */
  openId: string | null;
  /** Why no conversation can start now for lack of credit (the job credit line), or null. */
  noCredit: string | null;
  extras?: React.ReactNode;
}) {
  const { packageId } = p;
  const [current, setCurrent] = useState<string | null>(p.initial.mine?.id ?? null);
  const [viewing, setViewing] = useState<string | null>(p.openId && p.openId !== p.initial.mine?.id ? p.openId : null);
  const [busy, setBusy] = useState<string | null>(p.initial.busy ? `${p.initial.busy.name} is talking with the assistant on this course. You can start a conversation when they finish; nothing of it is shown to anyone else.` : null);
  const [ended, setEnded] = useState<EndedItem[]>(p.initial.ended);
  const [notice, setNotice] = useState<string | null>(null);
  // The person's own conversation open on another course (one at a time, phase 4 attack round M2): where it is, to go
  // there or end it in one click.
  const [elsewhere, setElsewhere] = useState<{ conversationId: string; packageId: string; title: string; message: string } | null>(null);
  const [archived, setArchived] = useState(p.initial.archived);
  const [said, setSaid] = useState<Said[]>([]);
  const shownId = viewing ?? current;
  const { view, events, live, gone, refresh } = useConversation(shownId, packageId);
  const say = (tone: Said["tone"], text: string, history?: string | null, kept?: Said["kept"]) => setSaid((s) => [...s.slice(-4), { id: Date.now() + Math.random(), tone, text, history: history ?? null, ...(kept ? { kept } : {}) }]);

  // The page context for the scope chip (§2.2): the page the panel was opened from, by its name as the studio shows it.
  const [label, setLabel] = useState(p.fromLabel);
  useEffect(() => {
    try { const h = JSON.parse(sessionStorage.getItem(`alembic.here.${packageId}`) ?? "null") as { path: string; label: string } | null; if (h && h.path === p.from) setLabel(h.label); } catch { /* none */ }
  }, [packageId, p.from]);
  const [scopePage, setScopePage] = useState(Boolean(p.from));
  const [passage, setPassage] = useState<string | null>(null);
  useEffect(() => {
    try {
      const s = JSON.parse(sessionStorage.getItem(selectionKey(packageId)) ?? "null") as { path: string; text: string } | null;
      if (s && p.from && s.path === p.from && s.text.trim()) setPassage(s.text);
    } catch { /* none */ }
  }, [packageId, p.from]);

  // ---- starting (pre-warm on open, New conversation, Continue) ----
  const refreshList = async () => {
    try {
      const r = await fetch(`/api/assistant/conversations?packageId=${encodeURIComponent(packageId)}`, { cache: "no-store" });
      const j = (await r.json().catch(() => null)) as ({ ok?: boolean } & PanelSnapshot) | null;
      if (!r.ok || !j) return null;
      setEnded(j.ended);
      if (typeof j.archived === "boolean") setArchived(j.archived);
      return j;
    } catch { return null; }
  };
  // One start at a time; Continue waits for a start already on its way (the pre-warm on open), then goes (blind check
  // 2026-12-08, §22: a Continue pressed while the pre-warm ran got the pre-warm's answer and was dropped silently).
  // `begin` answers with the conversation, or with the refusal's words for the control that asked (UI-3).
  const begin = async (continueFrom?: string): Promise<{ id: string | null; message: string | null }> => {
    setNotice(null);
    setElsewhere(null);
    try {
      const r = await fetch("/api/assistant/conversations", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(continueFrom ? { continueFrom } : { packageId, scope: { kind: "course" } }),
      });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; conversationId?: string; existing?: boolean; message?: string; elsewhere?: { conversationId: string; packageId: string; title: string } } | null;
      if (!r.ok || !j?.conversationId) {
        const m = j?.message ?? "The assistant can't start right now. Please try again.";
        if (r.status === 409 && j?.elsewhere) { setElsewhere({ ...j.elsewhere, message: m }); return { id: null, message: m }; }
        // Archived since the panel opened: the same plain line where the composer was, nothing to try again.
        if (r.status === 409 && m === ARCHIVED_LINE) setArchived(true);
        else if (r.status === 409 && /is talking with the assistant/.test(m)) setBusy(m);
        else if (!continueFrom) setNotice(m);
        return { id: null, message: m };
      }
      setBusy(null);
      setCurrent(j.conversationId);
      if (continueFrom && j.existing) return { id: j.conversationId, message: "Your current conversation goes on: end it first to continue an earlier one." };
      setViewing(null);
      return { id: j.conversationId, message: null };
    } catch {
      const m = "Alembic can't be reached right now. Please try again.";
      if (!continueFrom) setNotice(m);
      return { id: null, message: m };
    }
  };
  const beginRef = useRef(begin);
  beginRef.current = begin;
  const starting = useRef<Promise<unknown> | null>(null);
  const [start] = useState(() => singleFlight(async (): Promise<string | null> => {
    const p = beginRef.current();
    starting.current = p;
    try { return (await p).id; } finally { if (starting.current === p) starting.current = null; }
  }));
  const [continueFrom] = useState(() => singleFlight(async (fromId: string): Promise<string | null> => {
    if (starting.current) await starting.current.catch(() => null);
    return (await beginRef.current(fromId)).message;
  }));
  // Pre-warm (owner Q9): opening the panel gets the assistant's computer ready while the person writes.
  const warmed = useRef(false);
  useEffect(() => {
    if (warmed.current || current || busy || archived || p.openId || p.noCredit) return;
    warmed.current = true;
    void start();
  }, [current, busy, archived, p.openId, p.noCredit, start]);
  // Someone else's conversation holds the course: look again now and then, and start as soon as it is free.
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const s = await refreshList();
      if (s && !s.busy) { setBusy(null); if (s.mine) setCurrent(s.mine.id); else if (!s.archived) void start(); }
    }, 15_000);
    return () => clearInterval(t);
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // The conversation in view ended (End, idle, a limit): the list learns of it.
  const state = view?.conversation.state;
  useEffect(() => { if (state === "ended" && shownId === current) void refreshList(); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // Messages just sent, shown at once (§22.5: a follow-up sent while the reply ran showed nothing until the next read),
  // until the server lists them as turns.
  const [pending, setPending] = useState<Array<{ key: string; text: string; after: boolean }>>([]);
  const turns = useMemo(() => (view ? buildThread(view.turns, events, live) : []), [view, events, live]);
  // A pending bubble goes once the server lists its message as a turn (or after a minute, whatever happened).
  const shownPending = useMemo(() => pendingShown(pending, view?.turns ?? []), [pending, view]);
  useEffect(() => { if (shownPending.length !== pending.length) setPending(shownPending); }, [shownPending]); // eslint-disable-line react-hooks/exhaustive-deps
  const tray = useMemo(() => (view ? trayOf(view.draft, events) : null), [view, events]);
  // Working until the last reply has both ended and drawn all its text from the stored rows (§19.3 #8): the state line
  // and Send / Stop follow it. `live` changes when the drain bound passes (use-conversation), so this is read again.
  const isSettled = useMemo(() => (view ? settled(view.turns, events, live) : true), [view, events, live]);
  const working = view ? !isSettled : false;
  const isEnded = state === "ended";
  const readOnly = Boolean(viewing) || isEnded;
  // The Assistant button shows that a reply is running, also once the panel is closed (§22.5).
  // A message just sent counts as running until the server lists its turn (§22.6 #5).
  const replyOn = working || (!viewing && shownPending.length > 0);
  useEffect(() => {
    if (!view || viewing || shownId !== current) return;
    noteWorking(packageId, replyOn && !isEnded ? view.conversation.id : null);
  }, [replyOn, isEnded, view?.conversation.id, viewing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Continue (owner Q2) is offered while the person's own conversation is ended, unused (a pre-warm), or absent.
  const [currentUsed, setCurrentUsed] = useState(false);
  useEffect(() => { if (!viewing && view) setCurrentUsed(view.turns.length > 0 && view.conversation.state !== "ended"); }, [viewing, view]);
  const canContinue = !archived && (!current || (!viewing && (isEnded || view?.turns.length === 0)) || (Boolean(viewing) && !currentUsed));

  // ---- the composer ----
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [composerNote, setComposerNote] = useState<string | null>(null);
  // One message at a time to the server; one written while another is on its way waits behind it (§22.6 #9).
  const postRef = useRef<(body: string) => Promise<boolean>>(async () => false);
  postRef.current = async (body: string): Promise<boolean> => {
    const id = current ?? (await start());
    if (!id) return false;
    const page = scopePage && p.from ? { label: label ?? "this page", path: p.from } : null;
    const r = await postAction(id, "messages", { text: withContext(body, page, page ? passage : null) });
    if (!r.ok) { setComposerNote(String(r.data["message"] ?? "That couldn't be sent. Please try again.")); return false; }
    if (page && passage) setPassage(null); // the selection goes with the first message only
    // The Assistant button shows the reply running at once, also if the person goes Back before the panel's next read
    // (§22.6 #5: on a desktop, Back right after Send left no mark).
    noteWorking(packageId, id);
    void refresh();
    return true;
  };
  const [sendLine] = useState(() => new SendLine((body) => postRef.current(body)));
  const send = async (raw: string): Promise<boolean> => {
    const body = raw.trim();
    if (!body) return false;
    setSending(true);
    setComposerNote(null);
    const key = pendingKey(body, view?.turns ?? []);
    // Behind a reply, or behind a message still on its way: it is sent after it.
    setPending((q) => [...q, { key, text: body, after: working || sendLine.busy }]);
    const ok = await sendLine.send(body);
    // Not sent: the bubble goes (its words come back to the box); sent: it stays until the server lists the turn.
    if (!ok) setPending((q) => q.filter((m) => m.key !== key));
    if (!sendLine.busy) setSending(false);
    return ok;
  };
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const t = text;
    if (!t.trim()) return;
    // The box empties at once (the bubble shows the message); a message that wasn't sent comes back to it.
    setText((now) => (now === t ? "" : now));
    if (!(await send(t))) setText((now) => (now.trim() ? `${t.trim()}\n\n${now}` : t));
  };
  const [stop] = useState(() => singleFlight(async (id: string) => {
    const r = await postAction(id, "stop");
    if (!r.ok) { setComposerNote(String(r.data["message"] ?? "That couldn't stop it. Please try again.")); return; }
    // Messages written after the reply come back to the box, in order (§5).
    const back = Array.isArray(r.data["returned"]) ? (r.data["returned"] as string[]).map((m) => m.replace(/^Context: [^\n]*(?:\n«[\s\S]*?»)?\n\n/, "")) : [];
    if (back.length) setText((now) => [...back, now].filter((x) => x.trim()).join("\n\n"));
    void refresh();
  }));

  // ---- the conversation's own actions ----
  const act = async (action: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown> | null> => {
    if (!shownId) return null;
    const r = await postAction(shownId, action, body);
    void refresh();
    if (!r.ok) { say("warn", String(r.data["message"] ?? r.data["reason"] ?? "That didn't work. Please try again.")); return null; }
    return r.data;
  };
  const [keep] = useState(() => singleFlight(async (id: string, draftId: string, files: Array<{ path: string }>) => {
    const r = await postAction(id, "keep", { draftId });
    if (!r.ok || r.data["status"] === "refused") {
      say("warn", String(r.data["reason"] ?? r.data["message"] ?? "That couldn't be kept. Please try again."));
    } else if (r.data["status"] === "keeping") {
      say("muted", "These changes are already being saved.");
    } else if (r.data["status"] === "proposed" && !files.length) {
      say("ok", "Sent to the course owner or deputy to approve (Needs you).");
    } else {
      const n = files.length;
      say("ok", `Saved to the course: ${n} ${n === 1 ? "file" : "files"}, one entry in History. Nothing is published until someone publishes.${r.data["status"] === "pending" ? " A page someone is typing in takes it when they pause." : ""}`, files[0]?.path ?? null,
        typeof r.data["changesetId"] === "string" ? { changesetId: r.data["changesetId"], files: n } : undefined);
      // An editor open on a kept page beside the panel brings the kept version in at once, and takes no typing until
      // it has (§22.5: it lagged ~40 s and could be typed into meanwhile).
      announceKept(packageId, files.map((f) => f.path), r.data["status"] === "pending");
    }
    void refresh();
  }));
  const discard = async () => { if (await act("discard")) say("muted", "Discarded. The assistant's copy is back to the course as saved; the conversation goes on."); };
  const leaveOut = async (path: string) => { await act("discard", { paths: [path] }); };
  const raise = async (to: number) => { if (await act("budget", { to })) say("ok", `This conversation may now use up to ${to} credits.`); };
  // End: busy until the panel shows it ended (§22.6 #3: the button came back ~2 s before the ended state was read, and
  // looked like nothing happened). The request answers fast; the read after it is what takes the time.
  const [ending, setEnding] = useState(false);
  const end = async () => {
    setEnding(true);
    try {
      if (!(await act("end"))) return;
      await refresh();
      void refreshList();
    } finally { setEnding(false); }
  };
  const [careful, setCareful] = useState<boolean | null>(null);
  const [carefulBusy, setCarefulBusy] = useState(false);
  const toggleCareful = async () => {
    if (!view || carefulBusy) return;
    setCarefulBusy(true);
    const on = !(careful ?? view.conversation.careful);
    const r = await act("careful", { on });
    if (r) setCareful(on);
    setCarefulBusy(false);
  };
  useEffect(() => { setCareful(null); }, [view?.conversation.careful]);
  const carefulOn = careful ?? view?.conversation.careful ?? false;

  // ---- scrolling: follow the reply while the person is at the bottom ----
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  // A conversation opened (or reopened, mid-reply too) starts at its newest line (§22.6 #6: it opened at the top), and
  // follows what is drawn after (rendered Markdown, the intro folding away) while the person stays there.
  useEffect(() => { atBottom.current = true; if (box.current) toBottom(box.current); }, [shownId]);
  useEffect(() => (box.current ? followBottom(box.current, () => atBottom.current) : undefined), []);
  useEffect(() => {
    const el = box.current;
    if (el && atBottom.current) toBottom(el);
  }, [turns, said]);

  const line = view ? stateLine(view, isSettled) : null;
  const introOpen = !view || view.turns.length === 0;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="conversation-panel">
      {/* The state and the running credits (§2.2). */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-edge-soft px-4 py-2 text-xs text-muted">
        {line ? (
          <span className="inline-flex items-center gap-1.5" role="status" data-testid="conversation-state">
            <span aria-hidden className={`inline-block size-[7px] rounded-full ${line.dot === "ok" ? "bg-ok" : line.dot === "work" ? "bg-accent motion-safe:animate-pulse" : line.dot === "wait" ? "bg-warn" : "bg-faint"}`} />
            {viewing && !isEnded ? "Your current conversation" : line.text}
          </span>
        ) : busy ? <span className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-[7px] rounded-full bg-warn" />Busy</span>
          : <span className="inline-flex items-center gap-1.5"><LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />Opening…</span>}
        {view ? (
          <span className="inline-flex items-center gap-1" data-testid="conversation-total" title="What this conversation has used, of what it may use">
            <Coins aria-hidden className="size-3.5" />This conversation: {conversationLine(view.conversation.credits, view.conversation.budget)}
          </span>
        ) : null}
        <span className="flex-1" />
        {view && !readOnly ? (
          <>
            {archived ? null : <button type="button" role="switch" aria-checked={carefulOn} disabled={carefulBusy} onClick={() => void toggleCareful()}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${TAP} ${carefulOn ? "border-accent text-ink" : "border-edge"}`}
              aria-describedby="conversation-careful-words" data-testid="conversation-careful">
              {carefulBusy ? "Switching…" : <>{carefulOn ? <Check aria-hidden className="size-3" /> : null}More careful</>}
            </button>}
            <BusyButton className={`link-action text-xs ${TAP}`} pending="Ending…" disabled={ending} onClick={end} testId="conversation-end">{ending ? "Ending…" : "End conversation"}</BusyButton>
          </>
        ) : null}
        {viewing ? <button type="button" className={`link-action text-xs ${TAP}`} onClick={() => setViewing(null)}>{current ? "Back to your conversation" : "Back"}</button> : null}
        {/* "More careful" in words, not only a tooltip (§22.5). */}
        {view && !readOnly && !archived ? <p id="conversation-careful-words" className="basis-full text-[11.5px] text-faint" data-testid="conversation-careful-words">{CAREFUL_WORDS}</p> : null}
        {/* The balance, once: the credit set aside for this conversation counted in it and said in words (§22.5). */}
        {view && !viewing ? (
          <p className="flex basis-full items-start gap-1 text-[11.5px]" data-testid="conversation-balance">
            <Wallet aria-hidden className="mt-px size-3.5 shrink-0" />
            <span>{balanceLine(view.balance, view.setAside ?? 0, isEnded)}. {creditMeaning(view.usdPerCredit)}</span>
          </p>
        ) : null}
      </div>

      {/* The thread. */}
      <div ref={box} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4" aria-live="polite"
        onScroll={(e) => { atBottom.current = nearBottom(e.currentTarget); }}>
        {busy && !view ? (
          <div className="rounded-[10px] border border-edge border-l-[3px] border-l-warn bg-elevated px-3.5 py-3 text-sm" data-testid="conversation-busy-course">
            <p className="flex items-center gap-1.5 font-medium"><Hourglass aria-hidden className="size-4" />The assistant is busy on this course</p>
            <p className="mt-1 text-muted">{busy}</p>
            <p className="mt-1 text-muted">This panel starts yours by itself as soon as it is free.</p>
          </div>
        ) : null}
        {elsewhere ? (
          <div className="notice text-sm" role="status" data-testid="conversation-elsewhere">
            <p>{elsewhere.message}</p>
            <p className="mt-2 flex flex-wrap items-center gap-2">
              <Link className={`btn btn-ghost btn-sm ${TAP}`} href={`/workspace/${encodeURIComponent(elsewhere.packageId)}/assistant`}>Open it</Link>
              <BusyButton className={`btn btn-ghost btn-sm ${TAP}`} pending="Ending it…" testId="conversation-elsewhere-end" onClick={async () => {
                const r = await postAction(elsewhere.conversationId, "end");
                if (!r.ok) { setNotice(String(r.data["message"] ?? "That conversation couldn't be ended. Please try again.")); return; }
                await start();
              }}>End it and start here</BusyButton>
            </p>
          </div>
        ) : null}
        {notice ? (
          <div className="notice text-sm" role="status" data-testid="conversation-notice">
            <p>{notice}</p>
            {p.noCredit || /credit/i.test(notice) ? <p className="mt-1"><a className="underline" href="/workspace/credit">Add credit</a></p> : null}
            {!current && !busy && !archived ? <BusyButton className={`btn btn-ghost btn-sm mt-2 ${TAP}`} pending="Starting…" onClick={() => start()}>Try again</BusyButton> : null}
          </div>
        ) : null}
        {!current && !busy && !archived && p.noCredit && !viewing ? <p className="notice text-sm" role="status">{p.noCredit} <a className="underline" href="/workspace/credit">Add credit</a></p> : null}
        {gone ? <p className="notice text-sm" role="status">{gone}</p> : null}

        {view ? <Waiting view={view} /> : !gone && (shownId || (!busy && !notice && !elsewhere && !archived && !p.noCredit)) ? <Opening /> : null}
        {view && !isEnded && !viewing && view.conversation.continues && view.turns.length === 0 ? (
          <p className="flex items-start gap-2 rounded-lg border border-edge-soft border-l-[3px] border-l-accent bg-elevated px-2.5 py-2 text-xs text-muted" role="status" data-testid="conversation-continues">
            <History aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>Continues “{view.conversation.continues}”. The assistant has a summary of that conversation; write your next message to go on.</span>
          </p>
        ) : null}

        {/* The introduction, earlier conversations and the rest of the assistant (folded once the conversation runs). */}
        {!viewing ? (
          <details className="group text-sm" open={introOpen} data-testid="conversation-intro">
            <summary className={introOpen ? "sr-only" : `flex cursor-pointer items-center text-xs text-muted ${TAP}`}>Ready-made tasks and earlier work</summary>
            {view && view.turns.length === 0 && !isEnded && !archived ? (
              <p className="text-muted">{p.from ? "Ask about this page, or anything in the course." : "Ask for work anywhere in this course."} You’ll see each step as it works, and nothing is saved until you choose <b className="text-ink">Keep changes</b>.</p>
            ) : null}
            <EndedList items={ended.filter((e) => e.id !== current)} onOpen={(id) => setViewing(id)} onContinue={continueFrom} canContinue={canContinue}
              continuedHere={!viewing && !isEnded ? view?.conversation.continuesId ?? null : null} />
            {p.extras ? <div className="mt-4">{p.extras}</div> : null}
          </details>
        ) : null}
        {viewing && view && isEnded ? <p className="text-xs text-muted">{endedWhy(view.conversation.endReason)} Only you can see it.</p> : null}

        {view ? (
          <Thread turns={turns} conv={{ credits: view.conversation.credits, budget: view.conversation.budget, state: view.conversation.state }} changes={Boolean(tray)}
            working={working} onAnswer={(t) => send(t)} onRaise={raise} onEnd={end} pending={viewing ? [] : shownPending} />
        ) : null}

        {said.map((s) => {
          // A Keep undone from History since (§22.6 #10): the line says so, not "Undo in History" any more.
          const undone = s.kept ? undoneLine(s.kept, view?.undone) : null;
          const tone = undone ? "muted" : s.tone;
          return (
            <div key={s.id} className={`flex items-start gap-2 rounded-lg border border-edge-soft bg-elevated px-2.5 py-2 text-xs ${tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "text-muted"}`} role="status" data-testid="conversation-said">
              {tone === "ok" ? <Check aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <Undo2 aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
              <span>{undone ?? s.text}{s.history ? <> <Link className="underline" prefetch={false} href={`/workspace/${packageId}/history/${s.history.split("/").map(encodeURIComponent).join("/")}`}>{undone ? "Undone in History" : "Undo in History"}</Link></> : null}</span>
            </div>
          );
        })}
        {view && isEnded && !viewing ? (
          <div className="flex items-start gap-2 rounded-lg border border-edge-soft bg-elevated px-2.5 py-2 text-xs text-muted" role="status" data-testid="conversation-ended">
            <Check aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>{endedWhy(view.conversation.endReason)}{tray ? ` Its ${tray.files.length} unsaved ${tray.files.length === 1 ? "file waits" : "files wait"} in Needs you for 7 days (Keep or Discard there, or here).` : ""} The assistant’s computer is free for others.</span>
          </div>
        ) : null}
      </div>

      {/* The changed-files tray (§6). */}
      {view && tray && shownId ? (
        <ChangesTray conversationId={shownId} tray={tray} working={working} ended={isEnded}
          onKeep={() => keep(shownId, tray.id, tray.files)} onDiscard={discard} onLeaveOut={leaveOut} />
      ) : null}

      {/* The composer: scope, Send / Stop, the lifecycle line. On an archived course: why nothing can be asked. */}
      {viewing && isEnded ? (
        <ReadFooter onContinue={() => continueFrom(viewing)} canContinue={canContinue} archived={archived} />
      ) : archived ? (
        <div className="shrink-0 border-t border-edge-soft px-3 py-3 text-sm text-muted" role="status" data-testid="conversation-archived">
          <p className="flex items-center gap-2"><Archive aria-hidden className="size-4 shrink-0" />{ARCHIVED_LINE}</p>
        </div>
      ) : isEnded ? (
        <div className="shrink-0 border-t border-edge-soft px-3 py-3 text-xs text-faint">
          <p className="flex flex-wrap items-center gap-2"><History aria-hidden className="size-3.5" />{lifeLine(view!)}
            <BusyButton className={`btn btn-primary btn-sm ${TAP}`} pending="Starting…" onClick={() => start()} testId="conversation-new">New conversation</BusyButton>
          </p>
        </div>
      ) : (
        <form className="shrink-0 border-t border-edge-soft bg-surface px-3 pb-3 pt-2.5" onSubmit={(e) => void submit(e)} data-testid="conversation-composer">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-faint">Working on</span>
            {p.from ? (
              <button type="button" className={`chip inline-flex items-center gap-1 text-xs ${TAP}`} onClick={() => setScopePage(!scopePage)} title="The assistant can always work on the whole course; this tells it what you're looking at.">
                <b className="font-medium text-ink">{scopePage ? `This page · ${label ?? "this page"}` : "Whole course"}</b><ChevronRight aria-hidden className="size-3" />
              </button>
            ) : <span className="chip text-xs"><b className="font-medium text-ink">Whole course</b></span>}
          </div>
          {passage && scopePage ? (
            <div className="mb-2 flex items-start gap-2">
              <blockquote className="max-h-16 flex-1 overflow-auto rounded-md border-l-2 border-accent bg-elevated px-2.5 py-1.5 text-xs text-muted">{passage.replace(/\s+/g, " ").slice(0, 400)}</blockquote>
              <button type="button" className={`btn btn-ghost btn-sm ${TAP}`} onClick={() => setPassage(null)} title="Don't send the selection">Leave out</button>
            </div>
          ) : null}
          <div className="flex items-end gap-2 rounded-xl border border-edge bg-canvas py-1.5 pl-3 pr-1.5 focus-within:border-accent">
            <label className="sr-only" htmlFor="conversation-input">Message the assistant</label>
            <textarea
              id="conversation-input" rows={1} value={text} maxLength={7000} disabled={!!busy && !view}
              onChange={(e) => { setText(e.target.value); e.currentTarget.style.height = "auto"; e.currentTarget.style.height = `${Math.min(140, e.currentTarget.scrollHeight)}px`; }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}
              placeholder={working ? "Write a follow-up… (sent when this reply ends)" : view?.turns.length ? "Ask a follow-up…" : view?.box.otherCourse ? "Write your request; it's sent when the assistant is free" : "Ask for work on this course…"}
              className="max-h-[140px] min-h-6 flex-1 resize-none border-0 bg-transparent py-1 text-[14.5px] outline-none placeholder:text-faint"
              data-testid="conversation-input"
            />
            {working && shownId ? (
              <>
                {text.trim() ? <button type="submit" disabled={!text.trim()} className={`btn btn-ghost btn-sm shrink-0 ${TAP}`} data-testid="conversation-send-after">Send after this reply</button> : null}
                <BusyButton className={`grid h-9 min-w-9 shrink-0 place-items-center rounded-[9px] border border-edge bg-elevated px-2 text-xs text-ink pointer-coarse:h-11 max-sm:h-11 ${TAP_SQ}`} pending="Stopping…" ariaLabel="Stop (the conversation stays open)"
                  title="Stop (the conversation stays open)" onClick={() => stop(shownId)} testId="conversation-stop">
                  <Square aria-hidden className="size-3.5 fill-current" />
                </BusyButton>
              </>
            ) : (
              // While a message is on its way, another one written meanwhile can still be sent: it goes after it (§22.6 #9).
              <button type="submit" disabled={!text.trim() || (!!busy && !view)} aria-label={sending && !text.trim() ? "Sending…" : "Send"} title={sending && !text.trim() ? "Sending…" : "Send"}
                className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-accent text-[var(--accent-ink)] disabled:opacity-45 max-sm:size-11 pointer-coarse:size-11" data-testid="conversation-send">
                {sending && !text.trim() ? <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" /> : <ArrowUp aria-hidden className="size-4" />}
              </button>
            )}
          </div>
          {composerNote ? <p className="mt-1.5 text-xs text-warn" role="status">{composerNote}</p> : null}
          <p className="mt-1.5 flex items-start gap-1.5 text-[11.5px] text-faint"><Clock aria-hidden className="mt-px size-3.5 shrink-0" /><span>{view ? lifeLine(view) : "Nothing is charged until you send a message."}</span></p>
        </form>
      )}
    </div>
  );
}

/** Warming up, waiting for another course, a resting computer (§2.1): what's happening, and that nothing is charged. */
function Waiting({ view }: { view: ConversationView }) {
  const s = view.conversation.state;
  if (s === "waiting" && view.box.otherCourse) {
    return (
      <div className="rounded-[10px] border border-edge border-l-[3px] border-l-warn bg-elevated px-3.5 py-3 text-sm" data-testid="conversation-waiting">
        <p className="flex items-center gap-1.5 font-medium"><Hourglass aria-hidden className="size-4" />The assistant is busy with another course</p>
        <p className="mt-1 text-muted">One conversation runs at a time on the assistant’s computer. Yours starts as soon as it’s free, usually within a few minutes (the other one ends when it goes quiet for 10 minutes, or 2 now that you’re waiting).</p>
        <p className="mt-1 text-muted">Write your request now; it’s sent when the assistant is free. Nothing is charged while you wait.</p>
      </div>
    );
  }
  if (s === "resting") {
    const until = view.box.restingUntil ? new Date(view.box.restingUntil) : null;
    return (
      <div className="rounded-[10px] border border-edge border-l-[3px] border-l-warn bg-elevated px-3.5 py-3 text-sm" data-testid="conversation-resting">
        <p className="flex items-center gap-1.5 font-medium"><Hourglass aria-hidden className="size-4" />The assistant’s computer is resting{until ? ` until ${until.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</p>
        <p className="mt-1 text-muted">Your conversation goes on when it is back; nothing is charged meanwhile.</p>
      </div>
    );
  }
  if (s === "warming" || s === "waiting") {
    return (
      <p className="flex items-start gap-2 rounded-lg border border-edge-soft bg-elevated px-2.5 py-2 text-xs text-muted" role="status" data-testid="conversation-warming">
        <LoaderCircle aria-hidden className="mt-0.5 size-3.5 shrink-0 motion-safe:animate-spin" />
        <span>Getting the assistant’s computer ready with this course. Nothing is charged until you send a message.</span>
      </p>
    );
  }
  return null;
}

/** The person's own ended conversations on this course: read again, or Continue with a recap (owner Q2). */
export function EndedList({ items, onOpen, onContinue, canContinue, continuedHere = null }: { items: EndedItem[]; onOpen: (id: string) => void; onContinue: (id: string) => Promise<string | null>; canContinue: boolean; continuedHere?: string | null }) {
  // A Continue that was refused says why beside it (UI-3).
  const [notes, setNotes] = useState<Record<string, string>>({});
  if (!items.length) return null;
  return (
    <section className="mt-4" data-testid="conversation-ended-list">
      <h3 className="text-xs font-medium text-muted">Your earlier conversations <span className="font-normal">(only you see them)</span></h3>
      <ul className="mt-1.5 divide-y divide-edge-soft rounded-lg border border-edge-soft">
        {items.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 basis-48">
              <span className="line-clamp-1">{e.title}</span>
              <span className="block text-xs text-faint">
                {new Date(e.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · {e.turns} {e.turns === 1 ? "message" : "messages"} · {creditWords(e.credits)}
                {e.continued ? " · continues an earlier one" : ""}
                {e.unsaved ? <span className="text-warn"> · {e.unsaved} unsaved {e.unsaved === 1 ? "file" : "files"}</span> : null}
              </span>
            </span>
            <button type="button" className={`link-action text-xs ${TAP}`} onClick={() => onOpen(e.id)}>Read</button>
            {/* Continued by the conversation open now (§22.5): said, not offered again. */}
            {continuedHere === e.id || (e.continuedIn === "current" && !continuedHere) ? (
              <span className="text-xs text-muted" data-testid="conversation-continued-here">Continued in the current conversation</span>
            ) : canContinue ? (
              <BusyButton className={`btn btn-ghost btn-sm ${TAP}`} pending="Starting…" testId="conversation-continue" title="A new conversation that starts from a summary of this one"
                onClick={async () => { setNotes((n) => ({ ...n, [e.id]: "" })); const m = await onContinue(e.id); if (m) setNotes((n) => ({ ...n, [e.id]: m })); }}>Continue</BusyButton>
            ) : null}
            {notes[e.id] ? <p className="basis-full text-xs text-warn" role="status" data-testid="conversation-continue-note">{notes[e.id]}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Reading an ended conversation: Continue it from here too (owner Q2), its refusal said beside the button (UI-3). */
export function ReadFooter({ onContinue, canContinue, archived }: { onContinue: () => Promise<string | null>; canContinue: boolean; archived: boolean }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="shrink-0 border-t border-edge-soft px-3 py-3 text-xs text-muted" data-testid="conversation-read-footer">
      {archived ? <p className="flex items-center gap-2"><Archive aria-hidden className="size-4 shrink-0" />{ARCHIVED_LINE}</p>
        : canContinue ? (
          <p className="flex flex-wrap items-center gap-2">
            <span className="flex-1">Go on from here: a new conversation starts with a summary of this one.</span>
            <BusyButton className={`btn btn-primary btn-sm ${TAP}`} pending="Starting…" testId="conversation-read-continue" onClick={async () => { setNote(null); setNote(await onContinue()); }}>Continue</BusyButton>
          </p>
        ) : <p>End your current conversation to continue this one.</p>}
      {note ? <p className="mt-1.5 text-warn" role="status" data-testid="conversation-continue-note">{note}</p> : null}
    </div>
  );
}

/** Opening the panel: the shape of what comes, not a blank panel (blind check 2026-12-08, §22). */
export function Opening() {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label="Opening the assistant…" data-testid="conversation-opening">
      <span className="sr-only">Opening the assistant…</span>
      <div aria-hidden className="h-3 w-2/3 rounded bg-elevated motion-safe:animate-pulse" />
      <div aria-hidden className="h-3 w-1/2 rounded bg-elevated motion-safe:animate-pulse" />
      <div aria-hidden className="mt-2 h-16 rounded-lg border border-edge-soft bg-elevated motion-safe:animate-pulse" />
      <div aria-hidden className="h-3 w-3/5 rounded bg-elevated motion-safe:animate-pulse" />
    </div>
  );
}
