/**
 * The sandbox side of a conversation with the course assistant (assistant-sessions-v3 §4, §7, §14.2, §14.3): pure
 * string builders and parsers, no IO. The relay itself (`/usr/local/lib/alembic/relay.mjs`) is agent-relay.ts; the
 * working copy's sync, draft and revert are agent-sync.ts (phase 2).
 *
 * - the harness version check at prepare (G-3) against the pin in `@alembic/ai-assist`, and its install when missing
 *   or another version (phase 2);
 * - the conversation's working copy from the course's cache (`workingCopyScript`) and the guide's conversation part;
 * - the long-running harness's argv and quiet environment;
 * - the stream-json control lines the relay writes on the harness's stdin (a message, Stop, a model change);
 * - the conversation's launch (fresh home, no rc file, `relay.json` + `run.sh` written as the course user);
 * - the kill of the harness's process group(s) before a `--resume` restart.
 *
 * The security rules are agent-orchestrator.ts's (`launchScript`, `killScript`): root never writes through a path the
 * course user controls, everything in the home is written as the user, secrets arrive on stdin and live only in
 * mode-600 files (never a command line, never `relay.json`), and the home is fresh. Stop is never a signal.
 */
import { ASSISTANT_FAST_MODEL, ASSISTANT_HARNESS_PACKAGE, ASSISTANT_HARNESS_VERSION, ASSISTANT_MODELS } from "@alembic/ai-assist";
import { AGENT_COMMANDS, agentAllowedTools, agentGuide, type AgentCommand } from "./agent-commands";
import { deadlineEnvLine, killScript, RELEASE_GUIDE, releaseScript } from "./agent-orchestrator";

const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** A course user (`courseUser`) and a job id (0069's CHECK): checked before either reaches a script. */
const COURSE_USER = /^c[0-9a-f]{12}$/;
const JOB_ID = /^aj-[a-z0-9]{12}$/;
/** The harness's session id (a UUID), for `--resume`. */
export const HARNESS_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A control request's id (the relay's own: short, no spaces or quotes). */
export const CONTROL_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

function checkUser(user: string): void {
  if (!COURSE_USER.test(user)) throw new Error(`not a course user: ${JSON.stringify(user.slice(0, 40))}`);
}
function checkJob(job: string): void {
  if (!JOB_ID.test(job)) throw new Error(`not a job id: ${JSON.stringify(job.slice(0, 40))}`);
}
function checkModel(model: string): void {
  if (!ASSISTANT_MODELS.includes(model)) throw new Error(`not an assistant model: ${JSON.stringify(String(model).slice(0, 60))}`);
}

// ---------------------------------------------------------------------------------------------------------------
// The harness version (G-3)

/**
 * Run at prepare (by the box's login user, which has sudo): prints exactly one line, `HARNESS <version>` or
 * `HARNESS none`, from `claude --version` (`2.1.288 (Claude Code)`). Never fails the script it is part of (also under
 * `set -euo pipefail`), never waits more than 20 s, and the harness can't update itself or call home while answering.
 */
export function harnessVersionScript(): string {
  return `ALEMBIC_HV=$( (command -v claude >/dev/null 2>&1 && DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 timeout 20 claude --version </dev/null 2>/dev/null) | head -c 200 | head -n 1 | grep -oE '^[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,6}' || true)
echo "HARNESS \${ALEMBIC_HV:-none}"
unset ALEMBIC_HV`;
}

const VERSION_LINE = /^(?:HARNESS )?([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6})(?: \(Claude Code\))?$/;

/**
 * The harness's version from `harnessVersionScript`'s output (its `HARNESS` line, among prepare's other lines) or from
 * `claude --version` itself; null for `HARNESS none`, garbage or nothing. Bounded: only the first 8 KB and 64 lines are
 * looked at, and only lines of at most 120 characters.
 */
export function parseHarnessVersion(stdout: string): string | null {
  if (typeof stdout !== "string") return null;
  const lines = stdout.slice(0, 8192).split(/\r?\n/, 64).filter((l) => l.length <= 120).map((l) => l.trim()).filter((l) => l.length > 0);
  const tagged = lines.filter((l) => l.startsWith("HARNESS "));
  for (const l of tagged.length ? tagged : lines.slice(0, 1)) {
    const m = VERSION_LINE.exec(l);
    if (m) return m[1]!;
  }
  return null;
}

/** The box's harness is the pinned one (exactly; no version found is never ok). */
export function harnessVersionOk(found: string | null, pin: string = ASSISTANT_HARNESS_VERSION): boolean {
  return found !== null && found === pin;
}

const NPM_PACKAGE = /^(@[a-z0-9-]{1,64}\/)?[a-z0-9][a-z0-9._-]{0,127}$/;
const VERSION = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$/;

/**
 * Install the pinned harness when the box has none or another version (G-3, phase 2), run at prepare by the box's
 * login user (sudo) before `harnessVersionScript`. Exactly `<package>@<pin>` from the npm registry, globally (so
 * `claude` is in /usr/local/bin, on every course user's PATH), with no scripts of other packages' choosing beyond
 * npm's own, at most 5 minutes. Never fails prepare (background jobs go on with what they have): it prints
 * `HARNESS-INSTALL ok|failed|skipped <reason>`, and the version check after it is what refuses a conversation.
 */
export function harnessInstallScript(pin: string = ASSISTANT_HARNESS_VERSION, pkg: string = ASSISTANT_HARNESS_PACKAGE): string {
  if (!VERSION.test(pin)) throw new Error("not a harness version");
  if (!NPM_PACKAGE.test(pkg)) throw new Error("not an npm package name");
  // A failed install is tried again at most once an hour (prepare runs for every job; a hung registry mustn't hold each).
  const mark = `/opt/alembic/.harness-install-failed-${pin}`;
  return `ALEMBIC_HV=$( (command -v claude >/dev/null 2>&1 && DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 timeout 20 claude --version </dev/null 2>/dev/null) | head -n 1 | grep -oE '^[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,6}' || true)
if [ "\${ALEMBIC_HV:-}" = ${q(pin)} ]; then echo "HARNESS-INSTALL skipped pinned"
elif [ -f ${mark} ] && [ $(( $(date +%s) - $(stat -c %Y ${mark} 2>/dev/null || echo 0) )) -lt 3600 ]; then echo "HARNESS-INSTALL skipped failed-recently"
elif ! command -v npm >/dev/null 2>&1; then echo "HARNESS-INSTALL failed no-npm"; sudo mkdir -p /opt/alembic; sudo touch ${mark}
elif sudo env DISABLE_AUTOUPDATER=1 timeout 300 npm install -g --no-fund --no-audit --loglevel=error ${q(`${pkg}@${pin}`)} >/dev/null 2>&1; then echo "HARNESS-INSTALL ok"; sudo rm -f ${mark}
else echo "HARNESS-INSTALL failed npm"; sudo mkdir -p /opt/alembic; sudo touch ${mark}; fi
unset ALEMBIC_HV`;
}

/** `harnessInstallScript`'s outcome line, if prepare printed one. */
export function parseHarnessInstall(stdout: string): "ok" | "failed" | "skipped" | null {
  const m = /^HARNESS-INSTALL (ok|failed|skipped)\b/m.exec(typeof stdout === "string" ? stdout.slice(0, 65_536) : "");
  return m ? (m[1] as "ok" | "failed" | "skipped") : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The harness: argv and environment

/**
 * The long-running harness of a conversation (§4): stream-json both ways, partial messages (text deltas), no
 * permission prompts (nothing waits on the host), and always an explicit `--model` (without it the harness picks its
 * own default, which the gateway refuses: §14.2). `resume`: the restart after a crash or a rest, same session.
 *
 * `--permission-mode default` is required, not cosmetic (§19.3 #7): without it Claude Code 2.1.288 starts in `auto`
 * mode, where a step outside `--allowedTools` goes to its safety classifier, a side call of ≈35k tokens of its own
 * prompt plus the transcript (refused through the gateway for its 1M-context beta and model, then retried on the
 * conversation's model: a ≈48.6k-token cache write, ≈12 credits, ≈10 output tokens), and the classifier may even let
 * the step run, past the grant. With `default` and no prompts, such a step is simply denied and the turn goes on.
 */
export function harnessArgv(o: { model: string; allowedTools: string; resume?: string }): string[] {
  checkModel(o.model);
  const tools = o.allowedTools;
  if (typeof tools !== "string" || !tools.length || tools.length > 4000 || tools.startsWith("-") || /[\u0000-\u001f\u007f]/.test(tools)) {
    throw new Error("the harness's allowed tools are not a plain list");
  }
  if (o.resume !== undefined && !HARNESS_SESSION_ID.test(o.resume)) throw new Error("not a harness session id");
  return [
    "claude", "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--allowedTools", tools,
    "--permission-mode", "default",
    "--permission-prompts", "none",
    "--model", o.model,
    ...(o.resume !== undefined ? ["--resume", o.resume] : []),
  ];
}

/**
 * The harness's quiet environment (§4, §14.3): required, not cosmetic. Without `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`
 * the harness sends betas the gateway refuses; `DISABLE_AUTOUPDATER` keeps the pinned version (G-3); `SHELL=/bin/bash`
 * with no rc file keeps a Stop during the first command fast. The Bash time limits are `launchScript`'s.
 * `CLAUDE_CODE_MAX_RETRIES` (blind check 2026-12-08, §22): the harness retries a failing AI call 10 times by default
 * (checked in the pinned 2.1.288's own code: default 10, at most 15), which with a failing upstream kept a reply on
 * "Starting on it…" for about 4 minutes; 2 retries fail within seconds once the gateway answers fast, and the relay
 * says so in plain words (`api` errors, RELAY_TIMING.modelWaitMs).
 */
export const HARNESS_ENV: Readonly<Record<string, string>> = Object.freeze({
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
  DISABLE_AUTOUPDATER: "1",
  SHELL: "/bin/bash",
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8000",
  BASH_DEFAULT_TIMEOUT_MS: "1200000",
  BASH_MAX_TIMEOUT_MS: "1200000",
  CLAUDE_CODE_MAX_RETRIES: "2",
});

/** Unset for the relay and the harness: no file is read by a non-interactive shell (no rc file, §14.3). */
export const HARNESS_ENV_UNSET: readonly string[] = Object.freeze(["BASH_ENV", "ENV"]);

/** The quiet environment plus the models (named in `@alembic/ai-assist`): the conversation's model, the small one for side calls. */
export function harnessEnv(model: string): Record<string, string> {
  checkModel(model);
  return { ...HARNESS_ENV, ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: ASSISTANT_FAST_MODEL };
}

// ---------------------------------------------------------------------------------------------------------------
// The relay's control lines (stream-json on the harness's stdin)

/**
 * Stop is ONLY the `interrupt` control message on the harness's stdin (`interruptLine`), never a signal. SIGINT ends
 * the harness (exit 0 after about 80 ms, no `result` line, the conversation lost: §14.2 (c)); the interrupt ends only
 * the turn (29–115 ms), and the process and its session stay. Signals are for ending a conversation or a restart, and
 * then always SIGKILL to the harness's whole process group (`harnessGroupKillScript`), or SIGTERM from `timeout`.
 */
export const RELAY_STOP_RULE =
  "Stop is only the interrupt control message on the harness's stdin, never a signal: SIGINT ends the harness and loses the conversation.";

const MAX_MESSAGE_CHARS = 200_000;

/**
 * A person's message to the harness: the shape phase 0 drove the harness with (assistant-sessions-spike/drive-harness.ts,
 * verified on 2.1.288 and 2.1.330): `content` a string, `parent_tool_use_id` null, `session_id` the session's id (""
 * before the harness has said it). One line (JSON escapes every line break).
 */
export function userMessageLine(text: string, sessionId = ""): string {
  if (typeof text !== "string" || !text.trim().length) throw new Error("an empty message");
  if (text.length > MAX_MESSAGE_CHARS) throw new Error("the message is too long");
  if (sessionId !== "" && !HARNESS_SESSION_ID.test(sessionId)) throw new Error("not a harness session id");
  return JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: sessionId });
}

function checkRequestId(requestId: string): void {
  if (typeof requestId !== "string" || !CONTROL_REQUEST_ID.test(requestId)) throw new Error("not a control request id");
}

/** Stop the running turn (the only Stop: `RELAY_STOP_RULE`). */
export function interruptLine(requestId: string): string {
  checkRequestId(requestId);
  return JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "interrupt" } });
}

/** Switch the model for the next call ("more careful", §8), between turns, no restart. */
export function setModelLine(requestId: string, model: string): string {
  checkRequestId(requestId);
  checkModel(model);
  return JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "set_model", model } });
}

// ---------------------------------------------------------------------------------------------------------------
// The conversation's launch

/** The files a login shell (the harness's first Bash snapshot) would read from the home: never there (§14.3). */
export const RC_FILES: readonly string[] = Object.freeze([".bashrc", ".bash_profile", ".profile", ".bash_login", ".bash_logout"]);

/** The relay, installed at prepare like `sync.mjs` (phase 2). */
export const RELAY_PATH = "/usr/local/lib/alembic/relay.mjs";

/** `run.sh`'s own limit beyond the warm limit: the gateway key's lifetime is the warm limit + 10 minutes (§7). */
export const CONVERSATION_TIMEOUT_MARGIN_MINUTES = 10;

/** What `relay.json` holds: nothing secret (the job's secret and headers stay in `.alembic-env` / `.alembic-curl`). */
export interface RelayConfig {
  version: 1;
  job: string;
  /** The harness's working folder. */
  cwd: string;
  /** The harness's command (`harnessArgv`); the relay spawns it in its own process group. */
  argv: string[];
  /** Set for the harness, over the relay's own environment. */
  env: Record<string, string>;
  /** Removed from the harness's environment. */
  unsetEnv: string[];
  /** The working copy (inside `cwd`): what the relay syncs, drafts and reverts (assistant-sessions §3). */
  course: string;
  /** The sync script (`alembic pull/push/sync`, the relay's draft and revert). */
  sync: string;
  /** On the box: the relay may end every process of the course user outside its own session (a tool that left the harness's group). */
  sweepUser: boolean;
}

/** The folder of a conversation in the course user's home. */
export const conversationDir = (user: string, job: string) => `/home/${user}/conv/${job}`;

export function relayConfig(user: string, job: string, o: { model: string; allowedTools: string }): RelayConfig {
  checkUser(user);
  checkJob(job);
  return {
    version: 1,
    job,
    cwd: conversationDir(user, job),
    argv: harnessArgv({ model: o.model, allowedTools: o.allowedTools }),
    env: harnessEnv(o.model),
    unsetEnv: [...HARNESS_ENV_UNSET],
    course: `${conversationDir(user, job)}/course`,
    sync: SYNC_PATH,
    sweepUser: true,
  };
}

/** The sync script, installed at prepare (`prepareScript`). */
export const SYNC_PATH = "/usr/local/lib/alembic/sync.mjs";

/** The per-course working-copy cache (assistant-sessions §3.1): root's, one commit per course user, readable by that user only. */
export const COURSE_CACHE_ROOT = "/opt/alembic/courses";
const COMMIT = /^[0-9a-f]{40}$/;

/**
 * What a conversation's harness is told besides the commands (its CLAUDE.md): the working copy, drafts, the reply.
 * Mechanism only: where the files are and what happens to a change; nothing about what a course should say.
 */
export const CONVERSATION_GUIDE = `
This is a conversation with the teacher: they write, you answer, and they may write again. The course is in the folder \`course/\` here, a copy brought up to date before each of their messages. Read and change its files there with your own tools (Read, Edit, Write) or the course type's scripts. Every file you change is set aside for the teacher, who sees it and decides to keep it or not; nothing reaches the course until they keep it, so you never need to hand changes in yourself (\`alembic push course\` and \`alembic handin\` set changes aside the same way). A note from Alembic in brackets at the start of a message tells you what happened meanwhile (files the teacher left out, files changed by someone else since you read them): follow it.
Answer in plain words for the teacher, as in a chat: what you did or found, and ask when something is unclear.
`;


/**
 * Start a conversation (§2.1 warm-up, §4): like `launchScript`, with the conversation's differences.
 *
 * Run by the box's login user with `ALEMBIC_HOST_URL` exported before it; stdin is ONE line, the job's secret. Kills
 * everything the course user runs first, wipes the home, removes any rc file and refuses to go on if one is still
 * there (none is ever created). Every file is created by the course user, never by root: `~/conv/<job>/`, the 600
 * files `.alembic-env` and `.alembic-curl` (the only places the secret lives), the release link, `CLAUDE.md`,
 * `relay.json` (600; the harness's argv and non-secret environment) and `run.sh`. `run.sh` is started with `setsid`
 * (its own session and process group) and runs the relay under `timeout` (the warm limit plus a margin), then writes
 * `exit.code`. The relay spawns the harness itself, in the harness's own process group. Prints `started`.
 */
export function conversationLaunchScript(
  user: string,
  job: string,
  opts: { model: string; release: { sha256: string; bytes: number } | null; cmds?: readonly AgentCommand[]; warmMinutes: number; deadline?: string | null; cache?: string | null },
): string {
  checkUser(user);
  checkJob(job);
  checkModel(opts.model);
  // When the conversation's job should be done (`ALEMBIC_JOB_DEADLINE`, its own limits less the margin): checked here.
  const deadlineLine = deadlineEnvLine(opts.deadline);
  if (!Number.isFinite(opts.warmMinutes) || opts.warmMinutes <= 0 || opts.warmMinutes > 24 * 60) throw new Error("a warm limit between 0 and 24 hours");
  if (opts.release && (!/^[0-9a-f]{64}$/.test(opts.release.sha256) || !Number.isSafeInteger(opts.release.bytes) || opts.release.bytes <= 0)) {
    throw new Error("not a release");
  }
  const cmds = opts.cmds ?? AGENT_COMMANDS;
  const release = opts.release;
  if (opts.cache !== undefined && opts.cache !== null && !COMMIT.test(opts.cache)) throw new Error("not a commit");
  const home = `/home/${user}`;
  const dir = conversationDir(user, job);
  const asUser = `sudo -u ${user} -H`;
  const relay = relayConfig(user, job, { model: opts.model, allowedTools: agentAllowedTools(cmds, release !== null) });
  const seconds = Math.round((opts.warmMinutes + CONVERSATION_TIMEOUT_MARGIN_MINUTES) * 60);
  const exports = Object.entries(relay.env).map(([k, v]) => `${k}=${q(v)}`).join(" ");
  return `set -euo pipefail
${killScript(user)}
# A fresh home for every conversation: nothing a previous one left (settings, hooks, files) runs in this one (attack round 2, H2).
sudo find ${home} -mindepth 1 -delete
sudo chown ${user}:${user} ${home} && sudo chmod 700 ${home}
# No rc file (assistant-sessions §14.3): the harness's first Bash call snapshots the login shell, and a Stop waits for it.
# Never created; removed if anything put one back (rm doesn't follow links), and the start refused if one is still there.
sudo rm -f --${RC_FILES.map((f) => ` ${home}/${f}`).join("")}
for f in${RC_FILES.map((f) => ` ${f}`).join("")}; do if sudo test -e "${home}/$f" -o -L "${home}/$f"; then echo "an rc file is in the course user's home" >&2; exit 6; fi; done
# Created by the user, never by root (round 3, H1: root following a link the user raced in).
${asUser} mkdir -m 700 ${home}/conv ${dir} ${home}/tmp
. /run/instabox/secrets/env
# The job's secret arrives as the only line of stdin: never in a command (attack round 2, H1).
IFS= read -r ALEMBIC_JOB_SECRET_VALUE
printf 'export ALEMBIC_SANDBOX=%s\\nexport ALEMBIC_JOB=%s\\nexport ALEMBIC_JOB_SECRET=%s\\nexport ALEMBIC_HOST=%s\\n${deadlineLine}' "$ALEMBIC_SANDBOX_KEY" ${q(job)} "$ALEMBIC_JOB_SECRET_VALUE" "$ALEMBIC_HOST_URL" | ${asUser} sh -c 'umask 077; cat > ${home}/.alembic-env'
printf 'header = "x-alembic-sandbox: %s"\\nheader = "x-alembic-job: %s"\\nheader = "x-alembic-job-secret: %s"\\n' "$ALEMBIC_SANDBOX_KEY" ${q(job)} "$ALEMBIC_JOB_SECRET_VALUE" | ${asUser} sh -c 'umask 077; cat > ${home}/.alembic-curl'
${release ? releaseScript(release, job, dir, asUser) /* the course type's release as `assistant/` (agent-runtime §20), the job's own block */ : ""}
unset ALEMBIC_JOB_SECRET_VALUE
${workingCopyScript(user, job, opts.cache ?? null)}
${asUser} sh -c 'cat > ${dir}/CLAUDE.md' <<'GUIDE_EOF'
${agentGuide(cmds)}${release ? RELEASE_GUIDE : ""}${CONVERSATION_GUIDE}GUIDE_EOF
# The harness's command and its non-secret environment, for the relay (no key, no secret: those stay in the 600 files).
${asUser} sh -c 'umask 077; cat > ${dir}/relay.json' <<'RELAY_EOF'
${JSON.stringify(relay)}
RELAY_EOF
${asUser} sh -c 'cat > ${dir}/run.sh' <<'RUN_EOF'
#!/bin/bash
cd "$(dirname "$0")"
# Hard limits the user can't raise: processes, file size (round 3, M2, M1).
ulimit -Hu 512 -Su 512; ulimit -Hf 2097152 -Sf 2097152
unset ${HARNESS_ENV_UNSET.join(" ")}
export TMPDIR="$HOME/tmp"
[ -f /etc/ssl/certs/ca-certificates.crt ] && export NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
. "$HOME/.alembic-env"
export ANTHROPIC_BASE_URL="$ALEMBIC_HOST/api/agent/ai" ANTHROPIC_API_KEY=sandbox
export ANTHROPIC_CUSTOM_HEADERS="x-alembic-sandbox: $ALEMBIC_SANDBOX
x-alembic-job: $ALEMBIC_JOB
x-alembic-job-secret: $ALEMBIC_JOB_SECRET"
# The quiet settings and the models (also in relay.json; named in packages/ai-assist).
export ${exports}
# The relay talks to Alembic and drives the harness, which it starts in its own process group. Stop is a control
# message on the harness's stdin, never a signal. Past the warm limit (and its margin), timeout ends the relay.
timeout -k 30 ${seconds} node ${RELAY_PATH} relay.json > relay.log 2>&1 < /dev/null
echo $? > exit.code
RUN_EOF
${asUser} chmod 700 ${dir}/run.sh
${asUser} env -u BASH_ENV -u ENV setsid nohup bash ${dir}/run.sh >/dev/null 2>&1 < /dev/null &
echo started`;
}

/**
 * The conversation's working copy and the course's cache (assistant-sessions §3.1–3.2), part of the launch.
 *
 * From the cache when it holds `cache` (the commit `agent_sandboxes.cache_commits` recorded for this course user, and
 * marked complete on disk): copied by the user into `course/` (the cache is root's, mode 750, group the course user, so
 * no other course can read it and no conversation can change it), then brought up to the head by \`sync --base\`; if
 * that fails, or there is no cache, one full \`pull --base\`. Everything in the home is written by the user.
 *
 * Then, when the head moved past the cache, root refreshes the cache from the fresh copy (nothing of the user runs:
 * the launch killed it all; regular files only, streamed by the user's tar, unpacked by root into a new root-owned
 * folder, made read-only, then put in place; older commits of this course user go). Prints `CACHE <commit>`, which the
 * orchestrator records. Today every editor reads the same files (`readable` doesn't depend on the role), so one cache
 * per course serves every editor; if reads become role-filtered, the cache must be keyed by that too.
 */
export function workingCopyScript(user: string, job: string, cache: string | null): string {
  checkUser(user);
  checkJob(job);
  if (cache !== null && !COMMIT.test(cache)) throw new Error("not a commit");
  const home = `/home/${user}`;
  const w = `${conversationDir(user, job)}/course`;
  const asUser = `sudo -u ${user} -H`;
  const cc = `${COURSE_CACHE_ROOT}/${user}`;
  const node = `${asUser} env TMPDIR=${home}/tmp NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt node ${SYNC_PATH}`;
  const pull = `${node} pull ${w} --base >/dev/null`;
  return `# The working copy (assistant-sessions §3): from the course's cache, brought up to the head; else one full pull.
CC=${cc}
${asUser} mkdir -m 700 ${w}
${cache ? `if sudo test -f "$CC/${cache}/.complete" -a ! -L "$CC/${cache}"; then
${asUser} cp -R "$CC/${cache}/." ${w}/ && ${asUser} chmod -R u+w ${w} && ${asUser} rm -f ${w}/.complete
${node} sync ${w} --base >/dev/null || { ${asUser} find ${w} -mindepth 1 -delete; ${pull}; }
else
${pull}
fi` : pull}
H=$(${asUser} jq -r .head ${w}/.alembic/pull.json)
echo "$H" | grep -qE '^[0-9a-f]{40}$' || { echo "the working copy has no commit" >&2; exit 7; }
if ! sudo test -f "$CC/$H/.complete"; then
sudo mkdir -p ${COURSE_CACHE_ROOT} && sudo chmod 755 /opt/alembic ${COURSE_CACHE_ROOT}
sudo mkdir -p "$CC" && sudo chown root:${user} "$CC" && sudo chmod 750 "$CC"
T=$(sudo mktemp -d ${COURSE_CACHE_ROOT}/.dl.XXXXXX)
${asUser} sh -c 'cd ${w} && find . -type f ! -path "./.alembic/base/*" ! -path "./.alembic/sent.json" -print0 | tar --null -T - -cf -' | sudo tar -xf - -C "$T" --no-same-owner --no-same-permissions
sudo chown -R root:${user} "$T" && sudo chmod -R u=rwX,g=rX,o= "$T" && sudo touch "$T/.complete" && sudo chmod -R a-w "$T"
sudo rm -rf "$CC/$H" && sudo mv -T "$T" "$CC/$H"
for d in $(sudo ls -A "$CC"); do [ "$d" = "$H" ] || sudo rm -rf "$CC/$d"; done
fi
echo "CACHE $H"`;
}

/** The commit `workingCopyScript` reports for the cache (`CACHE <commit>`), or null. */
export function parseCacheLine(stdout: string): string | null {
  const m = /^CACHE ([0-9a-f]{40})$/m.exec(typeof stdout === "string" ? stdout.slice(0, 65_536) : "");
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The harness's process group(s)

/**
 * End the harness of a conversation, and everything its tools started, before a `--resume` restart (§4, §7; phase 0:
 * a killed harness left its running tool command alive). The relay runs in `run.sh`'s session and starts the harness
 * detached (a session and process group of its own), so every process group of the course user outside the relay's
 * session is the harness's or a tool's: each gets SIGKILL to its negative pgid, sent AS the course user (it can only
 * reach the user's own processes, whatever it lists). No relay to keep (or more than one relay-looking session), a
 * group that survives, or `ps` failing: the
 * fallback is `killScript`'s `kill -9 -1` as the user (everything ends; the conversation restarts from its launch).
 * Never SIGINT. Prints `KILLED <n>` or `KILLED ALL`.
 */
export function harnessGroupKillScript(user: string): string {
  checkUser(user);
  const relayPattern = `^node ${RELAY_PATH.replace(/\./g, "\\.")} `;
  return `set -euo pipefail
# The relay's session: exactly one. None, or relay-looking processes in more than one session (one a tool could
# fake), and nothing is kept: the fallback ends everything.
RS=$(for p in $(sudo pgrep -u ${user} -f ${q(relayPattern)} 2>/dev/null || true); do sudo ps -o sid= -p "$p" 2>/dev/null || true; done | tr -d ' ' | sort -u)
case "$RS" in ''|*[!0-9]*) RS= ;; esac
groups_out() { sudo ps -u ${user} -o pgid=,sid= 2>/dev/null | awk -v rs="$RS" '$2 != rs && $1 > 1 { print $1 }' | sort -un; }
ALL=1
if [ -n "$RS" ] && [ "$RS" -gt 1 ] 2>/dev/null; then
  G=$(groups_out || true)
  N=0
  for g in $G; do case "$g" in ''|*[!0-9]*) continue ;; esac; sudo -u ${user} /bin/bash -c 'kill -9 -- "-$1"' _ "$g" 2>/dev/null || true; N=$((N+1)); done
  for i in 1 2 3 4 5 6; do [ -z "$(groups_out || true)" ] && { ALL=0; break; }; sleep 0.5; done
fi
if [ "$ALL" = 1 ]; then
${killScript(user)}
echo "KILLED ALL"
else
echo "KILLED $N"
fi`;
}
