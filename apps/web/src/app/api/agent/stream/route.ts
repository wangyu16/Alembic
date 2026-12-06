import { streamBatch } from "@alembic/package-ops";
import { agentAuth } from "@/lib/agent-endpoint";
import { broadcastDeltas } from "@/lib/assistant-conversations";
import { jsonBody, send } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * A conversation's relay posts what the assistant did (assistant-sessions-v3 §5), batched (at most about 4 a second):
 * the closed event list is stored for the conversation's starter only (§7.1); text deltas go to its private Broadcast
 * channel and are never stored. Text is shown as untrusted plain text; tool inputs never reach the person.
 */
export async function POST(req: Request) {
  const auth = await agentAuth(req);
  if (!auth.ok) return send(auth.reply);
  if (!auth.ctx.conversationId) return send({ status: 409, body: { error: "this job isn't a conversation" } });
  const body = await jsonBody(req);
  if (body && typeof body === "object" && ("tooBig" in body || "invalid" in body)) return send({ status: 400, body: { error: "a batch is a JSON object of at most 512 KiB" } });
  const c = auth.ctx.claims;
  const r = await streamBatch(auth.ctx.sql, { jobId: c.job_id, sessionId: c.session_id, packageId: c.package_id, invokerId: c.invoker_id }, body);
  if (r.conversationId && r.deltas.length) await broadcastDeltas(r.conversationId, r.deltas);
  return send({ status: r.status, body: r.body });
}
