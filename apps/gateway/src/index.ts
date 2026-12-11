/**
 * The gateway service. Env: DATABASE_URL (service SQL), ANTHROPIC_API_KEY
 * (master key, held only here), PORT (default 4100), GATEWAY_JOURNAL (the
 * unrecorded-usage journal; default ./data/unrecorded-usage.jsonl under the
 * working directory; on the testing VM a mounted volume, /data/…). Listens on
 * all interfaces inside its container; publish it only where callers live.
 */
import { createServer } from "node:http";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import postgres from "postgres";
import { handleMessages, replayUnrecorded, type GatewayDeps } from "./gateway";
import { fileJournal } from "./journal";

const db = process.env["DATABASE_URL"];
const master = process.env["ANTHROPIC_API_KEY"];
if (!db || !master) {
  console.error("[alembic-gateway] DATABASE_URL and ANTHROPIC_API_KEY are required");
  process.exit(1);
}
const journal = fileJournal(process.env["GATEWAY_JOURNAL"] || resolve("data", "unrecorded-usage.jsonl"));
const sql = postgres(db, { ssl: "require", max: 4, idle_timeout: 30, prepare: false, onnotice: () => {} });

const deps: GatewayDeps = {
  async checkKey(hash) {
    const rows = await sql.unsafe(`select job_id, models, remaining from public.gateway_key_check($1)`, [hash]);
    const r = rows[0];
    return r ? { jobId: r["job_id"] as string, models: r["models"] as string[], remaining: Number(r["remaining"]) } : null;
  },
  async recordUsage(jobId, callId, model, usage, usd, credits, estimated) {
    // `estimated` (G-1, migration 0108): the gateway's estimate for a stopped or broken call, not Anthropic's count.
    const rows = await sql.unsafe(
      `insert into public.gateway_usage (job_id, call_id, model, usage, usd, credits, estimated) values ($1, $2, $3, $4::text::jsonb, $5, $6, $7)
       on conflict do nothing returning 1`, [jobId, callId, model, JSON.stringify(usage), usd, credits, estimated]);
    return rows.length > 0;
  },
  async capture(jobId, callId, credits) {
    await sql.unsafe(`select public.ledger_capture($1, $2, $3)`, [jobId, callId, credits]);
    await sql.unsafe(`update public.gateway_usage set captured = true where job_id = $1 and call_id = $2`, [jobId, callId]);
  },
  async usdPerCredit() {
    const rows = await sql.unsafe(`select usd_per_credit from public.credit_prices where valid_from <= now() order by valid_from desc, version desc limit 1`);
    const v = Number(rows[0]?.["usd_per_credit"]);
    if (!(v > 0)) throw new Error("no credit price is set");
    return v;
  },
  upstream: (body, headers, signal) =>
    fetch("https://api.anthropic.com/v1/messages", { method: "POST", body, headers: { ...headers, "x-api-key": master }, ...(signal ? { signal } : {}) }),
  async countTokens(body, betas) {
    // `betas`: the call's own (the allowed, billing-neutral list), when the count is refused without them.
    const r = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST", body, headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": master, ...(betas?.length ? { "anthropic-beta": betas.join(",") } : {}) }, signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const n = Number(((await r.json()) as { input_tokens?: unknown }).input_tokens);
    return Number.isFinite(n) && n > 0 ? n : null;
  },
  log: (m) => console.log(`[alembic-gateway] ${m}`),
  journal,
};

// Usage a previous run couldn't write (ledger G8 round 2, L-B): written and charged before serving; a job whose
// usage still can't be written stays locked until the background retry does it.
{
  let pending: ReturnType<typeof journal.pending> = [];
  try { pending = journal.pending(); } catch (e) { console.error("[alembic-gateway] usage journal unreadable:", (e as Error).message); }
  if (pending.length) {
    console.log(`[alembic-gateway] replaying ${pending.length} unrecorded usage line(s)`);
    await replayUnrecorded(deps, pending);
  }
}

const port = Number(process.env["PORT"] ?? 4100);
createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'); return; }
    const path = (req.url ?? "").split("?")[0];
    if (req.method !== "POST" || path !== "/v1/messages") { res.writeHead(404).end(); return; }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    // The client going away is a Stop (G-1): before the answer starts, through the request's signal; after, by
    // cancelling the answer's body.
    const clientClosed = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let gone = false;
    res.on("close", () => {
      if (res.writableEnded) return;
      gone = true;
      clientClosed.abort();
      void reader?.cancel().catch(() => {});
    });
    const request = new Request("http://gateway/v1/messages", { method: "POST", headers, body: Readable.toWeb(req) as ReadableStream, duplex: "half", signal: clientClosed.signal } as RequestInit);
    const out = await handleMessages(request, deps);
    if (gone) { void out.body?.cancel().catch(() => {}); return; }
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (!out.body) { res.end(); return; }
    reader = out.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done || gone) break;
      // Backpressure; a client that stops reading without closing is let go after a minute (audit B-L2): the call is
      // then charged by the Stop rule like any other.
      if (!res.write(value)) {
        const drained = await new Promise<boolean>((r) => { const t = setTimeout(() => r(false), 60_000); res.once("drain", () => { clearTimeout(t); r(true); }); });
        if (!drained) { gone = true; void reader.cancel().catch(() => {}); res.destroy(); break; }
      }
    }
    if (!gone) res.end();
  } catch (e) {
    // Its own database or the AI service out of reach (blind check 2026-12-08, §22): a fast, plain 503 the harness retries
    // a bounded number of times, never a bodiless 500.
    console.error("[alembic-gateway] request failed:", (e as Error).message);
    if (!res.headersSent) res.writeHead(503, { "content-type": "application/json", "retry-after": "30" });
    res.end('{"type":"error","error":{"type":"api_error","message":"the AI service can\'t be reached from Alembic just now"}}');
  }
}).listen(port, () => console.log(`[alembic-gateway] listening on :${port}`));
