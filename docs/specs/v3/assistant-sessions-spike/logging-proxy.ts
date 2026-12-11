// Phase 0 spike: a tiny logging pass-through, standing in for Alembic's `/api/agent/ai` hop. It strips
// a path prefix, forwards to UPSTREAM (the local stub by default; never a real key from any file),
// streams the response back chunk by chunk without buffering, and logs per request: the custom
// headers the harness sent, the time to the first upstream byte, the time to the first byte sent on,
// the number of chunks, and when the client went away.
//
// Run: node --experimental-strip-types --no-warnings logging-proxy.ts
// Env: PROXY_PORT (8788), PROXY_PREFIX (/api/agent/ai), UPSTREAM (http://127.0.0.1:8787), PROXY_LOG.
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { appendFileSync } from 'node:fs';

const PORT = Number(process.env.PROXY_PORT ?? 8788);
const PREFIX = process.env.PROXY_PREFIX ?? '/api/agent/ai';
const UP = new URL(process.env.UPSTREAM ?? 'http://127.0.0.1:8787');
const LOG = process.env.PROXY_LOG ?? '/tmp/as-spike/proxy-log.jsonl';
const log = (o: Record<string, unknown>) => appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n');

createServer((req, res) => {
  const start = Date.now();
  const url = req.url ?? '/';
  if (!url.startsWith(PREFIX + '/')) { res.writeHead(404).end(); log({ ev: 'refused', url }); return; }
  const path = url.slice(PREFIX.length);
  const headers = { ...req.headers, host: UP.host };
  const seen = Object.keys(req.headers).filter((h) => h.startsWith('x-alembic') || h === 'anthropic-beta');
  const mod = UP.protocol === 'https:' ? httpsRequest : httpRequest;
  let chunks = 0, firstUp = 0, bytes = 0;
  const up = mod({ host: UP.hostname, port: UP.port, path, method: req.method, headers }, (ur) => {
    res.writeHead(ur.statusCode ?? 502, ur.headers);
    ur.on('data', (c: Buffer) => { if (!firstUp) firstUp = Date.now() - start; chunks++; bytes += c.length; res.write(c); });
    ur.on('end', () => { res.end(); log({ ev: 'done', path, status: ur.statusCode, firstUpstreamByteMs: firstUp, totalMs: Date.now() - start, chunks, bytes }); });
  });
  up.on('error', (e) => { log({ ev: 'upstream-error', path, msg: String(e) }); if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on('close', () => { if (!res.writableFinished) { log({ ev: 'client-aborted', path, afterMs: Date.now() - start }); up.destroy(); } });
  req.pipe(up);
  log({ ev: 'request', method: req.method, path, headersSeen: Object.fromEntries(seen.map((h) => [h, req.headers[h]])) });
}).listen(PORT, '127.0.0.1', () => log({ ev: 'listening', port: PORT, upstream: UP.origin }));
