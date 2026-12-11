import { inboxPoll } from "@alembic/package-ops";
import { agentAuth } from "@/lib/agent-endpoint";
import { send } from "../_shared";

export const dynamic = "force-dynamic";
// The long poll waits up to 25 s (well under Cloudflare's 100 s).
export const maxDuration = 60;

/**
 * A conversation's relay asks what to do next (assistant-sessions-v3 §5): messages (one in flight), Stop, set_model,
 * revert, kept (a Keep landed, §20), end, after its cursor. The same auth as every agent route (§18): the sandbox's key, the job's secret, a
 * running job whose asker is still an editor, checked again on every poll.
 */
export async function GET(req: Request) {
  const auth = await agentAuth(req);
  if (!auth.ok) return send(auth.reply);
  if (!auth.ctx.conversationId) return send({ status: 409, body: { error: "this job isn't a conversation" } });
  const u = new URL(req.url);
  const after = Number(u.searchParams.get("after") ?? "0");
  const wait = Math.max(0, Math.min(Number(u.searchParams.get("wait") ?? "0") || 0, 25));
  // The `kept` items the relay's working copy took (§20), at most 50 ids.
  const applied = (u.searchParams.get("applied") ?? "").split(",").filter((x) => /^[0-9]{1,15}$/.test(x)).slice(0, 50).map(Number);
  const c = auth.ctx.claims;
  const r = await inboxPoll(auth.ctx.sql, { jobId: c.job_id, sessionId: c.session_id, packageId: c.package_id, invokerId: c.invoker_id }, after, { waitMs: wait * 1000, aborted: () => req.signal.aborted, applied });
  return send(r);
}
