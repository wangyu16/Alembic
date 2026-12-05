import { createSupabaseServerClient } from "@/lib/supabase/server";
import { gotoIndex } from "@/lib/goto-index";
import { githubBusy } from "@/lib/github-busy";

export const dynamic = "force-dynamic";

/** Go to…'s index for one course: members only; the page titles and section headings, no text. */
export async function GET(_req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ ok: false }, { status: 401 });
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return Response.json({ ok: false }, { status: 404 });
  try {
    const pages = await gotoIndex(packageId);
    if (!pages) return Response.json({ ok: false }, { status: 503 });
    return Response.json({ ok: true, pages }, { headers: { "cache-control": "private, no-store" } });
  } catch (e) {
    if (githubBusy(e)) return Response.json({ ok: false, busy: true }, { status: 503 });
    throw e;
  }
}
