import { startConversation } from "@alembic/package-ops";
import { grantedAgentTools } from "@alembic/package-contract";
import { json, person, reply, smallBody } from "../_person";

export const dynamic = "force-dynamic";

/**
 * Start a conversation with the assistant, or warm one when the panel opens (assistant-sessions-v3 §2.1, owner Q9):
 * `{ packageId, scope?: { kind: "course" } | { kind: "page", path }, budget? }`. Nothing is charged until the first
 * message; asking again while your conversation is live answers with it.
 */
export async function POST(req: Request) {
  const p = await person(req, true);
  if (!p.ok) return p.res;
  const b = await smallBody(req);
  if (!b) return json(400, { ok: false, message: "That request wasn't readable." });
  const packageId = typeof b["packageId"] === "string" ? b["packageId"] : "";
  if (!/^[a-z0-9-]{1,200}$/.test(packageId)) return json(404, { ok: false, message: "No such course." });
  const budget = b["budget"] === undefined ? undefined : Number(b["budget"]);
  return reply(await startConversation(p.sql, { packageId, userId: p.userId, tools: grantedAgentTools(undefined), scope: (b["scope"] ?? undefined) as Record<string, unknown> | undefined, ...(budget !== undefined ? { budget } : {}) }));
}
