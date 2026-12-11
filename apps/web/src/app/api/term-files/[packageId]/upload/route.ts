import type { Role } from "@alembic/package-contract";
import { TERM_FILE_MAX_BYTES } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { directDb } from "@/lib/db";
import { sizeLabel } from "@/lib/size-label";
import { storeTermFile } from "@/lib/term-file-store-server";

export const dynamic = "force-dynamic";

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Add a file to a term item (course-map-v3 §5: past exams, assignments …): public, published while the item is on.
 * A same-site request from a member who may edit the course's pages, the raw bytes as the body, the term in
 * `x-alembic-term`, the item in `x-alembic-item` and the file's name in `x-alembic-name` (URI-encoded). The size is
 * checked before anything is read, and again while reading. Under /api for the same reason as the private files'
 * upload (the middleware would hold the body in memory).
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const declared = req.headers.get("content-length");
  const length = declared === null ? NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) return json(411, { ok: false, message: "The file's size is missing." });
  if (length > TERM_FILE_MAX_BYTES) return json(413, { ok: false, message: `The file is ${sizeLabel(length)}; a file for students may be at most ${sizeLabel(TERM_FILE_MAX_BYTES)}. Make it smaller (for example, split it or compress it) and add it again.` });
  if (length === 0) return json(400, { ok: false, message: "The file is empty." });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then add the file." });
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return json(403, { ok: false, message: "Not allowed." });
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return json(404, { ok: false, message: "Not found." });
  const sql = directDb();
  if (!sql) return json(503, { ok: false, message: "Files can't be added right now." });
  const header = (name: string) => { try { return decodeURIComponent(req.headers.get(name) ?? ""); } catch { return null; } };
  const name = header("x-alembic-name");
  const term = header("x-alembic-term");
  const item = header("x-alembic-item");
  if (!name || !term || !item) return json(400, { ok: false, message: "That file can't be added here." });
  if (!req.body) return json(400, { ok: false, message: "The file didn't arrive. Try again." });
  const bytes = new Uint8Array(length);
  let at = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > length) { await reader.cancel().catch(() => {}); return json(400, { ok: false, message: "The file didn't arrive whole. Try again." }); }
    bytes.set(value, at);
    at += value.length;
  }
  if (at !== length) return json(400, { ok: false, message: "The file didn't arrive whole. Try again." });
  const stored = await storeTermFile({ sql, packageId, uploader: user.id, role: role as Role, term, item, name, bytes });
  if (!stored.ok) return json(stored.status, { ok: false, message: stored.message });
  return json(200, { ok: true, path: stored.path, sha: stored.sha, syncId: stored.syncId });
}
