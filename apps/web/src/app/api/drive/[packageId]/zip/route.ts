import { Zip, ZipPassThrough } from "fflate";
import { can, driveZipSelection, DRIVE_ZIP_MAX_BYTES, DRIVE_ZIP_MAX_FILES, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { githubBusy } from "@/lib/github-busy";
import { driveCourse } from "@/lib/file-drive-server";
import { attachmentDisposition } from "@/lib/private-file-upload";

export const dynamic = "force-dynamic";

const json = (status: number, message: string) => Response.json({ ok: false, message }, { status, headers: { "cache-control": "no-store" } });

/**
 * A selection of the file drive as one zip (docs/specs/v3/file-drive-v3.md §2): a same-site POST of
 * `{ place, paths }` (files, and folders written with a trailing slash), from a member who may read that place. The zip
 * is made as it is sent (each file read from GitHub in turn, stored as it is), at most 500 files and 200 MB, never
 * kept anywhere. Names inside are relative to the folder the files share.
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, "Not allowed.");
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, "Sign in again, then download.");
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (!activeError && active === false) return json(403, "Not allowed.");
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) return json(404, "Not found.");
  let body: { place?: unknown; paths?: unknown };
  try { body = (await req.json()) as typeof body; } catch { return json(400, "Bad request."); }
  const paths = Array.isArray(body.paths) ? body.paths.filter((p): p is string => typeof p === "string").slice(0, DRIVE_ZIP_MAX_FILES + 1) : [];
  let course;
  try { course = await driveCourse(packageId); } catch (e) { if (githubBusy(e)) return json(503, "GitHub is busy right now. Try again in a few minutes."); throw e; }
  if (!course) return json(503, "This course can't be reached right now.");
  const place = course.places.get(String(body.place ?? ""));
  if (!place) return json(404, "That place isn't in this course.");
  if ((place.visibility === "private" || place.root.startsWith("private/")) && !can(role as Role, "edit.private")) return json(404, "Not found.");
  const sel = driveZipSelection(place, course.tree, paths);
  if (!sel.ok) return json(400, sel.message);
  const read = course.readBytes;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) { controller.error(err); return; }
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      void (async () => {
        let total = 0;
        for (const f of sel.files) {
          const bytes = await read(f.sha);
          total += bytes.length;
          if (total > DRIVE_ZIP_MAX_BYTES) throw new Error("zip too large");
          const entry = new ZipPassThrough(f.name);
          zip.add(entry);
          entry.push(bytes, true);
        }
        zip.end();
      })().catch((e) => controller.error(e));
    },
  });
  const name = `${place.label.replace(/[→·()]/g, " ").replace(/\s+/g, " ").trim() || "files"}.zip`;
  return new Response(stream, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": attachmentDisposition(name),
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "x-alembic-files": String(sel.files.length),
    },
  });
}
