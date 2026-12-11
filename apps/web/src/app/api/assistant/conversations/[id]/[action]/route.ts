import { endByPerson, markSeen, raiseBudget, sendMessage, setCareful, stopTurn } from "@alembic/package-ops";
import { discardDraft, draftDiff, draftFiles, keepDraft } from "@/lib/assistant-conversations";
import { conversationState, conversationView, settleQuestionItem } from "@/lib/assistant-panel";
import { json, person, reply, smallBody } from "../../../_person";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; action: string }> };
const paths = (v: unknown): string[] | undefined => (Array.isArray(v) && v.length <= 250 && v.every((x) => typeof x === "string" && x.length <= 500) ? (v as string[]) : undefined);

/**
 * A conversation's actions, for its starter only (assistant-sessions-v3 §10): `messages` { text }, `stop`, `keep`
 * { draftId?, leaveOut?: paths }, `discard` { paths? }, `end`, `budget` { to }, `careful` { on }, `seen` (the panel is open).
 * Someone else's conversation answers exactly as one that doesn't exist.
 */
export async function POST(req: Request, { params }: Ctx) {
  const { id, action } = await params;
  const p = await person(req, true);
  if (!p.ok) return p.res;
  const b = await smallBody(req);
  if (!b) return json(400, { ok: false, message: "That request wasn't readable." });
  const base = { conversationId: id, userId: p.userId };
  switch (action) {
    case "messages": {
      const r = await sendMessage(p.sql, { ...base, text: typeof b["text"] === "string" ? b["text"] : "" });
      // Written in the panel: a "question for you" item has done its work (phase 3).
      if (r.ok) await settleQuestionItem(p.sql, id);
      return reply(r);
    }
    case "stop": return reply(await stopTurn(p.sql, base));
    case "keep": {
      const leaveOut = b["leaveOut"] === undefined ? [] : paths(b["leaveOut"]);
      if (!leaveOut) return json(400, { ok: false, message: "Name the files to leave out." });
      const draftId = typeof b["draftId"] === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(b["draftId"]) ? b["draftId"] : undefined;
      return reply(await keepDraft(p.sql, { ...base, leaveOut, ...(draftId ? { draftId } : {}) }));
    }
    case "discard": {
      const ps = b["paths"] === undefined ? undefined : paths(b["paths"]);
      if (b["paths"] !== undefined && !ps) return json(400, { ok: false, message: "Name the files to leave out." });
      return reply(await discardDraft(p.sql, { ...base, ...(ps ? { paths: ps } : {}) }));
    }
    case "end": return reply(await endByPerson(p.sql, base));
    case "budget": return reply(await raiseBudget(p.sql, { ...base, to: Number(b["to"]) }));
    case "careful": return reply(await setCareful(p.sql, { ...base, on: b["on"] === true }));
    case "seen": {
      const r = await markSeen(p.sql, base);
      // The panel is open: the question is in front of the person, so its Needs-you item goes (phase 3).
      if (r.ok) await settleQuestionItem(p.sql, id);
      return reply(r);
    }
    default: return json(404, { ok: false, message: "No such action." });
  }
}

/**
 * `diff?path=` (a drafted file: before, after, the changed lines), `files` (the drafted paths), `state` (is a reply
 * running) and `events?after=`
 * (phase 3: the conversation as its panel shows it, the events after the cursor; the panel's catch-up and its 2 s
 * fallback when Realtime is down), starter only.
 */
export async function GET(req: Request, { params }: Ctx) {
  const { id, action } = await params;
  const p = await person(req, false);
  if (!p.ok) return p.res;
  if (action === "diff") return reply(await draftDiff(p.sql, { conversationId: id, userId: p.userId, path: new URL(req.url).searchParams.get("path") ?? "" }));
  if (action === "files") return reply(await draftFiles(p.sql, { conversationId: id, userId: p.userId }));
  // `state`: is a reply running (the Assistant button's mark while the panel is closed, §22.5).
  if (action === "state") return reply(await conversationState(p.sql, { conversationId: id, userId: p.userId }));
  if (action === "events") {
    const after = Number(new URL(req.url).searchParams.get("after") ?? "0");
    return reply(await conversationView(p.sql, { conversationId: id, userId: p.userId, after }));
  }
  return json(404, { ok: false, message: "No such action." });
}
