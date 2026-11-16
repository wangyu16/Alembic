/**
 * The sandbox's way to the fetch proxy (C6; agent-runtime-v3 §23): the same one public host as the AI pass-through.
 * GET only (any other method is 405). The sandbox is checked (its key, its running job, the job's secret), the job's
 * own fetch key is opened here and passed to the proxy inside the VM, which does every other check (the key again, the
 * allowed hosts, addresses, redirects, sizes, types, the rate) and the logging. Only `url` and `raw` are passed on.
 */
import { carriesCredential } from "@alembic/package-contract";
import { sandboxFetchKey } from "@/lib/agent-endpoint";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function GET(req: Request) {
  const proxy = process.env["FETCH_PROXY_URL"];
  if (!proxy) return fail(503, "reading web pages isn't available here");
  if (!req.headers.get("x-alembic-sandbox")) return fail(401, "no credential");
  const q = new URL(req.url).searchParams;
  const url = q.get("url");
  if (!url || url.length > 4096) return fail(400, "give one web address (url)");
  const own = ["x-alembic-sandbox", "x-alembic-job-secret"].map((h) => req.headers.get(h) ?? "");
  if (carriesCredential(url, own)) return fail(400, "this address carries the sandbox's own credentials; it isn't read");
  const got = await sandboxFetchKey(req);
  if (!got) return fail(401, "this sandbox has no such running job");
  // The job's grant lacks `fetch` (a task that doesn't read the web; seams audit M2).
  if ("notGranted" in got) return fail(403, "this task wasn't given web reading");
  const key = got.key;
  const to = new URL(`${proxy.replace(/\/$/, "")}/fetch`);
  to.searchParams.set("url", url);
  if (q.get("raw") === "1") to.searchParams.set("raw", "1");
  let up: Response;
  try {
    up = await fetch(to, { method: "GET", headers: { "x-fetch-key": key }, signal: AbortSignal.any([req.signal, AbortSignal.timeout(75_000)]), redirect: "manual" });
  } catch {
    return fail(502, "the fetch proxy didn't answer");
  }
  return new Response(up.body, { status: up.status, headers: { "content-type": up.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
}
