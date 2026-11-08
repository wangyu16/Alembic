import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { v3Enabled } from "@/lib/db";
import { handOut } from "@/lib/handout-bundle";

export const dynamic = "force-dynamic";
// Reading a whole course and zipping it can take a minute for a large one.
export const maxDuration = 300;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Hand the course to my computer (design §7.5 b; hand-out-v3 §3): the owner's same-site request starts the hand-out
 * (or finds the open one) and answers with its folder as one zip. Asked again while it is out, the same folder
 * comes back (Download again). A POST, never a GET: it changes the course (the assistant pauses).
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const { packageId } = await params;
  if (!/^[a-z0-9-]{1,200}$/.test(packageId)) return json(404, { ok: false, message: "No such course." });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then hand the course out." });
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (activeError || active !== true) return json(activeError ? 503 : 403, { ok: false, message: activeError ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed." });
  if (!v3Enabled()) return json(503, { ok: false, message: "Courses can't be handed out here yet." });
  try {
    const r = await handOut(packageId, user.id);
    if (!r.ok) return json(r.status, { ok: false, message: r.message });
    return new Response(r.zip as Uint8Array<ArrayBuffer>, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-length": String(r.zip.length),
        "content-disposition": `attachment; filename="${r.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
        "cache-control": "no-store",
        "x-alembic-handout": r.existing ? "again" : "new",
      },
    });
  } catch (e) {
    console.error("hand-out:", (e as Error).message);
    return json(500, { ok: false, message: "The course couldn't be handed out. Please try again." });
  }
}
