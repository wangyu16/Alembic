import "server-only";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { assistantConversationsEnabled, directDb } from "@/lib/db";
import type { SqlClient } from "@alembic/package-ops";

export const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * The signed-in person behind a conversation request (assistant-sessions-v3 §10): same-site only for changes (as the
 * hand-out route), an active account, the server's database. Every action then checks they are the conversation's
 * starter and still an editor (package-ops ownConversation).
 */
export async function person(req: Request, changes: boolean): Promise<{ ok: true; userId: string; sql: SqlClient } | { ok: false; res: Response }> {
  if (changes) {
    const site = req.headers.get("sec-fetch-site");
    const origin = req.headers.get("origin");
    if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return { ok: false, res: json(403, { ok: false, message: "Not allowed." }) };
  }
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, res: json(401, { ok: false, message: "Sign in again, then try once more." }) };
  const { data: active, error } = await supabase.rpc("is_active_user");
  if (error || active !== true) return { ok: false, res: json(error ? 503 : 403, { ok: false, message: error ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed." }) };
  const sql = directDb();
  // Behind the deployment's switch (phase 3): off, nothing here answers, so production is unchanged until the relay runs.
  if (!sql || !assistantConversationsEnabled()) return { ok: false, res: json(503, { ok: false, message: "The assistant isn't available here." }) };
  return { ok: true, userId: user.id, sql };
}

/** A small JSON body (a message is at most 8000 characters). */
export async function smallBody(req: Request): Promise<Record<string, unknown> | null> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > 64 * 1024) return null;
  const text = await req.text();
  if (text.length > 64 * 1024) return null;
  if (!text.trim()) return {};
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}

/** An outcome as the response: ok → 200 with its fields; else its status and plain words. */
export const reply = (r: { ok: true } | { ok: false; status: number; message: string; elsewhere?: unknown }) =>
  r.ok ? json(200, r) : json(r.status, { ok: false, message: r.message, ...(r.elsewhere ? { elsewhere: r.elsewhere } : {}) });
