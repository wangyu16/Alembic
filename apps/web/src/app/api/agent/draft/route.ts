import { agentAuth, handIn } from "@/lib/agent-endpoint";
import { jsonBody, send } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * A conversation's changed files, after the step that changed them (assistant-sessions-v3 §6): a hand-in, with every
 * hand-in check, into the conversation's one draft. Nothing reaches the course until the person keeps it.
 */
export async function POST(req: Request) {
  const auth = await agentAuth(req);
  if (!auth.ok) return send(auth.reply);
  if (!auth.ctx.conversationId) return send({ status: 409, body: { error: "this job isn't a conversation; hand changes in through /api/agent/changesets" } });
  const body = await jsonBody(req);
  if (body && typeof body === "object" && "tooBig" in body) return send({ status: 413, body: { error: "a hand-in is at most 12 MB" } });
  if (body && typeof body === "object" && "invalid" in body) return send({ status: 400, body: { error: "not JSON" } });
  return send(await handIn(auth.ctx, body));
}
