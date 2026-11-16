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

export async function agentPass(d: { sql: SqlClient; sandbox: SandboxExec; keys: AgentKey[]; host: string; holder: string; log: (m: string) => void }): Promise<void> {
  await promotePending(d.sql);
  await orchestratorPass({ sql: d.sql, sandbox: d.sandbox, keys: d.keys, host: d.host, holder: d.holder, models: [...ASSISTANT_MODELS], maxMinutes: 30, assistantPins: process.env["ALEMBIC_ASSISTANT_PINS"], fetchLimits: fetchLimitsFromEnv(process.env["ALEMBIC_FETCH_LIMITS"]), log: d.log });
}
