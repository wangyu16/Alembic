import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { addFileSource, SOURCE_MAX_BYTES, SOURCE_MAX_LABEL, sourceDeps } from "@/lib/sources";

export const dynamic = "force-dynamic";

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Add a source file to a course (module B4; package-contract-v3 §5), through the server: the raw bytes as the body,
 * the title and the note about its rights in `x-alembic-title` / `x-alembic-rights-note` (URI-encoded). A same-site
 * request from a member who may add sources; the size is checked before anything is read; the bytes go straight
 * on to the private store while being hashed; then the row, then the course's mirror of it.
 *
 * It lives under /api, not under the course's /workspace address, on purpose: the middleware covers /workspace,
 * and Next holds a request body in memory (at most 10 MB) for every route the middleware covers.
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const declared = req.headers.get("content-length");
  const length = declared === null ? NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) return json(411, { ok: false, message: "The file's size is missing." });
  if (length > SOURCE_MAX_BYTES) return json(413, { ok: false, message: `That file is larger than ${SOURCE_MAX_LABEL}, the most a source can be.` });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then add the file." });
  // The middleware's ban check doesn't run here (see above): ask the same question.
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return json(403, { ok: false, message: "Not allowed." });
  const deps = sourceDeps();
  if (!deps) return json(503, { ok: false, message: "Sources can't be added here yet." });
  const header = (name: string) => { try { return decodeURIComponent(req.headers.get(name) ?? ""); } catch { return null; } };
  const title = header("x-alembic-title");
  const rightsNote = header("x-alembic-rights-note");
  const fileName = header("x-alembic-file-name") ?? "";
  if (title === null || rightsNote === null) return json(400, { ok: false, message: "That title can't be used." });
  if (!req.body) return json(400, { ok: false, message: "The file didn't arrive. Try again." });
  const out = await addFileSource(deps, {
    packageId, actorId: user.id, title, rightsNote, fileName,
    contentType: req.headers.get("content-type") ?? "application/octet-stream",
    sizeBytes: length,
    body: req.body as unknown as AsyncIterable<Uint8Array>,
  });
  if (!out.ok) return json(out.status, { ok: false, message: out.message });
  return json(200, { ok: true, id: out.id });
}
