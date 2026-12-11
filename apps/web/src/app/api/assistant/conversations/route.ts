import { startConversation } from "@alembic/package-ops";
import { can, grantedAgentTools, type Role } from "@alembic/package-contract";
import { continueConversation, panelSnapshot } from "@/lib/assistant-panel";
import { json, person, reply, smallBody } from "../_person";

export const dynamic = "force-dynamic";

/**
 * Start a conversation with the assistant, or warm one when the panel opens (assistant-sessions-v3 §2.1, owner Q9):
 * `{ packageId, scope?: { kind: "course" } | { kind: "page", path }, budget? }`. Nothing is charged until the first
 * message; asking again while your conversation is live answers with it. `{ continueFrom: <ended conversation id> }`
 * (phase 3, Continue, owner Q2): a new conversation on that course whose first message carries the recap of the
 * ended one (what was said and what became of its changes, never a file's text).
 */
export async function POST(req: Request) {
  const p = await person(req, true);
  if (!p.ok) return p.res;
  const b = await smallBody(req);
  if (!b) return json(400, { ok: false, message: "That request wasn't readable." });
  if (b["continueFrom"] !== undefined) {
    const from = typeof b["continueFrom"] === "string" ? b["continueFrom"] : "";
    return reply(await continueConversation(p.sql, { fromId: from, userId: p.userId, tools: grantedAgentTools(undefined) }));
  }
  const packageId = typeof b["packageId"] === "string" ? b["packageId"] : "";
  if (!/^[a-z0-9-]{1,200}$/.test(packageId)) return json(404, { ok: false, message: "No such course." });
  const budget = b["budget"] === undefined ? undefined : Number(b["budget"]);
  return reply(await startConversation(p.sql, { packageId, userId: p.userId, tools: grantedAgentTools(undefined), scope: (b["scope"] ?? undefined) as Record<string, unknown> | undefined, ...(budget !== undefined ? { budget } : {}) }));
}

/**
 * `?packageId=`: the panel's snapshot for the signed-in editor (phase 3): their own live conversation, the name of
 * someone else talking with the assistant on the course (nothing more, §2.1), their own ended conversations.
 */
export async function GET(req: Request) {
  const p = await person(req, false);
  if (!p.ok) return p.res;
  const packageId = new URL(req.url).searchParams.get("packageId") ?? "";
  if (!/^[a-z0-9-]{1,200}$/.test(packageId)) return json(404, { ok: false, message: "No such course." });
  const role = ((await p.sql.query<{ r: string | null }>(`select public.course_role_of($1, $2::uuid) as r`, [packageId, p.userId])).rows[0]?.r ?? "none") as Role;
  if (!can(role, "agent.talk")) return json(404, { ok: false, message: "No such course." });
  return json(200, { ok: true, ...(await panelSnapshot(p.sql, { packageId, userId: p.userId })) });
}
