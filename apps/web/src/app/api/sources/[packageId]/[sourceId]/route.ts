import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { sourceDeps, sourceFileLink } from "@/lib/sources";

export const dynamic = "force-dynamic";

/**
 * Open a source's file (module B4): only for its uploader, or for anyone in the course when it is shared
 * (can(role, 'source.see-file') on the `sources` row). Answers with a redirect to a link to the private store that
 * lasts 60 seconds; the storage key appears nowhere else. A refusal goes back to the Sources page with a reason.
 */
export async function GET(req: Request, { params }: { params: Promise<{ packageId: string; sourceId: string }> }) {
  const { packageId, sourceId } = await params;
  const base = requestOrigin(req);
  const back = (problem: string) => new Response(null, { status: 303, headers: { location: `${base}/workspace/${encodeURIComponent(packageId)}/sources?problem=${problem}`, "cache-control": "no-store" } });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return new Response(null, { status: 303, headers: { location: `${base}/signin?next=${encodeURIComponent(`/workspace/${packageId}/sources`)}`, "cache-control": "no-store" } });
  }
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return back("not-found");
  const deps = sourceDeps();
  if (!deps) return back("unavailable");
  const out = await sourceFileLink(deps, { packageId, actorId: user.id, sourceId });
  if (!out.ok) return back(out.status === 403 ? "not-yours" : "not-found");
  return new Response(null, { status: 303, headers: { location: out.url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
