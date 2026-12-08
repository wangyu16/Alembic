/**
 * The sandbox's way to the AI gateway (agent-runtime-v3 §2; C4 step 3): one public host for everything the
 * assistant reaches. This route only passes the call through to the gateway inside the VM; the gateway does every
 * check (the per-job key, the hold, the allowed fields and models) and the charging. Nothing is logged or stored.
 */
import { sandboxGatewayKey } from "@/lib/agent-endpoint";

export const dynamic = "force-dynamic";

const PASS = ["x-api-key", "anthropic-version", "anthropic-beta", "content-type", "accept"];
const MAX = 8 * 1024 * 1024;

/** The AI service out of reach, in Anthropic's error shape (a retryable 503, nothing charged: no call was made). */
function gatewayUnreachable(): Response {
  return Response.json({ type: "error", error: { type: "api_error", message: "the AI service can't be reached just now" } }, { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const gateway = process.env["TRY_GATEWAY_URL"];
  if (!gateway) return Response.json({ type: "error", error: { type: "gateway_error", message: "the assistant isn't available here" } }, { status: 503 });
  if (Number(req.headers.get("content-length") ?? "0") > MAX) return Response.json({ type: "error", error: { type: "gateway_error", message: "too large" } }, { status: 413 });
  // A call with no credential at all never reaches the gateway (C4 attack round L6).
  if (!req.headers.get("x-alembic-sandbox") && !req.headers.get("x-api-key")) return Response.json({ type: "error", error: { type: "authentication_error", message: "no credential" } }, { status: 401 });
  const headers: Record<string, string> = {};
  for (const h of PASS) { const v = req.headers.get(h); if (v) headers[h] = v; }
  // From a sandbox (§18): the job's own gateway key, opened here; the agent sends only its sandbox key and job id.
  if (req.headers.get("x-alembic-sandbox")) {
    const key = await sandboxGatewayKey(req);
    if (!key) return Response.json({ type: "error", error: { type: "authentication_error", message: "this sandbox has no such running job" } }, { status: 401 });
    headers["x-api-key"] = key;
  }
  let up: Response;
  try {
    up = await fetch(`${gateway.replace(/\/$/, "")}/v1/messages`, { method: "POST", headers, body: req.body, duplex: "half", signal: req.signal } as RequestInit);
  } catch (e) {
    // The gateway can't be reached (blind check 2026-12-08, §22: its container lost its network, and every call came
    // back as a bodiless 500 after seconds): answered at once with a plain 503 in Anthropic's error shape, which the
    // harness retries a bounded number of times; the panel then says the AI service couldn't be reached.
    if (req.signal.aborted) return new Response(null, { status: 499 });
    console.warn(`[alembic-web] AI gateway unreachable: ${(e as Error).message}${(e as { cause?: { code?: string } }).cause?.code ? ` (${(e as { cause: { code: string } }).cause.code})` : ""}`);
    return gatewayUnreachable();
  }
  const out = new Headers({ "cache-control": "no-store" });
  for (const h of ["content-type", "request-id"]) { const v = up.headers.get(h); if (v) out.set(h, v); }
  return new Response(up.body, { status: up.status, headers: out });
}
