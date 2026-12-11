import type { Role } from "@alembic/package-contract";
import { privateFileLimitBytes } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { directDb } from "@/lib/db";
import { sizeLabel } from "@/lib/private-file-upload";
import { storePrivateFile } from "@/lib/private-file-store";

export const dynamic = "force-dynamic";

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Add a file of any kind to the course's private part (owner 2026-12-03): a same-site request from a member who may
 * edit private pages, with the raw bytes as the body, the file's name in `x-alembic-name` (URI-encoded), and, to
 * replace a private file, its path in `x-alembic-replace` and the version seen in `x-alembic-base-blob`; a new file's folder
 * (owner 2026-12-05) in `x-alembic-folder` (URI-encoded, empty: Unsorted), made safe like the name. The size is
 * checked against "Largest private file" (Admin → Credit) before anything is read, and again while reading.
 *
 * It lives under /api, not under the course's /workspace address, on purpose (as the sources' upload): the middleware
 * covers /workspace, and Next holds a request body in memory (at most 10 MB) for every route the middleware covers.
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const declared = req.headers.get("content-length");
  const length = declared === null ? NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) return json(411, { ok: false, message: "The file's size is missing." });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then add the file." });
  // The middleware's ban check doesn't run here (see above): ask the same question.
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return json(403, { ok: false, message: "Not allowed." });
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return json(404, { ok: false, message: "Not found." });
  const sql = directDb();
  if (!sql) return json(503, { ok: false, message: "Files can't be added right now." });
  const limitBytes = await privateFileLimitBytes(sql);
  if (length > limitBytes) return json(413, { ok: false, message: `The file is ${sizeLabel(length)}; a private file may be at most ${sizeLabel(limitBytes)}. Make it smaller (for example, split it or compress it) and add it again.` });
  if (length === 0) return json(400, { ok: false, message: "The file is empty." });
  const header = (name: string) => { try { return decodeURIComponent(req.headers.get(name) ?? ""); } catch { return null; } };
  const name = header("x-alembic-name");
  const replaceRaw = header("x-alembic-replace");
  const folder = header("x-alembic-folder");
  if (name === null || replaceRaw === null || folder === null) return json(400, { ok: false, message: "That file name can't be used." });
  const baseBlob = req.headers.get("x-alembic-base-blob");
  if (baseBlob !== null && !/^[0-9a-f]{40}$/.test(baseBlob)) return json(400, { ok: false, message: "Bad request." });
  if (!req.body) return json(400, { ok: false, message: "The file didn't arrive. Try again." });
  // Read at most the declared size (never more than the limit): a body longer than it says is refused unread.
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
  const stored = await storePrivateFile({
    sql, packageId, uploader: user.id, role: role as Role, name, folder, replace: replaceRaw === "" ? null : replaceRaw,
    baseBlob, bytes, limitBytes,
  });
  if (!stored.ok) return json(stored.status, { ok: false, message: stored.message });
  return json(200, { ok: true, path: stored.path, sha: stored.sha, syncId: stored.syncId });
}
