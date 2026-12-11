/**
 * The agent orchestrator's pass (C4 step 3b) with instabox as the sandbox (testing; production: Fly, §16). Commands
 * go through instabox's REST API with an API key that can only run commands in the sandbox (machines:*); the
 * sandbox's own key for Alembic is an instabox Secret the worker never sees.
 */
import { fetchLimitsFromEnv, orchestratorPass, promotePending, restingFrom, SandboxResting, type AgentKey, type SandboxExec, type SqlClient } from "@alembic/package-ops";
import { ASSISTANT_MODELS } from "@alembic/ai-assist";

export function instaboxSandbox(apiKey: string, machineId: string, base = "https://api.instabox.sh"): SandboxExec {
  const call = async (path: string, body: unknown, timeoutMs: number) => {
    const r = await fetch(`${base}/v1/machines/${machineId}${path}`, {
      method: "POST", headers: { "x-api-key": apiKey, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) {
      const text = (await r.text()).slice(0, 2000);
      // Cooling down (409 machine_cooldown, "it can wake again at <time>") or another "not now": the orchestrator waits
      // until then, never counting it as a job's failure, and sends nothing meanwhile.
      // /wake's own "not now" counts only when it says it is cooling down (a bare 429 there pauses nothing; audit L2).
      const resting = restingFrom(r.status, text, r.headers.get("retry-after"), new Date(), { needWords: path === "/wake" });
      if (resting) throw resting;
      throw new Error(`instabox ${path}: ${r.status} ${text.slice(0, 200)}`);
    }
    return r.json() as Promise<Record<string, unknown>>;
  };
  return {
    ref: `instabox:${machineId}`,
    async exec({ cmd, stdin, timeoutSeconds = 60 }) {
      // An idle-paused sandbox comes back first; one that is cooling down says so here, and nothing more is sent.
      await call("/wake", {}, 60_000).catch((e) => { if (e instanceof SandboxResting) throw e; });
      const t = Math.min(Math.max(timeoutSeconds, 1), 600);
      const r = await call("/exec", { cmd, ...(stdin !== undefined ? { stdin } : {}), timeoutSeconds: t, noHistory: true }, (t + 30) * 1000);
      return { exitCode: Number(r["exitCode"] ?? 1), stdout: String(r["stdout"] ?? ""), stderr: String(r["stderr"] ?? "") };
    },
  };
}

export function agentKeysFromEnv(v: string | undefined): AgentKey[] {
  return (v ?? "").split(",").map((p) => p.trim()).filter(Boolean).flatMap((p) => {
    const at = p.indexOf(":");
    const secret = at > 0 ? Buffer.from(p.slice(at + 1), "base64") : Buffer.alloc(0);
    return secret.length >= 32 ? [{ kid: p.slice(0, at), secret: new Uint8Array(secret) }] : [];
  });
}

/**
 * One orchestrator pass at a time in this worker (the lease keeps other workers out): the 15-second pass and the quick
 * one never run together (two claims at once could both see the box free).
 */
let passing: Promise<void> | null = null;

export async function agentPass(d: { sql: SqlClient; sandbox: SandboxExec; keys: AgentKey[]; host: string; holder: string; log: (m: string) => void }): Promise<void> {
  while (passing) await passing.catch(() => {});
  const run = onePass(d);
  passing = run.finally(() => { passing = null; });
  return run;
}

/** The typing wait's promotion alone, under the same one-at-a-time rule as the passes. */
export async function promoteOnly(sql: SqlClient): Promise<number> {
  while (passing) await passing.catch(() => {});
  let n = 0;
  const run = promotePending(sql).then((x) => { n = x; });
  passing = run.finally(() => { passing = null; });
  await run;
  return n;
}

async function onePass(d: Parameters<typeof agentPass>[0]): Promise<void> {
  await promotePending(d.sql);
  await orchestratorPass({ sql: d.sql, sandbox: d.sandbox, keys: d.keys, host: d.host, holder: d.holder, models: [...ASSISTANT_MODELS], assistantPins: process.env["ALEMBIC_ASSISTANT_PINS"], fetchLimits: fetchLimitsFromEnv(process.env["ALEMBIC_FETCH_LIMITS"]), log: d.log });
}

/**
 * A conversation waiting for a free box starts within seconds, not at the next 15-second pass (assistant-sessions-v3
 * §9 "cold start"): every 2 s, a pass runs only when a conversation waits AND nothing runs in the sandbox (so the
 * sandbox isn't asked about running jobs every 2 s). Everything else stays on the 15-second pass.
 *
 * Kept changes and hand-ins that waited for a typist go in within about 2 s of the quiet too (save speed, 2026-12-08;
 * agent-runtime §4.1): the promotion runs here as well, never alongside another pass (`passing`).
 */
export async function agentQuickPass(d: Parameters<typeof agentPass>[0]): Promise<void> {
  if (!passing) await promoteOnly(d.sql);
  const { rows } = await d.sql.query<{ go: boolean }>(
    `select exists (select 1 from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
                     where j.status = 'starting' and j.kind = 'conversation' and (s.sandbox_ref is null or s.sandbox_ref = $1 or not exists (select 1 from public.agent_sandboxes ob where ob.ref = s.sandbox_ref and ob.retired_at is null)) and s.state not like 'paused%')
        and not exists (select 1 from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
                         where j.status in ('running', 'cancelled') and j.ended_at is null and s.sandbox_ref = $1)
        and not exists (select 1 from public.agent_sandboxes b where b.ref = $1 and b.resting_until > now()) as go`, [d.sandbox.ref]);
  if (rows[0]?.go && !passing) await agentPass(d);
}
