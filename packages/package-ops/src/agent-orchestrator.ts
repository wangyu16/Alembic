/**
 * The agent job orchestrator (agent-runtime-v3 §1, §16–§18; C4 step 3b). One pass, stateless (a restarted worker
 * picks up where it was): start one waiting job if the sandbox has room, then look at every job running in it.
 *
 * Starting a job: its ledger job and hold (the estimate), a gateway key (sealed for the server; the agent never holds
 * it), the course's own Linux user in the sandbox (home 700, outbound only to the Alembic host), the harness's files,
 * and the harness started in the background under a time limit. Looking at a job: when the harness has finished, its
 * result becomes the job's hand-over note, the key is revoked and the hold released; past the time limit it is
 * stopped. The harness is a type package's command (§16); the first one is Claude Code headless.
 */
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { assistantReleaseFor, siteTypeKeyOf, SITE_TYPES, UnknownCourseType, type FetchLimits } from "@alembic/package-contract";
import { ASSISTANT_FAST_MODEL, ASSISTANT_HARNESS_VERSION, ASSISTANT_MODEL, ASSISTANT_STRONG_MODEL } from "@alembic/ai-assist";
import { AGENT_COMMANDS, agentAllowedTools, agentCommandsFor, agentGuide, agentHelper, type AgentCommand } from "./agent-commands";
import { SYNC_SCRIPT } from "./agent-sync";
import { mintGatewayKey } from "./gateway-keys";
import { fetchPolicyForJob, fetchSealId, mintFetchKey } from "./fetch-keys";
import { sealForJob } from "./agent-seal";
import type { AgentKey } from "./agent-token";
import type { SqlClient } from "./sql-queue-store";
import { jobCeiling, jobMinutes } from "./job-credit";
import { CONVERSATION_LIMITS, closeConversation, conversationDue, conversationLimitsUnder, modelFor, overdueTurns, purgeUnkeptDrafts, someoneWaiting, type EndReason } from "./agent-conversations";
import { conversationLaunchScript, harnessInstallScript, harnessVersionOk, harnessVersionScript, parseCacheLine, parseHarnessInstall, parseHarnessVersion, RELAY_PATH } from "./agent-conversation-scripts";
import { RELAY_SCRIPT } from "./agent-relay";

/**
 * The sandbox can't take commands yet but says when it can (its provider cooling it down: instabox's 409
 * machine_cooldown with the time it may wake). Never a job's failure: the orchestrator waits, without hammering it.
 */
export class SandboxResting extends Error {
  constructor(readonly until: Date | null, detail = "") {
    super(`the sandbox is resting${until ? ` until ${until.toISOString()}` : ""}${detail ? ` (${detail.slice(0, 200)})` : ""}`);
  }
}

/**
 * A provider's answer read as "resting, until when", or null (an ordinary failure). Statuses that mean "not now"
 * (409, 423, 429, 503) with words that say so (cooldown, cooling, resting, asleep, capacity, rate limit) or a
 * Retry-After; the time is the first UTC time in the body, else Retry-After (seconds or a date).
 */
export function restingFrom(status: number, body: string, retryAfter: string | null = null, now = new Date(), opts: { needWords?: boolean } = {}): SandboxResting | null {
  if (![409, 423, 429, 503].includes(status)) return null;
  const words = /cool(?:ing|down)|resting|asleep|sleeping|hibernat|capacity|rate.?limit|too many/i.test(body);
  // A Retry-After alone means "not now" only where the caller allows it (not for /wake: audit L2).
  if (!words && (!retryAfter || opts.needWords)) return null;
  const ISO = "\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})";
  // The time the provider says it wakes ("wake again at …", "until …") before any other time in the body (audit L2).
  const iso = new RegExp(`(?:wake|again at|until|available at)\\D{0,40}(${ISO})`, "i").exec(body)?.[1] ?? new RegExp(ISO).exec(body)?.[0];
  let until: Date | null = iso ? new Date(iso) : null;
  if (!until && retryAfter) {
    const n = Number(retryAfter);
    until = Number.isFinite(n) && n >= 0 ? new Date(now.getTime() + n * 1000) : new Date(retryAfter);
  }
  // Never before now, never further than the bound: a provider's far-off time ("2099-…") can't park the sandbox (audit M1).
  const clamped = until && !Number.isNaN(until.getTime()) ? new Date(Math.min(Math.max(until.getTime(), now.getTime()), now.getTime() + REST_LIMITS.waitMs)) : null;
  return new SandboxResting(clamped, `${status} ${body}`);
}

/** A command in the sandbox, run by its login user (who has sudo). */
export interface SandboxExec {
  ref: string;
  exec(i: { cmd: string; stdin?: string; timeoutSeconds?: number }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface OrchestratorConfig {
  sql: SqlClient;
  sandbox: SandboxExec;
  keys: AgentKey[];
  /** e.g. https://alembic-test.orz.how */
  host: string;
  /** The harness's models (the gateway key allows only these). */
  models: string[];
  /**
   * Wall-clock limit per job, in minutes. Unset (the worker): the operator's "Longest single assistant job"
   * (`max_job_minutes()`, migration 0110), read each pass; a job keeps the limit it started with (agent_jobs.max_minutes).
   */
  maxMinutes?: number;
  /** This worker (the sandbox lease: one worker acts on a sandbox at a time). */
  holder?: string;
  /** The operator's release pins (`ALEMBIC_ASSISTANT_PINS`, agent-runtime §20), over the pinned ones. */
  assistantPins?: string;
  /** The operator's overrides of the fetch limits (`ALEMBIC_FETCH_LIMITS`); the hosts come from \`fetch_hosts\` (C6). */
  fetchLimits?: Partial<FetchLimits>;
  log?: (m: string) => void;
}

/** The course's Linux user: stable per course, a valid name. */
export const courseUser = (packageId: string) => `c${createHash("sha256").update(packageId).digest("hex").slice(0, 12)}`;
const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** The sandbox's exec refuses a command longer than this (instabox: "cmd is longer than 65536 bytes"). */
export const SANDBOX_CMD_BYTES = 65_536;

/** A file written by root from a gzip + base64 heredoc (a pipeline: under `pipefail` a bad block fails the script). */
export function packedFile(path: string, content: string, tag: string): string {
  const b64 = gzipSync(Buffer.from(content, "utf8"), { level: 9 }).toString("base64").replace(/(.{76})/g, "$1\n").replace(/\n$/, "");
  return `base64 -d <<'${tag}' | gunzip | sudo tee ${path} >/dev/null\n${b64}\n${tag}`;
}

/** Root setup of a course user (idempotent): the user, its home, its egress rule (DNS + the host's addresses on 443). */
export function prepareScript(user: string, host: string): string {
  const name = new URL(host).hostname;
  return `set -euo pipefail
id ${user} >/dev/null 2>&1 || sudo useradd -m -s /bin/bash ${user}
sudo chmod 700 /home/${user}
command -v nft >/dev/null || sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nftables jq >/dev/null
IPS=$(getent ahostsv4 ${q(name)} | awk '{print $1}' | sort -u | paste -sd, -)
[ -n "$IPS" ] || { echo "cannot resolve ${name}" >&2; exit 3; }
U=$(id -u ${user})
# DNS only to the sandbox's own resolvers (a resolver on loopback is covered by the loopback rule).
NS=$(awk '/^nameserver/{print $2}' /etc/resolv.conf | grep -E '^[0-9]+(\.[0-9]+){3}$' | grep -v '^127\.' | sort -u | paste -sd, -)
[ -n "$NS" ] || NS=127.0.0.53
# Users can't see each other's processes (attack round 2, H1: arguments and environments).
grep -qE '\bhidepid=(2|invisible)\b' /proc/mounts || sudo mount -o remount,hidepid=2 /proc
# The rule is replaced in one step: the user is never without one (attack round 2, L5).
sudo nft -f - <<EOF
table inet alembic_${user}
delete table inet alembic_${user}
table inet alembic_${user} {
  chain out {
    type filter hook output priority 0; policy accept;
    meta skuid $U oif lo udp dport 53 accept
    meta skuid $U oif lo tcp dport 53 accept
    meta skuid $U ip daddr { $NS } udp dport 53 accept
    meta skuid $U ip daddr { $NS } tcp dport 53 accept
    meta skuid $U ip daddr { $IPS } tcp dport 443 accept
    meta skuid $U counter drop
  }
}
EOF
sudo tee /usr/local/bin/alembic >/dev/null <<'EOF'
${agentHelper()}
EOF
sudo chmod 755 /usr/local/bin/alembic
sudo mkdir -p /usr/local/lib/alembic
# Packed (gzip + base64): the sandbox's exec takes at most 64 KiB of command, and the two scripts alone are more.
${packedFile("/usr/local/lib/alembic/sync.mjs", SYNC_SCRIPT, "SYNC_EOF")}
# A conversation's relay (assistant-sessions-v3 §4, §5; agent-relay.ts), beside sync.mjs.
${packedFile(RELAY_PATH, RELAY_SCRIPT, "RELAY_SCRIPT_EOF")}
sudo chmod 755 /usr/local/lib/alembic /usr/local/lib/alembic/sync.mjs ${RELAY_PATH}
# The pinned harness (G-3): installed when missing or another version; never fails prepare (the check after it refuses a conversation).
${harnessInstallScript()}
echo ok`;
}

/** What the harness is told about its one tool, with every command (the table: agent-commands.ts). */
export const HARNESS_GUIDE = agentGuide();

/** End everything a course user runs or has scheduled (attack round H1: nothing outlives its job). */
// Schedules first (nothing can start again), then kill(-1) as the user: the kernel signals all of that user's processes at
// once, so a process that keeps forking can't slip between listing and signalling (round 3, H1). If anything is left, it
// fails: a launch never goes on beside a survivor. The user's files outside its home go too (round 3, M1).
export const killScript = (user: string) => `sudo crontab -r -u ${user} 2>/dev/null || true; for a in $(sudo -u ${user} atq 2>/dev/null | awk '{print $1}'); do sudo atrm "$a"; done 2>/dev/null || true
for i in 1 2 3 4 5; do sudo -u ${user} /bin/bash -c 'kill -9 -1' 2>/dev/null || true; sudo pgrep -u ${user} >/dev/null || break; sleep 0.5; done
if sudo pgrep -u ${user} >/dev/null; then echo "processes of ${user} are still running" >&2; exit 4; fi
sudo find /tmp /var/tmp /dev/shm -xdev -user ${user} -delete 2>/dev/null || true`;

/**
 * A job's workspace and launch (attack round H1, H2, M2). Root never writes into the course user's home through a
 * path the user controls: it removes the old job folder and settings file (rm doesn't follow links), creates them
 * fresh, and everything inside is written AS the course user. The settings file (mode 600) holds the sandbox key's
 * placeholder, the job id and the job's own secret; another course user can't read it (home 700). The task reaches
 * the harness on stdin, never on a command line.
 */
/** What the harness is told when the course type has its own release in the job (agent-runtime §20). */
export const RELEASE_GUIDE = `
This course type has its own instructions and scripts in the folder \`assistant/\` (read-only). Read \`assistant/CLAUDE.md\` first and follow it. Run its scripts with node, e.g. \`node assistant/<script>.mjs\`; they read and hand in through \`alembic\` like you do.
`;

/**
 * The course type's release in the job (agent-runtime §20): fetched once per sandbox from the Alembic host with the
 * job's own headers (from a config file, never a command line), checked against its pinned checksum, unpacked as root
 * into a read-only cache, and linked into the job folder as \`assistant/\`. Anything wrong stops the job from starting.
 */
export function releaseScript(release: { sha256: string; bytes: number }, job: string, dir: string, asUser: string): string {
  const cache = `/opt/alembic/assistant/${release.sha256}`;
  return `C=${cache}
if [ ! -f "$C/.complete" ]; then
  sudo mkdir -p /opt/alembic/assistant && sudo chmod 755 /opt/alembic /opt/alembic/assistant
  T=$(sudo mktemp -d /opt/alembic/assistant/.dl.XXXXXX)
  printf 'header = "x-alembic-sandbox: %s"\nheader = "x-alembic-job: %s"\nheader = "x-alembic-job-secret: %s"\n' "$ALEMBIC_SANDBOX_KEY" ${q(job)} "$ALEMBIC_JOB_SECRET_VALUE" | sudo sh -c "umask 077; cat > $T/curl.cfg"
  sudo curl -sSf -m 300 --max-filesize ${release.bytes} -K "$T/curl.cfg" -o "$T/release.tgz" "$ALEMBIC_HOST_URL/api/agent/assistant/${release.sha256}"
  sudo rm -f "$T/curl.cfg"
  echo "${release.sha256}  $T/release.tgz" | sudo sha256sum -c --quiet - || { sudo rm -rf "$T"; echo "the assistant release doesn't match its checksum" >&2; exit 5; }
  sudo mkdir "$T/x" && sudo tar -xzf "$T/release.tgz" -C "$T/x" --no-same-owner --no-same-permissions
  sudo chown -R root:root "$T/x" && sudo chmod -R u=rwX,go=rX "$T/x" && sudo touch "$T/x/.complete" && sudo chmod -R a-w "$T/x"
  sudo mv -T "$T/x" "$C" 2>/dev/null || true
  sudo rm -rf "$T"
  [ -f "$C/.complete" ] || { echo "the assistant release couldn't be placed" >&2; exit 5; }
fi
${asUser} ln -s "$C" ${dir}/assistant`;
}

/**
 * How long before its time limit a job is told to be done (owner 2026-12-03): `ALEMBIC_JOB_DEADLINE` is the job's start
 * plus its recorded limit minus this. Three minutes leave room for a last hand-in before the harness's own timeout
 * (the limit, counted from the launch, which is after the start) and well before the overdue stop (the limit + 5).
 */
export const JOB_DEADLINE_MARGIN_MINUTES = 3;
/** The one form `ALEMBIC_JOB_DEADLINE` takes (ISO 8601, UTC, whole seconds): checked before it reaches a script. */
export const JOB_DEADLINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * The env file's deadline line (`export ALEMBIC_JOB_DEADLINE=…`, a type package's commands read it to stop in time),
 * or nothing when none is given. Anything but the one ISO form is refused (it is written into a shell script).
 */
export function deadlineEnvLine(deadline: string | null | undefined): string {
  if (deadline === null || deadline === undefined) return "";
  if (!JOB_DEADLINE.test(deadline) || Number.isNaN(Date.parse(deadline))) throw new Error(`not a deadline: ${JSON.stringify(String(deadline).slice(0, 40))}`);
  return `export ALEMBIC_JOB_DEADLINE=${deadline}\\n`;
}

/**
 * `cmds`: the commands this job is granted (agent-commands.ts; every one unless a grant selects fewer). `deadline`:
 * when the job should be done (`ALEMBIC_JOB_DEADLINE` in its env file; `JOB_DEADLINE_MARGIN_MINUTES`).
 */
export function launchScript(user: string, job: string, maxMinutes: number, release: { sha256: string; bytes: number } | null = null, cmds: readonly AgentCommand[] = AGENT_COMMANDS, deadline: string | null = null): string {
  const deadlineLine = deadlineEnvLine(deadline);
  const home = `/home/${user}`;
  const dir = `${home}/jobs/${job}`;
  const asUser = `sudo -u ${user} -H`;
  return `set -euo pipefail
${killScript(user)}
# A fresh home for every job: nothing a previous job left (settings, hooks, files) runs in this one (attack round 2, H2).
sudo find ${home} -mindepth 1 -delete
sudo chown ${user}:${user} ${home} && sudo chmod 700 ${home}
# Created by the user, never by root (round 3, H1: root following a link the user raced in).
${asUser} mkdir -m 700 ${home}/jobs ${dir} ${home}/tmp
. /run/instabox/secrets/env
# The job's secret arrives as the first line of stdin, the task after it: never in a command (attack round 2, H1).
IFS= read -r ALEMBIC_JOB_SECRET_VALUE
printf 'export ALEMBIC_SANDBOX=%s\\nexport ALEMBIC_JOB=%s\\nexport ALEMBIC_JOB_SECRET=%s\\nexport ALEMBIC_HOST=%s\\n${deadlineLine}' "$ALEMBIC_SANDBOX_KEY" ${q(job)} "$ALEMBIC_JOB_SECRET_VALUE" "$ALEMBIC_HOST_URL" | ${asUser} sh -c 'umask 077; cat > ${home}/.alembic-env'
printf 'header = "x-alembic-sandbox: %s"\\nheader = "x-alembic-job: %s"\\nheader = "x-alembic-job-secret: %s"\\n' "$ALEMBIC_SANDBOX_KEY" ${q(job)} "$ALEMBIC_JOB_SECRET_VALUE" | ${asUser} sh -c 'umask 077; cat > ${home}/.alembic-curl'
${release ? releaseScript(release, job, dir, asUser) : ""}
unset ALEMBIC_JOB_SECRET_VALUE
${asUser} tee ${dir}/task.txt >/dev/null
${asUser} sh -c 'cat > ${dir}/CLAUDE.md' <<'GUIDE_EOF'
${agentGuide(cmds)}${release ? RELEASE_GUIDE : ""}GUIDE_EOF
${asUser} sh -c 'cat > ${dir}/run.sh' <<'RUN_EOF'
#!/bin/bash
cd "$(dirname "$0")"
# Hard limits the user can't raise: processes, file size (round 3, M2, M1).
ulimit -Hu 512 -Su 512; ulimit -Hf 2097152 -Sf 2097152
export TMPDIR="$HOME/tmp"
# Node (a type package's scripts, a verifier) trusts the system's certificates too, as curl does.
[ -f /etc/ssl/certs/ca-certificates.crt ] && export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
. "$HOME/.alembic-env"
export ANTHROPIC_BASE_URL="$ALEMBIC_HOST/api/agent/ai" ANTHROPIC_API_KEY=sandbox
export ANTHROPIC_CUSTOM_HEADERS="x-alembic-sandbox: $ALEMBIC_SANDBOX
x-alembic-job: $ALEMBIC_JOB
x-alembic-job-secret: $ALEMBIC_JOB_SECRET"
# Models (owner, 2026-11-02; named in packages/ai-assist): the default; the strong one allowed when a task needs it (\`--model ${ASSISTANT_STRONG_MODEL}\`).
export ANTHROPIC_MODEL=${ASSISTANT_MODEL} ANTHROPIC_SMALL_FAST_MODEL=${ASSISTANT_FAST_MODEL} CLAUDE_CODE_MAX_OUTPUT_TOKENS=8000
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1
# A type package's tools may run for minutes (a full check of a large course): let one command run up to 20 minutes,
# inside the job's own limit, instead of Claude Code's 2-minute default (found live: a job ended with its hand-back
# still running in the background, so nothing was pushed).
export BASH_DEFAULT_TIMEOUT_MS=1200000 BASH_MAX_TIMEOUT_MS=1200000
timeout ${Math.round(maxMinutes * 60)} claude -p --allowedTools "${agentAllowedTools(cmds, release !== null)}" --output-format json < task.txt > result.json 2> harness.err
echo $? > exit.code
RUN_EOF
${asUser} chmod 700 ${dir}/run.sh
${asUser} setsid nohup bash ${dir}/run.sh >/dev/null 2>&1 < /dev/null &
echo started`;
}

type JobRow = { id: string; session_id: string; package_id: string; invoker_id: string; task: string; budget_credits: string; payer: string; started_at: string; ai_job_id: string | null; course_user: string | null; kind?: string; conversation_id?: string | null; max_minutes?: number | null };

/**
 * A conversation's job keeps its keys for the warm limit and one turn more (§7), plus the gateway's 10 minutes; under
 * the operator's longest single job (`cap`), each of the two at most that.
 */
const conversationKeyMinutes = (cap?: number | null) => { const L = conversationLimitsUnder(cap); return L.warmMinutes + L.turnMinutes + 10; };
/** The job's time limit: the one it started with, else (a job started before 0110) the one in force. */
const limitOf = (c: OrchestratorConfig, j: { max_minutes?: number | null }) => Number(j.max_minutes) > 0 ? Number(j.max_minutes) : (c.maxMinutes ?? 30);
/** A conversation that hasn't finished warming (its relay never asked for work) after this ends (its start failed). */
const WARMING_MINUTES = 5;

/** Plain sentences for the person (attack round L5); the details go to the worker's log only. */
const PLAIN = {
  credit: "Not enough credit for this job.",
  start: "The assistant couldn't start this time. Please try again in a few minutes.",
  stopped: "Stopped by a person.",
  overdue: "Stopped: the job ran past its time limit.",
  failed: "The assistant stopped before it finished. What it already handed in is saved.",
  removed: "Stopped: the person who asked can no longer edit this course.",
  lost: "The assistant couldn't start this time. Please try again in a few minutes.",
  restedTooLong: "The assistant's computer couldn't start in time, so your request didn't run. Nothing was charged. Please ask again later.",
  restedRunning: "Stopped: the assistant's computer stayed unavailable. What it already handed in is saved.",
  harness: "The assistant can't start conversations right now. The people who run Alembic have been told. Nothing was charged.",
  conversationEnded: "Conversation ended.",
  retired: "Stopped: the assistant's computer was replaced. What it already handed in is saved; please ask again.",
  conversationCrashed: "The conversation ended unexpectedly. Changes you haven't kept wait for you in Needs you.",
};

/** Why a conversation ended, from how its job ended. */
const endReasonFor = (status: "done" | "failed" | "cancelled", summary: string): EndReason =>
  summary === PLAIN.removed ? "role" : summary === PLAIN.restedRunning || summary === PLAIN.restedTooLong ? "rest" : status === "cancelled" ? "person" : summary === PLAIN.harness || summary === PLAIN.start || summary === PLAIN.credit || summary === PLAIN.lost ? "start" : "failed";

/** How long a request may wait for a resting sandbox, and how many tries meet it still resting, before it ends. */
export const REST_LIMITS = { waitMs: 2 * 60 * 60_000, attempts: 6 } as const;
/** The pause before trying again: the provider's own time first, then 2, 4, 8 … minutes (at most 30). */
export const restBackoffSeconds = (attempts: number, hasUntil: boolean) => (attempts <= 1 ? (hasUntil ? 0 : 120) : Math.min(60 * 2 ** (attempts - 1), 1800));

/**
 * End a job. The key is revoked at once (no further AI call can start); the hold is released later, by `settle`,
 * after any call already in flight has been charged (attack round M4: an early release turned that call into debt).
 */
async function finishJob(c: OrchestratorConfig, j: Pick<JobRow, "id" | "session_id" | "ai_job_id">, status: "done" | "failed" | "cancelled", summary: string, note?: Record<string, unknown>, only?: { from: "starting" | "running" | "cancelled"; cleanupLater?: boolean }, why?: EndReason): Promise<boolean> {
  const done = await finishJobRow(c, j, status, summary, note, only);
  // A conversation ends with its job, whatever ended it (its draft stays for the starter: §6, Q7).
  if (done) {
    const conv = (await c.sql.query<{ id: string }>(`select conversation_id as id from public.agent_jobs where id = $1 and kind = 'conversation' and conversation_id is not null`, [j.id])).rows[0];
    if (conv) await closeConversation(c.sql, conv.id, why ?? endReasonFor(status, summary));
  }
  return done;
}

async function finishJobRow(c: OrchestratorConfig, j: Pick<JobRow, "id" | "session_id" | "ai_job_id">, status: "done" | "failed" | "cancelled", summary: string, note?: Record<string, unknown>, only?: { from: "starting" | "running" | "cancelled"; cleanupLater?: boolean }): Promise<boolean> {
  const { sql } = c;
  if (only) {
    // Only from the state it was read in (audit L1): a Stop meanwhile, or another sandbox's claim, is never overwritten.
    const { rows } = await sql.query<{ id: string }>(
      `update public.agent_jobs set status = $2, summary = $3, ended_at = now(), gateway_key_sealed = null, fetch_key_sealed = null, job_secret_hash = null, cleanup_pending = $5
        where id = $1 and status = $4 and ended_at is null returning id`,
      [j.id, status, summary.slice(0, 4000), only.from, only.cleanupLater === true]);
    if (!rows.length) return false;
    if (j.ai_job_id) await sql.query(`select public.gateway_revoke_job($1::uuid)`, [j.ai_job_id]);
    await sql.query(`select public.fetch_revoke_job($1)`, [j.id]);
    await sql.query(`update public.agent_sessions set state = 'idle', updated_at = now() where id = $1 and state = 'running'`, [j.session_id]);
    return true;
  }
  if (note) {
    const text = JSON.stringify(note);
    await sql.query(`insert into public.agent_session_events (session_id, job_id, kind, payload) values ($1, $2, 'handover-note', $3::text::jsonb)`,
      [j.session_id, j.id, text.length > 60_000 ? JSON.stringify({ ...note, result: String(note["result"] ?? "").slice(0, 50_000) }) : text]);
  }
  if (j.ai_job_id) await sql.query(`select public.gateway_revoke_job($1::uuid)`, [j.ai_job_id]);
  await sql.query(`select public.fetch_revoke_job($1)`, [j.id]);
  await sql.query(
    `update public.agent_jobs set status = $2, summary = $3, ended_at = now(), gateway_key_sealed = null, fetch_key_sealed = null, job_secret_hash = null where id = $1`,
    [j.id, status, summary.slice(0, 4000)]);
  await sql.query(`update public.agent_sessions set state = 'idle', updated_at = now() where id = $1 and state = 'running'`, [j.session_id]);
  return true;
}

/**
 * How long after a job ends its hold is released (the gateway's longest call is 10 minutes): the credit page says the
 * unused part comes back "within about" this many minutes (G9 critic 4).
 */
export const SETTLE_AFTER_MINUTES = 11;

/**
 * A conversation's hold comes back this soon after its job ended (blind check 2026-12-08, §22: ended conversations held
 * 200 credits each for 11 more minutes, read as "still running"). Its job ends only after its cleanup killed every
 * process of the course user (the harness with them), so no call of it can still be starting; a call cut off by that
 * kill is a Stop to the gateway (G-1), charged within seconds (its count ≤ 3 s, its usage write ≤ 10 s). A charge that
 * still lands after the release is charged in full as an overrun (ledger_capture), never lost. A job whose cleanup
 * failed (`cleanup_pending`) keeps the 11 minutes.
 */
export const CONVERSATION_SETTLE_SECONDS = 60;

/** Release the holds of ended jobs once no call can still be running (the gateway's longest call is 10 minutes). */
async function settle(c: OrchestratorConfig): Promise<void> {
  const { sql } = c;
  const due = await sql.query<{ id: string; ai_job_id: string | null }>(
    `select id, ai_job_id::text from public.agent_jobs
      where status in ('done', 'failed', 'cancelled') and settled_at is null
        and (ended_at < now() - interval '${SETTLE_AFTER_MINUTES} minutes'
             or (kind = 'conversation' and not cleanup_pending and ended_at < now() - make_interval(secs => ${CONVERSATION_SETTLE_SECONDS})))
      order by ended_at limit 20`);
  for (const j of due.rows) {
    if (j.ai_job_id) {
      // What the meter recorded and the ledger hasn't charged yet (the gateway's charge failed and waits for the worker's
      // retry) is charged to the hold first, so the release gives back only what wasn't used (never a later overrun).
      await chargeMetered(c, j.ai_job_id);
      await sql.query(`update public.ai_jobs set status = 'done' where id = $1::uuid and status = 'running'`, [j.ai_job_id]);
      await sql.query(`select public.ledger_release($1::uuid) where exists (select 1 from public.holds where job_id = $1::uuid and status = 'open')`, [j.ai_job_id]);
    }
    // What the job used is what the meter recorded for it (gateway_usage, one row per AI call), whatever ended it.
    await sql.query(`update public.agent_jobs set settled_at = now(), spent_credits = ${METERED_SQL} where id = $1`, [j.id]);
  }
}

/** A job's metered use (alias `agent_jobs`): the sum of its AI calls' credits as the gateway recorded them. */
const METERED_SQL = `coalesce((select sum(u.credits) from public.gateway_usage u where u.job_id = agent_jobs.ai_job_id), 0)`;

/** Charge a job's recorded, uncharged calls now (idempotent per call, as the gateway's own charge and the retry). */
async function chargeMetered(c: OrchestratorConfig, aiJob: string): Promise<void> {
  const { rows } = await c.sql.query<{ call_id: string; credits: string }>(
    `select call_id, credits::text from public.gateway_usage where job_id = $1::uuid and not captured order by created_at`, [aiJob]);
  for (const u of rows) {
    try {
      await c.sql.query(`select public.ledger_capture($1::uuid, $2, $3::numeric)`, [aiJob, u.call_id, u.credits]);
      await c.sql.query(`update public.gateway_usage set captured = true where job_id = $1::uuid and call_id = $2`, [aiJob, u.call_id]);
    } catch (e) {
      c.log?.(`settle: charging call ${u.call_id} of ${aiJob}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/**
 * Where a waiting job may start (live 2026-11-30): its session isn't bound to a box, is bound to this one, or is bound
 * to a box that is retired or unknown (a session never stays bound to a box that will never take its work: it is
 * rebound here when its next job starts). `a`: the sessions' alias; `$1`: this box.
 */
export const PLACEABLE_HERE = (a: string) => `(${a}.sandbox_ref is null or ${a}.sandbox_ref = $1 or not exists (select 1 from public.agent_sandboxes ob where ob.ref = ${a}.sandbox_ref and ob.retired_at is null))`;

/**
 * When a job should be done (`ALEMBIC_JOB_DEADLINE`): its recorded start plus `limitMinutes` (a task's own limit; a
 * conversation's warm limit and one turn, under the longest single job) less `JOB_DEADLINE_MARGIN_MINUTES`, ISO 8601
 * UTC to the second, from the database's clock. A start later moved on by a rest only makes the job's real end later,
 * so the deadline it was told stays safe.
 */
export async function jobDeadline(sql: SqlClient, jobId: string, limitMinutes: number): Promise<string> {
  const { rows } = await sql.query<{ d: string }>(
    `select to_char((started_at + make_interval(secs => $2::double precision * 60)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as d from public.agent_jobs where id = $1`,
    [jobId, Math.max(0, limitMinutes - JOB_DEADLINE_MARGIN_MINUTES)],
  );
  const d = rows[0]?.d;
  if (!d) throw new Error(`job ${jobId}: no start to count its deadline from`);
  return d;
}

/** Claim and start one waiting job, if the sandbox has room. */
async function startOne(c: OrchestratorConfig): Promise<string | null> {
  const { sql, sandbox } = c;
  // The time limit runs from the start, not from the wait in the queue (attack round M1).
  const claimed = await sql.query<JobRow & { queued: string; tools: string[] | null }>(
    `with room as (
       select b.max_jobs - (select count(*) from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
                             where j.status = 'running' and s.sandbox_ref = b.ref) as free
         from public.agent_sandboxes b where b.ref = $1 and b.retired_at is null)
     , claimed as (
     update public.agent_jobs j set status = 'running', started_at = now()
       from (select j2.id, j2.started_at as queued, s2.sandbox_ref as was_ref from public.agent_jobs j2 join public.agent_sessions s2 on s2.id = j2.session_id
              where j2.status = 'starting' and (s2.sandbox_ref is null or s2.sandbox_ref = $1 or not exists (select 1 from public.agent_sandboxes ob where ob.ref = s2.sandbox_ref and ob.retired_at is null))
                and s2.state not like 'paused%'
                and (select free from room) > 0
              -- A conversation nobody has written in yet (the panel's pre-warm) never takes the box while other work
              -- waits for it (phase 4 attack round M2): it goes after every request and every conversation with a message.
              order by (j2.kind = 'conversation' and not exists (select 1 from public.agent_turns t where t.conversation_id = j2.conversation_id)), j2.started_at
              limit 1 for update of j2 skip locked) old
      where j.id = old.id
      returning j.id, j.session_id, j.package_id, j.invoker_id::text, j.task, j.budget_credits::text, j.payer, j.started_at::text, j.ai_job_id::text, j.course_user, j.tools, j.kind, j.conversation_id, old.queued::text as queued, old.was_ref)
     -- The session's sandbox is set in the same statement: a crash can't leave a claim recovery doesn't see (round 2, M1).
     , sess as (update public.agent_sessions s set sandbox_ref = $1, updated_at = now(),
                        state = case when s.state like 'paused%' then s.state else 'running' end
                 from claimed where s.id = claimed.session_id returning s.id)
     select * from claimed`,
    [sandbox.ref],
  );
  const j = claimed.rows[0] as (typeof claimed.rows)[number] & { was_ref?: string | null };
  if (!j) return null;
  if (j.was_ref && j.was_ref !== sandbox.ref) {
    // Its course was last on a box that is retired (or gone): moved here, and said so (never a silent wait).
    c.log?.(`agent job ${j.id}: its course's session was bound to ${j.was_ref} (retired or unknown); moved to ${sandbox.ref}`);
    await sql.query(`insert into public.agent_session_events (session_id, job_id, kind, payload) values ($1, $2, 'progress', '{"text":"The assistant moved to a new computer; your request starts there."}'::jsonb)`, [j.session_id, j.id]);
  }
  const conversation = j.kind === "conversation" && j.conversation_id ? j.conversation_id : null;
  // A conversation warms up from here (§2.1): the box is its own until it ends.
  if (conversation) await sql.query(`update public.agent_conversations set state = 'warming' where id = $1 and state <> 'ended'`, [conversation]);
  try {
    if (j.payer !== "invoker") throw Object.assign(new Error("automatic jobs paid by the course come later"), { plain: PLAIN.start });
    const role = (await sql.query<{ r: string | null }>(`select public.course_role_of($1, $2::uuid) as r`, [j.package_id, j.invoker_id])).rows[0]?.r;
    if (role !== "owner" && role !== "deputy" && role !== "co-author") throw Object.assign(new Error("the asker is no longer an editor"), { plain: PLAIN.removed });
    // The course's own type (its recorded settings; none: the default type): its release and fetch rules. A type this
    // Alembic doesn't carry stops the job before anything is held (extension-seams-v3 §6).
    const typeKey = siteTypeKeyOf((await sql.query<{ type: string | null }>(`select manifest->>'type' as type from public.packages where id = $1`, [j.package_id])).rows[0]);
    if (!SITE_TYPES.has(typeKey)) { const u = new UnknownCourseType(typeKey); throw Object.assign(new Error(u.message), { plain: u.plain }); }
    // The sandbox first (its course user and rules; idempotent): a resting sandbox is found before any credit is held.
    const user0 = courseUser(j.package_id);
    const prep = await sandbox.exec({ cmd: prepareScript(user0, c.host), timeoutSeconds: 480 });
    if (prep.exitCode !== 0) throw new Error(`prepare: ${prep.stderr.slice(-300)}`);
    const installed = parseHarnessInstall(prep.stdout);
    if (installed === "ok" || installed === "failed") c.log?.(`sandbox ${sandbox.ref}: installing the pinned harness ${ASSISTANT_HARNESS_VERSION}: ${installed}`);
    // The harness's version, pinned in packages/ai-assist (G-3): recorded for every job; a conversation (the stream-json
    // protocol phase 0 verified) refuses a version that isn't the pin, and the operators hear of it.
    const hv = parseHarnessVersion((await sandbox.exec({ cmd: harnessVersionScript(), timeoutSeconds: 60 })).stdout);
    await sql.query(`update public.agent_sessions set harness = 'claude-code', harness_version = $2 where id = $1`, [j.session_id, hv]);
    if (conversation && !harnessVersionOk(hv, ASSISTANT_HARNESS_VERSION)) {
      await sql.query(`select public.setup_problem_record('assistant_harness', $1)`, [`the sandbox ${sandbox.ref} has Claude Code ${hv ?? "(none)"}, pinned ${ASSISTANT_HARNESS_VERSION}`]).catch(() => {});
      throw Object.assign(new Error(`harness ${hv ?? "none"} is not the pinned ${ASSISTANT_HARNESS_VERSION}`), { plain: PLAIN.harness });
    }
    if (conversation) await sql.query(`select public.setup_problem_resolve('assistant_harness')`).catch(() => {});
    const acct = (await sql.query<{ a: string }>(`select public.ledger_user_account($1::uuid)::text as a`, [j.invoker_id])).rows[0]!.a;
    const ai = (await sql.query<{ id: string }>(
      `insert into public.ai_jobs (package_id, payer_account_id, invoker_id, kind) values ($1, $2::uuid, $3::uuid, 'request') returning id::text`,
      [j.package_id, acct, j.invoker_id])).rows[0]!.id;
    const user = courseUser(j.package_id);
    // The time limit it starts with stays its own (the operator may change the setting while it runs).
    const minutes = c.maxMinutes ?? 30;
    await sql.query(`update public.agent_jobs set ai_job_id = $2::uuid, course_user = $3, max_minutes = $4 where id = $1`, [j.id, ai, user, minutes]);
    j.ai_job_id = ai;
    // One ceiling for every job (owner 2026-12-01): a job queued before the operator lowered it holds no more than it.
    const ceiling = await jobCeiling(sql, (m) => c.log?.(m));
    if (Number(j.budget_credits) > ceiling) {
      j.budget_credits = String(ceiling);
      await sql.query(`update public.agent_jobs set budget_credits = $2 where id = $1`, [j.id, ceiling]);
      if (conversation) await sql.query(`update public.agent_conversations set budget_credits = least(budget_credits, $2) where id = $1`, [conversation, ceiling]);
    }
    await sql.query(`select public.ledger_hold($1::uuid, $2::uuid, $3::numeric)`, [j.invoker_id, ai, j.budget_credits]);
    const key = c.keys[0]!;
    const keyMinutes = conversation ? conversationKeyMinutes(minutes) : minutes + 10;
    const gw = await mintGatewayKey(sql, ai, c.models, keyMinutes);
    const secret = randomBytes(32).toString("base64url");
    await sql.query(`update public.agent_jobs set gateway_key_sealed = $2, signing_kid = $3, job_secret_hash = $4 where id = $1`,
      [j.id, sealForJob(gw, j.id, key), key.kid, createHash("sha256").update(secret).digest("hex")]);
    // The job's grant (agent_jobs.tools, recorded when it was queued; extension-seams-v3 §5): the commands it is told
    // about and may run. Every command is today's grant (guide and allowedTools as before).
    const cmds = agentCommandsFor(j.tools ?? null);
    // The job's fetch key (C6), only when the grant includes `fetch` (audit round 1 M2): its policy assembled from
    // data now, sealed for the server like the gateway key.
    if (cmds.some((x) => x.id === "fetch")) {
      const policy = await fetchPolicyForJob(sql, { packageId: j.package_id, invokerId: j.invoker_id, siteTypeKey: typeKey, alembicHost: c.host, ...(c.fetchLimits ? { limits: c.fetchLimits } : {}) });
      const fk = await mintFetchKey(sql, j.id, policy, keyMinutes);
      await sql.query(`update public.agent_jobs set fetch_key_sealed = $2 where id = $1`, [j.id, sealForJob(fk, fetchSealId(j.id), key)]);
    }
    // The task arrives on stdin; the script reads it into the user's task file (never on a command line).
    // The course type's own release, if it has one (agent-runtime §20).
    const release = assistantReleaseFor(typeKey, c.assistantPins);
    let script: string;
    if (conversation) {
      // The relay and the long-running harness (§4, §14.3): the model the person chose, no task on stdin (messages
      // come through the inbox), alive for the warm limit and one turn more.
      const careful = (await sql.query<{ careful: boolean }>(`select careful from public.agent_conversations where id = $1`, [conversation])).rows[0]?.careful === true;
      const L = conversationLimitsUnder(minutes);
      const deadline = await jobDeadline(sql, j.id, L.warmMinutes + L.turnMinutes);
      // The course's cache on this box (§3.1): the commit last recorded for this course user, if any (the box checks it's there).
      const cached = (await sql.query<{ c: string | null }>(`select cache_commits->>$2 as c from public.agent_sandboxes where ref = $1`, [sandbox.ref, user])).rows[0]?.c ?? null;
      script = conversationLaunchScript(user, j.id, { model: modelFor(careful ? "strong" : "default"), release, cmds, warmMinutes: L.warmMinutes + L.turnMinutes, deadline, cache: cached && /^[0-9a-f]{40}$/.test(cached) ? cached : null });
    } else {
      script = launchScript(user, j.id, minutes, release, cmds, await jobDeadline(sql, j.id, minutes));
    }
    // A conversation's launch also makes its working copy (a full pull when the cache can't serve: minutes for a large course).
    const run = await sandbox.exec({ cmd: `export ALEMBIC_HOST_URL=${q(c.host)}\n${script}`, stdin: conversation ? `${secret}\n` : `${secret}\n${j.task}`, timeoutSeconds: conversation ? 900 : release ? 420 : 120 });
    if (run.exitCode !== 0 || !run.stdout.includes("started")) throw new Error(`launch: ${run.stderr.slice(-300)}`);
    if (conversation) {
      const cacheNow = parseCacheLine(run.stdout);
      if (cacheNow) await sql.query(`update public.agent_sandboxes set cache_commits = cache_commits || jsonb_build_object($2::text, $3::text) where ref = $1`, [sandbox.ref, user, cacheNow]);
    }
    await sql.query(`insert into public.agent_session_events (session_id, job_id, kind, payload) values ($1, $2, 'progress', '{"text":"The assistant started."}'::jsonb)`, [j.session_id, j.id]);
    c.log?.(`agent job ${j.id} started for ${j.package_id}`);
    return j.id;
  } catch (e) {
    if (e instanceof SandboxResting) {
      // Not started, not failed: back to waiting, nothing held (the pass records the rest and tells the person).
      await unclaim(c, j);
      throw e;
    }
    const why = e instanceof Error ? e.message : String(e);
    c.log?.(`agent job ${j.id} failed to start: ${why}`);
    const plain = (e as { plain?: string }).plain ?? (/credit|balance/i.test(why) ? PLAIN.credit : PLAIN.start);
    // Whatever the launch may have started ends too (round 2, L5); a cleanup that failed is tried again later (L1).
    const clean = await cleanUp(c, j.id, courseUser(j.package_id), { home: false }).catch(() => false);
    await finishJob(c, j, "failed", plain);
    if (!clean) await sql.query(`update public.agent_jobs set cleanup_pending = true, course_user = coalesce(course_user, $2) where id = $1`, [j.id, courseUser(j.package_id)]);
    return null;
  }
}

/** A job claimed while the sandbox turned out to be resting: waiting again, its hold (if any) released, its key revoked. */
async function unclaim(c: OrchestratorConfig, j: Pick<JobRow, "id" | "session_id" | "ai_job_id"> & { queued: string }): Promise<void> {
  const { sql } = c;
  if (j.ai_job_id) {
    await sql.query(`select public.gateway_revoke_job($1::uuid)`, [j.ai_job_id]);
    await sql.query(`select public.ledger_release($1::uuid) where exists (select 1 from public.holds where job_id = $1::uuid and status = 'open')`, [j.ai_job_id]);
    await sql.query(`update public.ai_jobs set status = 'done' where id = $1::uuid and status = 'running'`, [j.ai_job_id]);
  }
  await sql.query(`select public.fetch_revoke_job($1)`, [j.id]);
  await sql.query(
    `update public.agent_jobs set status = 'starting', started_at = $2::timestamptz, ai_job_id = null, course_user = null, gateway_key_sealed = null, fetch_key_sealed = null, signing_kid = null, job_secret_hash = null
      where id = $1 and status = 'running'`, [j.id, j.queued]); // its place in the queue and its wait so far kept
  await sql.query(`update public.agent_sessions set state = 'idle', updated_at = now() where id = $1 and state = 'running'`, [j.session_id]);
  await sql.query(`update public.agent_conversations set state = 'waiting' where job_id = $1 and state <> 'ended'`, [j.id]);
}

/** Look at the jobs of this sandbox: settle stopped ones, record finished ones, stop overdue or orphaned ones. */
async function checkRunning(c: OrchestratorConfig): Promise<number> {
  const { sql, sandbox } = c;
  const running = await sql.query<JobRow & { minutes: number; status: string; role: string | null }>(
    `select j.id, j.session_id, j.package_id, j.ai_job_id::text, j.course_user, j.status, j.kind, j.conversation_id, j.max_minutes, extract(epoch from now() - j.started_at) / 60 as minutes,
            public.course_role_of(j.package_id, j.invoker_id) as role
       from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
      where (s.sandbox_ref = $1 or s.sandbox_ref is null) and (j.status = 'running' or (j.status = 'cancelled' and j.ended_at is null))`,
    [sandbox.ref],
  );
  let finished = 0;
  // Someone waiting for the box shortens a conversation's idle window and warm limit (owner, Q1).
  const waiting = running.rows.some((r) => r.kind === "conversation") ? await someoneWaiting(sql, sandbox.ref) : false;
  for (const j of running.rows) {
    // A claim that never got its sandbox user (a crash or a database error mid-start): failed after 5 minutes, so it
    // never holds the sandbox for every course (attack round H3).
    if (!j.course_user) {
      if (j.status === "cancelled" || Number(j.minutes) > 5) { await finishJob(c, j, j.status === "cancelled" ? "cancelled" : "failed", j.status === "cancelled" ? PLAIN.stopped : PLAIN.lost); finished++; }
      continue;
    }
    const end = async (status: "done" | "failed" | "cancelled", summary: string, note?: Record<string, unknown>, why?: EndReason) => {
      // Nothing outlives its job (H1): its processes, schedules, temporary files and home (round 3, M1).
      const clean = await cleanUp(c, j.id, j.course_user!);
      await finishJob(c, j, status, summary, note, undefined, why);
      // A cleanup that failed (a process that wouldn't die, a home that wouldn't go) is tried again at every pass until
      // it succeeds (phase 4 attack round L1): never forgotten, never cleared before it worked.
      if (!clean) await sql.query(`update public.agent_jobs set cleanup_pending = true where id = $1`, [j.id]);
      finished++;
    };
    try {
    if (j.status === "cancelled") { await end("cancelled", j.kind === "conversation" ? PLAIN.conversationEnded : PLAIN.stopped); continue; }
    if (j.role !== "owner" && j.role !== "deputy" && j.role !== "co-author") { await end("cancelled", PLAIN.removed); continue; }
    if (j.kind === "conversation") {
      // A conversation's own clocks (§2.1): its turns' limits, then idle, warm limit, a hand-out, a start that never
      // finished warming. Its relay's end is its exit code, below.
      await overdueTurns(sql, j.id, j.max_minutes ?? undefined);
      const due = await conversationDue(sql, j.id, waiting, j.max_minutes ?? undefined);
      if (due) { await end("done", PLAIN.conversationEnded, undefined, due.reason); continue; }
      const warming = (await sql.query<{ n: number }>(`select count(*)::int as n from public.agent_conversations where job_id = $1 and state = 'warming'`, [j.id])).rows[0]?.n ?? 0;
      if (warming > 0 && Number(j.minutes) > WARMING_MINUTES) { await end("failed", PLAIN.start, undefined, "start"); continue; }
    } else if (Number(j.minutes) > limitOf(c, j) + 5) {
      // Past its time limit, a job ends whatever its files say (round 2, H1: a file that never reads can't keep it alive).
      await end("failed", PLAIN.overdue); continue;
    }
    const dir = j.kind === "conversation" ? `/home/${j.course_user}/conv/${j.id}` : `/home/${j.course_user}/jobs/${j.id}`;
    // Only regular files, read with a time limit, as the user (never through a link, a pipe or a device).
    const read = (f: string, how: string) => `timeout 10 sudo -u ${j.course_user} sh -c '[ -f ${dir}/${f} ] && [ ! -L ${dir}/${f} ] && ${how} ${dir}/${f} < /dev/null' 2>/dev/null`;
    const look = await sandbox.exec({ cmd: `echo BEGIN; ${read("exit.code", "head -c 16")} || echo running; echo ---; ${read("result.json", "head -c 200000")}; echo; echo ---; ${read(j.kind === "conversation" ? "relay.log" : "harness.err", "tail -c 2000")}; echo; echo END`, timeoutSeconds: 60 });
    // A check that didn't come back whole tells nothing (attack round L8): look again next pass.
    if (look.exitCode !== 0 || !look.stdout.startsWith("BEGIN\n") || !look.stdout.trimEnd().endsWith("END")) continue;
    const [code, result, err] = look.stdout.slice(6).split("\n---\n");
    if ((code ?? "").trim() === "running") continue;
    // A conversation's relay ended on its own (crashed, or its own time limit): the conversation ends with it.
    if (j.kind === "conversation") { c.log?.(`conversation job ${j.id} ended: relay exit ${(code ?? "").trim()} ${(err ?? "").slice(-300)}`); await end("failed", PLAIN.conversationCrashed, undefined, "failed"); continue; }
    let parsed: { result?: string; is_error?: boolean; num_turns?: number; subtype?: string } = {};
    try { parsed = JSON.parse((result ?? "").trim() || "{}"); } catch { /* the harness wrote no result */ }
    const ok = (code ?? "").trim() === "0" && parsed.is_error !== true && typeof parsed.result === "string";
    if (!ok) c.log?.(`agent job ${j.id} failed: exit ${(code ?? "").trim()} ${JSON.stringify({ subtype: parsed.subtype ?? null, result: (parsed.result ?? "").slice(0, 300), turns: parsed.num_turns ?? null })} ${(err ?? "").slice(-300)}`);
    await end(ok ? "done" : "failed", ok ? parsed.result!.slice(0, 4000) : PLAIN.failed, { result: ok ? parsed.result : null, turns: parsed.num_turns ?? null });
    c.log?.(`agent job ${j.id} ${ok ? "done" : "failed"}`);
    } catch (e) {
      // A resting sandbox is no job's failure: the pass stops and waits (it tries again when the sandbox may wake).
      if (e instanceof SandboxResting) throw e;
      // One job's sandbox trouble never stops the pass for the others (round 2, H1).
      c.log?.(`agent job ${j.id}: check failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return finished;
}

/** One worker acts on a sandbox at a time (attack round L1): a 15-minute lease (longer than a pass), renewed each pass; a worker that dies frees it when it runs out. */
async function lease(c: OrchestratorConfig): Promise<boolean> {
  if (!c.holder) throw new Error("the orchestrator needs this worker's own name (holder)");
  const holder = c.holder;
  const r = await c.sql.query<{ ref: string }>(
    `update public.agent_sandboxes set lease_holder = $2, lease_until = now() + interval '15 minutes'
      where ref = $1 and (lease_until is null or lease_until < now() or lease_holder = $2) returning ref`,
    [c.sandbox.ref, holder]);
  return r.rows.length > 0;
}

/**
 * Give back this worker's sandbox leases when it stops in order (a deploy): the next worker acts at once instead of
 * waiting out the 15 minutes. A worker that dies without stopping still frees them when they run out.
 */
export async function releaseAgentLeases(sql: SqlClient, holder: string): Promise<number> {
  const r = await sql.query<{ ref: string }>(
    `update public.agent_sandboxes set lease_holder = null, lease_until = null where lease_holder = $1 returning ref`, [holder]);
  return r.rows.length;
}

type Rest = { until: Date | null; startedAt: Date | null; since: Date | null; attempts: number };

async function restOf(c: OrchestratorConfig): Promise<Rest> {
  const { rows } = await c.sql.query<{ until: string | null; started: string | null; since: string | null; attempts: number }>(
    `select resting_until::text as until, rest_started_at::text as started, rest_since::text as since, rest_attempts as attempts from public.agent_sandboxes where ref = $1`, [c.sandbox.ref]);
  const r = rows[0];
  const d = (x: string | null | undefined) => (x ? new Date(x) : null);
  return { until: d(r?.until), startedAt: d(r?.started), since: d(r?.since), attempts: r?.attempts ?? 0 };
}

/** The rest is over (the sandbox answered, or nothing was there to try it): its tries never count against a later one (M3). */
async function clearRest(c: OrchestratorConfig): Promise<void> {
  await c.sql.query(`update public.agent_sandboxes set resting_until = null, rest_started_at = null, rest_since = null, rest_attempts = 0 where ref = $1`, [c.sandbox.ref]);
}

/**
 * A running job's key lifetime in SQL (alias `j`; `$2`: the limit in force, for jobs started before 0110): its own limit
 * + 10 minutes; a conversation's warm limit and one turn, each capped by its recorded limit, + 10 (as minted).
 */
const CAP_SQL = `case when j.kind = 'conversation'
  then least(${CONVERSATION_LIMITS.warmMinutes}, coalesce(j.max_minutes, ${CONVERSATION_LIMITS.warmMinutes})) + least(${CONVERSATION_LIMITS.turnMinutes}, coalesce(j.max_minutes, ${CONVERSATION_LIMITS.turnMinutes})) + 10
  else coalesce(j.max_minutes, $2::int) + 10 end`;

/** Running jobs' time limits move on by the rest so far (their clocks didn't run while the sandbox rested). */
async function shiftClocks(c: OrchestratorConfig): Promise<void> {
  // Their AI keys too, by the same rest, never past the job's own limit from its moved start (+10 minutes, as minted;
  // audit M4). The spend caps are the hold's and don't change.
  await c.sql.query(
    `with b as (select rest_started_at as t from public.agent_sandboxes where ref = $1 and rest_started_at is not null),
          u as (select j.ai_job_id, j.started_at + (now() - b.t) as ns, ${CAP_SQL} as cap
                  from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id, b
                 where s.sandbox_ref = $1 and j.status = 'running' and j.ai_job_id is not null)
     update public.gateway_keys k set expires_at = least(k.expires_at + (now() - b.t), u.ns + make_interval(mins => u.cap))
       from u, b where k.job_id = u.ai_job_id and k.revoked_at is null`, [c.sandbox.ref, c.maxMinutes ?? 30]);
  // The fetch keys the same way (C6).
  await c.sql.query(
    `with b as (select rest_started_at as t from public.agent_sandboxes where ref = $1 and rest_started_at is not null),
          u as (select j.id, j.started_at + (now() - b.t) as ns, ${CAP_SQL} as cap
                  from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id, b
                 where s.sandbox_ref = $1 and j.status = 'running')
     update public.fetch_keys k set expires_at = least(k.expires_at + (now() - b.t), u.ns + make_interval(mins => u.cap))
       from u, b where k.job_id = u.id and k.revoked_at is null`, [c.sandbox.ref, c.maxMinutes ?? 30]);
  await c.sql.query(
    `with b as (select rest_started_at as t from public.agent_sandboxes where ref = $1 and rest_started_at is not null)
     update public.agent_jobs j set started_at = j.started_at + (now() - b.t)
       from b, public.agent_sessions s
      where s.id = j.session_id and s.sandbox_ref = $1 and j.status = 'running'`, [c.sandbox.ref]);
  // A conversation's idle clocks wait too, and it is ready (or working) again (§2.1 "resting: the clocks wait").
  await c.sql.query(
    `with b as (select rest_started_at as t from public.agent_sandboxes where ref = $1 and rest_started_at is not null)
     update public.agent_conversations cv set last_turn_at = cv.last_turn_at + (now() - b.t), ready_at = cv.ready_at + (now() - b.t),
            panel_seen_at = cv.panel_seen_at + (now() - b.t),
            state = case when cv.state <> 'resting' then cv.state
                         when exists (select 1 from public.agent_turns t where t.conversation_id = cv.id and t.status = 'working') then 'working'
                         when cv.ready_at is null then 'warming' else 'ready' end
       from b, public.agent_jobs j, public.agent_sessions s
      where cv.job_id = j.id and s.id = j.session_id and s.sandbox_ref = $1 and j.status = 'running' and cv.state <> 'ended'`, [c.sandbox.ref]);
  await c.sql.query(`update public.agent_sandboxes set rest_started_at = null where ref = $1`, [c.sandbox.ref]);
}

/** The sandbox is resting: when to try again (its own wake time first, then a growing pause), and since when. */
async function markResting(c: OrchestratorConfig, e: SandboxResting): Promise<Rest> {
  const prev = await restOf(c);
  // A rest whose wake time is long past is over: a new one counts its tries from 1 again (audit M3).
  const ongoing = prev.until !== null && Date.now() - prev.until.getTime() < REST_LIMITS.waitMs;
  const attempts = ongoing ? prev.attempts + 1 : 1;
  const wait = restBackoffSeconds(attempts, e.until !== null);
  const next = new Date(Math.max(e.until?.getTime() ?? 0, Date.now() + wait * 1000));
  await c.sql.query(
    `update public.agent_sandboxes set resting_until = $2::timestamptz, rest_attempts = $3, rest_started_at = coalesce(rest_started_at, now()),
            rest_since = case when $4 then coalesce(rest_since, now()) else now() end where ref = $1`,
    [c.sandbox.ref, next.toISOString(), attempts, ongoing]);
  c.log?.(`sandbox ${c.sandbox.ref} resting until ${next.toISOString()} (try ${attempts}): ${e.message}`);
  return { until: next, startedAt: prev.startedAt ?? new Date(), since: ongoing ? (prev.since ?? new Date()) : new Date(), attempts };
}

/** "7:58 AM" in the person's own time zone when Alembic knows it; else "in about N minutes". */
async function whenFor(c: OrchestratorConfig, userId: string | null, until: Date | null): Promise<{ at: string } | { inMinutes: number } | null> {
  if (!until) return null;
  if (userId) {
    const { rows } = await c.sql.query<{ tz: string }>(`select time_zone as tz from public.push_subscriptions where user_id = $1::uuid order by created_at desc limit 1`, [userId]).catch(() => ({ rows: [] as Array<{ tz: string }> }));
    const tz = rows[0]?.tz;
    if (tz && tz !== "UTC") {
      try {
        const far = until.getTime() - Date.now() > 20 * 60 * 60_000;
        return { at: until.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz, ...(far ? { weekday: "long" } : {}) }) };
      } catch { /* an unknown zone: minutes */ }
    }
  }
  return { inMinutes: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000)) };
}

/** What the person reads while their request waits for the resting sandbox (plain, once per wake time). */
export function restMessage(when: { at: string } | { inMinutes: number } | null, running: boolean): string {
  const then = running ? "your request goes on then, and its time limit waits too." : "your request starts then. Nothing is charged while it waits.";
  if (when && "at" in when) return `The assistant's computer is resting until ${when.at}; ${then}`;
  if (when) return `The assistant's computer is resting; your request ${running ? "goes on" : "starts"} in about ${when.inMinutes} ${when.inMinutes === 1 ? "minute" : "minutes"}. ${running ? "Its time limit waits too." : "Nothing is charged while it waits."}`;
  return `The assistant's computer is resting; your request ${running ? "goes on" : "starts"} as soon as it is back. ${running ? "Its time limit waits too." : "Nothing is charged while it waits."}`;
}

/**
 * While the sandbox rests: nothing is sent to it. Each waiting or running job hears once per wake time when it goes
 * on; a waiting request that would wait past the bound (or meets the sandbox still resting too many times) ends as
 * "couldn't start", with nothing charged; a running one after too many tries ends as stopped.
 */
async function whileResting(c: OrchestratorConfig, rest: Rest): Promise<number> {
  const { sql } = c;
  let ended = 0;
  // Stopped during the rest: ended now, with no call to the sandbox; its processes and files go when it answers (M2).
  const stopped = await sql.query<{ id: string; session_id: string; ai_job_id: string | null }>(
    `select j.id, j.session_id, j.ai_job_id::text from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
      where j.status = 'cancelled' and j.ended_at is null and (s.sandbox_ref = $1 or s.sandbox_ref is null)`, [c.sandbox.ref]);
  for (const j of stopped.rows) if (await finishJob(c, j, "cancelled", PLAIN.stopped, undefined, { from: "cancelled", cleanupLater: true })) ended++;
  const { rows } = await sql.query<{ id: string; session_id: string; ai_job_id: string | null; invoker_id: string | null; status: string; queued: string }>(
    `select j.id, j.session_id, j.ai_job_id::text, j.invoker_id::text, j.status, j.started_at::text as queued
       from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
      where ((j.status = 'starting' and (s.sandbox_ref is null or s.sandbox_ref = $1 or not exists (select 1 from public.agent_sandboxes ob where ob.ref = s.sandbox_ref and ob.retired_at is null)) and s.state not like 'paused%')
          or (j.status = 'running' and s.sandbox_ref = $1))`, [c.sandbox.ref]);
  // A running conversation rests with its box (§2.1): nothing charged, its clocks wait (shiftClocks moves them on).
  await sql.query(
    `update public.agent_conversations cv set state = 'resting' from public.agent_jobs j, public.agent_sessions s
      where cv.job_id = j.id and s.id = j.session_id and s.sandbox_ref = $1 and j.status = 'running' and cv.state in ('warming', 'ready', 'working')`, [c.sandbox.ref]);
  // The bounds count from when this rest began for the request (its normal wait in the queue isn't the rest's; L2).
  const restBegan = (rest.since ?? rest.startedAt ?? new Date()).getTime();
  for (const j of rows) {
    const running = j.status === "running";
    const from = running ? restBegan : Math.max(new Date(j.queued).getTime(), restBegan);
    const tooLong = rest.attempts > REST_LIMITS.attempts
      || Date.now() - from > REST_LIMITS.waitMs
      // A waiting request that would only start past the bound ends now (a running one gets its try at the wake time,
      // which is never past the bound: the wake time is clamped).
      || (!running && (rest.until?.getTime() ?? Date.now()) - from > REST_LIMITS.waitMs);
    if (tooLong) {
      const done = await finishJob(c, j, "failed", running ? PLAIN.restedRunning : PLAIN.restedTooLong, undefined, { from: running ? "running" : "starting", cleanupLater: running });
      if (!done) continue;
      if (!running) await sql.query(`update public.agent_jobs set settled_at = now(), spent_credits = 0 where id = $1 and ai_job_id is null`, [j.id]);
      c.log?.(`agent job ${j.id} ended: the sandbox rested too long`);
      ended++;
      continue;
    }
    const key = rest.until?.toISOString() ?? "unknown";
    const told = await sql.query(`select 1 from public.agent_session_events where job_id = $1 and payload->>'restUntil' = $2 limit 1`, [j.id, key]);
    if (told.rows.length) continue;
    const text = restMessage(await whenFor(c, j.invoker_id, rest.until), running);
    await sql.query(`insert into public.agent_session_events (session_id, job_id, kind, payload) values ($1, $2, 'progress', $3::text::jsonb)`,
      [j.session_id, j.id, JSON.stringify({ text, restUntil: key })]);
  }
  // Credit of jobs that ended is released on time, rest or not (settle needs no sandbox; M2).
  await settle(c);
  return ended;
}

/** Jobs ended while the sandbox rested: their processes and files, now that it answers (never a course user in use). */
async function cleanUpAfterRest(c: OrchestratorConfig): Promise<void> {
  const { rows } = await c.sql.query<{ id: string; course_user: string }>(
    `select j.id, j.course_user from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
      where j.cleanup_pending and j.course_user is not null and s.sandbox_ref = $1
        and not exists (select 1 from public.agent_jobs r where r.course_user = j.course_user and r.status = 'running')`, [c.sandbox.ref]);
  for (const j of rows) {
    // Cleared only when the cleanup worked; else it stays pending, is logged, and is tried again at the next pass (L1).
    if (await cleanUp(c, j.id, j.course_user)) await c.sql.query(`update public.agent_jobs set cleanup_pending = false where id = $1`, [j.id]);
  }
}

/**
 * A course user's cleanup after its job (attack round H1: nothing outlives its job): its schedules and processes
 * (killScript fails while one survives), and its home unless `home: false`. Returns whether it worked; a failure is
 * logged with its words (phase 4 attack round L1: its exit code was ignored, and a failed cleanup left the ended job's
 * home behind unnoticed). A resting sandbox is thrown, as for any call (the pass waits).
 */
async function cleanUp(c: OrchestratorConfig, jobId: string, user: string, opts: { home?: boolean } = {}): Promise<boolean> {
  const r = await c.sandbox.exec({ cmd: `set -e\n${killScript(user)}${opts.home === false ? "" : `\nsudo find /home/${user} -mindepth 1 -delete`}`, timeoutSeconds: 60 });
  if (r.exitCode === 0) return true;
  c.log?.(`agent job ${jobId}: cleanup of ${user} failed (exit ${r.exitCode}): ${(r.stderr || r.stdout).slice(-300)}; tried again at the next pass`);
  return false;
}

/**
 * Jobs (and conversations) left running or stopping on a box that is now retired or unknown: no box will ever look at
 * them, so they end here, in plain words, with their keys revoked (their credit settles as usual). Nothing can be sent
 * to the old box; its course users' files go with it.
 */
async function endOrphans(c: OrchestratorConfig): Promise<number> {
  const { rows } = await c.sql.query<{ id: string; session_id: string; ai_job_id: string | null; status: string; ref: string }>(
    `select j.id, j.session_id, j.ai_job_id::text, j.status, s.sandbox_ref as ref from public.agent_jobs j join public.agent_sessions s on s.id = j.session_id
      where (j.status = 'running' or (j.status = 'cancelled' and j.ended_at is null)) and s.sandbox_ref is not null and s.sandbox_ref <> $1
        and not exists (select 1 from public.agent_sandboxes b where b.ref = s.sandbox_ref and b.retired_at is null)`, [c.sandbox.ref]);
  let n = 0;
  for (const j of rows) {
    const from = j.status === "cancelled" ? "cancelled" : "running";
    if (await finishJob(c, j, j.status === "cancelled" ? "cancelled" : "failed", j.status === "cancelled" ? PLAIN.stopped : PLAIN.retired, undefined, { from })) {
      c.log?.(`agent job ${j.id} ended: its box ${j.ref} is retired`);
      n++;
    }
  }
  return n;
}

/** One pass of the orchestrator. */
export async function orchestratorPass(c0: OrchestratorConfig): Promise<{ started: string | null; finished: number }> {
  if (!(await lease(c0))) return { started: null, finished: 0 };
  // The time limit in force (the operator's setting unless the caller fixes one), for jobs that start in this pass and
  // for those started before 0110 recorded theirs.
  const c: OrchestratorConfig = c0.maxMinutes !== undefined ? c0 : { ...c0, maxMinutes: await jobMinutes(c0.sql, (m) => c0.log?.(m)) };
  // Work stranded on a retired box ends, wherever this box stands (no call to any box).
  const orphans = await endOrphans(c);
  const rest = await restOf(c);
  // Resting: nothing is sent to the sandbox until it may wake (no tries every few seconds).
  if (rest.until && rest.until.getTime() > Date.now()) return { started: null, finished: await whileResting(c, rest) };
  // Its wake time has come: running jobs' clocks move on by the rest so far, then one try.
  if (rest.until) await shiftClocks(c);
  const cc = c;
  try {
    await cleanUpAfterRest(cc);
    const finished = await checkRunning(cc);
    await settle(cc);
    // Unkept drafts of conversations ended 7 days ago go (owner, Q7); never a sandbox call.
    await purgeUnkeptDrafts(cc.sql).catch((e: unknown) => cc.log?.(`unkept drafts: ${e instanceof Error ? e.message : String(e)}`));
    const started = await startOne(cc);
    // Answered, or nothing to try it with: the rest is over either way (a later rest starts its count afresh; M3).
    if (rest.until) await clearRest(c);
    return { started, finished: finished + orphans };
  } catch (e) {
    if (!(e instanceof SandboxResting)) throw e;
    const now = await markResting(c, e);
    return { started: null, finished: await whileResting(c, now) };
  }
}
