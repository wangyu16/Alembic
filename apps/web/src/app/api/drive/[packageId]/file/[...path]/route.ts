import { can, inDrivePlace, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { githubBusy } from "@/lib/github-busy";
import { driveCourse } from "@/lib/file-drive-server";
import { driveRequestPath } from "@/lib/file-drive-plan";
import { downloadHeaders } from "@/lib/private-file-upload";

export const dynamic = "force-dynamic";

const none = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

/**
 * Download one file of the file drive (docs/specs/v3/file-drive-v3.md) from the course's newest version, for a signed-in
 * member: only a file in one of the course's drive places (Private → Files, Pictures & media, This semester's item
 * files); one under private/ only for people who may read the private part (anyone else: "not found"). Always as an
 * attachment, `nosniff`, sandboxed: never shown as a page.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ packageId: string; path: string[] }> }) {
  const { packageId, path: raw } = await params;
  const path = driveRequestPath(raw);
  if (path === null) return none(404);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return none(401);
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return none(404);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return none(404);
  let bytes: Uint8Array | null = null;
  try {
    const course = await driveCourse(packageId);
    if (!course) return none(503);
    const place = [...course.places.values()].find((p) => inDrivePlace(p, path));
    if (!place) return none(404);
    if ((place.visibility === "private" || path.startsWith("private/")) && !can(role as Role, "edit.private")) return none(404);
    const entry = course.tree.get(path);
    if (entry) bytes = await course.readBytes(entry.sha);
  } catch (e) {
    if (githubBusy(e)) return new Response(null, { status: 503, headers: { "retry-after": "60", "cache-control": "no-store" } });
    throw e;
  }
  if (!bytes) return none(404);
  return new Response(Buffer.from(bytes), { headers: downloadHeaders(path.split("/").pop()!, bytes.length) });
}
