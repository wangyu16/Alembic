import { agentAuth, postProgress } from "@/lib/agent-endpoint";
import { jsonBody, send } from "../_shared";

export const dynamic = "force-dynamic";

/** One progress line from the running job (`alembic progress "<text>"`, owner 2026-12-01). */
export async function POST(req: Request) {
  const auth = await agentAuth(req);
  if (!auth.ok) return send(auth.reply);
  const body = await jsonBody(req);
  if (body && typeof body === "object" && ("tooBig" in body || "invalid" in body)) return send({ status: 400, body: { error: 'a progress line is {"text": "<plain text>"}' } });
  return send(await postProgress(auth.ctx, body));
}
