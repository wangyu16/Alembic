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
  async recordUsage(jobId, callId, model, usage, usd, credits) {
    const rows = await sql.unsafe(
      `insert into public.gateway_usage (job_id, call_id, model, usage, usd, credits) values ($1, $2, $3, $4::text::jsonb, $5, $6)
       on conflict do nothing returning 1`, [jobId, callId, model, JSON.stringify(usage), usd, credits]);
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
  async countTokens(body) {
    const r = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST", body, headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": master }, signal: AbortSignal.timeout(10_000),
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
    const request = new Request("http://gateway/v1/messages", { method: "POST", headers, body: Readable.toWeb(req) as ReadableStream, duplex: "half" } as RequestInit);
    const out = await handleMessages(request, deps);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (!out.body) { res.end(); return; }
    const reader = out.body.getReader();
    let gone = false;
    res.on("close", () => { if (!res.writableEnded) { gone = true; void reader.cancel().catch(() => {}); } });
    for (;;) {
      const { done, value } = await reader.read();
      if (done || gone) break;
      if (!res.write(value)) await new Promise((r) => res.once("drain", r)); // backpressure
    }
    if (!gone) res.end();
  } catch (e) {
    console.error("[alembic-gateway] request failed:", (e as Error).message);
    if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
    res.end('{"type":"error","error":{"type":"gateway_error","message":"upstream failed"}}');
  }
}).listen(port, () => console.log(`[alembic-gateway] listening on :${port}`));
