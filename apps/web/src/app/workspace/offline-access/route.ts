import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Which of the courses kept on this device the person may still open (Door F stage 2): on the next connection, a
 * course they lost access to is cleared from the device. Also says who is signed in, so courses kept for someone else
 * are never shown.
 */
export async function POST(req: Request) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ ok: false }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((x): x is string => typeof x === "string" && x.length <= 200))].slice(0, 50) : [];
  const allowed: string[] = [];
  await Promise.all(ids.map(async (id) => {
    const { data: role, error } = await supabase.rpc("course_role", { p: id });
    // An error is not an answer: only a clear "no role" clears a course.
    if (error) allowed.push(id);
    else if (role) allowed.push(id);
  }));
  return Response.json({ ok: true, userId: user.id, allowed }, { headers: { "cache-control": "private, no-store" } });
}
