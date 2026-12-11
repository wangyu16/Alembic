/**
 * The relay against the REAL harness (`claude` on this machine) and the phase 0 stub of the Messages API
 * (docs/specs/v3/assistant-sessions-spike/stub-messages-api.ts: no key, no network beyond 127.0.0.1, scripted replies
 * "summar", "slowtool", "slow"). Opt-in: `ALEMBIC_RELAY_REAL_HARNESS=1` (and `claude` on PATH). This is the laptop
 * check a harness upgrade runs first (assistant-sessions-v3 §12, G-3), before the box.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, execFile, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSISTANT_MODEL } from "@alembic/ai-assist";
import { RELAY_SCRIPT } from "./agent-relay";
import { SYNC_SCRIPT } from "./agent-sync";
import { harnessArgv, harnessEnv } from "./agent-conversation-scripts";
import { fakeAlembic, type FakeAlembic } from "./agent-sandbox.test-support";

const ON = process.env.ALEMBIC_RELAY_REAL_HARNESS === "1" && (() => { try { execFileSync("claude", ["--version"], { stdio: "ignore", timeout: 20_000 }); return true; } catch { return false; } })();
const STUB = join(dirname(fileURLToPath(import.meta.url)), "../../../docs/specs/v3/assistant-sessions-spike/stub-messages-api.ts");
vi.setConfig({ testTimeout: 120_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(50); }
}
const freePort = () => new Promise<number>((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(!ON)("the relay with the real harness and the phase 0 stub (opt-in)", () => {
  let home: string;
  let dir: string;
  let A: FakeAlembic;
  let stub: ChildProcess;
  let relay: ChildProcess;
  let relayExit: Promise<number | null>;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "alembic-relay-real-"));
    dir = join(home, "conv", "aj-realharness1");
    mkdirSync(join(home, "tmp"), { recursive: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(home, "sync.mjs"), SYNC_SCRIPT);
    writeFileSync(join(home, "relay.mjs"), RELAY_SCRIPT);
    A = await fakeAlembic({ "study-guide/gases.md": "# Gases\n\nPV = nRT\n", "alembic.json": "{}\n" });
    writeFileSync(join(home, ".alembic-env"), `export ALEMBIC_SANDBOX=sbx\nexport ALEMBIC_JOB=aj-realharness1\nexport ALEMBIC_JOB_SECRET=s\nexport ALEMBIC_HOST=${A.base}\n`);
    await new Promise<void>((r, j) => execFile(process.execPath, [join(home, "sync.mjs"), "pull", join(dir, "course"), "--base"], { env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "" } }, (e) => (e ? j(e) : r())));
    const port = await freePort();
    stub = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", STUB], { env: { ...process.env, STUB_PORT: String(port), STUB_TTFB_MS: "200", COURSE_DIR: join(dir, "course"), STUB_LOG: join(home, "stub.jsonl") }, stdio: "ignore" });
    await until(() => existsSync(join(home, "stub.jsonl")), 10_000, "the stub");
    const tools = "Read,Edit,Write,Bash(sleep:*),Bash(alembic:*)";
    writeFileSync(join(dir, "relay.json"), JSON.stringify({
      version: 1, job: "aj-realharness1", cwd: dir, argv: harnessArgv({ model: ASSISTANT_MODEL, allowedTools: tools }),
      env: { ...harnessEnv(ASSISTANT_MODEL), ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: "sk-stub-not-a-key", CLAUDE_CONFIG_DIR: join(home, "claude-config") },
      unsetEnv: ["BASH_ENV", "ENV", "NODE_OPTIONS"], sync: join(home, "sync.mjs"), timing: { inboxWaitS: 1, backoffMinMs: 200, restartMinMs: 200 },
    }));
    relay = spawn(process.execPath, [join(home, "relay.mjs"), "relay.json"], {
      cwd: dir, stdio: ["ignore", "ignore", "pipe"],
      env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "", ALEMBIC_HOST: A.base, ALEMBIC_SANDBOX: "sbx", ALEMBIC_JOB: "aj-realharness1", ALEMBIC_JOB_SECRET: "s" },
    });
    relay.stderr!.on("data", (d) => writeFileSync(join(home, "relay.log"), String(d), { flag: "a" }));
    relayExit = new Promise((r) => relay.on("exit", (c) => r(c)));
  });
  afterAll(async () => {
    relay?.kill("SIGTERM");
    await Promise.race([relayExit, sleep(5000)]);
    stub?.kill("SIGKILL");
    await A?.close();
    if (process.env.ALEMBIC_RELAY_REAL_KEEP !== "1") rmSync(home, { recursive: true, force: true });
  });

  const ofTurn = (t: string) => A.events().filter((e) => e.turnId === t);
  const end = (t: string, ms = 60_000) => until(() => ofTurn(t).find((e) => ["done", "stopped", "error"].includes(e.kind)), ms, `the end of ${t}`);

  it("streams a reply, then a turn with tools whose file is set aside, then a Stop mid-tool; the session stays", async () => {
    A.push({ type: "message", turnId: "at-real00000001", text: "Hello there" });
    expect((await end("at-real00000001")).kind).toBe("done");
    expect(A.deltas().filter((d) => d.turnId === "at-real00000001").map((d) => d.text).join("")).toMatch(/^Hello\. I was given \d+ messages/);

    A.push({ type: "message", turnId: "at-real00000002", text: "Please summarise the gases study guide into notes/gases-summary.md" });
    expect((await end("at-real00000002")).kind).toBe("done");
    const kinds = ofTurn("at-real00000002").map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["step", "step-done", "file", "text", "done"]));
    expect(ofTurn("at-real00000002").filter((e) => e.kind === "step").map((e) => e.payload["input"])).toEqual([{ file_path: "/course/study-guide/gases.md" }, { file_path: "/course/notes/gases-summary.md" }]);
    expect(A.drafts.flatMap((d) => (d["files"] as Array<{ path: string }>).map((f) => f.path))).toContain("notes/gases-summary.md");
    expect(JSON.stringify(A.batches.map((b) => b.raw))).not.toContain("PV = nRT");

    A.push({ type: "message", turnId: "at-real00000003", text: "Run the slowtool please" });
    await until(() => ofTurn("at-real00000003").some((e) => e.kind === "step"), 60_000, "the slow step");
    await sleep(1500);
    const t0 = Date.now();
    A.push({ type: "stop", turnId: "at-real00000003" });
    expect((await end("at-real00000003", 15_000)).kind).toBe("stopped");
    console.log(`real harness: Stop → stopped event seen in ${Date.now() - t0} ms (includes the 1 s long poll)`);

    A.push({ type: "message", turnId: "at-real00000004", text: "Hello again" });
    expect((await end("at-real00000004")).kind).toBe("done");
  });

  it("a harness killed mid-tool is restarted with --resume and answers the next message (same session)", async () => {
    const state = () => JSON.parse(readFileSync(join(dir, ".relay-state.json"), "utf8")) as { sessionId: string; harnessPgid: number };
    const before = state();
    A.push({ type: "message", turnId: "at-real00000005", text: "Run the slowtool please" });
    await until(() => ofTurn("at-real00000005").some((e) => e.kind === "step"), 60_000, "the slow step");
    await sleep(1000);
    process.kill(-before.harnessPgid, "SIGKILL");
    expect((await end("at-real00000005", 15_000)).kind).toBe("error");
    await until(() => state().harnessPgid !== before.harnessPgid, 15_000, "the restart");
    expect(alive(before.harnessPgid)).toBe(false);
    A.push({ type: "message", turnId: "at-real00000006", text: "Hello after the restart" });
    expect((await end("at-real00000006")).kind).toBe("done");
    expect(state().sessionId).toBe(before.sessionId);
  });
});
