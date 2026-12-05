import { can, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { githubBusy } from "@/lib/github-busy";
import { downloadHeaders, privateFileRequestPath } from "@/lib/private-file-upload";

export const dynamic = "force-dynamic";

const none = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

/**
 * Download one of the course's private files (owner 2026-12-03), from the course's private working repo at its newest
 * version: only for a signed-in member who may read the course's private part (`edit.private`, the same rule as private
 * pages and pictures; anyone else gets "not found"). Always as an attachment with its own type or
 * application/octet-stream, `nosniff` and a sandbox policy: never shown as a page in the browser, so a .html or .svg
 * someone added can't run anything. The file's place under private/files/ as the path's parts: `file/<name>` (Unsorted:
 * the address it always had) or `file/<folder>/<name>` (owner 2026-12-05); a deeper file made outside Alembic too, as
 * it is listed. Each part one segment (no `/` or `\` inside one, no `.`/`..`, no `%`): never outside private/files/.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ packageId: string; path: string[] }> }) {
  const { packageId, path: raw } = await params;
  const path = privateFileRequestPath(raw);
  if (path === null) return none(404);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return none(401);
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return none(404);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role || !can(role as Role, "edit.private")) return none(404);
  const c = await courseRepo(packageId);
  if (!c) return none(503);
  const coords = { owner: c.owner, repo: c.name };
  let bytes: Uint8Array | null = null;
  try {
    const head = await freshHead(packageId, c);
    const { entries } = await c.client.listTreeEntries(coords, head);
    const entry = entries.find((e) => e.path === path && e.type === "blob");
    if (entry) bytes = await c.client.getBlob(coords, entry.sha);
  } catch (e) {
    if (githubBusy(e)) return new Response(null, { status: 503, headers: { "retry-after": "60", "cache-control": "no-store" } });
    throw e;
  }
  if (!bytes) return none(404);
  return new Response(Buffer.from(bytes), { headers: downloadHeaders(path.split("/").pop()!, bytes.length) });
}
