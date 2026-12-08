/**
 * The conversation panel's view model (assistant-sessions-v3 phase 3): the event stream becomes the transcript, its
 * steps, the tray and the credits; Realtime's missed events are read again by cursor; streamed text and stored blocks
 * meet without doubling; a double click on Keep sends once.
 */
import { describe, expect, it, vi } from "vitest";
import {
  applyDeltas, balanceLine, buildThread, CAREFUL_WORDS, costLine, creditAmount, creditMeaning, CursorSync, pendingKey, pendingShown, RETRIED_WORDS, RETRYING_WORDS, SendLine, stepVerb, undoneLine, DRAIN_MS, isWorking, lifeLine, liveRemainder, mergeEvents, nextDrainAt, queuedTurns, settled, settleLive, singleFlight, stateLine, stripContext, trayOf, withContext,
  type ConversationView, type LiveTurn, type ViewEvent, type ViewTurn,
} from "./assistant-thread";

const T0 = Date.parse("2026-12-07T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
let seq = 100;
const ev = (turnId: string, kind: string, payload: Record<string, unknown>, s: number): ViewEvent => ({ seq: ++seq, turnId, kind, payload, at: at(s) });
const turn = (id: string, n: number, status: ViewTurn["status"], o: Partial<ViewTurn> = {}): ViewTurn => ({
  id, seq: n, message: `message ${n}`, status, model: "default", credits: 0, estimated: false, final: false, endReason: null, startedAt: at(0), endedAt: null, ...o,
});

describe("[AS.P1] the event stream becomes the transcript (§5)", () => {
  it("[AS.P1a] [AS.P1] steps with their page names and seconds, the text, the end line and the credits of a finished reply; Bash never shows", () => {
    const t1 = turn("at-000000000001", 1, "done", { endedAt: at(30), credits: 4.6 });
    const events = [
      ev(t1.id, "turn-start", { seq: 1 }, 0),
      ev(t1.id, "step", { verb: "Reading", path: "study-guide/gases.md", label: "Gases — study guide", id: "s1" }, 1),
      ev(t1.id, "step-done", { id: "s1", ok: true }, 2),
      ev(t1.id, "text", { text: "I compared the formulas." }, 4),
      ev(t1.id, "step", { verb: "Editing", path: "slides/gases.slides.md", label: "Gases — slides", id: "s2" }, 5),
      ev(t1.id, "step", { verb: "Running the course type's check", id: "s3" }, 9), // s2 never reported done: done when s3 starts
      ev(t1.id, "step-done", { id: "s3", ok: false, error: "The check found nothing to read." }, 12),
      ev(t1.id, "file", { path: "slides/gases.slides.md", added: 12, removed: 15 }, 12),
      ev(t1.id, "text", { text: "Done. Nothing is saved yet." }, 14),
      ev(t1.id, "done", { reason: "done" }, 15),
      ev(t1.id, "cost", { credits: 4.6, about: true, conversation: 4.6, budget: 200 }, 15),
    ];
    const [v] = buildThread([t1], events);
    expect(v!.message).toBe("message 1");
    expect(v!.blocks.map((b) => b.kind)).toEqual(["steps", "text", "steps", "text"]);
    const steps = v!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(steps.map((s) => [s.verb, s.label ?? null, s.state, s.seconds])).toEqual([
      ["Reading", "Gases — study guide", "done", 1],
      ["Editing", "Gases — slides", "done", 4],
      ["Running the course type's check", null, "error", 3],
    ]);
    expect(steps[2]!.error).toBe("The check found nothing to read.");
    expect(v!.end).toMatchObject({ kind: "done", text: null });
    expect(v!.cost).toEqual({ credits: 4.6, about: true, conversation: 4.6, budget: 200 });
    expect(costLine(v!.cost!, { credits: 4.6, budget: 200 })).toBe("This reply: 4.6 credits · this conversation: 4.6 of 200 credits");
    expect(JSON.stringify(v)).not.toMatch(/command|input/);
  });

  it("[AS.P1b] [AS.P1] a working reply: the running step counts its seconds, deltas show as live text, Thinking… before any text", () => {
    const t1 = turn("at-000000000002", 1, "working");
    const events = [ev(t1.id, "turn-start", {}, 0), ev(t1.id, "step", { verb: "Reading", id: "a" }, 2)];
    const thinking = applyDeltas(new Map(), [{ turnId: t1.id, kind: "thinking", text: "" }]);
    let [v] = buildThread([t1], events, thinking, T0 + 9000);
    expect(v!.thinking).toBe(true);
    const step = v!.blocks[0]!.kind === "steps" ? v!.blocks[0]!.steps[0]! : null;
    expect(step).toMatchObject({ state: "live", seconds: 7 });
    const live = applyDeltas(thinking, [{ turnId: t1.id, kind: "text", text: "Four slides " }, { turnId: t1.id, kind: "text", text: "differ." }]);
    [v] = buildThread([t1], events, live, T0 + 9000);
    expect(v!.thinking).toBe(false);
    expect(v!.blocks.at(-1)).toEqual({ kind: "text", text: "Four slides differ.", live: true });
    expect(isWorking([t1])).toBe(true);
  });

  it("[AS.P1c] [AS.P1] a stored text block replaces the streamed text it covers, whichever arrives first (never shown twice)", () => {
    const t1 = turn("at-000000000003", 1, "working");
    const stored = ev(t1.id, "text", { text: "First block." }, 3);
    // Deltas: the first block, then the start of the second.
    const all = applyDeltas(new Map(), [{ turnId: t1.id, kind: "text", text: "First " }, { turnId: t1.id, kind: "text", text: "block." }, { turnId: t1.id, kind: "text", text: "Second" }]);
    const [v] = buildThread([t1], [stored], all);
    expect(v!.blocks.filter((b) => b.kind === "text").map((b) => (b.kind === "text" ? [b.text, b.live] : null))).toEqual([["First block.", false], ["Second", true]]);
    // The stored block before its last deltas: nothing of it streams again.
    const early = applyDeltas(new Map(), [{ turnId: t1.id, kind: "text", text: "First bl" }]);
    expect(buildThread([t1], [stored], early)[0]!.blocks.filter((b) => b.kind === "text")).toHaveLength(1);
    expect(liveRemainder("First block.Second", ["First block."])).toBe("Second");
    expect(liveRemainder("First bl", ["First block."])).toBe("");
    expect(liveRemainder("A.\n\nB. C", ["A.", "B."])).toBe("C");
  });

  it("[AS.P1d] [AS.P1] Stop, a limit, the budget: the end line in plain words, Raise offered only above the budget; an ended turn's steps stop being live", () => {
    const t1 = turn("at-000000000004", 1, "stopped", { endReason: "stopped", startedAt: at(0), endedAt: at(12) });
    const t2 = turn("at-000000000005", 2, "failed", { endReason: "budget" });
    const t3 = turn("at-000000000006", 3, "stopped", { endReason: "ended" });
    const events = [
      ev(t1.id, "turn-start", {}, 0), ev(t1.id, "step", { verb: "Editing", id: "x" }, 3), ev(t1.id, "stopped", { reason: "stopped", text: "Stopped." }, 12),
      ev(t2.id, "turn-start", {}, 20), ev(t2.id, "error", { reason: "budget", text: "Reached this conversation's budget.", raiseTo: 400 }, 25),
    ];
    const [a, b, c] = buildThread([t1, t2, t3], events);
    expect(a!.end).toMatchObject({ kind: "stopped", reason: "stopped", seconds: 12 });
    expect(a!.blocks[0]!.kind === "steps" && a!.blocks[0]!.steps[0]!.state).toBe("done");
    expect(b!.end).toMatchObject({ kind: "error", reason: "budget", raiseTo: 400 });
    // No end event (the conversation ended): read from the turn's own row.
    expect(c!.end).toMatchObject({ kind: "stopped", text: "The conversation ended before this reply finished." });
  });

  it("[AS.P1e] [AS.P1] a question: its choices are offered on the newest reply only; queued follow-ups wait; the page context is a mark, not the bubble", () => {
    const t1 = turn("at-000000000007", 1, "done", { message: withContext("Tighten these slides", { label: "Gases · Slides", path: "slides/gases.slides.md" }, "PV = nRT") });
    const t2 = turn("at-000000000008", 2, "queued");
    const q = { questions: [{ id: "q1", text: "Keep the tire example?", choices: ["Yes", "No"], recommended: "Yes" }, { text: "" }] };
    const events = [ev(t1.id, "turn-start", {}, 0), ev(t1.id, "question", q, 3), ev(t1.id, "done", {}, 4)];
    const [a, b] = buildThread([t1, t2], events);
    expect(a!.message).toBe("Tighten these slides");
    expect(a!.context).toBe("Gases · Slides");
    const qb = a!.blocks.find((x) => x.kind === "question");
    expect(qb).toMatchObject({ kind: "question", open: false, questions: [{ id: "q1", choices: ["Yes", "No"], recommended: "Yes" }] });
    expect(b!.status).toBe("queued");
    expect(queuedTurns([t1, t2]).map((t) => t.id)).toEqual([t2.id]);
    // Without a later message, the question is open.
    expect(buildThread([t1], events)[0]!.blocks.find((x) => x.kind === "question")).toMatchObject({ open: true });
    expect(stripContext("Context: the teacher has X (a/b.md) open.\n\nHi")).toEqual({ text: "Hi", context: "X" });
    expect(stripContext("Context: plain words of mine")).toEqual({ text: "Context: plain words of mine", context: null });
  });

  it("[AS.P1f] [AS.P1] a turn's credits: final from its row (a stopped call counts a moment later), about until then", () => {
    const t1 = turn("at-000000000009", 1, "done", { credits: 5.2, final: true, estimated: true });
    const events = [ev(t1.id, "done", {}, 4), ev(t1.id, "cost", { credits: 4.6, about: true, conversation: 4.6, budget: 200 }, 4)];
    // The total at this reply's end counts its own late charge too (the turns' credits through it, §22.6 #8).
    expect(buildThread([t1], events)[0]!.cost).toEqual({ credits: 5.2, about: true, conversation: 5.2, budget: 200, estimated: true });
    expect(costLine({ credits: 5.2, about: false, conversation: 9.1, budget: 200 }, { credits: 9.1, budget: 200 }, true)).toBe("This reply: 5.2 credits (until stopped) · this conversation: 9.1 of 200 credits");
  });
});

describe("[AS.P2] the tray and the panel's words (§2.1, §6)", () => {
  const view = (o: Partial<ConversationView["conversation"]> = {}, box: Partial<ConversationView["box"]> = {}) => ({
    conversation: { id: "ac-000000000001", state: "ready" as const, budget: 200, careful: false, credits: 0, estimated: false, endReason: null, startedAt: at(0), endedAt: null, ...o },
    box: { otherCourse: false, restingUntil: null, someoneWaiting: false, ...box },
  });
  it("[AS.P2a] [AS.P2] the tray lists the draft's files with the latest counts the relay reported; none without a draft", () => {
    const events = [ev("t", "file", { path: "slides/gases.slides.md", added: 3, removed: 1 }, 1), ev("t", "file", { path: "slides/gases.slides.md", added: 12, removed: 15 }, 2)];
    const tray = trayOf({ id: "draft-1", status: "draft", reason: null, files: [{ path: "slides/gases.slides.md", label: "Gases — slides", private: false }, { path: "private/coursewerk/checks.jsonl", label: "checks", private: true }] }, events);
    expect(tray).toEqual({ id: "draft-1", keeping: false, reason: null, files: [
      { path: "slides/gases.slides.md", label: "Gases — slides", private: false, added: 12, removed: 15 },
      { path: "private/coursewerk/checks.jsonl", label: "checks", private: true, added: null, removed: null },
    ], proposals: [] });
    expect(trayOf(null, events)).toBeNull();
    // A draft of proposals only (phase 4 attack round L2): the tray shows them.
    expect(trayOf({ id: "d", status: "draft", reason: null, files: [], proposals: ["Add chapters: Gases"] }, [])).toMatchObject({ files: [], proposals: ["Add chapters: Gases"] });
    expect(trayOf({ id: "d", status: "draft", reason: null, files: [] }, [])).toBeNull();
    expect(trayOf({ id: "d", status: "keeping", reason: null, files: [{ path: "a.md", label: "a", private: false }] }, [])?.keeping).toBe(true);
  });
  it("[AS.P2b] [AS.P2] state and lifecycle lines: ready, working, waiting its turn, resting, someone waiting, ended", () => {
    expect(stateLine(view())).toEqual({ dot: "ok", text: "Ready" });
    expect(stateLine(view({ state: "working" })).text).toBe("Working");
    expect(stateLine(view({ state: "waiting" }, { otherCourse: true }))).toEqual({ dot: "wait", text: "Waiting its turn" });
    expect(stateLine(view({ state: "waiting" })).text).toBe("Getting ready…");
    expect(lifeLine(view())).toBe("Stays ready while open, and 10 minutes after your last message.");
    expect(lifeLine(view({}, { someoneWaiting: true }))).toMatch(/ends after 2 quiet minutes/);
    expect(lifeLine(view({ state: "waiting" }))).toBe("Nothing is charged while you wait.");
    expect(lifeLine(view({ state: "ended" }))).toMatch(/start a new one/);
  });
});

describe("[AS.P3] Realtime reconnect and catch-up by cursor (§5 fallback)", () => {
  /** A stand-in events endpoint over a growing list, 3 events a page. */
  function server() {
    const all: ViewEvent[] = [];
    const reads: number[] = [];
    const read = vi.fn(async (after: number) => {
      reads.push(after);
      const rest = all.filter((e) => e.seq > after);
      const page = rest.slice(0, 3);
      return { events: page, cursor: page.length ? page[page.length - 1]!.seq : after, more: rest.length > 3 };
    });
    return { all, reads, read, add: (n: number) => { for (let k = 0; k < n; k++) all.push({ seq: all.length + 1, turnId: "t", kind: "text", payload: { text: `e${all.length + 1}` }, at: at(k) }); } };
  }
  it("[AS.P3a] [AS.P3] events missed while the connection was down are read on the reconnect, page by page, none twice", async () => {
    const s = server();
    let have: ViewEvent[] = [];
    const sync = new CursorSync(s.read, (r) => { have = mergeEvents(have, r.events); });
    s.add(2);
    await sync.sync();
    expect(have.map((e) => e.seq)).toEqual([1, 2]);
    // Down: 7 events happen, no signal reaches the panel. The reconnect (SUBSCRIBED) syncs.
    s.add(7);
    await sync.sync();
    expect(have.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(s.reads).toEqual([0, 2, 5, 8]);
    expect(sync.cursor).toBe(9);
  });
  it("[AS.P3b] [AS.P3] signals during a read fold into one more read; a failed read keeps the cursor (the next signal reads them)", async () => {
    const s = server();
    let applied = 0;
    let fail = false;
    const sync = new CursorSync(async (after: number) => (fail ? null : s.read(after)), (r) => { applied += r.events.length; });
    s.add(1);
    const first = sync.sync();
    s.add(1);
    void sync.sync(); void sync.sync(); // two Realtime rows while the first read runs
    await first;
    expect(applied).toBe(2);
    expect(s.read).toHaveBeenCalledTimes(2);
    fail = true;
    s.add(1);
    await sync.sync();
    expect(sync.cursor).toBe(2);
    fail = false;
    await sync.sync();
    expect(applied).toBe(3);
  });
  it("[AS.P3c] [AS.P3] a Realtime row and the re-read bring the same event once", () => {
    const e = { seq: 5, turnId: "t", kind: "text", payload: { text: "x" }, at: at(0) };
    expect(mergeEvents(mergeEvents([], [e]), [e, { ...e, seq: 4 }]).map((x) => x.seq)).toEqual([4, 5]);
  });
});

describe("[AS.P4] Keep pressed twice keeps once (UI-1, §6)", () => {
  it("[AS.P4a] [AS.P4] a second press while the first Keep is on its way sends nothing more and gets the same answer", async () => {
    let calls = 0;
    let release: (v: string) => void = () => {};
    const keep = singleFlight(async (id: string) => { calls++; return new Promise<string>((r) => { release = (v) => r(`${id}:${v}`); }); });
    const a = keep("draft-1");
    const b = keep("draft-1");
    release("queued");
    expect(await a).toBe("draft-1:queued");
    expect(await b).toBe("draft-1:queued");
    expect(calls).toBe(1);
    // Afterwards a new press sends again (the server answers "again" for a draft already kept: AS.4c).
    const c = keep("draft-1");
    release("again");
    expect(await c).toBe("draft-1:again");
    expect(calls).toBe(2);
  });
});

describe("[AS.P9] Ready only once the reply has ended and its text is drawn (§19.3 #8)", () => {
  const view = { conversation: { id: "ac-000000000001", state: "ready" as const, budget: 200, careful: false, credits: 0, estimated: false, endReason: null, startedAt: at(0), endedAt: null }, box: { otherCourse: false, restingUntil: null, someoneWaiting: false } };
  const id = "at-000000000020";
  const streamed = applyDeltas(new Map(), [{ turnId: id, kind: "text", text: "The slides now agree. " }, { turnId: id, kind: "text", text: "Nothing is saved yet." }]);
  const first = ev(id, "text", { text: "The slides now agree." }, 3);
  const last = ev(id, "text", { text: "Nothing is saved yet." }, 6);
  const end = ev(id, "done", {}, 5);

  it("[AS.P9a] [AS.P9] the end event before the last text row: still Working, the streamed words stay on screen; both arrived: Ready", () => {
    const done = turn(id, 1, "done");
    const now = T0 + 10_000;
    // The turn's row says done and its end event is in, but its last text row isn't stored yet.
    let live = settleLive(streamed, [done], [first, end], now);
    expect(live.get(id)).toMatchObject({ endSeen: now });
    expect(live.get(id)?.drained).toBeUndefined();
    expect(settled([done], [first, end], live, now)).toBe(false);
    expect(stateLine(view, settled([done], [first, end], live, now))).toEqual({ dot: "work", text: "Working" });
    // Nothing blinks out: the uncovered words are still drawn after the end.
    expect(buildThread([done], [first, end], live).at(0)!.blocks.filter((b) => b.kind === "text").map((b) => b.kind === "text" && b.text)).toEqual(["The slides now agree.", "Nothing is saved yet."]);
    // The last text row lands: drained, Ready; the words shown once.
    live = settleLive(live, [done], [first, end, last], now + 500);
    expect(live.get(id)).toMatchObject({ drained: true });
    expect(settled([done], [first, end, last], live, now + 500)).toBe(true);
    expect(stateLine(view, true)).toEqual({ dot: "ok", text: "Ready" });
    expect(buildThread([done], [first, end, last], live)[0]!.blocks.filter((b) => b.kind === "text")).toHaveLength(2);
    // A late delta after it settled adds nothing.
    expect(applyDeltas(live, [{ turnId: id, kind: "text", text: " again" }]).get(id)).toBe(live.get(id));
  });

  it("[AS.P9b] [AS.P9] all text stored but no end event yet: Working; a working turn: Working; nothing streamed: settled by the turn's row", () => {
    const done = turn(id, 1, "done");
    const now = T0 + 10_000;
    const live = settleLive(streamed, [done], [first, last], now);
    expect(settled([done], [first, last], live, now)).toBe(false);
    expect(settled([turn(id, 1, "working")], [first, end, last], streamed, now)).toBe(false);
    expect(settled([done], [first, end, last], new Map(), now)).toBe(true);
    expect(settled([], [], new Map(), now)).toBe(true);
    // A queued follow-up doesn't hold Ready by itself (it is shown as waiting to be sent).
    expect(settled([done, turn("at-000000000021", 2, "queued")], [first, end, last], new Map(), now)).toBe(true);
  });

  it("[AS.P9c] [AS.P9] a stopped reply whose last words are never stored: settled DRAIN_MS after the panel saw it end, its words kept", () => {
    const stopped = turn(id, 1, "stopped", { endReason: "stopped" });
    const stop = ev(id, "stopped", { reason: "stopped" }, 5);
    const now = T0 + 10_000;
    let live: ReadonlyMap<string, LiveTurn> = settleLive(streamed, [stopped], [first, stop], now);
    expect(nextDrainAt(live)).toBe(now + DRAIN_MS);
    expect(settled([stopped], [first, stop], live, now + DRAIN_MS - 1)).toBe(false);
    expect(settled([stopped], [first, stop], live, now + DRAIN_MS)).toBe(true);
    // The panel looks again at the bound (use-conversation's timer): drained, the words never stored still shown, not live.
    live = settleLive(live, [stopped], [first, stop], now + DRAIN_MS);
    expect(live.get(id)).toMatchObject({ drained: true });
    expect(nextDrainAt(live)).toBeNull();
    expect(buildThread([stopped], [first, stop], live)[0]!.blocks.filter((b) => b.kind === "text").at(-1)).toEqual({ kind: "text", text: "Nothing is saved yet.", live: false });
    // A re-read with nothing new changes nothing (no re-render).
    expect(settleLive(live, [stopped], [first, stop], now + 9_000)).toBe(live);
  });
});

describe("[AS.P12] second blind check 2026-12-08 (§22.5): credits in words, steps, sent messages", () => {
  it("[AS.P12j] [AS.P12] credits in clear words: no 'about 0.0'; the reply and the conversation; the balance counts what is set aside; what a credit is", () => {
    expect([0, 0.04, 0.1, 1, 1.24, 10, 13.06, 1234.5].map(creditAmount)).toEqual(["0", "under 0.1", "0.1", "1", "1.2", "10", "13.1", "1,234.5"]);
    expect(costLine({ credits: 0.03, about: true, conversation: 10, budget: 200 }, { credits: 10, budget: 200 })).toBe("This reply: under 0.1 credit · this conversation: 10 of 200 credits");
    expect(costLine({ credits: 1, about: false, conversation: 1, budget: 200, estimated: true }, { credits: 1, budget: 200 })).toBe("This reply: 1 credit (estimated) · this conversation: 1 of 200 credits");
    expect(costLine({ credits: 0, about: false, conversation: 0, budget: 200 }, { credits: 0, budget: 200 })).not.toMatch(/0\.0|about/);
    // Opening: 200 set aside from 30,936 leaves 30,736 spendable; the balance shown doesn't drop.
    expect(balanceLine(30_736, 200)).toBe("Your balance: 30,936 credits, 200 of them set aside for this conversation (what it doesn't use comes back)");
    expect(balanceLine(30_736, 187.4)).toBe("Your balance: 30,923 credits, 187 of them set aside for this conversation (what it doesn't use comes back)");
    // Ended, the hold not released yet: the same balance, and when the rest comes back; released: the balance alone.
    expect(balanceLine(30_736, 187.4, true)).toBe("Your balance: 30,923 credits (the 187.4 set aside for this conversation comes back within about 2 minutes)");
    expect(balanceLine(30_923.6, 0, true)).toBe("Your balance: 30,923 credits");
    expect(creditMeaning(0.01)).toBe("1 credit = $0.01 of AI use; you pay only for what it uses.");
    expect(creditMeaning(null)).toMatch(/you pay only for what it uses/);
    expect(CAREFUL_WORDS).toMatch(/stronger AI model.*costs more/);
  });

  it("[AS.P12k] [AS.P12] one set of step words: an older row's Working… reads as today's; a failed step the reply recovered from is one plain line; the check's own failure stays", () => {
    expect(stepVerb("Working…")).toBe("Working on it");
    expect(stepVerb(undefined)).toBe("Working on it");
    expect(stepVerb("Reading")).toBe("Reading");
    const t1 = turn("at-000000000101", 1, "done", { endedAt: at(20) });
    const events = [
      ev(t1.id, "step", { verb: "Working…", id: "a" }, 1), ev(t1.id, "step-done", { id: "a", ok: false, error: "This step didn't work." }, 2),
      ev(t1.id, "step", { verb: "Working…", id: "b" }, 2), ev(t1.id, "step-done", { id: "b", ok: false, error: "This step didn't work." }, 3),
      ev(t1.id, "step", { verb: "Editing", id: "c", path: "study-guide/gases.md" }, 4), ev(t1.id, "step-done", { id: "c", ok: true }, 5),
      ev(t1.id, "step", { verb: "Running the course type's check", id: "d" }, 6), ev(t1.id, "step-done", { id: "d", ok: false, error: "Gases: 2 problems found" }, 8),
      ev(t1.id, "text", { text: "Done." }, 9), ev(t1.id, "done", {}, 10),
    ];
    const steps = buildThread([t1], events)[0]!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(steps.map((x) => [x.verb, x.state, x.error ?? null])).toEqual([
      [RETRIED_WORDS, "retried", null],
      ["Editing", "done", null],
      ["Running the course type's check", "error", "Gases: 2 problems found"],
    ]);
    // A failed step that is the reply's last word keeps its error.
    const t2 = turn("at-000000000102", 1, "failed", { endedAt: at(5), endReason: "error" });
    const last = buildThread([t2], [ev(t2.id, "step", { verb: "Editing", id: "x" }, 1), ev(t2.id, "step-done", { id: "x", ok: false, error: "This step didn't work." }, 2), ev(t2.id, "error", { text: "Stopped." }, 3)])[0]!;
    expect(last.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []))[0]).toMatchObject({ state: "error", error: "This step didn't work." });
  });

  it("[AS.P12l] [AS.P12] a message just sent shows until the server lists it (an identical earlier message doesn't hide it), at most a minute", () => {
    const now = T0 + 10_000;
    const turns = [turn("at-000000000201", 1, "done", { message: "Context: the teacher has Gases (a.md) open.\n\nAgain" })];
    const k = pendingKey("Again", turns, now);
    expect(k).toMatch(/:1$/);
    const p = [{ key: k, text: "Again" }];
    expect(pendingShown(p, turns, now)).toBe(p);
    expect(pendingShown(p, [...turns, turn("at-000000000202", 2, "queued", { message: "Again" })], now)).toEqual([]);
    expect(pendingShown(p, turns, now + 61_000)).toEqual([]);
  });
});

describe("[AS.P13] third blind check 2026-12-08 (§22.6): the panel's thread", () => {
  it("[AS.P13a] [AS.P13] #7 a step that didn't work while the reply runs reads as trying another way, never as failed; it fails only if the reply ends without recovering", () => {
    const t = turn("at-000000000301", 1, "working");
    const evs = [ev(t.id, "step", { verb: "Editing", id: "x", path: "a.md" }, 1), ev(t.id, "step-done", { id: "x", ok: false, error: "This step didn't work." }, 2)];
    // The old thread showed "Editing a.md — This step didn't work." for the ~4 s before the next step.
    const running = buildThread([t], evs)[0]!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(running).toEqual([expect.objectContaining({ verb: RETRYING_WORDS, state: "retrying" })]);
    expect(running[0]!.error).toBeUndefined();
    // Two in a row while running: one line.
    const two = buildThread([t], [...evs, ev(t.id, "step", { verb: "Editing", id: "y" }, 3), ev(t.id, "step-done", { id: "y", ok: false }, 4)])[0]!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(two.map((x) => x.state)).toEqual(["retrying"]);
    // It went on: tried another way.
    const on = buildThread([t], [...evs, ev(t.id, "step", { verb: "Reading", id: "z" }, 3)])[0]!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(on.map((x) => [x.verb, x.state])).toEqual([[RETRIED_WORDS, "retried"], ["Reading", "live"]]);
    // It ended without recovering: now it failed, with its words.
    const ended = turn("at-000000000301", 1, "failed", { endedAt: at(5), endReason: "error" });
    const failed = buildThread([ended], [...evs, ev(t.id, "error", { text: "Stopped." }, 3)])[0]!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(failed[0]).toMatchObject({ state: "error", error: "This step didn't work." });
    // The course type's check keeps its own words even mid-reply (FD-09/FD-10).
    const check = buildThread([t], [ev(t.id, "step", { verb: "Running the course type's check", id: "c" }, 1), ev(t.id, "step-done", { id: "c", ok: false, error: "2 problems" }, 2)])[0]!.blocks.flatMap((b) => (b.kind === "steps" ? b.steps : []));
    expect(check[0]).toMatchObject({ state: "error", error: "2 problems" });
  });

  it("[AS.P13b] [AS.P13] #8 each reply's line keeps the conversation's total at its own end, whatever later replies cost", () => {
    const t1 = turn("at-000000000311", 1, "done", { credits: 3.9, final: true });
    const t2 = turn("at-000000000312", 2, "done", { credits: 1.1, final: true });
    const t3 = turn("at-000000000313", 3, "working", { credits: 0.4 });
    const events = [
      ev(t1.id, "done", {}, 1), ev(t1.id, "cost", { credits: 3.9, about: true, conversation: 3.9, budget: 200 }, 1),
      ev(t2.id, "done", {}, 2), ev(t2.id, "cost", { credits: 1.1, about: true, conversation: 5, budget: 200 }, 2),
    ];
    const live = { credits: 26.5, budget: 200 }; // the conversation now (the old line showed this on every reply)
    const v = buildThread([t1, t2, t3], events);
    expect(costLine(v[0]!.cost!, live)).toBe("This reply: 3.9 credits · this conversation: 3.9 of 200 credits");
    expect(costLine(v[1]!.cost!, live)).toBe("This reply: 1.1 credits · this conversation: 5 of 200 credits");
    // An old reply without a cost line of its own: the replies' credits through it.
    const bare = buildThread([turn("at-000000000314", 1, "done", { credits: 2, final: true }), turn("at-000000000315", 2, "done", { credits: 3, final: true })], []);
    expect(bare.map((x) => costLine(x.cost!, live))).toEqual(["This reply: 2 credits · this conversation: 2 of 200 credits", "This reply: 3 credits · this conversation: 5 of 200 credits"]);
  });

  it("[AS.P13c] [AS.P13] #9 a message written while the first is still on its way is sent after it, in order; one that fails takes the ones behind it back", async () => {
    const sent: string[] = [];
    let release: (ok: boolean) => void = () => {};
    const line = new SendLine((t) => { sent.push(t); return t === "first" ? new Promise<boolean>((r) => { release = r; }) : Promise.resolve(true); });
    const a = line.send("first");
    expect(line.busy).toBe(true);
    const b = line.send("second"); // Enter while "Sending…" (the old composer dropped it silently)
    expect(sent).toEqual(["first"]);
    release(true);
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    expect(sent).toEqual(["first", "second"]);
    expect(line.busy).toBe(false);
    // A failure: the one behind it isn't sent and answers false (its words go back to the box).
    const sent2: string[] = [];
    let fail: (ok: boolean) => void = () => {};
    const l2 = new SendLine((t) => { sent2.push(t); return t === "x" ? new Promise<boolean>((r) => { fail = r; }) : Promise.resolve(true); });
    const x = l2.send("x"); const y = l2.send("y");
    fail(false);
    expect([await x, await y]).toEqual([false, false]);
    expect(sent2).toEqual(["x"]);
    // A thrown send is a failure, and the line goes on afterwards.
    const l3 = new SendLine(async (t) => { if (t === "boom") throw new Error("net"); return true; });
    expect(await l3.send("boom")).toBe(false);
    expect(await l3.send("ok")).toBe(true);
  });

  it("[AS.P13d] [AS.52] #10 a Keep undone from History says so", () => {
    expect(undoneLine({ changesetId: "draft-a", files: 1 }, ["draft-a"])).toBe("Saved to the course, then undone: the page is back as before this change.");
    expect(undoneLine({ changesetId: "draft-a", files: 2 }, ["draft-a"])).toMatch(/the 2 files are back/);
    expect(undoneLine({ changesetId: "draft-a", files: 1 }, ["draft-b"])).toBeNull();
    expect(undoneLine({ changesetId: "draft-a", files: 1 }, undefined)).toBeNull();
  });
});
