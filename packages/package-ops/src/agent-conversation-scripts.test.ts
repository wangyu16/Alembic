import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASSISTANT_FAST_MODEL, ASSISTANT_HARNESS_VERSION, ASSISTANT_MODEL, ASSISTANT_MODELS, ASSISTANT_STRONG_MODEL } from "@alembic/ai-assist";
import { agentAllowedTools, agentCommandsFor, AGENT_COMMANDS } from "./agent-commands";
import { launchScript, packedFile, prepareScript, SANDBOX_CMD_BYTES } from "./agent-orchestrator";
import { RELAY_SCRIPT } from "./agent-relay";
import { SYNC_SCRIPT } from "./agent-sync";
import {
  CONVERSATION_GUIDE,
  COURSE_CACHE_ROOT,
  harnessInstallScript,
  parseCacheLine,
  parseHarnessInstall,
  SYNC_PATH,
  workingCopyScript,
  conversationLaunchScript,
  CONVERSATION_TIMEOUT_MARGIN_MINUTES,
  harnessArgv,
  harnessEnv,
  HARNESS_ENV,
  HARNESS_ENV_UNSET,
  harnessGroupKillScript,
  harnessVersionOk,
  harnessVersionScript,
  interruptLine,
  parseHarnessVersion,
  RC_FILES,
  relayConfig,
  RELAY_STOP_RULE,
  setModelLine,
  userMessageLine,
} from "./agent-conversation-scripts";

const USER = "c0123456789ab";
const JOB = "aj-abcdef123456";
const SESSION = "0b6f2a3e-9c1d-4e5f-8a7b-6c5d4e3f2a1b";
const RELEASE = { sha256: "a".repeat(64), bytes: 1_000_000 };
const TOOLS = agentAllowedTools(AGENT_COMMANDS, false);

const launch = (o: Partial<Parameters<typeof conversationLaunchScript>[2]> = {}) =>
  conversationLaunchScript(USER, JOB, { model: ASSISTANT_MODEL, release: null, warmMinutes: 120, ...o });

/** Every script this module builds, in its variants. */
const allScripts = () => [
  harnessVersionScript(),
  launch(),
  launch({ release: RELEASE, model: ASSISTANT_STRONG_MODEL }),
  launch({ cmds: agentCommandsFor(["read", "handin"]) }),
  harnessGroupKillScript(USER),
];

/** The script's text with heredoc bodies of the given delimiter. */
const heredoc = (s: string, tag: string) => {
  const m = new RegExp(`<<'${tag}'\\n([\\s\\S]*?)\\n${tag}\\n`).exec(s);
  if (!m) throw new Error(`no ${tag} heredoc`);
  return m[1]!;
};
const bashOk = (s: string) => spawnSync("bash", ["-n"], { input: s, encoding: "utf8" });

describe("the harness pin (G-3)", () => {
  it("is one exact version", () => {
    expect(ASSISTANT_HARNESS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("parses claude --version and the prepare line", () => {
    expect(parseHarnessVersion("2.1.288 (Claude Code)")).toBe("2.1.288");
    expect(parseHarnessVersion("2.1.288 (Claude Code)\n")).toBe("2.1.288");
    expect(parseHarnessVersion("2.1.330")).toBe("2.1.330");
    expect(parseHarnessVersion("ok\nHARNESS 2.1.288\n")).toBe("2.1.288");
    expect(parseHarnessVersion("HARNESS 2.1.288\nok\n")).toBe("2.1.288");
    expect(parseHarnessVersion("HARNESS none\nok\n")).toBeNull();
    // A tagged line wins over anything else that looks like a version.
    expect(parseHarnessVersion("9.9.9\nHARNESS none\n")).toBeNull();
  });

  it("refuses garbage, empty and huge outputs", () => {
    expect(parseHarnessVersion("")).toBeNull();
    expect(parseHarnessVersion("\n\n")).toBeNull();
    expect(parseHarnessVersion("command not found: claude")).toBeNull();
    expect(parseHarnessVersion("2.1")).toBeNull();
    expect(parseHarnessVersion("v2.1.288")).toBeNull();
    expect(parseHarnessVersion("2.1.288-beta (Claude Code)")).toBeNull();
    expect(parseHarnessVersion("2.1.288 (Claude Code) and more")).toBeNull();
    expect(parseHarnessVersion("12345.1.1")).toBeNull();
    expect(parseHarnessVersion("HARNESS 2.1.288; rm -rf /")).toBeNull();
    expect(parseHarnessVersion("x".repeat(10_240))).toBeNull();
    expect(parseHarnessVersion(`2.1.288${" ".repeat(10_240)}`)).toBeNull();
    expect(parseHarnessVersion(`${"junk\n".repeat(2048)}HARNESS 2.1.288`)).toBeNull();
    expect(parseHarnessVersion(undefined as unknown as string)).toBeNull();
  });

  it("[AS.9a] [AS.4] checks against the pin exactly", () => {
    expect(harnessVersionOk("2.1.288", "2.1.288")).toBe(true);
    expect(harnessVersionOk(ASSISTANT_HARNESS_VERSION)).toBe(true);
    expect(harnessVersionOk("2.1.330", "2.1.288")).toBe(false);
    expect(harnessVersionOk(null)).toBe(false);
  });

  it("[AS.9b] [AS.4] the version script prints one HARNESS line and never fails", () => {
    const s = harnessVersionScript();
    expect(s).toContain('echo "HARNESS ${ALEMBIC_HV:-none}"');
    expect(s).toContain("|| true");
    expect(s).toContain("DISABLE_AUTOUPDATER=1");
    expect(s).toContain("timeout 20 claude --version");
    // Run it with no claude on PATH: still exit 0 and "HARNESS none", under the strictest options.
    const r = spawnSync("bash", ["-c", `set -euo pipefail\n${s}\necho after`], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("HARNESS none\nafter\n");
  });
});

describe("the harness's argv", () => {
  const REQUIRED = ["-p", "--input-format", "--output-format", "--verbose", "--include-partial-messages", "--allowedTools", "--permission-mode", "--permission-prompts", "--model"];

  it("[AS.8a] [AS.10] carries every required flag exactly once and an explicit model", () => {
    for (const model of ASSISTANT_MODELS) {
      const a = harnessArgv({ model, allowedTools: TOOLS });
      expect(a[0]).toBe("claude");
      for (const f of REQUIRED) expect(a.filter((x) => x === f)).toHaveLength(1);
      const at = (f: string) => a[a.indexOf(f) + 1];
      expect(at("--input-format")).toBe("stream-json");
      expect(at("--output-format")).toBe("stream-json");
      expect(at("--permission-prompts")).toBe("none");
      // §19.3 #7: never the harness's own default (`auto` on 2.1.288): its safety classifier is a large side call
      // per process, and may run a step outside the grant.
      expect(at("--permission-mode")).toBe("default");
      expect(a).not.toContain("--dangerously-skip-permissions");
      expect(at("--model")).toBe(model);
      expect(at("--allowedTools")).toBe(TOOLS);
      expect(a).not.toContain("--resume");
    }
  });

  it("adds --resume with a session id only", () => {
    const a = harnessArgv({ model: ASSISTANT_MODEL, allowedTools: TOOLS, resume: SESSION });
    expect(a.filter((x) => x === "--resume")).toHaveLength(1);
    expect(a[a.indexOf("--resume") + 1]).toBe(SESSION);
    for (const bad of ["", "abc", `${SESSION} `, `${SESSION}\n`, "--dangerously-skip-permissions", `../${SESSION}`, `${SESSION.slice(0, -1)}g`]) {
      expect(() => harnessArgv({ model: ASSISTANT_MODEL, allowedTools: TOOLS, resume: bad })).toThrow();
    }
  });

  it("refuses a model outside ASSISTANT_MODELS", () => {
    for (const bad of ["claude-opus-5", "sonnet", "", `${ASSISTANT_MODEL} `, "claude-haiku-5-5 --dangerously-skip-permissions"]) {
      expect(() => harnessArgv({ model: bad, allowedTools: TOOLS })).toThrow(/model/);
      expect(() => setModelLine("m1", bad)).toThrow(/model/);
      expect(() => conversationLaunchScript(USER, JOB, { model: bad, release: null, warmMinutes: 120 })).toThrow(/model/);
    }
  });

  it("refuses an allowed-tools value that isn't a plain list", () => {
    for (const bad of ["", "--dangerously-skip-permissions", "Read\nWrite", "x".repeat(4001)]) {
      expect(() => harnessArgv({ model: ASSISTANT_MODEL, allowedTools: bad })).toThrow();
    }
  });
});

describe("the harness's environment", () => {
  it("[AS.8b] [AS.10] [AS.46] is quiet, keeps the pin and uses bash", () => {
    expect(HARNESS_ENV).toMatchObject({
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
      DISABLE_AUTOUPDATER: "1",
      SHELL: "/bin/bash",
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8000",
      BASH_DEFAULT_TIMEOUT_MS: "1200000",
      BASH_MAX_TIMEOUT_MS: "1200000",
    });
    // [AS.46e] A failing AI call is retried a bounded few times (2.1.288's default is 10, about 4 minutes with a failing
    // upstream: blind check 2026-12-08, §22); within its own clamp (at most 15).
    expect(Number(HARNESS_ENV["CLAUDE_CODE_MAX_RETRIES"])).toBeGreaterThanOrEqual(1);
    expect(Number(HARNESS_ENV["CLAUDE_CODE_MAX_RETRIES"])).toBeLessThanOrEqual(3);
    expect([...HARNESS_ENV_UNSET].sort()).toEqual(["BASH_ENV", "ENV"]);
    expect(HARNESS_ENV).not.toHaveProperty("BASH_ENV");
    expect(HARNESS_ENV).not.toHaveProperty("ENV");
  });

  it("matches the job launch's Bash limits", () => {
    const job = launchScript(USER, JOB, 30);
    expect(job).toContain(`BASH_DEFAULT_TIMEOUT_MS=${HARNESS_ENV["BASH_DEFAULT_TIMEOUT_MS"]} BASH_MAX_TIMEOUT_MS=${HARNESS_ENV["BASH_MAX_TIMEOUT_MS"]}`);
  });

  it("names the models from ai-assist", () => {
    expect(harnessEnv(ASSISTANT_STRONG_MODEL)).toMatchObject({ ANTHROPIC_MODEL: ASSISTANT_STRONG_MODEL, ANTHROPIC_SMALL_FAST_MODEL: ASSISTANT_FAST_MODEL });
    expect(() => harnessEnv("gpt-5")).toThrow();
  });
});

describe("the relay's control lines", () => {
  it("a message has the spike's shape on one line", () => {
    const text = 'Line one\nline "two"\r\n  \\ end';
    const l = userMessageLine(text);
    expect(l).not.toMatch(/[\n\r]/);
    expect(JSON.parse(l)).toEqual({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" });
    expect(JSON.parse(userMessageLine("hi", SESSION)).session_id).toBe(SESSION);
    expect(() => userMessageLine("hi", "nope")).toThrow();
    expect(() => userMessageLine("")).toThrow();
    expect(() => userMessageLine("   ")).toThrow();
    expect(() => userMessageLine("x".repeat(200_001))).toThrow();
  });

  it("[AS.8g] [AS.10] interrupt and set_model have the exact shapes", () => {
    expect(JSON.parse(interruptLine("int-1"))).toEqual({ type: "control_request", request_id: "int-1", request: { subtype: "interrupt" } });
    expect(interruptLine("int-1")).toBe('{"type":"control_request","request_id":"int-1","request":{"subtype":"interrupt"}}');
    expect(JSON.parse(setModelLine("m_2", ASSISTANT_STRONG_MODEL))).toEqual({ type: "control_request", request_id: "m_2", request: { subtype: "set_model", model: ASSISTANT_STRONG_MODEL } });
  });

  it("validates request ids", () => {
    for (const bad of ["", " ", "a b", 'a"b', "a\nb", "x".repeat(65), "é", "a/b", "{}", undefined as unknown as string, 7 as unknown as string]) {
      expect(() => interruptLine(bad)).toThrow(/request id/);
      expect(() => setModelLine(bad, ASSISTANT_MODEL)).toThrow(/request id/);
    }
    expect(() => interruptLine("x".repeat(64))).not.toThrow();
  });

  it("states that Stop is never a signal", () => {
    expect(RELAY_STOP_RULE).toMatch(/only the interrupt control message/);
    expect(RELAY_STOP_RULE).toMatch(/never a signal/);
  });
});

describe("no script ever sends SIGINT", () => {
  it.each(allScripts().map((s, i) => [i, s] as const))("script %i", (_i, s) => {
    expect(s).not.toMatch(/SIGINT/);
    expect(s).not.toMatch(/kill\s+-INT/i);
    expect(s).not.toMatch(/kill\s+-2\b/);
    expect(s).not.toMatch(/kill\s+(?:--\s+)?-s\s*INT/i);
    expect(s).not.toMatch(/-s\s*INT\b/i);
    expect(s).not.toMatch(/--signal[= ]?(?:INT|2)\b/i);
    expect(s).not.toMatch(/timeout\s+(?:-k\s+\d+\s+)?-s/);
    expect(bashOk(s).status, bashOk(s).stderr).toBe(0);
  });
});

describe("the conversation's launch", () => {
  it("kills first, wipes the home, and starts in ~/conv/<job>", () => {
    const s = launch();
    expect(s.indexOf("kill -9 -1")).toBeGreaterThan(0);
    expect(s.indexOf("kill -9 -1")).toBeLessThan(s.indexOf(`sudo find /home/${USER} -mindepth 1 -delete`));
    expect(s).toContain(`sudo -u ${USER} -H mkdir -m 700 /home/${USER}/conv /home/${USER}/conv/${JOB} /home/${USER}/tmp`);
    expect(s.trimEnd().endsWith("echo started")).toBe(true);
  });

  it("[AS.8e] [AS.10] never puts the secret or a gateway key on a command line", () => {
    for (const s of [launch(), launch({ release: RELEASE })]) {
      expect(s).not.toMatch(/agk_/);
      // The secret is read from stdin, then only ever a printf argument piped into a user's 600 file (or root's curl config).
      expect(s).toContain("IFS= read -r ALEMBIC_JOB_SECRET_VALUE");
      // (a printf's format may span lines: the statement starts at the nearest line beginning with printf)
      const lines = s.split("\n");
      lines.forEach((line, i) => {
        if (!line.includes("ALEMBIC_JOB_SECRET_VALUE")) return;
        if (line === "IFS= read -r ALEMBIC_JOB_SECRET_VALUE" || line === "unset ALEMBIC_JOB_SECRET_VALUE") return;
        expect(line, line).toMatch(/"\$ALEMBIC_JOB_SECRET_VALUE"( "\$ALEMBIC_HOST_URL")? \| (sudo -u \S+ -H sh -c 'umask 077; cat > [^']+'|sudo sh -c "umask 077; cat > \$T\/curl\.cfg")$/);
        const from = lines.slice(Math.max(0, i - 3), i + 1).map((l) => l.trimStart());
        expect(from.some((l) => l.startsWith("printf '")), line).toBe(true);
      });
      expect(s).toContain("unset ALEMBIC_JOB_SECRET_VALUE");
      // No secret reaches the relay's config, the guide or run.sh as a value.
      for (const tag of ["RELAY_EOF", "RUN_EOF", "GUIDE_EOF"]) expect(heredoc(s, tag)).not.toMatch(/SECRET_VALUE|SANDBOX_KEY|agk_|sk-ant/);
      // The harness and relay never get it in argv: the run line names only the relay and its config.
      expect(heredoc(s, "RUN_EOF")).toMatch(/\ntimeout -k 30 \d+ node \/usr\/local\/lib\/alembic\/relay\.mjs relay\.json > relay\.log 2>&1 < \/dev\/null\n/);
    }
  });

  it("writes every file as the course user, relay.json mode 600", () => {
    const s = launch({ release: RELEASE });
    const u = `sudo -u ${USER} -H`;
    expect(s).toContain(`| ${u} sh -c 'umask 077; cat > /home/${USER}/.alembic-env'`);
    expect(s).toContain(`| ${u} sh -c 'umask 077; cat > /home/${USER}/.alembic-curl'`);
    expect(s).toContain(`${u} sh -c 'umask 077; cat > /home/${USER}/conv/${JOB}/relay.json' <<'RELAY_EOF'`);
    expect(s).toContain(`${u} sh -c 'cat > /home/${USER}/conv/${JOB}/run.sh' <<'RUN_EOF'`);
    expect(s).toContain(`${u} sh -c 'cat > /home/${USER}/conv/${JOB}/CLAUDE.md' <<'GUIDE_EOF'`);
    expect(s).toContain(`${u} ln -s "$C" /home/${USER}/conv/${JOB}/assistant`);
    // Root never writes into the home: no root redirect, tee, cp, mv, ln or mkdir under /home.
    // (heredoc bodies are file contents written by the user's own `cat`, not commands)
    const commands = s.replace(/<<'(\w+)'\n[\s\S]*?\n\1\n/g, "<<HEREDOC\n");
    for (const line of commands.split("\n")) {
      if (!line.includes(`/home/${USER}`)) continue;
      if (line.startsWith(u) || line.includes(`| ${u} `)) continue;
      // (H=…: the working copy's commit, read by the user.)
      expect(line, line).toMatch(/^(sudo find \/home\/\S+ -mindepth 1 -delete|sudo chown \S+ \/home\/\S+ && sudo chmod 700 \/home\/\S+|sudo rm -f -- .*|for f in .*sudo test -e .*|H=\$\(sudo -u \S+ -H jq -r \.head \/home\/\S+\/\.alembic\/pull\.json\))$/);
    }
  });

  it("[AS.8d] [AS.10] starts run.sh with setsid, as the user, with no BASH_ENV or ENV", () => {
    const s = launch();
    expect(s).toContain(`sudo -u ${USER} -H env -u BASH_ENV -u ENV setsid nohup bash /home/${USER}/conv/${JOB}/run.sh >/dev/null 2>&1 < /dev/null &`);
    const run = heredoc(s, "RUN_EOF");
    expect(run).toContain("\nunset BASH_ENV ENV\n");
    expect(run).toContain('. "$HOME/.alembic-env"');
    expect(run).toContain('export ANTHROPIC_BASE_URL="$ALEMBIC_HOST/api/agent/ai" ANTHROPIC_API_KEY=sandbox');
    expect(run).toContain('export ANTHROPIC_CUSTOM_HEADERS="x-alembic-sandbox: $ALEMBIC_SANDBOX\nx-alembic-job: $ALEMBIC_JOB\nx-alembic-job-secret: $ALEMBIC_JOB_SECRET"');
    expect(run).toContain("export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'");
    expect(run).toContain("DISABLE_AUTOUPDATER='1'");
    expect(run).toContain("SHELL='/bin/bash'");
    expect(run).toContain("ulimit -Hu 512 -Su 512");
    expect(run).toMatch(/\necho \$\? > exit\.code\n?$/);
    expect(run).not.toMatch(/(^|[\s;&|(])claude\s/m);
  });

  it("times out at the warm limit plus the margin", () => {
    expect(heredoc(launch({ warmMinutes: 120 }), "RUN_EOF")).toContain(`timeout -k 30 ${(120 + CONVERSATION_TIMEOUT_MARGIN_MINUTES) * 60} node`);
    expect(heredoc(launch({ warmMinutes: 60 }), "RUN_EOF")).toContain(`timeout -k 30 ${(60 + CONVERSATION_TIMEOUT_MARGIN_MINUTES) * 60} node`);
    for (const bad of [0, -1, Number.NaN, Infinity, 24 * 60 + 1]) expect(() => launch({ warmMinutes: bad })).toThrow();
  });

  it("[AS.8c] [AS.10] creates no rc file, removes any, and refuses to go on if one is left", () => {
    const s = launch({ release: RELEASE });
    expect([...RC_FILES]).toEqual(expect.arrayContaining([".bashrc", ".bash_profile", ".profile", ".bash_login"]));
    const lines = s.split("\n").filter((l) => RC_FILES.some((f) => l.includes(f)));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`sudo rm -f --${RC_FILES.map((f) => ` /home/${USER}/${f}`).join("")}`);
    expect(lines[1]).toMatch(/^for f in .*; do if sudo test -e "\/home\/\S+\/\$f" -o -L "\/home\/\S+\/\$f"; then echo .* >&2; exit 6; fi; done$/);
    // After the wipe, before anything is created in the home.
    expect(s.indexOf(lines[0]!)).toBeGreaterThan(s.indexOf("-mindepth 1 -delete"));
    expect(s.indexOf(lines[1]!)).toBeLessThan(s.indexOf("mkdir -m 700"));
    expect(s).not.toMatch(/(>|tee|touch|cp|ln -s)[^\n]*\/\.(bashrc|bash_profile|profile|bash_login)\b/);
  });

  it("relay.json holds the harness's argv and environment, nothing secret", () => {
    const s = launch({ release: RELEASE, model: ASSISTANT_STRONG_MODEL });
    const cfg = JSON.parse(heredoc(s, "RELAY_EOF"));
    expect(cfg).toEqual(relayConfig(USER, JOB, { model: ASSISTANT_STRONG_MODEL, allowedTools: agentAllowedTools(AGENT_COMMANDS, true) }));
    expect(cfg.cwd).toBe(`/home/${USER}/conv/${JOB}`);
    expect(cfg.argv).toEqual(harnessArgv({ model: ASSISTANT_STRONG_MODEL, allowedTools: agentAllowedTools(AGENT_COMMANDS, true) }));
    expect(cfg.argv[cfg.argv.indexOf("--allowedTools") + 1]).toContain("Bash(node:*)");
    expect(cfg.env).toMatchObject({ ...HARNESS_ENV, ANTHROPIC_MODEL: ASSISTANT_STRONG_MODEL });
    expect(cfg.unsetEnv).toEqual(["BASH_ENV", "ENV"]);
    const text = JSON.stringify(cfg);
    expect(text).not.toMatch(/SECRET|SANDBOX_KEY|agk_|sk-|x-alembic-job-secret|ANTHROPIC_API_KEY|ANTHROPIC_CUSTOM_HEADERS|ANTHROPIC_BASE_URL/);
  });

  it("a grant narrows the tools and the guide", () => {
    const s = launch({ cmds: agentCommandsFor(["read", "handin"]) });
    const cfg = JSON.parse(heredoc(s, "RELAY_EOF"));
    expect(cfg.argv[cfg.argv.indexOf("--allowedTools") + 1]).toBe(agentAllowedTools(agentCommandsFor(["read", "handin"]), false));
    expect(heredoc(s, "GUIDE_EOF")).not.toContain("alembic fetch");
    expect(heredoc(launch(), "GUIDE_EOF")).toContain("alembic fetch");
    expect(heredoc(launch({ release: RELEASE }), "GUIDE_EOF")).toContain("assistant/CLAUDE.md");
  });

  it("links the release exactly as the job launch does", () => {
    const job = launchScript(USER, JOB, 30, RELEASE).replaceAll(`/home/${USER}/jobs/`, `/home/${USER}/conv/`);
    const conv = launch({ release: RELEASE });
    const block = (s: string) => s.slice(s.indexOf("C=/opt/alembic/assistant/"), s.indexOf("/assistant\n", s.indexOf("ln -s \"$C\"")) + "/assistant".length);
    expect(block(conv).length).toBeGreaterThan(500);
    expect(block(conv)).toBe(block(job));
    expect(launch()).not.toContain("/opt/alembic/assistant");
  });

  it("refuses a bad course user, job id or release", () => {
    expect(() => conversationLaunchScript("root", JOB, { model: ASSISTANT_MODEL, release: null, warmMinutes: 120 })).toThrow();
    expect(() => conversationLaunchScript(`${USER}; id`, JOB, { model: ASSISTANT_MODEL, release: null, warmMinutes: 120 })).toThrow();
    expect(() => conversationLaunchScript(USER, "../x", { model: ASSISTANT_MODEL, release: null, warmMinutes: 120 })).toThrow();
    expect(() => conversationLaunchScript(USER, "aj-ABCDEF123456", { model: ASSISTANT_MODEL, release: null, warmMinutes: 120 })).toThrow();
    expect(() => launch({ release: { sha256: "a".repeat(63) + "'", bytes: 1 } })).toThrow();
    expect(() => launch({ release: { sha256: "a".repeat(64), bytes: 0 } })).toThrow();
    expect(() => harnessGroupKillScript("c0123; reboot")).toThrow();
  });

  it("[DL-3] carries the conversation's deadline in its env file, as a job does; a malformed one is refused", () => {
    const D = "2026-12-03T17:57:00Z";
    expect(launch({ deadline: D })).toContain(`export ALEMBIC_HOST=%s\\nexport ALEMBIC_JOB_DEADLINE=${D}\\n'`);
    expect(launch()).not.toContain("ALEMBIC_JOB_DEADLINE");
    expect(() => launch({ deadline: "tomorrow; reboot" })).toThrow(/deadline/);
  });
});

describe("the harness's process group kill", () => {
  it("[AS.8f] [AS.10] sends SIGKILL to negative pgids, as the user, and keeps only the relay's session", () => {
    const s = harnessGroupKillScript(USER);
    expect(s).toContain(`sudo -u ${USER} /bin/bash -c 'kill -9 -- "-$1"' _ "$g"`);
    expect(s).toContain("sudo pgrep -u c0123456789ab -f '^node /usr/local/lib/alembic/relay\\.mjs '");
    expect(s).toContain("$2 != rs && $1 > 1");
    expect(s).toMatch(/case "\$RS" in ''\|\*\[!0-9\]\*\) RS= ;; esac/);
    // The fallback is killScript's kill -9 -1 as the user.
    expect(s).toContain(`sudo -u ${USER} /bin/bash -c 'kill -9 -1'`);
    expect(s).toContain('echo "KILLED ALL"');
    expect(s).toContain('echo "KILLED $N"');
    expect(s).not.toMatch(/kill (?!-9)/);
  });

  /** Run the kill script against a fake sudo (pgrep/ps answers given; the user's kills appended to a log). */
  const runFake = (ps: string, psAfter: string, pids: string) => {
    const dir = mkdtempSync(join(tmpdir(), "alembic-kill-"));
    const fake = `LOG=${dir}/log; : > "$LOG"
sudo() {
  case "$1" in
    pgrep) if [ "\${4:-}" = -f ]; then printf '%s\\n' ${pids}; return 0; fi; return 1 ;;
    ps) if [ "$2" = -o ]; then echo " \${5:-}"; return 0; fi
        if grep -q kill "$LOG"; then printf '${psAfter}'; else printf '${ps}'; fi; return 0 ;;
    -u) shift 2; echo "$*" >> "$LOG"; return 0 ;;
    *) return 0 ;;
  esac
}
`;
    const r = spawnSync("bash", ["-c", fake + harnessGroupKillScript(USER)], { encoding: "utf8" });
    const log = readFileSync(join(dir, "log"), "utf8");
    rmSync(dir, { recursive: true, force: true });
    return { ...r, log };
  };

  it("falls back to killing everything when no single relay session is found", () => {
    // Two relay-looking processes in two sessions (one could be a tool's fake): nothing is kept.
    const two = runFake("  101   101\\n  202   202\\n", "", "101 202");
    expect(two.status, two.stderr).toBe(0);
    expect(two.stdout.trim()).toBe("KILLED ALL");
    expect(two.log).toContain("kill -9 -1");
    // No relay at all: the same.
    const none = runFake("  300   300\\n", "", "");
    expect(none.stdout.trim()).toBe("KILLED ALL");
    expect(none.log).toContain("kill -9 -1");
  });

  it("kills only the groups outside the relay's session", () => {
    // The relay (pid 100) in session 100, with timeout's group 105 in the same session; the harness's group 300
    // (its own session) and a tool's own session 400.
    const r = runFake("  100   100\\n  105   100\\n  300   300\\n  301   300\\n  400   400\\n", "  100   100\\n  105   100\\n", "100");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("KILLED 3");
    expect(r.log).toContain('kill -9 -- "-$1" _ 300');
    expect(r.log).toContain('kill -9 -- "-$1" _ 301');
    expect(r.log).toContain('kill -9 -- "-$1" _ 400');
    expect(r.log).not.toMatch(/_ 10[05]\b/);
    expect(r.log).not.toContain("kill -9 -1");
  });

  it("falls back when a group survives its SIGKILL", () => {
    const r = runFake("  100   100\\n  300   300\\n", "  100   100\\n  300   300\\n", "100");
    expect(r.stdout.trim()).toBe("KILLED ALL");
    expect(r.log).toContain('kill -9 -- "-$1" _ 300');
    expect(r.log).toContain("kill -9 -1");
  });
});

describe("phase 2: the relay installed, the pinned harness installed, the working copy and the course's cache", () => {
  it("[AS.31] prepare installs relay.mjs beside sync.mjs (755, root's) and the pinned harness, before it says ok", () => {
    const p = prepareScript(USER, "https://alembic.example");
    const unpack = (tag: string) => {
      const m = new RegExp(`<<'${tag}' [^\\n]*\\n([A-Za-z0-9+/=\\n]*?)\\n${tag}\\n`).exec(p);
      if (!m) throw new Error(`no ${tag} block`);
      return gunzipSync(Buffer.from(m[1]!, "base64")).toString("utf8");
    };
    expect(unpack("RELAY_SCRIPT_EOF")).toBe(RELAY_SCRIPT);
    expect(unpack("SYNC_EOF")).toBe(SYNC_SCRIPT);
    expect(p).toContain("base64 -d <<'RELAY_SCRIPT_EOF' | gunzip | sudo tee /usr/local/lib/alembic/relay.mjs >/dev/null");
    expect(p).toContain("base64 -d <<'SYNC_EOF' | gunzip | sudo tee /usr/local/lib/alembic/sync.mjs >/dev/null");
    expect(p).toContain("sudo chmod 755 /usr/local/lib/alembic /usr/local/lib/alembic/sync.mjs /usr/local/lib/alembic/relay.mjs");
    expect(p).toContain(harnessInstallScript());
    expect(p.indexOf(harnessInstallScript())).toBeLessThan(p.lastIndexOf("echo ok"));
    expect(bashOk(p).status, bashOk(p).stderr).toBe(0);
  });

  it("[AS.31b] every script sent to the sandbox fits its exec (instabox: at most 64 KiB of command; live 2026-12-07: prepare was 75 KB and no job started)", () => {
    const p = prepareScript(USER, "https://alembic.example");
    expect(Buffer.byteLength(p, "utf8")).toBeLessThan(SANDBOX_CMD_BYTES * 0.75);
    // The packed files really unpack with the box's tools, through the same pipeline.
    const dir = mkdtempSync(join(tmpdir(), "alembic-packed-"));
    const out = join(dir, "relay.mjs");
    const r = spawnSync("bash", ["-c", `set -euo pipefail\nsudo() { "$@"; }\n${packedFile(out, RELAY_SCRIPT, "X_EOF")}`], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(RELAY_SCRIPT);
    const bad = spawnSync("bash", ["-c", `set -euo pipefail\nsudo() { "$@"; }\nbase64 -d <<'X_EOF' | gunzip | sudo tee ${join(dir, "bad")} >/dev/null\nnot-gzip\nX_EOF\necho after`], { encoding: "utf8" });
    expect(bad.status).not.toBe(0);
    expect(bad.stdout).not.toContain("after");
    rmSync(dir, { recursive: true, force: true });
    const launch = conversationLaunchScript(USER, JOB, { model: ASSISTANT_MODEL, release: null, warmMinutes: 120 });
    expect(Buffer.byteLength(launch, "utf8")).toBeLessThan(SANDBOX_CMD_BYTES);
  });

  /** The install script against fakes: claude's version, npm's outcome; what sudo was asked is logged. */
  const install = (o: { claude?: string; npm?: number | null }) => {
    const dir = mkdtempSync(join(tmpdir(), "alembic-install-"));
    const fake = `LOG=${dir}/log; : > "$LOG"
timeout() { shift; "$@"; }
${o.claude ? `claude() { echo "${o.claude}"; }` : ""}
${o.npm === null || o.npm === undefined ? "" : "npm() { :; }"}
sudo() { echo "$*" >> "$LOG"; case "$*" in *"npm install"*) return ${o.npm ?? 0} ;; esac; return 0; }
`;
    const r = spawnSync("bash", ["-c", `set -euo pipefail\n${fake}${harnessInstallScript()}\necho after`], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    const log = readFileSync(join(dir, "log"), "utf8");
    rmSync(dir, { recursive: true, force: true });
    return { ...r, log };
  };

  it("[AS.32] G-3: installs exactly <package>@<pin> when the box has another version or none; never when it has the pin; never fails prepare", () => {
    const pinned = install({ claude: `${ASSISTANT_HARNESS_VERSION} (Claude Code)`, npm: 0 });
    expect(pinned.status, pinned.stderr).toBe(0);
    expect(pinned.stdout).toBe("HARNESS-INSTALL skipped pinned\nafter\n");
    expect(pinned.log).toBe("");
    const other = install({ claude: "2.1.330 (Claude Code)", npm: 0 });
    expect(other.stdout).toBe("HARNESS-INSTALL ok\nafter\n");
    expect(other.log).toContain(`env DISABLE_AUTOUPDATER=1 timeout 300 npm install -g --no-fund --no-audit --loglevel=error @anthropic-ai/claude-code@${ASSISTANT_HARNESS_VERSION}`);
    expect(install({ npm: 0 }).stdout).toBe("HARNESS-INSTALL ok\nafter\n");
    const failed = install({ claude: "2.1.330 (Claude Code)", npm: 1 });
    expect(failed.status).toBe(0);
    expect(failed.stdout).toBe("HARNESS-INSTALL failed npm\nafter\n");
    expect(failed.log).toContain(`touch /opt/alembic/.harness-install-failed-${ASSISTANT_HARNESS_VERSION}`);
    expect(install({ claude: "2.1.330 (Claude Code)", npm: null }).stdout).toBe("HARNESS-INSTALL failed no-npm\nafter\n");
    expect(parseHarnessInstall("ok\nHARNESS-INSTALL failed npm\n")).toBe("failed");
    expect(parseHarnessInstall("ok\n")).toBeNull();
    expect(() => harnessInstallScript("2.1.288; reboot")).toThrow();
    expect(() => harnessInstallScript("2.1.288", "x y")).toThrow();
  });

  it("[AS.33] the working copy: from the course's cache when it has the recorded commit (copied by the user, synced, a pull if that fails), else one pull; then CACHE <commit>", () => {
    const C = "a".repeat(40);
    const u = `sudo -u ${USER} -H`;
    const w = `/home/${USER}/conv/${JOB}/course`;
    const none = workingCopyScript(USER, JOB, null);
    expect(none).toContain(`${u} env TMPDIR=/home/${USER}/tmp NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt node ${SYNC_PATH} pull ${w} --base >/dev/null`);
    expect(none).not.toContain("cp -R");
    const cached = workingCopyScript(USER, JOB, C);
    expect(cached).toContain(`if sudo test -f "$CC/${C}/.complete" -a ! -L "$CC/${C}"; then`);
    expect(cached).toContain(`${u} cp -R "$CC/${C}/." ${w}/ && ${u} chmod -R u+w ${w} && ${u} rm -f ${w}/.complete`);
    expect(cached).toContain(`node ${SYNC_PATH} sync ${w} --base >/dev/null || { ${u} find ${w} -mindepth 1 -delete;`);
    expect(cached).toContain(`CC=${COURSE_CACHE_ROOT}/${USER}`);
    for (const s of [none, cached]) {
      expect(bashOk(s).status, bashOk(s).stderr).toBe(0);
      expect(s).toMatch(/\necho "CACHE \$H"$/);
      // The cache: root's, readable by this course user only, read-only, regular files only, the base copies left out.
      expect(s).toContain(`sudo chown root:${USER} "$CC" && sudo chmod 750 "$CC"`);
      expect(s).toContain(`sudo chown -R root:${USER} "$T" && sudo chmod -R u=rwX,g=rX,o= "$T" && sudo touch "$T/.complete" && sudo chmod -R a-w "$T"`);
      expect(s).toContain(`${u} sh -c 'cd ${w} && find . -type f ! -path "./.alembic/base/*" ! -path "./.alembic/sent.json" -print0 | tar --null -T - -cf -' | sudo tar -xf - -C "$T" --no-same-owner --no-same-permissions`);
      expect(s).toContain(`echo "$H" | grep -qE '^[0-9a-f]{40}$' || { echo "the working copy has no commit" >&2; exit 7; }`);
    }
    expect(() => workingCopyScript(USER, JOB, "HEAD; reboot")).toThrow(/commit/);
    expect(() => launch({ cache: "../x" })).toThrow(/commit/);
    expect(parseCacheLine(`started\nCACHE ${C}\n`)).toBe(C);
    expect(parseCacheLine("CACHE HEAD\n")).toBeNull();
  });

  it("[AS.33] the launch makes the working copy after the job's settings and before the relay starts; relay.json names it; the guide says how drafts work", () => {
    const C = "b".repeat(40);
    const s = launch({ cache: C });
    expect(s).toContain(workingCopyScript(USER, JOB, C));
    expect(s.indexOf("CACHE $H")).toBeGreaterThan(s.indexOf(".alembic-curl"));
    expect(s.indexOf("CACHE $H")).toBeLessThan(s.indexOf("setsid nohup bash"));
    expect(launch()).toContain(workingCopyScript(USER, JOB, null));
    const cfg = JSON.parse(heredoc(s, "RELAY_EOF"));
    expect(cfg).toMatchObject({ course: `/home/${USER}/conv/${JOB}/course`, sync: SYNC_PATH, sweepUser: true });
    expect(heredoc(s, "GUIDE_EOF")).toContain(CONVERSATION_GUIDE.trim());
    expect(CONVERSATION_GUIDE).toContain("`course/`");
    expect(CONVERSATION_GUIDE).not.toMatch(/commit|branch|changeset/i);
  });
});
