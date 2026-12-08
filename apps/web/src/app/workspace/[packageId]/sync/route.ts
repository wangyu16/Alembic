import { enqueueSync, SyncRefused } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb } from "@/lib/db";
import { requestOrigin } from "@/lib/request-origin";
import { waitForOwnSync, WAIT_MAX_MS } from "@/lib/own-landed";

export const dynamic = "force-dynamic";
// The wait (GET) holds a request up to 10 s.
export const maxDuration = 30;

/** A save that takes longer than this on the server is logged with where its time went (save speed, 2026-12-08). */
const SLOW_MS = 2_000;

/**
 * Send a document's text to the course (A7 sync entry) as a plain request
 * the browser finishes even while the person navigates away or closes the
 * tab (keepalive), unlike a server action (RC.13). Same rules as before:
 * signed in, same site only, one queue row per sync id.
 */
export async function POST(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const started = Date.now();
  const { packageId } = await params;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin") || (origin && origin !== requestOrigin(req))) return Response.json({ ok: false, retryable: false, reason: "Not allowed." }, { status: 403 });
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return Response.json({ ok: false, retryable: false, reason: "Bad request." }, { status: 415 });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ ok: false, retryable: false, reason: "Sign in again to send your changes." }, { status: 401 });
  let a: { path?: unknown; text?: unknown; baseVersion?: unknown; syncId?: unknown; fromOpenEditor?: unknown; ownerId?: unknown };
  try { a = (await req.json()) as typeof a; } catch { return Response.json({ ok: false, retryable: false, reason: "Bad request." }, { status: 400 }); }
  // fromOpenEditor: absent (true) for the open editor's typing; false for changes kept on this device sent later
  // (Door F stage 2 audit round 1 M2): those are not typed now, so they never go on top of another person's.
  if (typeof a.path !== "string" || typeof a.text !== "string" || typeof a.syncId !== "string" || !(a.baseVersion === null || typeof a.baseVersion === "string") || !(a.fromOpenEditor === undefined || typeof a.fromOpenEditor === "boolean")) {
    return Response.json({ ok: false, retryable: false, reason: "Bad request." }, { status: 400 });
  }
  // Whose text this is (Door F stage 2 audit round 2 H1): the trust boundary is here. Text is recorded only as its own
  // person's; a tab left open after its person signed out is refused (not retried), and the text stays on that device.
  // Required: a page from before this check can't say whose its text is, so it is asked to reload (its text is kept).
  if (typeof a.ownerId !== "string" || !a.ownerId) return Response.json({ ok: false, retryable: false, reason: "Alembic was updated: reload this page to send your changes (they are kept on this device)." });
  if (a.ownerId !== user.id) return Response.json({ ok: false, retryable: false, reason: "Signed in as someone else: these changes stay on this device for the person they belong to." });
  const sql = directDb();
  if (!sql) return Response.json({ ok: false, retryable: true, reason: "Sending isn't available here." }, { status: 503 });
  const queuedAt = Date.now();
  try {
    await enqueueSync(sql, { actorId: user.id, packageId, syncId: a.syncId, files: [{ path: a.path, baseVersion: a.baseVersion as string | null, text: a.text }], fromOpenEditor: a.fromOpenEditor !== false });
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof SyncRefused) return Response.json({ ok: false, retryable: false, reason: e.reason });
    return Response.json({ ok: false, retryable: true, reason: "Couldn't reach Alembic." }, { status: 503 });
  } finally {
    const done = Date.now();
    if (done - started > SLOW_MS) console.log(`[slow] sync ${done - started} ms: sign-in and checks ${queuedAt - started} ms, queue ${done - queuedAt} ms`);
  }
}

/**
 * The open editor waits for its save here (save speed, 2026-12-08): the server asks the database every 250 ms, for up
 * to 10 s, until the save is written into the course (or refused), and answers where it is with the page's version
 * because of it, in one request. Before, the editor polled a server action (600 ms, then every second) and then asked
 * for the version with another. A plain request, not a server action (those run one at a time per page). Signed in,
 * same site, only the person's own save; `have`: the editor's newest commit when it came from a co-author.
 */
export async function GET(req: Request, { params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return Response.json({ error: "Not allowed." }, { status: 403 });
  const u = new URL(req.url);
  const syncId = u.searchParams.get("id") ?? "";
  const path = u.searchParams.get("path") ?? "";
  const have = u.searchParams.get("have") ?? undefined;
  if (!/^[0-9a-f-]{36}$/i.test(syncId) || !path) return Response.json({ error: "Bad request." }, { status: 400 });
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  const sql = directDb();
  if (!sql) return Response.json({ error: "Not available here." }, { status: 503 });
  try {
    const r = await waitForOwnSync(sql, { packageId, userId: user.id, syncId, path, ...(have ? { haveCommit: have } : {}) }, { maxMs: WAIT_MAX_MS, aborted: () => req.signal.aborted });
    return Response.json(r, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Couldn't reach Alembic." }, { status: 503 });
  }
}
