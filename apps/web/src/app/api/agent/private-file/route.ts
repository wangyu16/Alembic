import { agentAuth, privateFileForAgent } from "@/lib/agent-endpoint";
import { send } from "../_shared";

export const dynamic = "force-dynamic";

/** One of the teacher's private files, for `alembic pull` (it fetches each on its own; owner 2026-12-05). */
export async function GET(req: Request) {
  const auth = await agentAuth(req);
  if (!auth.ok) return send(auth.reply);
  const r = await privateFileForAgent(auth.ctx, new URL(req.url).searchParams.get("path") ?? "");
  if (!r.ok) return send(r.reply);
  return new Response(new Blob([new Uint8Array(r.bytes)]), {
    headers: { "content-type": "application/octet-stream", "content-length": String(r.bytes.length), "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
