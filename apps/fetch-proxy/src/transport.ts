/**
 * The proxy's network side (C6). `resolveAll` asks DNS once per hop; `openPinned` connects to the address that was
 * checked — its own lookup answers with that address only, so the host name is never resolved again (no DNS
 * rebinding) — while TLS still verifies the certificate for the host name. No connection pooling, no proxies from the
 * environment, no cookies.
 */
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import type { OpenRequest, Upstream } from "./proxy";

export async function resolveAll(host: string): Promise<{ address: string; family: 4 | 6 }[]> {
  const r = await lookup(host, { all: true, verbatim: true });
  return r.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
}

export function openPinned(r: OpenRequest): Promise<Upstream> {
  const pinned: LookupFunction = (_host, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: r.ip, family: r.family }]);
    else cb(null, r.ip, r.family);
  };
  return new Promise((resolve, reject) => {
    const req = (r.protocol === "https:" ? httpsRequest : httpRequest)({
      host: r.host, port: r.port, path: r.path, method: "GET", headers: r.headers,
      agent: false, lookup: pinned, servername: r.host, signal: r.signal,
    });
    req.once("response", (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res, destroy: () => { res.destroy(); req.destroy(); } }));
    req.once("error", reject);
    req.end();
  });
}
