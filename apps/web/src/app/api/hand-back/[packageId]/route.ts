import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { v3Enabled } from "@/lib/db";
import { BRING_IN_MAX_LABEL, readCourseZip } from "@/lib/course-zip";
import { HANDOUT_LIMITS } from "@alembic/package-ops";
import { appendNow, handBack, handBackStatus } from "@/lib/handout";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
/** How long the request waits for the changes to go in before saying it goes on by itself. */
const WAIT_MS = 240_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Bring the course back from my computer (design §7.5 b; hand-out-v3 §6): the zipped course folder as the body, from
 * the owner, same site; the size is checked before anything is read (bring-in's path and limits). The answer is a
 * stream of JSON lines: each stage as it starts ({"stage":"checking"|"records"|"saving"|"landing", …}), then the
 * result. Under /api for the same reason as bring-in (the middleware would hold the body in memory).
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const { packageId } = await params;
  if (!/^[a-z0-9-]{1,200}$/.test(packageId)) return json(404, { ok: false, message: "No such course." });
  const declared = req.headers.get("content-length");
  const length = declared === null ? NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) return json(411, { ok: false, message: "The zip's size is missing." });
  if (length > HANDOUT_LIMITS.zipBytes) return json(413, { ok: false, message: `That zip is larger than ${BRING_IN_MAX_LABEL}, the most that can be brought back at once.` });
  if (length === 0) return json(400, { ok: false, message: "That file is empty. Choose the zipped course folder." });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then bring the course back." });
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (activeError || active !== true) return json(activeError ? 503 : 403, { ok: false, message: activeError ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed." });
  if (!v3Enabled()) return json(503, { ok: false, message: "Courses can't be brought back here yet." });
  // Only the owner (checked again where it counts, in the database): a co-author's request reads nothing.
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (role !== "owner") return json(403, { ok: false, message: "Only the course owner can bring it back." });
  if (!req.body) return json(400, { ok: false, message: "The zip didn't arrive. Try again." });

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

  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
      try {
        send({ stage: "checking" });
        const unzipped = readCourseZip(zip, { maxFiles: HANDOUT_LIMITS.files });
        if (!unzipped.ok) { send({ done: true, ok: false, message: "The zip can't be brought back:", problems: unzipped.problems.slice(0, 100) }); controller.close(); return; }
        const meta = user.user_metadata as Record<string, unknown> | undefined;
        const personName = typeof meta?.["full_name"] === "string" ? meta["full_name"] : typeof meta?.["name"] === "string" ? meta["name"] : typeof meta?.["user_name"] === "string" ? meta["user_name"] : null;
        const out = await handBack(packageId, user.id, unzipped.files, zip, personName, (stage) => { if (stage !== "checking") send({ stage }); });
        if (!out.ok) { send({ done: true, ok: false, message: out.message, problems: "problems" in out ? out.problems : [] }); controller.close(); return; }
        // The changes go in one after another; wait for them (the worker finishes it if this request ends first).
        const until = Date.now() + WAIT_MS;
        let st = await handBackStatus(out.handbackId);
        while (st && st.status === "landing" && Date.now() < until) {
          send({ stage: "landing", done: st.done, total: st.total });
          await sleep(3000);
          st = await handBackStatus(out.handbackId);
        }
        if (st?.status === "done" && !st.late) await appendNow(packageId, st.handoutId).catch((e) => console.error("hand-back append:", (e as Error).message));
        if (!st || st.status === "landing") send({ done: true, ok: true, status: "landing", late: out.late, repeat: out.repeat, result: out.result });
        else if (st.status === "done") send({ done: true, ok: true, status: "done", late: st.late, repeat: out.repeat, result: st.result ?? out.result });
        else send({ done: true, ok: false, message: st.message ?? "It couldn't be brought back.", problems: [] });
      } catch (e) {
        console.error("hand-back:", (e as Error).message);
        send({ done: true, ok: false, message: "Something went wrong while bringing it back. Please try again with the same zip." });
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
