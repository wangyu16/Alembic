/**
 * The fetch proxy service (C6). Env: DATABASE_URL (the proxy's own role, alembic_fetch_proxy: it may only call
 * fetch_begin and fetch_end), PORT (default 4200), FETCH_PROXY_MEMORY_MB (the reads' memory budget, default 120, for
 * a 256 MB container) and FETCH_PROXY_MAX_READS (reads at once, default 4; see `ProxyMemory`). Listens on all interfaces
 * inside its container; never published to the host: only the web app reaches it (http://fetch-proxy:4200), and
 * only with a job's fetch key, which the web app opens for a sandbox's running job.
 *
 *   GET /fetch?url=<address>[&raw=1]   x-fetch-key: <the job's key>
 *   GET /health
 */
import { createServer } from "node:http";
import postgres from "postgres";
import { handleFetch, proxyMemoryFromEnv, type ProxyDeps } from "./proxy";
import { openPinned, resolveAll } from "./transport";

const db = process.env["DATABASE_URL"];
if (!db) {
  console.error("[alembic-fetch] DATABASE_URL is required");
  process.exit(1);
}
const sql = postgres(db, { ssl: "require", max: 4, idle_timeout: 30, prepare: false, onnotice: () => {} });

const deps: ProxyDeps = {
  async begin(hash) {
    const rows = await sql.unsafe(`select log_id, job_id, policy, refused from public.fetch_begin($1)`, [hash]);
    const r = rows[0];
    return r ? { logId: r["log_id"] === null ? null : Number(r["log_id"]), jobId: String(r["job_id"]), policy: r["policy"], refused: (r["refused"] as string | null) ?? null } : null;
  },
  async end(id, r) {
    await sql.unsafe(`select public.fetch_end($1, $2, $3, $4, $5)`, [id, r.url, r.status, r.bytes, r.outcome]);
  },
  resolve: resolveAll,
  open: openPinned,
  log: (m) => console.log(`[alembic-fetch] ${m}`),
  memory: proxyMemoryFromEnv(process.env),
};

const port = Number(process.env["PORT"] ?? 4200);
createServer(async (req, res) => {
  try {
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/health") { res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'); return; }
    if (path !== "/fetch") { res.writeHead(404).end(); return; }
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
    const out = await handleFetch(req.method ?? "", req.url ?? "", headers, deps);
    res.writeHead(out.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(out.status === 405 ? { allow: "GET" } : {}) }).end(JSON.stringify(out.body));
  } catch (e) {
    console.error("[alembic-fetch] request failed:", (e as Error).message);
    if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
    res.end('{"error":"the fetch proxy failed"}');
  }
}).listen(port, () => console.log(`[alembic-fetch] listening on :${port}`));
