"use client";

import { TAP } from "@/components/tap";
import { BookOpen, Check, CircleAlert, CircleStop, Coins, LoaderCircle, MessageSquare, Pencil, RotateCcw } from "lucide-react";
import { BusyButton } from "@/components/busy-button";
import { costLine, stoppedLine, type Block, type Question, type Step, type TurnView } from "@/lib/assistant-thread";

/**
 * The conversation's thread (assistant-sessions-v3 §2.2, §5; the approved mock-up): the person's message on the right,
 * then the reply: its steps (a plain verb, the page's name, the path faint, seconds), its text (a stored block as the
 * server rendered it: the one Markdown parser into a closed list of plain elements, §22.5; the streaming tail as plain
 * text), its questions with one-click choices, its end line and its credits.
 * `changes`: the tray holds unsaved changes (a Stop's line mentions them only then). `pending`: messages just sent that
 * the server hasn't listed yet (shown at once, §22.5), with what happens to them.
 */
export function Thread({ turns, conv, changes, working, onAnswer, onRaise, onEnd, pending = [] }: {
  turns: TurnView[];
  pending?: Array<{ key: string; text: string; after: boolean }>;
  conv: { credits: number; budget: number; state: string };
  changes: boolean;
  working: boolean;
  onAnswer: (text: string) => Promise<unknown>;
  onRaise: (to: number) => Promise<unknown>;
  onEnd: () => Promise<unknown>;
}) {
  return (
    <>
      {turns.map((t) => (
        <div key={t.id} className="flex flex-col gap-2" data-testid="conversation-turn">
          <div className="ml-auto max-w-[88%] whitespace-pre-wrap break-words rounded-[12px_12px_4px_12px] border border-edge bg-elevated px-3 py-2 text-sm" data-testid="conversation-message">
            {t.message}
          </div>
          {t.context ? <p className="-mt-1 ml-auto text-xs text-faint">about {t.context}</p> : null}
          {t.status === "queued" ? (
            <p className="-mt-1 ml-auto flex items-center gap-1 text-xs text-faint" data-testid="conversation-queued">
              <LoaderCircle aria-hidden className="size-3" />{conv.state === "working" ? QUEUED_WORDS : "Waiting to send…"}
            </p>
          ) : (
            <Reply t={t} conv={conv} changes={changes} working={working} onAnswer={onAnswer} onRaise={onRaise} onEnd={onEnd} />
          )}
        </div>
      ))}
      {pending.map((m) => (
        <div key={m.key} className="flex flex-col gap-2" data-testid="conversation-pending">
          <div className="ml-auto max-w-[88%] whitespace-pre-wrap break-words rounded-[12px_12px_4px_12px] border border-edge bg-elevated px-3 py-2 text-sm opacity-80" data-testid="conversation-message">
            {m.text}
          </div>
          <p className="-mt-1 ml-auto flex items-center gap-1 text-xs text-faint" role="status">
            <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />{m.after ? QUEUED_WORDS : "Sending…"}
          </p>
        </div>
      ))}
    </>
  );
}

/** A follow-up written while a reply runs (§5; §22.5: said in the future, it isn't sent yet). */
export const QUEUED_WORDS = "Will be sent after this reply";

function Reply({ t, conv, changes, working, onAnswer, onRaise, onEnd }: { t: TurnView; conv: { credits: number; budget: number; state: string }; changes: boolean; working: boolean; onAnswer: (text: string) => Promise<unknown>; onRaise: (to: number) => Promise<unknown>; onEnd: () => Promise<unknown> }) {
  const live = t.status === "working";
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="conversation-reply">
      <p className="flex items-center gap-1.5 text-xs text-faint">
        <MessageSquare aria-hidden className="size-3.5" />Assistant · reply {t.seq}{t.model === "strong" ? " · more careful" : ""}
      </p>
      {t.blocks.map((b, k) => <BlockView key={k} b={b} working={working} onAnswer={onAnswer} />)}
      {live && t.thinking ? <p className="flex items-center gap-1.5 text-muted" role="status"><LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />Thinking…</p> : null}
      {live && !t.thinking && !t.blocks.length ? <p className="flex items-center gap-1.5 text-muted" role="status"><LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />Starting on it…</p> : null}
      {t.end && (t.end.kind !== "done" || t.end.text) ? (
        <div className={`flex items-start gap-2 rounded-lg border border-edge-soft bg-elevated px-2.5 py-2 text-xs ${t.end.kind === "error" ? "text-warn" : "text-muted"}`} role="status" data-testid="conversation-end-line">
          {t.end.kind === "stopped" ? <CircleStop aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
          <span className="min-w-0 flex-1">
            {t.end.kind === "stopped" && t.end.reason === "stopped"
              ? stoppedLine(t.end.seconds, changes)
              : t.end.text ?? "The assistant stopped before it finished this reply. You can ask again."}
            {t.end.reason === "budget" ? (
              <span className="mt-2 flex flex-wrap items-center gap-2">
                {t.end.raiseTo && t.end.raiseTo > conv.budget && conv.state !== "ended" ? (
                  <BusyButton className={`btn btn-primary btn-sm ${TAP}`} pending="Raising…" onClick={() => onRaise(t.end!.raiseTo!)} testId="conversation-raise">Raise to {t.end.raiseTo}</BusyButton>
                ) : null}
                {conv.state !== "ended" ? <BusyButton className={`btn btn-ghost btn-sm ${TAP}`} pending="Ending…" onClick={onEnd}>End</BusyButton> : null}
              </span>
            ) : null}
          </span>
        </div>
      ) : null}
      {t.cost ? (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-faint" data-testid="conversation-cost">
          <Coins aria-hidden className="size-3.5" />{costLine(t.cost, conv, t.status === "stopped")}
        </p>
      ) : null}
    </div>
  );
}

function BlockView({ b, working, onAnswer }: { b: Block; working: boolean; onAnswer: (text: string) => Promise<unknown> }) {
  switch (b.kind) {
    case "steps":
      return (
        <ol className="flex flex-col gap-0.5 border-l-2 border-edge pl-2.5" data-testid="conversation-steps">
          {b.steps.map((s, k) => <StepLine key={s.id ?? k} s={s} />)}
        </ol>
      );
    case "text":
      // A stored block: the server's safe rendering (the one parser, a closed list of elements, no raw HTML, no image).
      return b.html !== undefined && !b.live ? (
        <div className="chat-md break-words leading-relaxed" data-testid="conversation-text" dangerouslySetInnerHTML={{ __html: b.html }} />
      ) : (
        <div className="whitespace-pre-wrap break-words leading-relaxed" data-testid="conversation-text">
          {b.text}{b.live ? <span aria-hidden className="ml-px inline-block h-3.5 w-[7px] translate-y-0.5 bg-accent motion-safe:animate-pulse" /> : null}
        </div>
      );
    case "note":
      return <p className="text-xs text-muted">{b.text}</p>;
    case "question":
      return <Questions qs={b.questions} open={b.open && !working} onAnswer={onAnswer} />;
  }
}

function StepLine({ s }: { s: Step }) {
  const Icon = s.state === "error" ? CircleAlert : s.state === "retried" || s.state === "retrying" ? RotateCcw : s.state === "live" ? (s.verb === "Editing" ? Pencil : s.verb === "Reading" ? BookOpen : LoaderCircle) : Check;
  return (
    <li className="flex min-h-6 items-start gap-2 text-[13px] text-muted">
      <Icon aria-hidden className={`mt-[3px] size-3.5 shrink-0 ${s.state === "live" ? "text-accent" : s.state === "error" ? "text-warn" : ""} ${s.state === "live" && Icon === LoaderCircle ? "motion-safe:animate-spin" : ""}`} />
      <span className="min-w-0 flex-1">
        <span className="whitespace-nowrap">{s.verb}</span>
        {s.label ? <span className="text-ink"> {s.label}</span> : null}
        {s.path ? <span className="ml-1.5 break-all font-mono text-[11.5px] text-faint">{s.path}</span> : null}
        {/* A failure says so once: its own words, or "didn't work" (§22.6 #7: "This step didn't work. (didn't work)"). */}
        {s.state === "error" ? <span className="block text-xs text-warn">{s.error ?? "This step didn't work."}</span> : null}
        {s.state === "live" || s.state === "done" ? <span className="sr-only">{s.state === "live" ? " (working)" : " (done)"}</span> : null}
      </span>
      {s.seconds !== null ? <span className="mt-0.5 shrink-0 text-[11.5px] text-faint">{s.seconds} s</span> : null}
    </li>
  );
}

/** The assistant's questions inline (owner Q8): a choice answers in one click; anything else, in the box below. */
function Questions({ qs, open, onAnswer }: { qs: Question[]; open: boolean; onAnswer: (text: string) => Promise<unknown> }) {
  return (
    <div className="rounded-lg border border-edge border-l-[3px] border-l-accent bg-elevated px-3 py-2.5" data-testid="conversation-question">
      <p className="text-xs font-medium text-muted">{qs.length === 1 ? "A question for you" : `${qs.length} questions for you`}</p>
      {qs.map((q) => (
        <div key={q.id} className="mt-2">
          <p className="whitespace-pre-wrap">{q.text}</p>
          {q.detail ? <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted">{q.detail}</p> : null}
          {open && q.choices.length ? (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {q.choices.map((c) => (
                <BusyButton key={c} className={`${c === q.recommended ? "btn btn-primary btn-sm" : "btn btn-ghost btn-sm"} ${TAP}`} pending="Sending…"
                  onClick={() => onAnswer(qs.length === 1 ? c : `${q.text.slice(0, 200)} → ${c}`)}>
                  {c}{c === q.recommended ? " (suggested)" : ""}
                </BusyButton>
              ))}
            </div>
          ) : null}
        </div>
      ))}
      {open ? <p className="mt-2 text-xs text-muted">{qs.some((q) => q.choices.length) ? "Choose, or answer in your own words below." : "Answer in the box below."}</p> : null}
    </div>
  );
}
