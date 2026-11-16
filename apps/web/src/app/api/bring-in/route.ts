import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { requestOrigin } from "@/lib/request-origin";
import { v3Enabled } from "@/lib/db";
import { BRING_IN_MAX_BYTES, BRING_IN_MAX_LABEL } from "@/lib/course-zip";
import { bringInCourse, type BringInDeps } from "@/lib/bring-in";
import { courseMaker, recordNewCourse } from "@/lib/course-create";
import { coursewerkDir } from "@/lib/handout";
import { runChainCheck } from "@alembic/package-ops/coursewerk-release";

export const dynamic = "force-dynamic";
// Making a whole course (every file sent to GitHub) can take a few minutes for a large one.
export const maxDuration = 300;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * Bring in a course from my computer (design §7.5a): the zipped course folder as the body; an optional title in
 * `x-alembic-title` and the person's time zone in `x-alembic-tz` (both URI-encoded). A same-site request from a
 * signed-in person; the size is checked before anything is read. The answer is a stream of JSON lines, one per
 * stage ({"stage":"checking"}, {"stage":"creating"}) and then the result, so the page can say honestly what is
 * happening.
 *
 * Under /api, not /workspace, on purpose: the middleware covers /workspace, and Next holds a request body in memory
 * (at most 10 MB) for every route the middleware covers.
 */
export async function POST(req: Request) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const declared = req.headers.get("content-length");
  const length = declared === null ? NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) return json(411, { ok: false, message: "The zip's size is missing." });
  if (length > BRING_IN_MAX_BYTES) return json(413, { ok: false, message: `That zip is larger than ${BRING_IN_MAX_LABEL}, the most that can be brought in at once.` });
  if (length === 0) return json(400, { ok: false, message: "That file is empty. Choose the zipped course folder." });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then bring the course in." });
  // The middleware's ban check doesn't run here (see above): ask the same question.
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  // A check that can't be made refuses (fails closed): bringing in makes a course.
  if (activeError || active !== true) return json(activeError ? 503 : 403, { ok: false, message: activeError ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed." });
  if (!v3Enabled()) return json(503, { ok: false, message: "Courses can't be brought in here yet." });
  const header = (name: string) => { try { return decodeURIComponent(req.headers.get(name) ?? ""); } catch { return null; } };
  const title = header("x-alembic-title");
  if (title === null) return json(400, { ok: false, message: "That title can't be used." });
  const timeZone = header("x-alembic-tz");
  if (!req.body) return json(400, { ok: false, message: "The zip didn't arrive. Try again." });

  // Read the body, never past the declared size (or the limit).
  const zip = new Uint8Array(length);
  let got = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > length) { await reader.cancel().catch(() => {}); return json(400, { ok: false, message: "The zip didn't arrive whole. Try again." }); }
    zip.set(value, got);
    got += value.length;
  }
  if (got !== length) return json(400, { ok: false, message: "The zip didn't arrive whole. Try again." });

  const admin = createServiceClient();
  const deps: BringInDeps = {
    maker: () => courseMaker(user.id),
    record: (i) => recordNewCourse({ ...i, userId: user.id }),
    suggest: async (packageId, paths) => {
      if (!admin) return;
      // A Needs-you suggestion only the owner (or deputy) decides; nothing is marked until they say so.
      await admin.rpc("needs_you_raise", {
        p_package: packageId, p_kind: "suggestion", p_origin: "platform", p_dedupe: "bring-in:ready",
        p_payload: { from: "bring-in", paths, title: `${paths.length} ${paths.length === 1 ? "page was" : "pages were"} marked ready on the computer`, detail: "Mark them completed?" },
      });
    },
    // The review history checked on its own (no earlier log): Coursewerk's check from the pinned release, as a
    // hand-back runs it (FC-16 O6).
    chainCheck: async (records, typeKey) => runChainCheck(await coursewerkDir(typeKey), records, null),
  };

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
      try {
        const meta = user.user_metadata as Record<string, unknown> | undefined;
        const personName = typeof meta?.["full_name"] === "string" ? meta["full_name"] : typeof meta?.["name"] === "string" ? meta["name"] : null;
        const out = await bringInCourse({ zip, title, timeZone, personName }, deps, (stage) => send({ stage }));
        send({ done: true, ...out });
      } catch (e) {
        console.error("bring-in:", (e as Error).message);
        send({ done: true, ok: false, message: "Something went wrong while bringing the course in. Please try again." });
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
