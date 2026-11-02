import { agentAuth, pullCourse } from "@/lib/agent-endpoint";
import { send } from "../_shared";

export const dynamic = "force-dynamic";

/** The whole course at its head, for `alembic pull` (agent-runtime §21): one archive with its manifest. */
export async function GET(req: Request) {
  const auth = await agentAuth(req);
  if (!auth.ok) return send(auth.reply);
  const r = await pullCourse(auth.ctx);
  if (!r.ok) return send(r.reply);
  return new Response(new Blob([new Uint8Array(r.gz)]), {
    headers: { "content-type": "application/gzip", "content-length": String(r.gz.length), "x-alembic-head": r.head, "x-alembic-files": String(r.files), "cache-control": "no-store" },
  });
}
