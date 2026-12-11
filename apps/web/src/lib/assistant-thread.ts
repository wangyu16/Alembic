/**
 * The conversation panel's view model (assistant-sessions-v3 §2.2, §5, §6, §8; phase 3): pure functions from what the
 * server sends (the conversation, its turns, its stored events by cursor) and what Broadcast streams (text deltas,
 * never stored) to what the panel shows: the thread (the person's messages, each reply's steps, text, questions and
 * end line), the changed-files tray, the credits, and the state in words. No framework, no IO: the panel and its tests
 * share it.
 *
 * Everything the assistant wrote is untrusted text: its stored text blocks come with `html` the server rendered by the
 * one Markdown parser into a closed list of plain elements (@alembic/renderer `renderChatMarkdown`, §22.5); anything
 * else (the streaming tail, questions, steps) is shown as plain text (React escapes it), never as markup.
 */

export type ConvState = "warming" | "ready" | "working" | "waiting" | "resting" | "ended";
export type TurnStatus = "queued" | "working" | "done" | "stopped" | "failed";

/** One stored event of the conversation (agent_session_events), as the events endpoint sends it. */
export interface ViewEvent { seq: number; turnId: string | null; kind: string; payload: Record<string, unknown>; at: string }
export interface ViewTurn {
  id: string; seq: number; message: string; status: TurnStatus; model: "default" | "strong";
  credits: number; estimated: boolean; final: boolean; endReason: string | null; startedAt: string | null; endedAt: string | null;
}
/** `records`: a Coursewerk records file (its label says so; its diff is viewable like any file's). */
export interface ViewDraftFile { path: string; label: string; private: boolean; records?: boolean }
export interface ConversationView {
  conversation: {
    id: string; state: ConvState; budget: number; careful: boolean; credits: number; estimated: boolean;
    endReason: string | null; startedAt: string; endedAt: string | null;
    /** The earlier conversation this one continues (its name), or null (Continue, §2.1). */
    continues?: string | null;
    /** …and its id (the earlier list says "Continued in the current conversation" beside it, §22.5). */
    continuesId?: string | null;
  };
  turns: ViewTurn[];
  /** Events after the cursor asked for, in order; `more`: there are further ones (ask again from `cursor`). */
  events: ViewEvent[];
  cursor: number;
  more: boolean;
  /** The draft (paths only, named; its text and diffs come from the diff endpoint). `keeping`: a Keep on its way. */
  draft: { id: string; status: "draft" | "keeping"; reason: string | null; files: ViewDraftFile[]; proposals?: string[] } | null;
  box: { otherCourse: boolean; restingUntil: string | null; someoneWaiting: boolean };
  /** The person's spendable balance (the ledger's: the conversation's set-aside credit already out of it). */
  balance: number;
  /** Set aside for this conversation and not used yet (its hold, open): comes back unused (§22.5). */
  setAside?: number;
  /** What one credit costs (the operator's price), or null when none is set. */
  usdPerCredit?: number | null;
  /** The most one conversation may set aside (a raise stops there). */
  ceiling: number;
  /**
   * This conversation's kept changes undone from History since (their Undo landed): the panel's "Saved to the course"
   * line for that Keep then says "Undone in History" (§22.6 #10).
   */
  undone?: string[];
}

/** The person's own ended conversation, as the panel lists it. */
/**
 * `continued`: this one continues an earlier conversation; `continuedIn`: a later conversation of the person's went on
 * from this one (the current, live one, or a later ended one).
 */
export interface EndedItem { id: string; title: string; startedAt: string; endedAt: string | null; endReason: string | null; turns: number; credits: number; unsaved: number; continued?: boolean; continuedIn?: "current" | "later" }
/** What the panel opens with (the server reads it for the person, §7.1). */
export interface PanelSnapshot {
  /** The person's own live conversation on this course. */
  mine: { id: string; state: ConvState } | null;
  /** Someone else is talking with the assistant on this course: their name only (§2.1), never anything of it. */
  busy: { name: string } | null;
  /** The person's own ended conversations on this course, newest first. */
  ended: EndedItem[];
  /**
   * The course is archived (read-only, §19.3 #5): no conversation starts on it (the server refuses, ARCHIVED_LINE);
   * the person's ended conversations can still be read.
   */
  archived: boolean;
}

/** Why no conversation starts on an archived course: the server's refusal and the panel's line, the same words. */
export const ARCHIVED_LINE = "This course is archived: the assistant can't change it.";

// ---------------------------------------------------------------------------------------------------------------
// Events by cursor: merged without duplicates, in order (a Realtime row and a re-read can bring the same one).
// ---------------------------------------------------------------------------------------------------------------

export function mergeEvents(have: readonly ViewEvent[], add: readonly ViewEvent[]): ViewEvent[] {
  if (!add.length) return have as ViewEvent[];
  const bySeq = new Map<number, ViewEvent>();
  for (const e of have) bySeq.set(e.seq, e);
  for (const e of add) if (Number.isSafeInteger(e.seq)) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * Catch-up by cursor (§5 fallback; reconnects): every signal (a Realtime row, a reconnect, the 2 s poll) asks for the
 * events after the highest one read from the server, page by page until none are left. Signals during a read are
 * folded into one more read, never lost and never run twice at once. The cursor moves only on the server's answer,
 * so an event missed while the connection was down is read on the next signal.
 */
export class CursorSync<R extends { cursor: number; more: boolean }> {
  cursor = 0;
  private running = false;
  private again = false;
  constructor(private readonly read: (after: number) => Promise<R | null>, private readonly apply: (r: R) => void) {}
  async sync(): Promise<void> {
    if (this.running) { this.again = true; return; }
    this.running = true;
    try {
      do {
        this.again = false;
        for (let page = 0; page < 50; page++) {
          const r = await this.read(this.cursor);
          if (!r) break;
          if (Number.isSafeInteger(r.cursor) && r.cursor > this.cursor) this.cursor = r.cursor;
          this.apply(r);
          if (!r.more) break;
        }
      } while (this.again);
    } finally {
      this.running = false;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Live text (Broadcast deltas): shown while a turn works; a stored `text` event replaces what it covers.
// ---------------------------------------------------------------------------------------------------------------

/**
 * A turn's streamed text. `endSeen`: when the panel first saw the turn ended (ms, the panel's clock); `drained`: the
 * stored text covers what streamed (or the bound passed): the turn is settled and takes no more deltas (a late one
 * would only repeat what is stored).
 */
export interface LiveTurn { text: string; thinking: boolean; endSeen?: number; drained?: boolean }
export type Delta = { turnId: string; kind: "text" | "thinking"; text: string };

export function applyDeltas(live: ReadonlyMap<string, LiveTurn>, deltas: readonly Delta[]): Map<string, LiveTurn> {
  const out = new Map(live);
  for (const d of deltas) {
    if (!d || typeof d.turnId !== "string") continue;
    const cur = out.get(d.turnId) ?? { text: "", thinking: false };
    if (cur.drained) continue;
    if (d.kind === "thinking") out.set(d.turnId, { ...cur, thinking: true });
    else if (typeof d.text === "string" && d.text) out.set(d.turnId, { ...cur, text: (cur.text + d.text).slice(0, 256_000), thinking: false });
  }
  return out;
}

/**
 * What of a turn's streamed text is not stored yet: the deltas (all of the turn's, in order) less the stored text
 * blocks they cover, in order. Order-free: a stored block can arrive before its last deltas (the server stores a batch,
 * then broadcasts it), and the remainder is the same either way.
 */
export function liveRemainder(streamed: string, stored: readonly string[]): string {
  let rest = streamed;
  for (const block of stored) {
    if (!rest) return "";
    if (rest.startsWith(block)) rest = rest.slice(block.length);
    else if (block.startsWith(rest)) return ""; // the stored block covers all that has streamed (and more)
    else {
      const at = rest.indexOf(block);
      rest = at >= 0 ? rest.slice(at + block.length) : rest.slice(Math.min(rest.length, block.length));
    }
    rest = rest.replace(/^\s+/, "");
  }
  return rest;
}

// ---------------------------------------------------------------------------------------------------------------
// Settled (§19.3 #8): Ready only once a reply's end has arrived AND its streamed text is drawn from the stored rows.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The bound on draining: a reply the panel has seen ended for this long counts as settled even when the stored rows
 * never cover its streamed text (a stopped reply whose last words were never stored, an end the stream never brought:
 * the conversation ended). Rows reach the panel 1–2.5 s after they are stored (§19.2); 5 s covers that with room.
 */
export const DRAIN_MS = 5000;

const END_KINDS = new Set(["done", "stopped", "error"]);
const storedTexts = (turnId: string, events: readonly ViewEvent[]) =>
  [...events].sort((a, b) => a.seq - b.seq).flatMap((e) => (e.turnId === turnId && e.kind === "text" && typeof e.payload?.["text"] === "string" ? [e.payload["text"] as string] : []));

/** One ended turn: has it settled (its end event read, its streamed text covered by the stored rows, or the bound passed)? */
function turnSettled(t: ViewTurn, events: readonly ViewEvent[], lv: LiveTurn | undefined, now: number): boolean {
  if (!lv || lv.drained) return true; // nothing streamed that isn't accounted for
  const ended = events.some((e) => e.turnId === t.id && END_KINDS.has(e.kind));
  const covered = !lv.text || liveRemainder(lv.text, storedTexts(t.id, events)) === "";
  if (ended && covered) return true;
  return lv.endSeen !== undefined && now - lv.endSeen >= DRAIN_MS;
}

/**
 * Is the conversation settled (the state line may say Ready, the composer shows Send rather than Stop)? No reply is
 * working, and every ended reply that streamed text has both its end event and stored text rows that cover what
 * streamed. The bound: DRAIN_MS after the panel first saw the reply ended (`endSeen`), it is settled whatever came,
 * so a reply whose text is never stored can't keep the panel "Working" for ever. A turn that streamed nothing (no
 * live text: Realtime down, or an older reply) is settled by its own row.
 */
export function settled(turns: readonly ViewTurn[], events: readonly ViewEvent[], live: ReadonlyMap<string, LiveTurn>, now = Date.now()): boolean {
  for (const t of turns) {
    if (t.status === "working") return false;
    if (t.status === "queued") continue;
    if (!turnSettled(t, events, live.get(t.id), now)) return false;
  }
  return true;
}

/**
 * The panel's live text after a read (use-conversation): an ended turn's entry gets the time the panel first saw it
 * ended, and is marked drained once it settles (above); its text is kept (a stopped reply's last words that were never
 * stored stay on screen), only no more deltas are taken. Nothing is dropped before it is covered, so nothing flickers.
 * Returns the same map when nothing changed.
 */
export function settleLive(live: ReadonlyMap<string, LiveTurn>, turns: readonly ViewTurn[], events: readonly ViewEvent[], now = Date.now()): ReadonlyMap<string, LiveTurn> {
  let out: Map<string, LiveTurn> | null = null;
  for (const t of turns) {
    if (t.status === "working" || t.status === "queued") continue;
    const lv = live.get(t.id);
    if (!lv || lv.drained) continue;
    const seen: LiveTurn = lv.endSeen === undefined ? { ...lv, endSeen: now } : lv;
    const next: LiveTurn = turnSettled(t, events, seen, now) ? { ...seen, drained: true, thinking: false } : seen;
    if (next !== lv) (out ??= new Map(live)).set(t.id, next);
  }
  return out ?? live;
}

/** When the earliest bound of a turn still draining passes (ms, the panel's clock), or null: the panel looks again then. */
export function nextDrainAt(live: ReadonlyMap<string, LiveTurn>): number | null {
  let at: number | null = null;
  for (const lv of live.values()) if (!lv.drained && lv.endSeen !== undefined) at = Math.min(at ?? Infinity, lv.endSeen + DRAIN_MS);
  return at;
}

// ---------------------------------------------------------------------------------------------------------------
// The thread.
// ---------------------------------------------------------------------------------------------------------------

export interface Question { id: string; text: string; choices: string[]; recommended?: string; detail?: string }
/** `retried`: a step that didn't work and the reply went on another way (said in plain words, not as an error). */
/** `retrying`: it didn't work and the reply is still running (it may yet go on another way): never shown as failed then. */
export interface Step { id?: string; verb: string; label?: string; path?: string; state: "live" | "done" | "error" | "retried" | "retrying"; error?: string; seconds: number | null }
export type Block =
  | { kind: "steps"; steps: Step[] }
  | { kind: "text"; text: string; live: boolean; html?: string }
  | { kind: "question"; questions: Question[]; open: boolean }
  | { kind: "note"; text: string };
export interface TurnEnd { kind: "done" | "stopped" | "error"; reason: string; text: string | null; raiseTo: number | null; seconds: number | null }
export interface TurnCost { credits: number; about: boolean; conversation: number; budget: number; estimated?: boolean }
export interface TurnView {
  id: string; seq: number; message: string; context: string | null; status: TurnStatus; model: "default" | "strong";
  blocks: Block[]; end: TurnEnd | null; cost: TurnCost | null; thinking: boolean;
}

/**
 * The page context the panel puts before a message (the same line the one-shot request writes: owner 2026-12-05,
 * context, never a fence): shown as a small "about …" mark, not as part of the bubble.
 */
export const CONTEXT_RE = /^Context: the teacher has (.+?) \(([^()\n]+)\) open(?: and selected this passage in it:\n«[\s\S]*?»)?\.?\n\n/;
export function withContext(text: string, page: { label: string; path: string } | null, passage?: string | null): string {
  if (!page) return text;
  const sel = passage?.trim() ? ` and selected this passage in it:\n«${passage.trim().slice(0, 3000)}»` : ".";
  return `Context: the teacher has ${page.label} (${page.path}) open${sel}\n\n${text}`;
}
export function stripContext(message: string): { text: string; context: string | null } {
  const m = CONTEXT_RE.exec(message);
  return m ? { text: message.slice(m[0].length), context: m[1]! } : { text: message, context: null };
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const secondsBetween = (a: string, b: string | number): number | null => {
  const x = Date.parse(a), y = typeof b === "number" ? b : Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.max(0, Math.round((y - x) / 1000)) : null;
};

function questionsOf(p: Record<string, unknown>): Question[] {
  const qs = Array.isArray(p["questions"]) ? (p["questions"] as unknown[]) : [];
  const out: Question[] = [];
  for (const [k, raw] of qs.slice(0, 10).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const q = raw as Record<string, unknown>;
    const text = str(q["text"])?.slice(0, 2000);
    if (!text) continue;
    const choices = Array.isArray(q["choices"]) ? (q["choices"] as unknown[]).filter((c): c is string => typeof c === "string" && c.trim() !== "").map((c) => c.slice(0, 200)).slice(0, 8) : [];
    out.push({ id: str(q["id"])?.slice(0, 100) ?? `q${k + 1}`, text, choices, ...(str(q["recommended"]) ? { recommended: str(q["recommended"])! } : {}), ...(str(q["detail"]) ? { detail: str(q["detail"])!.slice(0, 2000) } : {}) });
  }
  return out;
}

/**
 * The thread from the turns and the stored events (in seq order) and the live deltas. `now` (ms) times a step still
 * running. A step is done when its `step-done` arrives (by id; without one, the latest running step), or when a later
 * step starts or the turn ends (the relay may not report every end).
 */
export function buildThread(turns: readonly ViewTurn[], events: readonly ViewEvent[], live: ReadonlyMap<string, LiveTurn> = new Map(), now = Date.now()): TurnView[] {
  const byTurn = new Map<string, ViewEvent[]>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (!e.turnId) continue;
    byTurn.set(e.turnId, [...(byTurn.get(e.turnId) ?? []), e]);
  }
  // A question is open until the person writes again (a later turn starts) or the conversation goes on without it.
  const lastSeq = Math.max(0, ...turns.map((t) => t.seq));
  // The conversation's total at each reply's end (third blind check, §22.6 #8: every reply line showed the live total):
  // the turns' own credits up to and including it. A reply's line keeps it, whatever later replies cost.
  const through = new Map<string, number>();
  let sum = 0;
  for (const t of [...turns].sort((a, b) => a.seq - b.seq)) { sum += Number.isFinite(t.credits) ? t.credits : 0; through.set(t.id, sum); }
  return [...turns].sort((a, b) => a.seq - b.seq).map((t): TurnView => {
    const blocks: Block[] = [];
    const steps = new Map<string, { step: Step; at: string }>();
    let running: { step: Step; at: string } | null = null;
    let end: TurnEnd | null = null;
    let cost: TurnCost | null = null;
    let startAt: string | null = t.startedAt;
    const finishRunning = (at: string) => {
      if (running && running.step.state === "live") { running.step.state = "done"; running.step.seconds = secondsBetween(running.at, at); }
      running = null;
    };
    for (const e of byTurn.get(t.id) ?? []) {
      const p = e.payload ?? {};
      switch (e.kind) {
        case "turn-start": startAt ??= e.at; break;
        case "step": {
          finishRunning(e.at);
          const step: Step = { verb: stepVerb(str(p["verb"])), state: "live", seconds: null,
            ...(str(p["id"]) ? { id: str(p["id"])! } : {}), ...(str(p["path"]) ? { path: str(p["path"])! } : {}), ...(str(p["label"]) ? { label: str(p["label"])! } : {}) };
          const last = blocks[blocks.length - 1];
          if (last?.kind === "steps") last.steps.push(step); else blocks.push({ kind: "steps", steps: [step] });
          running = { step, at: e.at };
          if (step.id) steps.set(step.id, running);
          break;
        }
        case "step-done": {
          const id = str(p["id"]);
          const s: { step: Step; at: string } | null = (id ? steps.get(id) : null) ?? running;
          if (!s) break;
          s.step.state = p["ok"] === false ? "error" : "done";
          if (p["ok"] === false && str(p["error"])) s.step.error = str(p["error"])!;
          s.step.seconds = secondsBetween(s.at, e.at);
          if (s === running) running = null;
          break;
        }
        case "text": {
          const text = str(p["text"]);
          if (text) blocks.push({ kind: "text", text, live: false, ...(str(p["html"]) !== undefined ? { html: str(p["html"])! } : {}) });
          break;
        }
        case "question": {
          const qs = questionsOf(p);
          if (qs.length) blocks.push({ kind: "question", questions: qs, open: false });
          break;
        }
        case "progress": {
          const text = str(p["text"]);
          if (text) blocks.push({ kind: "note", text });
          break;
        }
        case "done": case "stopped": case "error": {
          finishRunning(e.at);
          const raiseTo = typeof p["raiseTo"] === "number" && Number.isFinite(p["raiseTo"]) ? (p["raiseTo"] as number) : null;
          end = { kind: e.kind, reason: str(p["reason"]) ?? e.kind, text: str(p["text"]) ?? null, raiseTo, seconds: startAt ? secondsBetween(startAt, e.at) : null };
          break;
        }
        case "cost": {
          const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
          cost = { credits: n(p["credits"]), about: p["about"] !== false, conversation: n(p["conversation"]), budget: n(p["budget"]) };
          break;
        }
        default: break; // `file` is the tray's; an unknown kind shows nothing (extension-seams §3 keeps it as progress)
      }
    }
    const ended = t.status !== "working" && t.status !== "queued";
    if (ended) {
      // Steps never reported done stop being "live" when the turn has ended.
      for (const b of blocks) if (b.kind === "steps") for (const s of b.steps) if (s.state === "live") s.state = "done";
      // An end the stream didn't bring (the conversation ended, a limit): from the turn's own row.
      if (!end && t.status !== "done") end = { kind: t.status === "stopped" ? "stopped" : "error", reason: t.endReason ?? t.status, text: endWords(t.endReason ?? t.status), raiseTo: null, seconds: t.startedAt && t.endedAt ? secondsBetween(t.startedAt, t.endedAt) : null };
    } else {
      // The step still running counts its seconds up to now.
      const r = running as { step: Step; at: string } | null;
      if (r && r.step.state === "live") r.step.seconds = secondsBetween(r.at, now);
    }
    // The turn's credits: the turn's own row once final (a stopped call's usage counts a moment later, §16.2 #6), else
    // its cost line, "about".
    const c0 = cost as TurnCost | null;
    if (t.final || (c0 === null && ended && t.credits > 0)) cost = { credits: t.credits, about: !t.final || t.estimated, conversation: c0?.conversation ?? 0, budget: c0?.budget ?? 0, estimated: t.final && t.estimated };
    // Frozen at this reply: its cost line's total then, or the replies' credits through it if a charge came after.
    if (cost) cost = { ...cost, conversation: Math.max(cost.conversation, through.get(t.id) ?? 0) };
    // The last question of the newest answered turn waits for an answer.
    if (t.seq === lastSeq) {
      const q = [...blocks].reverse().find((b) => b.kind === "question");
      if (q && q.kind === "question") q.open = true;
    }
    // Streamed text the stored blocks don't cover yet: shown while the turn works and, once it ended, until the stored
    // rows cover it (§19.3 #8: never dropped before then); a reply whose last words were never stored keeps them.
    const lv = live.get(t.id);
    const rest = t.status !== "queued" && lv?.text ? liveRemainder(lv.text, blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []))) : "";
    if (rest) blocks.push({ kind: "text", text: rest, live: t.status === "working" || !lv?.drained });
    // Steps that didn't work and were followed by more work (§22.5): the reply recovered, so they read in plain words.
    settleRetries(blocks, end as TurnEnd | null, t.status);
    const { text, context } = stripContext(t.message);
    return { id: t.id, seq: t.seq, message: text, context, status: t.status, model: t.model, blocks, end, cost, thinking: t.status === "working" && !!lv?.thinking && !rest };
  });
}

/**
 * A step's words: the server's (its fixed map); an older row's "Working…" reads as today's words for a step without
 * its own (§22.5: one set of words, live and continued alike).
 */
export const DEFAULT_STEP_VERB = "Working on it";
export function stepVerb(v: string | undefined): string {
  if (!v || v === "Working…" || v === "Working...") return DEFAULT_STEP_VERB;
  return v;
}

/** The course type's check (package-ops' step map): its failure is its own words, never a retry. */
export const CHECK_VERB = "Running the course type's check";

/** What a step that didn't work says once the reply went on (§22.5). */
export const RETRIED_WORDS = "A step didn't work; it tried another way.";
/** …and while the reply still runs with nothing after it yet (§22.6 #7: it showed as failed for ~4 s, then recovered). */
export const RETRYING_WORDS = "A step didn't work; trying another way…";

/**
 * Steps that didn't work, where the reply went on (a later step finished, text followed, or the reply ended done): each
 * run of them becomes ONE plain line, RETRIED_WORDS, instead of "Working… This step didn't work." followed by success.
 * A failed step that is the reply's last word (nothing after it, the reply not done) keeps its error, and so does the
 * course type's check: its words are the type package's own, shown as given (§6, FD-09/FD-10), never smoothed over.
 */
export function settleRetries(blocks: Block[], end: TurnEnd | null, status: TurnStatus): void {
  const flat: Array<{ b: number; s: number }> = [];
  blocks.forEach((b, bi) => { if (b.kind === "steps") b.steps.forEach((_, si) => flat.push({ b: bi, s: si })); });
  const stepAt = (x: { b: number; s: number }) => (blocks[x.b] as Extract<Block, { kind: "steps" }>).steps[x.s]!;
  const doneAll = end?.kind === "done" || status === "done";
  // Still running (and no end line yet): a failure is not the reply's last word until the reply ends (§22.6 #7).
  const running = (status === "working" || status === "queued") && !end;
  for (let k = 0; k < flat.length; k++) {
    const st = stepAt(flat[k]!);
    if (st.state !== "error" || st.verb === CHECK_VERB) continue;
    const laterStep = flat.slice(k + 1).some((x) => stepAt(x).state === "done" || stepAt(x).state === "live");
    const laterText = blocks.slice(flat[k]!.b + 1).some((b) => b.kind === "text");
    const recovered = laterStep || laterText || doneAll;
    if (!recovered && !running) continue;
    st.state = recovered ? "retried" : "retrying";
    st.verb = recovered ? RETRIED_WORDS : RETRYING_WORDS;
    delete st.error; delete st.label; delete st.path;
  }
  // One line for a run of them (still trying, if the last of the run is).
  const again = (st: Step | undefined) => st?.state === "retried" || st?.state === "retrying";
  for (const b of blocks) {
    if (b.kind !== "steps") continue;
    const out: Step[] = [];
    for (const st of b.steps) {
      const prev = out[out.length - 1];
      if (again(st) && again(prev)) { if (st.state === "retrying") { prev!.state = "retrying"; prev!.verb = RETRYING_WORDS; } continue; }
      out.push(st);
    }
    b.steps = out;
  }
}

/** An ended turn's line from its reason, when the stream didn't say (plain words; never the relay's own). */
export function endWords(reason: string): string | null {
  switch (reason) {
    case "done": return null;
    case "stopped": return "Stopped.";
    case "budget": return "Reached this conversation's budget.";
    case "limit": return "This reply ran past its time limit.";
    case "ended": return "The conversation ended before this reply finished.";
    default: return "The assistant stopped before it finished this reply. You can ask again.";
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The tray (§6): the draft's files, each with the latest +/− the relay reported for it.
// ---------------------------------------------------------------------------------------------------------------

export interface TrayFile extends ViewDraftFile { added: number | null; removed: number | null }
/** `proposals`: course operations the assistant proposes, in plain words (raised for the owner or deputy at Keep). */
export interface Tray { id: string; keeping: boolean; reason: string | null; files: TrayFile[]; proposals: string[] }

export function trayOf(draft: ConversationView["draft"], events: readonly ViewEvent[]): Tray | null {
  if (!draft || (!draft.files.length && !draft.proposals?.length)) return null;
  const counts = new Map<string, { added: number; removed: number }>();
  for (const e of events) {
    if (e.kind !== "file") continue;
    const path = str(e.payload["path"]);
    if (!path) continue;
    const n = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
    counts.set(path, { added: n(e.payload["added"]), removed: n(e.payload["removed"]) });
  }
  return {
    id: draft.id, keeping: draft.status === "keeping", reason: draft.reason,
    files: draft.files.map((f) => ({ ...f, added: counts.get(f.path)?.added ?? null, removed: counts.get(f.path)?.removed ?? null })),
    proposals: draft.proposals ?? [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Credits and words.
// ---------------------------------------------------------------------------------------------------------------

export const credits = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/**
 * A number of credits in words (second blind check 2026-12-08, §22.5: "about 0.0 of 200 credits"): "0", "under 0.1",
 * else one decimal without a trailing ".0" ("1.2", "10").
 */
export function creditAmount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 0.1) return "under 0.1";
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? r.toLocaleString("en-US") : r.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
/** "1 credit", "under 0.1 credit", "10 credits". */
export const creditWords = (n: number) => { const a = creditAmount(n); return `${a} ${a === "1" || a === "under 0.1" ? "credit" : "credits"}`; };

/** The conversation's running total (§8): "this conversation: 10 of 200 credits". */
export const conversationLine = (used: number, budget: number) => `${creditAmount(used)} of ${Math.round(budget).toLocaleString("en-US")} credits`;

/**
 * "This reply: under 0.1 credit · this conversation: 10 of 200 credits" (§8, §22.5). No balance on a reply (blind check
 * 2026-12-08, §22): the panel shows the balance now once (`balanceLine`).
 */
export function costLine(cost: TurnCost, conv: { credits: number; budget: number }, stopped = false): string {
  // The total at this reply's end (frozen by buildThread), never the live one (§22.6 #8); the live one only for a line
  // that carries none.
  const total = cost.conversation > 0 ? cost.conversation : conv.credits;
  const budget = cost.budget || conv.budget;
  return [
    `This reply: ${creditWords(cost.credits)}${stopped ? " (until stopped)" : cost.estimated ? " (estimated)" : ""}`,
    `this conversation: ${conversationLine(total, budget)}`,
  ].join(" · ");
}

/** A whole number of credits, grouped ("30,936"). */
const whole = (n: number) => Math.floor(Math.max(0, n) + 1e-6).toLocaleString("en-US");

/**
 * The person's balance, once, in the panel's state line (§22.5). The credit set aside for this conversation is still
 * theirs until used, so the balance shown counts it (opening the panel never seems to take 200), and the set-aside part
 * is said in words; after the conversation ended, until its unused part is back, when it comes back.
 */
export function balanceLine(balance: number, setAside = 0, ended = false): string {
  const total = balance + Math.max(0, setAside);
  if (setAside < 0.05) return `Your balance: ${whole(total)} credits`;
  return ended
    ? `Your balance: ${whole(total)} credits (the ${creditAmount(setAside)} set aside for this conversation comes back within about 2 minutes)`
    : `Your balance: ${whole(total)} credits, ${whole(setAside)} of them set aside for this conversation (what it doesn't use comes back)`;
}

/** What a credit is, said once (the operator's price, as the credit page's buy buttons work it out). */
export function creditMeaning(usdPerCredit: number | null | undefined): string {
  if (!usdPerCredit || !Number.isFinite(usdPerCredit) || usdPerCredit <= 0) return "Credits pay for the assistant's AI use: you pay only for what it uses.";
  const usd = usdPerCredit >= 0.01 ? `$${(Math.round(usdPerCredit * 100) / 100).toFixed(2)}` : `$${usdPerCredit.toPrecision(2)}`;
  return `1 credit = ${usd} of AI use; you pay only for what it uses.`;
}

/** The "More careful" switch, in visible words (§22.5: it was a tooltip only). */
export const CAREFUL_WORDS = "More careful: a stronger AI model from your next message on. Slower, and each reply costs more.";

/** What a Stop says (§5): its time, and the unsaved changes only when there are some (blind check 2026-12-08, §22). */
export function stoppedLine(seconds: number | null, changes: boolean): string {
  return `Stopped by you${seconds !== null ? ` after ${seconds} s` : ""}.${changes ? " The changes made so far stay in the list below, not saved." : ""} Write a follow-up to go on or redirect it.`;
}

export type Dot = "ok" | "work" | "wait" | "";
/**
 * The panel's state line (§2.2): Ready / Working / Waiting its turn… `isSettled` (settled(), above): a conversation the
 * server calls ready still reads Working while its last reply's text is being drawn (§19.3 #8).
 */
export function stateLine(v: Pick<ConversationView, "conversation" | "box">, isSettled = true): { dot: Dot; text: string } {
  switch (v.conversation.state) {
    case "ready": return isSettled ? { dot: "ok", text: "Ready" } : { dot: "work", text: "Working" };
    case "working": return { dot: "work", text: "Working" };
    case "warming": return { dot: "", text: "Getting ready…" };
    case "waiting": return v.box.otherCourse ? { dot: "wait", text: "Waiting its turn" } : { dot: "", text: "Getting ready…" };
    case "resting": return { dot: "wait", text: "Resting" };
    default: return { dot: "", text: "Ended" };
  }
}

/** The lifecycle line under the composer (§2.1). */
export function lifeLine(v: Pick<ConversationView, "conversation" | "box">): string {
  const s = v.conversation.state;
  if (s === "ended") return "This conversation stays in your list; you can start a new one any time.";
  if (s === "waiting" || s === "resting" || s === "warming") return "Nothing is charged while you wait.";
  if (v.box.someoneWaiting) return "Someone is waiting for the assistant: this conversation ends after 2 quiet minutes.";
  return "Stays ready while open, and 10 minutes after your last message.";
}

/** Why a conversation ended, for its starter (plain words). */
export function endedWhy(reason: string | null): string {
  switch (reason) {
    case "person": return "You ended this conversation.";
    case "idle": return "It ended after a quiet while.";
    case "limit": return "It ended at its time limit.";
    case "role": return "It ended because you can no longer edit this course.";
    case "handout": return "It ended when the course went to its owner's computer.";
    case "credit": return "It ended: there wasn't enough credit.";
    case "rest": return "It ended while the assistant's computer was resting.";
    case "failed": case "start": return "The assistant's computer couldn't get ready for it.";
    default: return "This conversation has ended.";
  }
}

/** Is a turn on its way (the composer's Send becomes Stop)? */
export const isWorking = (turns: readonly ViewTurn[]) => turns.some((t) => t.status === "working");
/** Messages written while the assistant works, waiting to be sent after this reply. */
export const queuedTurns = (turns: readonly ViewTurn[]) => turns.filter((t) => t.status === "queued");

/**
 * One request at a time for a control (a Keep pressed twice before the screen updates sends once): the second call
 * while the first runs gets the first's answer. The server is idempotent too (Keep claims the draft in one statement).
 */
export function singleFlight<A extends unknown[], R>(fn: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
  let running: Promise<R> | null = null;
  return (...a: A) => {
    if (running) return running;
    running = fn(...a).finally(() => { running = null; });
    return running;
  };
}

/**
 * Messages just sent, shown at once as bubbles (§22.5), less those the server now lists as turns (each pending message
 * matched to one turn with its text that wasn't there when it was sent), and none older than a minute (its key starts
 * with the time it was sent, ms). Returns the same array when nothing goes.
 */
export function pendingShown<P extends { key: string; text: string }>(pending: readonly P[], turns: readonly ViewTurn[], now = Date.now()): P[] {
  if (!pending.length) return pending as P[];
  const counts = new Map<string, number>();
  for (const t of turns) { const m = stripContext(t.message).text.trim(); counts.set(m, (counts.get(m) ?? 0) + 1); }
  // A pending message is listed once the turns hold more of its text than were there before it: the newest pending
  // ones are matched last, so an earlier identical message (already a turn) doesn't hide a new one.
  const out: P[] = [];
  const seen = new Map<string, number>();
  for (const m of pending) {
    const sentAt = Number(m.key.split("-")[0]);
    if (Number.isFinite(sentAt) && now - sentAt > 60_000) continue;
    const t = m.text.trim();
    const before = m.key.includes(":") ? Number(m.key.split(":")[1]) : 0;
    const used = seen.get(t) ?? 0;
    if ((counts.get(t) ?? 0) > before + used) { seen.set(t, used + 1); continue; }
    out.push(m);
  }
  return out.length === pending.length ? (pending as P[]) : out;
}

/** A pending message's key: when it was sent, and how many turns already held its text then (see pendingShown). */
export function pendingKey(text: string, turns: readonly ViewTurn[], now = Date.now()): string {
  const t = text.trim();
  const before = turns.filter((x) => stripContext(x.message).text.trim() === t).length;
  return `${now}-${Math.random().toString(36).slice(2, 8)}:${before}`;
}

/**
 * The panel's line for a Keep once it was undone from History (third blind check, §22.6 #10: it went on saying "Saved
 * to the course … Undo in History"); null while it stands. Its History link then reads "Undone in History".
 */
export function undoneLine(kept: { changesetId: string; files: number }, undone: readonly string[] | undefined): string | null {
  if (!undone?.includes(kept.changesetId)) return null;
  return `Saved to the course, then undone: ${kept.files === 1 ? "the page is" : `the ${kept.files} files are`} back as before this change.`;
}

/**
 * The composer's line of messages (third blind check, §22.6 #9: Enter while the first message was still "Sending…" did
 * nothing): a message written while another is on its way waits behind it and goes next, in order, as a follow-up. When
 * one isn't sent, the ones behind it aren't either (each answers false, so its words come back to the box): never lost,
 * never out of order.
 */
export class SendLine {
  private running = false;
  private waiting: Array<{ text: string; done: (ok: boolean) => void }> = [];
  constructor(private readonly run: (text: string) => Promise<boolean>) {}
  /** A message is on its way. */
  get busy(): boolean { return this.running; }
  send(text: string): Promise<boolean> {
    return new Promise((done) => { this.waiting.push({ text, done }); void this.pump(); });
  }
  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.waiting.length) {
        const next = this.waiting.shift()!;
        let ok = false;
        try { ok = await this.run(next.text); } catch { ok = false; }
        next.done(ok);
        if (!ok) for (const r of this.waiting.splice(0)) r.done(false);
      }
    } finally { this.running = false; }
  }
}
