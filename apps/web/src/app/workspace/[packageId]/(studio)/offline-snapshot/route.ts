import { can, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { courseRepo, freshHead, textVersion } from "@/lib/course-v3";
import { directDb } from "@/lib/db";
import { githubBusy } from "@/lib/github-busy";
import { assetSecret, assetUrlMap } from "@/lib/course-assets";
import { keepsPicture, keepsText } from "@/lib/offline/policy";
import { requestOrigin } from "@/lib/request-origin";
import { allowSnapshot } from "@/lib/offline/rate";


export const dynamic = "force-dynamic";

/**
 * A course's texts for keeping it on this device (Door F stage 2, offline-v3.md): members only. The device says
 * which file versions it already has; only changed texts come back. Never records, sources or the server's own files;
 * private pages only when asked for and allowed. Pictures come as signed addresses (fetched by the device).
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  // Same rules as the sync route: this site's own pages only, JSON only.
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return Response.json({ ok: false }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return Response.json({ ok: false }, { status: 415 });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ ok: false }, { status: 401 });
  if (!allowSnapshot(user.id)) return Response.json({ ok: false, busy: true }, { status: 429 });
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  // Not (or no longer) a member: the device lets this course go.
  if (!role) return Response.json({ ok: false, gone: true }, { status: 404 });
  const body = (await req.json().catch(() => null)) as { have?: Record<string, unknown>; instructor?: unknown } | null;
  const have = body?.have && typeof body.have === "object" ? body.have : {};
  const mayPrivate = can(role as Role, "edit.private");
  const scope = { instructor: body?.instructor === true, mayPrivate };
  try {
    const c = await courseRepo(packageId);
    if (!c) return Response.json({ ok: false }, { status: 503 });
    const coords = { owner: c.owner, repo: c.name };
    const head = await freshHead(packageId, c);
    const tree = await c.client.listTreeEntries(coords, head);
    const blobs = tree.entries.filter((e) => e.type === "blob");
    const docs = blobs.filter((e) => keepsText(e.path, scope));
    const pages: Array<{ path: string; blob: string; version?: string; text?: string }> = docs.map((e) => ({ path: e.path, blob: e.sha }));
    const changed = pages.filter((p) => have[p.path] !== p.blob);
    let next = 0;
    const worker = async () => {
      for (let k = next++; k < changed.length; k = next++) {
        const p = changed[k]!;
        p.text = Buffer.from(await c.client.getBlob(coords, p.blob)).toString("utf8");
        p.version = textVersion(p.text);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, changed.length) }, worker));
    // Each version handed out is one the version rule can merge from later (the committer's merge base).
    if (changed.length) {
      await directDb()?.query(
        `insert into public.doc_versions (package_id, path, version, commit_sha)
           select $1, x.path, x.version, $2 from jsonb_to_recordset($3::text::jsonb) as x(path text, version text)
         on conflict do nothing`,
        [packageId, head, JSON.stringify(changed.map((p) => ({ path: p.path, version: p.version })))],
      );
    }
    const secret = assetSecret();
    const pics = blobs.filter((e) => keepsPicture(e.path, scope));
    const urls = secret ? assetUrlMap(packageId, pics, scope.instructor && mayPrivate, secret) : new Map<string, string>();
    const pictures = pics.filter((e) => urls.has(e.path)).map((e) => ({ path: e.path, blob: e.sha, size: e.size ?? 0, url: urls.get(e.path)! }));
    return Response.json({ ok: true, userId: user.id, head, mayPrivate, pages, pictures }, { headers: { "cache-control": "private, no-store" } });
  } catch (e) {
    if (githubBusy(e)) return Response.json({ ok: false, busy: true }, { status: 503 });
    throw e;
  }
}
