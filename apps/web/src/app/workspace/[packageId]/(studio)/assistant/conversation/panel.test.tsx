/**
 * The conversation panel as rendered (assistant-sessions-v3 phase 3): a co-author's view of a busy course (a name,
 * nothing of the conversation, nothing to send), the thread's controls and the tray's, each a button that says what it
 * is (UI-2), the ones that wait showing their busy words (UI-1: BusyButton), and the assistant's text as plain text.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TAP, TAP_SQ } from "@/components/tap";
import { renderToStaticMarkup } from "react-dom/server";
import { ARCHIVED_LINE, buildThread, type ViewEvent, type ViewTurn } from "@/lib/assistant-thread";
import { ConversationPanel, EndedList, ReadFooter } from "./conversation-panel";
import { Thread } from "./thread";
import { ChangesTray, trayStartsFolded } from "./tray";
import { AssistantOpening } from "./opening";

const at = (s: number) => new Date(Date.parse("2026-12-07T10:00:00Z") + s * 1000).toISOString();
const turn = (id: string, n: number, status: ViewTurn["status"], o: Partial<ViewTurn> = {}): ViewTurn => ({
  id, seq: n, message: `message ${n}`, status, model: "default", credits: 0, estimated: false, final: false, endReason: null, startedAt: at(0), endedAt: null, ...o,
});
const noop = async () => {};
/** Every <button …> tag says its type (UI-2); a submit is disabled while busy (the composer's own form). */
const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);

describe("[AS.P8] the panel as rendered", () => {
  it("[AS.P8a] [AS.P8] a co-author on a busy course: who is talking, nothing of the conversation, the box closed", () => {
    const html = renderToStaticMarkup(
      <ConversationPanel packageId="p-1" from={null} fromLabel={null} initial={{ mine: null, busy: { name: "Ana" }, ended: [], archived: false }} openId={null} noCredit={null} />,
    );
    expect(html).toContain("Ana is talking with the assistant on this course");
    expect(html).toContain("nothing of it is shown to anyone else");
    expect(html).not.toMatch(/conversation-turn|conversation-tray|ac-[a-z0-9]{12}/);
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
    expect(html).toMatch(/<button type="submit" disabled=""[^>]*data-testid="conversation-send"/);
  });

  it("[AS.P8d] [AS.P8] an archived course (§19.3 #5): the plain line where the composer was; no Send, no New conversation, no Continue; earlier conversations still readable", () => {
    const ended = [{ id: "ac-000000000009", title: "Tighten the Gases slides", startedAt: "2026-12-01T10:00:00Z", endedAt: "2026-12-01T10:20:00Z", endReason: "person", turns: 2, credits: 4.2, unsaved: 0 }];
    const html = renderToStaticMarkup(
      <ConversationPanel packageId="p-1" from={null} fromLabel={null} initial={{ mine: null, busy: null, ended, archived: true }} openId={null} noCredit={null} />,
    );
    expect(ARCHIVED_LINE).toBe("This course is archived: the assistant can't change it.");
    expect(html).toMatch(/data-testid="conversation-archived"[^>]*>[\s\S]*This course is archived: the assistant can(&#x27;|')t change it\./);
    expect(html).not.toMatch(/conversation-composer|conversation-send|conversation-input|conversation-new/);
    expect(html).not.toMatch(/>Continue</);
    expect(html).not.toMatch(/>Try again</);
    expect(html).toContain("Tighten the Gases slides");
    expect(html).toMatch(/<button type="button"[^>]*>Read</);
    expect(buttons(html).every((b) => /type="button"/.test(b))).toBe(true);
  });

  it("[AS.P8b] [AS.P8] the thread (UI-1, UI-2): Raise and End on a budget stop, choices of an open question, each a page button with busy words; the reply is plain text", () => {
    const t1 = turn("at-000000000001", 1, "failed", { endReason: "budget" });
    const t2 = turn("at-000000000002", 2, "done");
    let seq = 0;
    const ev = (turnId: string, kind: string, payload: Record<string, unknown>): ViewEvent => ({ seq: ++seq, turnId, kind, payload, at: at(seq) });
    const events = [
      ev(t1.id, "text", { text: "<script>alert(1)</script> & done" }),
      ev(t1.id, "error", { reason: "budget", text: "Reached this conversation's budget.", raiseTo: 400 }),
      ev(t2.id, "question", { questions: [{ id: "q", text: "Keep slide 8?", choices: ["Yes", "No"] }] }),
      ev(t2.id, "done", {}),
    ];
    const html = renderToStaticMarkup(
      <Thread turns={buildThread([t1, t2], events)} conv={{ credits: 199, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />,
    );
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; done");
    expect(html).not.toContain("<script>");
    expect(html).toContain("Reached this conversation&#x27;s budget.");
    expect(html).toMatch(/data-testid="conversation-raise"[^>]*>Raise to 400</);
    expect(html).toMatch(/>Yes</);
    const bs = buttons(html);
    expect(bs.length).toBeGreaterThanOrEqual(4); // Raise, End, Yes, No
    expect(bs.every((b) => /type="button"/.test(b))).toBe(true);
    expect(bs.every((b) => /aria-busy="false"/.test(b))).toBe(true); // BusyButton: shows busy words while it runs
  });

  it("[AS.P8c] [AS.P8] the tray (UI-1, UI-2): files with their marks, Keep and Discard waiting for the reply while it works", () => {
    const tray = { id: "draft-1", keeping: false, reason: null, files: [
      { path: "slides/gases.slides.md", label: "Gases · Slides", private: false, added: 12, removed: 15 },
      { path: "private/notes.md", label: "Notes", private: true, added: null, removed: null },
    ], proposals: [] as string[] };
    const idle = renderToStaticMarkup(<ChangesTray conversationId="ac-000000000001" tray={tray} working={false} ended={false} onKeep={noop} onDiscard={noop} onLeaveOut={noop} />);
    expect(idle).toContain("2 files changed");
    expect(idle).toContain("Instructors only");
    expect(idle).toMatch(/\+12.*−15/);
    expect(idle).toMatch(/<button type="button" class="btn btn-primary btn-sm[^"]*" aria-busy="false" data-testid="conversation-keep"/);
    expect(buttons(idle).every((b) => /type="button"/.test(b))).toBe(true);
    const working = renderToStaticMarkup(<ChangesTray conversationId="ac-000000000001" tray={tray} working ended={false} onKeep={noop} onDiscard={noop} onLeaveOut={noop} />);
    expect(working).toContain("still working");
    expect(working).toMatch(/<button type="button"[^>]*disabled=""[^>]*data-testid="conversation-keep"/);
    expect(working).toMatch(/<button type="button"[^>]*disabled=""[^>]*data-testid="conversation-discard"/);
  });

  it("[AS.P8e] [AS.40] the tray (phase 4 attack round H1, L2): a Coursewerk records file is listed as the course type's records, openable like any file; proposed course changes are listed", () => {
    const tray = { id: "draft-1", keeping: false, reason: null, files: [
      { path: "provenance/coursewerk/log.jsonl", label: "the course type's records", private: false, records: true, added: 1, removed: 0 },
    ], proposals: ["Add chapters: Gases"] };
    const html = renderToStaticMarkup(<ChangesTray conversationId="ac-000000000001" tray={tray} working={false} ended={false} onKeep={noop} onDiscard={noop} onLeaveOut={noop} />);
    expect(html).toContain("1 file changed · 1 course change proposed");
    expect(html).toContain("the course type&#x27;s records");
    expect(html).toContain("provenance/coursewerk/log.jsonl");
    expect(html).toContain("Add chapters: Gases");
    expect(html).toMatch(/data-testid="conversation-tray-proposals"/);
    // Only proposals: the tray still shows (Keep sends them to the owner or deputy).
    const only = renderToStaticMarkup(<ChangesTray conversationId="ac-000000000001" tray={{ ...tray, files: [] }} working={false} ended={false} onKeep={noop} onDiscard={noop} onLeaveOut={noop} />);
    expect(only).toContain("1 course change proposed");
    expect(only).not.toContain("files changed");
  });
});

describe("blind check 2026-12-08 (§22): the panel's words and controls", () => {
  const ended = [{ id: "ac-000000000009", title: "Tighten the Gases slides", startedAt: "2026-12-01T10:00:00Z", endedAt: "2026-12-01T10:20:00Z", endReason: "person", turns: 2, credits: 4.2, unsaved: 0, continued: true }];

  it("[AS.P11a] [AS.P11] opening shows the shape of the panel (a skeleton), never a blank panel", () => {
    const html = renderToStaticMarkup(
      <ConversationPanel packageId="p-1" from={null} fromLabel={null} initial={{ mine: null, busy: null, ended: [], archived: false }} openId={null} noCredit={null} />,
    );
    expect(html).toMatch(/data-testid="conversation-opening"/);
    expect(html).toContain("Opening the assistant…");
    // Busy with someone else, or archived: their own lines, no skeleton.
    expect(renderToStaticMarkup(<ConversationPanel packageId="p-1" from={null} fromLabel={null} initial={{ mine: null, busy: { name: "Ana" }, ended: [], archived: false }} openId={null} noCredit={null} />)).not.toMatch(/conversation-opening/);
    expect(renderToStaticMarkup(<ConversationPanel packageId="p-1" from={null} fromLabel={null} initial={{ mine: null, busy: null, ended: [], archived: true }} openId={null} noCredit={null} />)).not.toMatch(/conversation-opening/);
  });

  it("[AS.P11b] [AS.P11] a Stop's line names unsaved changes only when there are some; its icon is a stop sign, not an empty box", () => {
    let seq = 0;
    const t1 = turn("at-000000000001", 1, "stopped", { endReason: "stopped", endedAt: at(10) });
    const events: ViewEvent[] = [{ seq: ++seq, turnId: t1.id, kind: "turn-start", payload: {}, at: at(0) }, { seq: ++seq, turnId: t1.id, kind: "stopped", payload: { reason: "stopped" }, at: at(10) }];
    const none = renderToStaticMarkup(<Thread turns={buildThread([t1], events)} conv={{ credits: 1, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(none).toContain("Stopped by you after 10 s.");
    expect(none).not.toContain("list below");
    expect(none).not.toMatch(/lucide-square\b/);
    expect(none).toMatch(/lucide-circle-stop/);
    const some = renderToStaticMarkup(<Thread turns={buildThread([t1], events)} conv={{ credits: 1, budget: 200, state: "ready" }} changes working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(some).toContain("The changes made so far stay in the list below, not saved.");
  });

  it("[AS.P11c] [AS.P11] a reply's cost line carries no balance (an old reply would show today's balance as then's)", () => {
    const t1 = turn("at-000000000001", 1, "done", { credits: 4.6, final: true });
    const events: ViewEvent[] = [{ seq: 1, turnId: t1.id, kind: "done", payload: {}, at: at(5) }, { seq: 2, turnId: t1.id, kind: "cost", payload: { credits: 4.6, about: false, conversation: 4.6, budget: 200 }, at: at(5) }];
    const html = renderToStaticMarkup(<Thread turns={buildThread([t1], events)} conv={{ credits: 4.6, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(html).toMatch(/data-testid="conversation-cost"/);
    expect(html).not.toMatch(/balance/);
  });

  it("[AS.P11d] [AS.P11] one list of earlier conversations, each with Continue (a continued one marked); reading one offers Continue too, or says why not", () => {
    const list = renderToStaticMarkup(<EndedList items={ended} onOpen={() => {}} onContinue={async () => null} canContinue />);
    expect(list).toContain("Your earlier conversations");
    expect(list).toContain("· continues an earlier one");
    expect(list).toMatch(/<button type="button"[^>]*aria-busy="false"[^>]*data-testid="conversation-continue"[^>]*>Continue</);
    expect(renderToStaticMarkup(<EndedList items={ended} onOpen={() => {}} onContinue={async () => null} canContinue={false} />)).not.toMatch(/>Continue</);
    const read = renderToStaticMarkup(<ReadFooter onContinue={async () => null} canContinue archived={false} />);
    expect(read).toMatch(/data-testid="conversation-read-continue"[^>]*>Continue</);
    expect(renderToStaticMarkup(<ReadFooter onContinue={async () => null} canContinue={false} archived={false} />)).toContain("End your current conversation to continue this one.");
    expect(renderToStaticMarkup(<ReadFooter onContinue={async () => null} canContinue archived />)).not.toMatch(/>Continue</);
  });

  it("[AS.P11e] [AS.P11] the assistant page lists conversations once (the panel's list); its own list keeps the background requests", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const view = readFileSync(join(__dirname, "../view.tsx"), "utf8");
    const extras = view.slice(view.indexOf("<ConversationPanel"), view.indexOf("</main>", view.indexOf("<ConversationPanel")));
    expect(extras).toContain("{earlierOf(false)}");
    expect(extras).not.toMatch(/\{earlier\}/);
    const pin = readFileSync(join(__dirname, "../../studio-panel.tsx"), "utf8");
    expect(pin).toMatch(/Keep the \$\{what\} beside the page/);
    expect(pin).toMatch(/what = tab === "assistant" \? "assistant"/);
  });
});

describe("second blind check 2026-12-08 (§22.5): the panel's words and controls", () => {
  const ended = [
    { id: "ac-000000000009", title: "Tighten the Gases slides", startedAt: "2026-12-01T10:00:00Z", endedAt: "2026-12-01T10:20:00Z", endReason: "person", turns: 8, credits: 21.2, unsaved: 0 },
    { id: "ac-000000000008", title: "Older one", startedAt: "2026-11-30T10:00:00Z", endedAt: "2026-11-30T10:20:00Z", endReason: "idle", turns: 2, credits: 0.04, unsaved: 0 },
  ];

  it("[AS.P12b] [AS.P12] a reply's stored text shows as the server rendered it (Markdown as formatting); the streaming tail stays plain text", () => {
    const t1 = turn("at-000000000001", 1, "done", { endedAt: at(5) });
    const events: ViewEvent[] = [
      { seq: 1, turnId: t1.id, kind: "text", payload: { text: "- **Avogadro's law:** added", html: "<ul><li><strong>Avogadro’s law:</strong> added</li></ul>" }, at: at(2) },
      { seq: 2, turnId: t1.id, kind: "done", payload: {}, at: at(5) },
    ];
    const html = renderToStaticMarkup(<Thread turns={buildThread([t1], events)} conv={{ credits: 1, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(html).toContain("<strong>Avogadro’s law:</strong>");
    expect(html).not.toContain("**");
    // Live text (deltas, not stored yet): plain, escaped.
    const t2 = turn("at-000000000002", 2, "working");
    const live = new Map([[t2.id, { text: "<b>so far</b> **bold**", thinking: false }]]);
    const html2 = renderToStaticMarkup(<Thread turns={buildThread([t2], [], live)} conv={{ credits: 1, budget: 200, state: "working" }} changes={false} working onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(html2).toContain("&lt;b&gt;so far&lt;/b&gt; **bold**");
  });

  it("[AS.P12c] [AS.P12] a step that didn't work, where the reply went on: one plain line, not an error", () => {
    const t1 = turn("at-000000000001", 1, "done", { endedAt: at(9) });
    const events: ViewEvent[] = [
      { seq: 1, turnId: t1.id, kind: "step", payload: { verb: "Working…", id: "a" }, at: at(1) },
      { seq: 2, turnId: t1.id, kind: "step-done", payload: { id: "a", ok: false, error: "This step didn't work." }, at: at(2) },
      { seq: 3, turnId: t1.id, kind: "step", payload: { verb: "Reading", id: "b", path: "study-guide/gases.md", label: "Gases · Study guide" }, at: at(3) },
      { seq: 4, turnId: t1.id, kind: "step-done", payload: { id: "b", ok: true }, at: at(4) },
      { seq: 5, turnId: t1.id, kind: "done", payload: {}, at: at(9) },
    ];
    const html = renderToStaticMarkup(<Thread turns={buildThread([t1], events)} conv={{ credits: 1, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(html).toContain("A step didn&#x27;t work; it tried another way.");
    expect(html).not.toContain("This step didn&#x27;t work.");
    expect(html).not.toContain("Working…");
  });

  it("[AS.P12d] [AS.P12] a message sent shows at once: after this reply while one runs, else Sending…", () => {
    const t1 = turn("at-000000000001", 1, "working");
    const html = renderToStaticMarkup(<Thread turns={buildThread([t1], [])} conv={{ credits: 1, budget: 200, state: "working" }} changes={false} working onAnswer={noop} onRaise={noop} onEnd={noop}
      pending={[{ key: "1-a:0", text: "Also add a summary", after: true }]} />);
    expect(html).toMatch(/data-testid="conversation-pending"/);
    expect(html).toContain("Also add a summary");
    expect(html).toContain("Will be sent after this reply");
    const queued = renderToStaticMarkup(<Thread turns={buildThread([t1, turn("at-000000000002", 2, "queued")], [])} conv={{ credits: 1, budget: 200, state: "working" }} changes={false} working onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(queued).toContain("Will be sent after this reply");
    expect(queued).not.toContain("Sent after this reply<");
  });

  it("[AS.P12e] [AS.P12] the earlier list: the conversation the current one continues says so instead of offering Continue", () => {
    const list = renderToStaticMarkup(<EndedList items={ended} onOpen={() => {}} onContinue={async () => null} canContinue continuedHere="ac-000000000009" />);
    expect(list).toContain("Continued in the current conversation");
    expect(list.match(/data-testid="conversation-continue"/g)).toHaveLength(1); // only the other one
    expect(list).toContain("under 0.1 credit");
    // From the server's list too (the current conversation continued it), before the conversation's own view is read.
    const fromList = renderToStaticMarkup(<EndedList items={[{ ...ended[0]!, continuedIn: "current" as const }]} onOpen={() => {}} onContinue={async () => null} canContinue />);
    expect(fromList).toContain("Continued in the current conversation");
    expect(fromList).not.toMatch(/>Continue</);
  });

  it("[AS.P12g] [AS.P12] the phone's tray: open with one file, folded with several; its toggle and file rows are 44 px tall", () => {
    expect(trayStartsFolded(1)).toBe(false);
    expect(trayStartsFolded(2)).toBe(true);
    const html = renderToStaticMarkup(<ChangesTray conversationId="ac-000000000001" tray={{ id: "d", keeping: false, reason: null, proposals: [], files: [{ path: "study-guide/gases.md", label: "Gases", private: false, added: 2, removed: 0 }] }}
      working={false} ended={false} onKeep={noop} onDiscard={noop} onLeaveOut={noop} />);
    expect(html).toMatch(/<button type="button" class="flex min-h-11[^"]*"[^>]*data-testid="conversation-tray-toggle"/);
    expect(html).toMatch(/<button type="button" class="flex min-h-11 w-full[^"]*" aria-expanded="false"/);
    expect(html).toMatch(/sticky bottom-0/);
  });

  it("[AS.P12h] [AS.P12] opening the panel shows a skeleton at once (the cached transcript once the tab has one)", () => {
    const html = renderToStaticMarkup(<AssistantOpening packageId="p-1" />);
    expect(html).toContain("Opening the assistant…");
    expect(html).toMatch(/data-testid="conversation-opening"/);
  });

  it("[AS.P12i] [AS.P12] More careful is explained in visible words, and the balance counts the set-aside credit and says what a credit is", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(__dirname, "conversation-panel.tsx"), "utf8");
    expect(src).toMatch(/data-testid="conversation-careful-words">\{CAREFUL_WORDS\}/);
    expect(src).toMatch(/balanceLine\(view\.balance, view\.setAside \?\? 0, isEnded\)\}\. \{creditMeaning\(view\.usdPerCredit\)\}/);
    expect(src).not.toMatch(/title="Uses the stronger model/);
  });
});

describe("third blind check 2026-12-08 (§22.6): the panel's controls", () => {
  const src = (f: string) => readFileSync(resolve(__dirname, f), "utf8");
  /** The opening tag (or call) around a marker in a source file: up to the next `>` that closes it, roughly. */
  const tagAt = (text: string, marker: string) => {
    const at = text.indexOf(marker);
    if (at < 0) throw new Error(`no ${marker}`);
    const from = Math.max(text.lastIndexOf("<button", at), text.lastIndexOf("<BusyButton", at), text.lastIndexOf("<Link", at), text.lastIndexOf("<summary", at), text.lastIndexOf("tabClass = ", at));
    return text.slice(from, text.indexOf(">", at) + 1);
  };
  const tall = /\$\{TAP(?:_SQ)?\}|pointer-coarse:(?:min-h|size|h)-11/;

  it("[AS.P13f] [AS.P13] #4 every control of the panel is at least 44 px on a phone: the panel's tabs, Pin, Close; More careful, End, the tasks summary, Working on, Send, Stop; the tray's buttons and Changes/Before/After", () => {
    expect(TAP).toMatch(/pointer-coarse:min-h-11/);
    expect(TAP_SQ).toMatch(/pointer-coarse:min-w-11/);
    const panel = src("conversation-panel.tsx");
    for (const m of ['data-testid="conversation-careful"', 'testId="conversation-end"', 'Ready-made tasks and earlier work', 'onClick={() => setScopePage(!scopePage)}', 'data-testid="conversation-send"', 'testId="conversation-stop"', 'data-testid="conversation-send-after"', '>Read</button>', 'testId="conversation-continue"', 'testId="conversation-new"']) {
      expect(tagAt(panel, m), m).toMatch(tall);
    }
    const shell = src("../../studio-panel.tsx");
    expect(tagAt(shell, "rounded-md px-2.5 py-1.5")).toMatch(tall); // the Assistant / Needs you tabs
    expect(tagAt(shell, 'data-testid="studio-panel-close"')).toMatch(/TAP_SQ/);
    expect(tagAt(shell, "localStorage.setItem(PIN_KEY")).toMatch(/TAP_SQ/);
    const tray = src("tray.tsx");
    expect(tagAt(tray, 'm === "changes" ? "Changes"')).toMatch(/TAP_SQ/);
    expect(tagAt(tray, 'pending="Leaving it out…"')).toMatch(tall);
    // As rendered: every button of the tray and of a budget stop carries the size.
    const t = { id: "draft-1", keeping: false, reason: null, files: [{ path: "a.md", label: "A", private: false, added: 1, removed: 0 }], proposals: [] as string[] };
    const html = renderToStaticMarkup(<ChangesTray conversationId="ac-000000000001" tray={t} working={false} ended={false} onKeep={noop} onDiscard={noop} onLeaveOut={noop} />);
    for (const b of buttons(html)) expect(b, b).toMatch(/min-h-11/);
    const stop = turn("at-000000000401", 1, "failed", { endReason: "budget" });
    const th = renderToStaticMarkup(<Thread turns={buildThread([stop], [{ seq: 1, turnId: stop.id, kind: "error", payload: { reason: "budget", text: "Reached.", raiseTo: 400 }, at: at(1) }])} conv={{ credits: 1, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(buttons(th).length).toBe(2);
    for (const b of buttons(th)) expect(b, b).toMatch(/min-h-11/);
  });

  it("[AS.P13g] [AS.P13] #3 End stays busy (Ending…, disabled) until the panel has read the ended state, not only until the request answers", () => {
    const panel = src("conversation-panel.tsx");
    expect(tagAt(panel, 'testId="conversation-end"')).toMatch(/disabled=\{ending\}/);
    expect(panel).toMatch(/\{ending \? "Ending…" : "End conversation"\}/);
    const end = panel.slice(panel.indexOf("const end = async"), panel.indexOf("const [careful, setCareful]"));
    expect(end).toMatch(/setEnding\(true\)[\s\S]*await act\("end"\)[\s\S]*await refresh\(\)[\s\S]*finally \{ setEnding\(false\); \}/);
  });

  it("[AS.P13h] [AS.P13] #5 a message sent marks the reply running at once (Back right after Send still shows the working dot); a message waiting to be listed counts as running", () => {
    const panel = src("conversation-panel.tsx");
    const post = panel.slice(panel.indexOf("postRef.current = async"), panel.indexOf("const [sendLine]"));
    expect(post).toMatch(/if \(!r\.ok\)[\s\S]*noteWorking\(packageId, id\)/);
    expect(panel).toMatch(/const replyOn = working \|\| \(!viewing && shownPending\.length > 0\)/);
    expect(panel).toMatch(/noteWorking\(packageId, replyOn && !isEnded \? view\.conversation\.id : null\)/);
  });

  it("[AS.P13i] [AS.P13] #6 the panel and its opening placeholder follow the newest line", () => {
    expect(src("opening.tsx")).toMatch(/followBottom\(box\.current, \(\) => true\)/);
    const panel = src("conversation-panel.tsx");
    expect(panel).toMatch(/useEffect\(\(\) => \{ atBottom\.current = true; if \(box\.current\) toBottom\(box\.current\); \}, \[shownId\]\)/);
    expect(panel).toMatch(/followBottom\(box\.current, \(\) => atBottom\.current\)/);
  });

  it("[AS.P13j] [AS.P13] #7 a failed step says so once, with no second didn't-work after its words", () => {
    const t = turn("at-000000000402", 1, "failed", { endReason: "error" });
    const html = renderToStaticMarkup(<Thread turns={buildThread([t], [
      { seq: 1, turnId: t.id, kind: "step", payload: { verb: "Editing", id: "x" }, at: at(1) },
      { seq: 2, turnId: t.id, kind: "step-done", payload: { id: "x", ok: false, error: "This step didn't work." }, at: at(2) },
      { seq: 3, turnId: t.id, kind: "error", payload: { text: "Stopped." }, at: at(3) },
    ])} conv={{ credits: 0, budget: 200, state: "ready" }} changes={false} working={false} onAnswer={noop} onRaise={noop} onEnd={noop} />);
    expect(html).toContain("This step didn&#x27;t work.");
    expect(html).not.toMatch(/\(didn(&#x27;|')t work\)/);
  });
});
