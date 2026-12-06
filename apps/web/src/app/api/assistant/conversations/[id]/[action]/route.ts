import { endByPerson, markSeen, raiseBudget, sendMessage, setCareful, stopTurn } from "@alembic/package-ops";
import { discardDraft, draftDiff, draftFiles, keepDraft } from "@/lib/assistant-conversations";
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
    case "messages": return reply(await sendMessage(p.sql, { ...base, text: typeof b["text"] === "string" ? b["text"] : "" }));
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
    case "seen": return reply(await markSeen(p.sql, base));
    default: return json(404, { ok: false, message: "No such action." });
  }
}

/** `diff?path=` (a drafted file: before, after, the changed lines) and `files` (the drafted paths), starter only. */
export async function GET(req: Request, { params }: Ctx) {
  const { id, action } = await params;
  const p = await person(req, false);
  if (!p.ok) return p.res;
  if (action === "diff") return reply(await draftDiff(p.sql, { conversationId: id, userId: p.userId, path: new URL(req.url).searchParams.get("path") ?? "" }));
  if (action === "files") return reply(await draftFiles(p.sql, { conversationId: id, userId: p.userId }));
  return json(404, { ok: false, message: "No such action." });
}
