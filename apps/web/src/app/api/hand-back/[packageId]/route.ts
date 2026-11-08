import { createHash } from "node:crypto";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requestOrigin } from "@/lib/request-origin";
import { v3Enabled } from "@/lib/db";
import { BRING_IN_MAX_LABEL, readCourseZip } from "@/lib/course-zip";
import { HANDOUT_LIMITS } from "@alembic/package-ops";
import { appendNow, dropStash, handBack, handBackStatus, previewBack, stashBundle, stashedBundle } from "@/lib/handout";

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
 *
 * Two steps, one click each (audit round 1): `?step=check` checks the zip and answers with what would change, nothing
 * changed (the zip is kept here for the next step); `?step=go` with `x-alembic-bundle: <its sha-256>` and no body brings
 * it back (409 `resend` when this server no longer has it: the page sends it again with the same request).
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return json(403, { ok: false, message: "Not allowed." });
  const { packageId } = await params;
  if (!/^[a-z0-9-]{1,200}$/.test(packageId)) return json(404, { ok: false, message: "No such course." });
  const step = new URL(req.url).searchParams.get("step") === "check" ? "check" : "go";
  const bundle = req.headers.get("x-alembic-bundle");
  const declared = req.headers.get("content-length");
  const length = declared === null ? NaN : Number(declared);
  if (!Number.isInteger(length) || length < 0) return json(411, { ok: false, message: "The zip's size is missing." });
  if (length > HANDOUT_LIMITS.zipBytes) return json(413, { ok: false, message: `That zip is larger than ${BRING_IN_MAX_LABEL}, the most that can be brought back at once.` });
  const byStash = length === 0 && step === "go" && !!bundle;
  if (length === 0 && !byStash) return json(400, { ok: false, message: "That file is empty. Choose the zipped course folder." });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json(401, { ok: false, message: "Sign in again, then bring the course back." });
  const { data: active, error: activeError } = await supabase.rpc("is_active_user");
  if (activeError || active !== true) return json(activeError ? 503 : 403, { ok: false, message: activeError ? "Alembic can't check your account right now. Try again in a minute." : "Not allowed." });
  if (!v3Enabled()) return json(503, { ok: false, message: "Courses can't be brought back here yet." });
  // Only the owner (checked again where it counts, in the database): a co-author's request reads nothing.
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (role !== "owner") return json(403, { ok: false, message: "Only the course owner can bring it back." });
  let zip: Uint8Array;
  if (byStash) {
    const kept = stashedBundle(packageId, user.id, bundle!);
    if (!kept) return json(409, { ok: false, resend: true, message: "Send the zip again." });
    zip = kept;
  } else {
    if (!req.body) return json(400, { ok: false, message: "The zip didn't arrive. Try again." });
    zip = new Uint8Array(length);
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
    // The confirming click brings back exactly the zip that was summarised (audit round 2, L1).
    if (bundle && createHash("sha256").update(zip).digest("hex") !== bundle) {
      return json(409, { ok: false, message: "That isn't the zip you checked. Choose it again and look at the summary before bringing it back." });
    }
  }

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
        if (step === "check") {
          const pre = await previewBack(packageId, user.id, unzipped.files, zip, (stage) => { if (stage !== "checking") send({ stage }); });
          if (!pre.ok) { send({ done: true, ok: false, message: pre.message, problems: "problems" in pre ? pre.problems : [] }); controller.close(); return; }
          const sha = pre.repeat ? null : stashBundle(packageId, user.id, zip);
          send({ done: true, ok: true, preview: true, sha, late: pre.late, repeat: pre.repeat, summary: pre.summary });
          controller.close();
          return;
        }
        const out = await handBack(packageId, user.id, unzipped.files, zip, personName, (stage) => { if (stage !== "checking") send({ stage }); });
        if (bundle) dropStash(packageId, user.id, bundle);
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
        else if (st.status === "done") send({ done: true, ok: true, status: "done", late: st.late, repeat: out.repeat, result: st.result ?? out.result, bothChanged: st.bothChanged });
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
