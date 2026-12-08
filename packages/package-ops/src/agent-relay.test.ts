/**
 * The relay's protocol (assistant-sessions-v3 §4, §5, §14; phase 2), run for real: `relay.mjs` (RELAY_SCRIPT) as a
 * process, the harness stand-in `agent-relay.fake-harness.mjs` (phase 0's stream-json line shapes and the stub's
 * scripted keywords), `sync.mjs` for the working copy, and a local stand-in for Alembic's agent endpoints with the real
 * bounds (agent-sandbox.test-support.ts). No key, no box. The same tests against the real `claude` and the phase 0
 * stub Messages API: agent-relay.real-harness.test.ts (opt-in).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RELAY_KNOWN_COMMANDS, RELAY_LIMITS, RELAY_SCRIPT } from "./agent-relay";
import { SYNC_SCRIPT } from "./agent-sync";
import { COMMAND_KINDS, CONVERSATION_LIMITS, RELAY_EVENT_KINDS } from "./agent-conversations";
import { fakeAlembic, type FakeAlembic } from "./agent-sandbox.test-support";

vi.setConfig({ testTimeout: 60_000 });

const FAKE = join(dirname(fileURLToPath(import.meta.url)), "agent-relay.fake-harness.mjs");
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let home: string;
let A: FakeAlembic;
let n = 0;
const running: ChildProcess[] = [];

/**
 * A harness that writes in a burst (many writing steps in quick succession, the files changed again and again): only
 * for the draft's pace (§5, finding M1). Every step's result line comes right after the file is written.
 */
const BURST = String.raw`
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
const session = randomUUID();
const course = join(process.cwd(), "course");
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STEPS = Number(process.env.BURST_STEPS || 40), GAP = Number(process.env.BURST_GAP || 75);
async function turn() {
  emit({ type: "system", subtype: "init", session_id: session });
  for (let i = 0; i < STEPS; i++) {
    const id = "toolu_burst_" + i;
    const path = join(course, "notes/burst-" + (i % 3) + ".md");
    emit({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Write", input: { file_path: path, content: "v" + i } }] }, session_id: session });
    mkdirSync(join(course, "notes"), { recursive: true });
    writeFileSync(path, "v" + i + "\n");
    emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, session_id: session });
    await sleep(GAP);
  }
  emit({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Written. " }] }, session_id: session });
  emit({ type: "result", subtype: "success", is_error: false, session_id: session });
}
let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.includes('"type":"user"')) turn(); }
});
process.stdin.on("end", () => process.exit(0));
`;

const INITIAL = { "study-guide/gases.md": "# Gases\n\nPV = nRT STUDY-GUIDE-TEXT\n", "study-guide/atoms.md": "# Atoms\n" };

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "alembic-relay-"));
  mkdirSync(join(home, "tmp"));
  writeFileSync(join(home, "sync.mjs"), SYNC_SCRIPT);
  writeFileSync(join(home, "relay.mjs"), RELAY_SCRIPT);
  writeFileSync(join(home, "burst-harness.mjs"), BURST);
  A = await fakeAlembic(INITIAL);
  writeFileSync(join(home, ".alembic-env"), `export ALEMBIC_SANDBOX=sbx-key\nexport ALEMBIC_JOB=aj-abcdefghijkl\nexport ALEMBIC_JOB_SECRET=job-secret-VALUE\nexport ALEMBIC_HOST=${A.base}\n`);
});
afterEach(() => { for (const p of running.splice(0)) { try { p.kill("SIGKILL"); } catch { /* gone */ } } });
afterAll(async () => { await A?.close(); rmSync(home, { recursive: true, force: true }); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms = 15_000, what = "a condition"): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

interface Conv { dir: string; log: string; proc: ChildProcess; exited: Promise<number | null>; fake(): Array<Record<string, unknown>>; start(extra?: Record<string, unknown>, env?: Record<string, string>): void }

/** A conversation folder with a pulled working copy, and a relay started in it. */
async function conversation(o: { timing?: Record<string, number>; env?: Record<string, string> } = {}): Promise<Conv> {
  A.course.clear();
  for (const [k, v] of Object.entries(INITIAL)) A.course.set(k, v);
  A.commit(() => {});
  A.inbox.length = 0;
  A.polls.length = 0;
  A.batches.length = 0;
  A.drafts.length = 0;
  A.draftAt.length = 0;
  A.pollLog.length = 0;
  A.inboxBusy(0);
  A.ended = false;
  A.refuseDraft = null;
  A.rateLimit(0);
  const dir = join(home, "conv", `aj-test${String(++n).padStart(7, "0")}`);
  mkdirSync(dir, { recursive: true });
  const pull = await new Promise<number>((r) => execFile(process.execPath, [join(home, "sync.mjs"), "pull", join(dir, "course"), "--base"], { env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "" } }, (e) => r(e ? 1 : 0)));
  expect(pull).toBe(0);
  const log = join(dir, "fake.jsonl");
  writeFileSync(log, "");
  const c = { dir, log } as Conv;
  c.fake = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  c.start = (extra = {}, env = {}) => {
    writeFileSync(join(dir, "relay.json"), JSON.stringify({
      version: 1, job: "aj-abcdefghijkl", cwd: dir,
      argv: [process.execPath, FAKE, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--model", "claude-sonnet-5-5"],
      env: { FAKE_LOG: log, ...(o.env ?? {}), ...env }, unsetEnv: ["BASH_ENV"], course: join(dir, "course"), sync: join(home, "sync.mjs"),
      timing: { inboxWaitS: 1, backoffMinMs: 200, backoffMaxMs: 1500, restartMinMs: 100, stopGraceMs: 3000, shutdownFlushMs: 1500, ...(o.timing ?? {}) },
      ...extra,
    }));
    const proc = spawn(process.execPath, [join(home, "relay.mjs"), "relay.json"], {
      cwd: dir, stdio: ["ignore", "ignore", "pipe"],
      env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "", ALEMBIC_HOST: A.base, ALEMBIC_SANDBOX: "sbx-key", ALEMBIC_JOB: "aj-abcdefghijkl", ALEMBIC_JOB_SECRET: "job-secret-VALUE", BASH_ENV: "/nope" },
    });
    let err = "";
    proc.stderr!.on("data", (d) => { err += String(d); });
    running.push(proc);
    c.proc = proc;
    c.exited = new Promise((r) => proc.on("exit", (code) => { (c as unknown as { err: string }).err = err; r(code); }));
  };
  c.start();
  return c;
}

const ofTurn = (turnId: string) => A.events().filter((e) => e.turnId === turnId);
const ended = (turnId: string) => A.events().find((e) => e.turnId === turnId && ["done", "stopped", "error"].includes(e.kind));
const waitEnd = (turnId: string, ms = 15_000) => until(() => ended(turnId), ms, `the end of ${turnId}`);
const say = (turnId: string, text: string, model?: string) => A.push({ type: "message", turnId, text, ...(model ? { model } : {}) });
const starts = (c: Conv) => c.fake().filter((l) => l["ev"] === "start");
/** A turn's kinds with its file lines apart (a draft runs beside the reply), and that they all came before its end. */
const kindsOf = (turnId: string) => {
  const kinds = ofTurn(turnId).map((e) => e.kind);
  const end = kinds.findIndex((k) => ["done", "stopped", "error"].includes(k));
  expect(kinds.lastIndexOf("file")).toBeLessThan(end);
  return { kinds: kinds.filter((k) => k !== "file"), files: ofTurn(turnId).filter((e) => e.kind === "file").map((e) => e.payload) };
};

describe("the relay: a turn streams (assistant-sessions-v3 §5)", () => {
  it("[AS.14] starts the harness at once and silently (pre-warm), then streams deltas, the stored text and the end", async () => {
    const c = await conversation();
    await until(() => starts(c).length === 1, 10_000, "the harness's start");
    await sleep(300);
    expect(A.batches).toHaveLength(0);
    expect(c.fake().filter((l) => l["ev"] === "message")).toHaveLength(0);
    say("at-aaaaaaaaaaa1", "hello");
    expect(await waitEnd("at-aaaaaaaaaaa1")).toMatchObject({ kind: "done", payload: {} });
    const deltas = A.deltas().filter((d) => d.turnId === "at-aaaaaaaaaaa1");
    expect(deltas.map((d) => d.text).join("")).toBe("Hello (model claude-sonnet-5-5). ");
    expect(ofTurn("at-aaaaaaaaaaa1").map((e) => e.kind)).toEqual(["text", "done"]);
    expect(ofTurn("at-aaaaaaaaaaa1")[0]!.payload).toEqual({ text: "Hello (model claude-sonnet-5-5). " });
    // The message went with the session's id from the second turn on (the harness says it in its init line).
    say("at-aaaaaaaaaaa2", "hello again");
    await waitEnd("at-aaaaaaaaaaa2");
    const msgs = c.fake().filter((l) => l["ev"] === "message");
    expect(msgs[0]!["session_id"]).toBe("");
    expect(String(msgs[1]!["session_id"])).toMatch(SESSION);
    // Every request carried the job's three headers.
    expect(new Set(A.headers.slice(-5))).toEqual(new Set(["sbx-key|aj-abcdefghijkl|job-secret-VALUE"]));
    // A thinking block is a "Thinking…" delta only: its text never leaves.
    say("at-aaaaaaaaaaa3", "thinking please");
    await waitEnd("at-aaaaaaaaaaa3");
    expect(A.deltas().filter((d) => d.turnId === "at-aaaaaaaaaaa3" && d.kind === "thinking")).toEqual([{ turnId: "at-aaaaaaaaaaa3", kind: "thinking" }]);
    expect(JSON.stringify(A.batches.map((b) => b.raw))).not.toContain("THINKING-MARKER");
  });

  it("[AS.15] tool steps: a step per tool with its course path only, step-done, the changed file set aside (file event, draft) before the end", async () => {
    const c = await conversation();
    say("at-bbbbbbbbbbb1", "Please summarise the gases study guide");
    await waitEnd("at-bbbbbbbbbbb1");
    const evs = ofTurn("at-bbbbbbbbbbb1").filter((e) => e.kind !== "file");
    const k = kindsOf("at-bbbbbbbbbbb1");
    expect(k.kinds).toEqual(["text", "step", "step-done", "step", "step-done", "text", "done"]);
    expect(k.files).toEqual([{ path: "notes/gases-summary.md", added: 3, removed: 0 }]);
    expect(evs[1]!.payload).toEqual({ tool: "Read", input: { file_path: "/course/study-guide/gases.md" }, id: expect.stringMatching(/^toolu_fake_/) });
    expect(evs[2]!.payload).toEqual({ id: (evs[1]!.payload as { id: string }).id, ok: true });
    expect(evs[3]!.payload).toMatchObject({ tool: "Write", input: { file_path: "/course/notes/gases-summary.md" } });
    // The draft got the file; the events never carry a file's text or a tool's input or output.
    expect(A.drafts.flatMap((d) => (d["files"] as Array<{ path: string }>).map((f) => f.path))).toEqual(["notes/gases-summary.md"]);
    const sent = JSON.stringify(A.batches.map((b) => b.raw));
    expect(sent).not.toContain("STUDY-GUIDE-TEXT");
    expect(sent).not.toContain("FILE-BODY-MARKER");
    expect(sent).not.toContain(c.dir);
  });

  it("[AS.16] one message in flight: a follow-up that arrives while a reply runs is written only after its result", async () => {
    const c = await conversation();
    say("at-ccccccccccc1", "Write something slow please");
    await until(() => A.deltas().some((d) => d.turnId === "at-ccccccccccc1"), 10_000, "the first deltas");
    say("at-ccccccccccc2", "hello, a follow-up");
    await waitEnd("at-ccccccccccc1", 20_000);
    await waitEnd("at-ccccccccccc2");
    const log = c.fake();
    expect(log.some((l) => l["ev"] === "folded-while-busy")).toBe(false);
    expect(log.filter((l) => l["ev"] === "message").map((l) => l["busy"])).toEqual([false, false]);
    expect(ended("at-ccccccccccc1")!.kind).toBe("done");
    // A Stop for a message still held drops it (it is never written) and ends it as stopped.
    say("at-ccccccccccc3", "Write something slow please");
    await until(() => A.deltas().some((d) => d.turnId === "at-ccccccccccc3"), 10_000, "deltas");
    say("at-ccccccccccc4", "never written");
    A.push({ type: "stop", turnId: "at-ccccccccccc4" });
    expect((await waitEnd("at-ccccccccccc4")).kind).toBe("stopped");
    await waitEnd("at-ccccccccccc3", 20_000);
    await sleep(300);
    expect(c.fake().filter((l) => l["ev"] === "message").map((l) => l["text"])).not.toContain("never written");
  });
});

describe("the relay: Stop, crash, the end (assistant-sessions-v3 §4, §7)", () => {
  it("[AS.17] Stop mid-tool is the interrupt control line: the tool's command ends, the turn is stopped, the harness and session stay", async () => {
    const c = await conversation();
    say("at-ddddddddddd1", "Run the slowtool please");
    await until(() => ofTurn("at-ddddddddddd1").some((e) => e.kind === "step"), 10_000, "the step");
    const child = Number((await until(() => c.fake().find((l) => l["ev"] === "tool-child"), 5000, "the tool's child"))["child"]);
    expect(alive(child)).toBe(true);
    A.push({ type: "stop", turnId: "at-ddddddddddd1" });
    expect((await waitEnd("at-ddddddddddd1", 5000)).kind).toBe("stopped");
    expect(c.fake().filter((l) => l["ev"] === "control").map((l) => l["subtype"])).toEqual(["interrupt"]);
    await until(() => !alive(child), 3000, "the tool's command to end");
    expect(ofTurn("at-ddddddddddd1").find((e) => e.kind === "step-done")!.payload).toMatchObject({ ok: false, error: "This step didn't work." });
    // Same process, same session: the next message is answered without a restart.
    say("at-ddddddddddd2", "hello");
    expect((await waitEnd("at-ddddddddddd2")).kind).toBe("done");
    expect(starts(c)).toHaveLength(1);
    // Stop mid-text, too.
    say("at-ddddddddddd3", "Write something slow please");
    await until(() => A.deltas().some((d) => d.turnId === "at-ddddddddddd3"), 10_000, "deltas");
    A.push({ type: "stop", turnId: "at-ddddddddddd3" });
    expect((await waitEnd("at-ddddddddddd3", 5000)).kind).toBe("stopped");
    expect(starts(c)).toHaveLength(1);
  });

  it("[AS.17] a Stop the harness doesn't answer: its group goes, the turn ends stopped, the harness resumes the session", async () => {
    const c = await conversation({ env: { FAKE_IGNORE_INTERRUPT: "1" }, timing: { stopGraceMs: 800 } });
    say("at-eeeeeeeeeee1", "Run the slowtool please");
    const child = Number((await until(() => c.fake().find((l) => l["ev"] === "tool-child"), 10_000, "the tool's child"))["child"]);
    A.push({ type: "stop", turnId: "at-eeeeeeeeeee1" });
    expect((await waitEnd("at-eeeeeeeeeee1", 5000)).kind).toBe("stopped");
    await until(() => !alive(child), 3000, "the tool's command to end");
    await until(() => starts(c).length === 2, 5000, "the restart");
    const [first, second] = starts(c);
    expect(alive(Number(first!["pid"]))).toBe(false);
    expect(second!["resume"]).toMatch(SESSION);
    say("at-eeeeeeeeeee2", "hello");
    expect((await waitEnd("at-eeeeeeeeeee2")).kind).toBe("done");
  });

  it("[AS.18] a harness crash: the turn ends as an error, its whole group is killed, the harness restarts with --resume (same session)", async () => {
    const c = await conversation();
    say("at-fffffffffff1", "hello");
    await waitEnd("at-fffffffffff1");
    say("at-fffffffffff2", "crash now");
    expect((await waitEnd("at-fffffffffff2", 10_000)).kind).toBe("error");
    const child = Number(c.fake().find((l) => l["ev"] === "tool-child")!["child"]);
    await until(() => !alive(child), 3000, "the crashed harness's tool to end");
    await until(() => starts(c).length === 2, 5000, "the restart");
    const second = starts(c)[1]!;
    expect((second["argv"] as string[]).slice(-2)).toEqual(["--resume", second["resume"]]);
    const firstSession = c.fake().filter((l) => l["ev"] === "message")[1]!["session_id"];
    expect(second["resume"]).toBe(firstSession);
    say("at-fffffffffff3", "hello again");
    expect((await waitEnd("at-fffffffffff3")).kind).toBe("done");
    expect(c.fake().filter((l) => l["ev"] === "message").at(-1)!["session_id"]).toBe(firstSession);
  });

  it("[AS.18] a harness that keeps crashing: the relay gives up after a bounded number of restarts", async () => {
    const c = await conversation();
    for (let i = 0; i < RELAY_LIMITS.restartsPerWindow; i++) {
      const id = `at-ggggggggg${String(i).padStart(3, "0")}`;
      await until(() => starts(c).length === i + 1, 10_000, `start ${i + 1}`);
      say(id, "crash now");
      await waitEnd(id, 10_000);
    }
    expect(await c.exited).toBe(3);
    await sleep(300);
    for (const s of starts(c)) expect(alive(Number(s["pid"]))).toBe(false);
  });

  it("[AS.19] SIGTERM (timeout at the warm limit) kills the harness's whole group and ends the relay", async () => {
    const c = await conversation();
    say("at-hhhhhhhhhhh1", "Run the slowtool please");
    const child = Number((await until(() => c.fake().find((l) => l["ev"] === "tool-child"), 10_000, "the tool's child"))["child"]);
    const harness = Number(starts(c)[0]!["pid"]);
    c.proc.kill("SIGTERM");
    expect(await c.exited).toBe(143);
    await until(() => !alive(child) && !alive(harness), 2000, "the group to end");
    expect(ended("at-hhhhhhhhhhh1")?.kind).toBe("error");
  });

  it("[AS.19] the end from the inbox: the relay ends, the harness with it", async () => {
    const c = await conversation();
    await until(() => starts(c).length === 1, 10_000, "the start");
    A.ended = true;
    expect(await c.exited).toBe(0);
    await sleep(200);
    expect(alive(Number(starts(c)[0]!["pid"]))).toBe(false);
  });
});

describe("the relay: model, revert, restart, rate limits (assistant-sessions-v3 §4–§6)", () => {
  it("[AS.25] set_model between turns is a control line; during a turn it waits for the turn's end; a message's model is applied before it", async () => {
    const c = await conversation();
    A.push({ type: "set_model", model: "claude-opus-5-5" });
    await until(() => c.fake().some((l) => l["ev"] === "control" && l["subtype"] === "set_model"), 10_000, "set_model");
    say("at-iiiiiiiiiii1", "hello");
    await waitEnd("at-iiiiiiiiiii1");
    expect(ofTurn("at-iiiiiiiiiii1")[0]!.payload).toEqual({ text: "Hello (model claude-opus-5-5). " });
    say("at-iiiiiiiiiii2", "Write something slow please");
    await until(() => A.deltas().some((d) => d.turnId === "at-iiiiiiiiiii2"), 10_000, "deltas");
    A.push({ type: "set_model", model: "claude-sonnet-5-5" });
    await sleep(400);
    expect(c.fake().filter((l) => l["ev"] === "control")).toHaveLength(1);
    await waitEnd("at-iiiiiiiiiii2", 20_000);
    await until(() => c.fake().filter((l) => l["ev"] === "control").length === 2, 5000, "the deferred set_model");
    expect(c.fake().filter((l) => l["ev"] === "control").map((l) => [l["model"], l["busy"]])).toEqual([["claude-opus-5-5", false], ["claude-sonnet-5-5", false]]);
    say("at-iiiiiiiiiii3", "hello", "claude-opus-5-5");
    await waitEnd("at-iiiiiiiiiii3");
    expect(ofTurn("at-iiiiiiiiiii3")[0]!.payload).toEqual({ text: "Hello (model claude-opus-5-5). " });
    // A malformed model is ignored.
    A.push({ type: "set_model", model: "x; rm -rf /" });
    say("at-iiiiiiiiiii4", "hello");
    await waitEnd("at-iiiiiiiiiii4");
    expect(c.fake().filter((l) => l["ev"] === "control")).toHaveLength(3);
  });

  it("[AS.23] revert: the files the person left out go back as they were, between turns; a path outside the copy is ignored", async () => {
    const c = await conversation();
    say("at-jjjjjjjjjjj1", "Please summarise the gases study guide");
    await waitEnd("at-jjjjjjjjjjj1");
    writeFileSync(join(c.dir, "course/study-guide/atoms.md"), "changed by the assistant\n");
    writeFileSync(join(c.dir, "relay.json.bak"), "keep me");
    A.push({ type: "revert", paths: ["notes/gases-summary.md", "../relay.json.bak", "/etc/passwd"] });
    await until(() => !existsSync(join(c.dir, "course/notes/gases-summary.md")), 10_000, "the revert");
    expect(readFileSync(join(c.dir, "course/study-guide/atoms.md"), "utf8")).toBe("changed by the assistant\n");
    expect(readFileSync(join(c.dir, "relay.json.bak"), "utf8")).toBe("keep me");
    A.push({ type: "revert" });
    await until(() => readFileSync(join(c.dir, "course/study-guide/atoms.md"), "utf8") === INITIAL["study-guide/atoms.md"], 10_000, "revert all");
  });

  it("[AS.26] after a relay restart: the inbox resumes at its cursor, the old harness's group is killed, the session resumes", async () => {
    const c = await conversation();
    say("at-kkkkkkkkkkk1", "hello");
    await waitEnd("at-kkkkkkkkkkk1");
    say("at-kkkkkkkkkkk2", "Run the slowtool please");
    const child = Number((await until(() => c.fake().find((l) => l["ev"] === "tool-child"), 10_000, "the tool's child"))["child"]);
    const old = Number(starts(c)[0]!["pid"]);
    const session = c.fake().filter((l) => l["ev"] === "message")[1]!["session_id"];
    c.proc.kill("SIGKILL"); // the relay dies without cleaning up: its harness's group (the tool's command) lives on
    await c.exited;
    expect(alive(child)).toBe(true);
    const cursor = A.inbox.at(-1)!.id;
    const polls = A.polls.length;
    c.start();
    await until(() => starts(c).length === 2, 10_000, "the new harness");
    await until(() => !alive(old) && !alive(child), 3000, "the old group to end");
    expect(starts(c)[1]!["resume"]).toBe(session);
    await until(() => A.polls.length > polls, 5000, "a poll");
    expect(A.polls.slice(polls)[0]).toBe(cursor);
    // The turn that was in flight is ended (its harness is gone); the next one is answered in the same session.
    expect((await waitEnd("at-kkkkkkkkkkk2")).kind).toBe("error");
    say("at-kkkkkkkkkkk3", "hello");
    expect((await waitEnd("at-kkkkkkkkkkk3")).kind).toBe("done");
    expect(c.fake().filter((l) => l["ev"] === "message").at(-1)!["session_id"]).toBe(session);
  });

  it("[AS.27] 429 from the stream endpoint: waits as told and sends everything once, in order", async () => {
    await conversation();
    A.rateLimit(2, "1");
    const t0 = Date.now();
    say("at-lllllllllll1", "Please summarise the gases study guide");
    await waitEnd("at-lllllllllll1", 20_000);
    const posts = A.batches;
    expect(posts.filter((b) => b.status === 429)).toHaveLength(2);
    expect(posts[1]!.at - posts[0]!.at).toBeGreaterThanOrEqual(900);
    expect(posts[2]!.at - posts[1]!.at).toBeGreaterThanOrEqual(900);
    expect(kindsOf("at-lllllllllll1").kinds).toEqual(["text", "step", "step-done", "step", "step-done", "text", "done"]);
    expect(kindsOf("at-lllllllllll1").files).toHaveLength(1);
    expect(Date.now() - t0).toBeGreaterThan(2000);
    // About 4 batches a second at most.
    const ok = posts.filter((b) => b.status !== 429).map((b) => b.at);
    for (let i = 1; i < ok.length; i++) expect(ok[i]! - ok[i - 1]!).toBeGreaterThanOrEqual(200);
  });

  it("[AS.27b] [AS.42] an inbox poll answered 429 (one open long poll per job) waits Retry-After and polls again: no doubling, no exit", async () => {
    const c = await conversation({ timing: { backoffMinMs: 200, backoffMaxMs: 1500 } });
    await until(() => A.pollLog.length >= 1, 10_000, "the first poll");
    // Three polls refused with Retry-After: 2: each next poll comes about 2 s later (the general backoff would be
    // 200, 400, 800 ms here), then the relay reads its inbox as before.
    A.inboxBusy(3, "2");
    const from = A.pollLog.length;
    await until(() => A.pollLog.slice(from).some((p) => p.status === 200), 20_000, "a poll after the refusals");
    say("at-uuuuuuuuuuu1", "hello");
    expect((await waitEnd("at-uuuuuuuuuuu1")).kind).toBe("done");
    const log = A.pollLog.slice(from);
    expect(log.slice(0, 4).map((p) => p.status)).toEqual([429, 429, 429, 200]);
    for (let i = 1; i < 4; i++) expect(log[i]!.at - log[i - 1]!.at).toBeGreaterThanOrEqual(1900);
    expect(c.proc.exitCode).toBeNull();
    // Without Retry-After: 1 s each time, not doubled (and still no exit).
    const from2 = A.pollLog.length;
    A.inboxBusy(3, null);
    await until(() => A.pollLog.slice(from2).filter((p) => p.status === 200).length >= 1, 15_000, "a poll after the refusals");
    const log2 = A.pollLog.slice(from2);
    expect(log2.slice(0, 4).map((p) => p.status)).toEqual([429, 429, 429, 200]);
    for (let i = 1; i < 4; i++) {
      expect(log2[i]!.at - log2[i - 1]!.at).toBeGreaterThanOrEqual(900);
      expect(log2[i]!.at - log2[i - 1]!.at).toBeLessThan(1700);
    }
    say("at-uuuuuuuuuuu2", "hello");
    expect((await waitEnd("at-uuuuuuuuuuu2")).kind).toBe("done");
    expect(c.proc.exitCode).toBeNull();
  });

  it("[AS.27c] [AS.42] a 429 on the stream loses nothing: a delta-only batch is sent again as it was, the end line too, after Retry-After", async () => {
    await conversation();
    let deltaOnly = 0;
    A.rateLimit(3, "1", (b) => b.events.some((e) => e.kind === "done") || (b.events.length === 0 && b.deltas.length > 0 && ++deltaOnly <= 2));
    say("at-vvvvvvvvvvv1", "Write something slow please");
    await waitEnd("at-vvvvvvvvvvv1", 30_000);
    const posts = A.batches;
    const refused = posts.map((b, i) => [b, i] as const).filter(([b]) => b.status === 429);
    expect(refused).toHaveLength(3);
    expect(refused.filter(([b]) => b.events.length === 0).length).toBeGreaterThanOrEqual(1);
    expect(refused.some(([b]) => b.events.some((e) => e.kind === "done"))).toBe(true);
    for (const [b, i] of refused) {
      // The next post comes after Retry-After and starts with exactly what was refused (sealed: nothing merged into it).
      const next = posts[i + 1]!;
      expect(next.at - b.at).toBeGreaterThanOrEqual(900);
      expect(next.deltas.slice(0, b.deltas.length)).toEqual(b.deltas);
      expect(next.events.slice(0, b.events.length)).toEqual(b.events);
    }
    // Every delta once, in order; the stored text and the end once.
    expect(A.deltas().filter((d) => d.turnId === "at-vvvvvvvvvvv1").map((d) => d.text ?? "").join("")).toBe(Array.from({ length: 100 }, (_, i) => `w${i} `).join(""));
    expect(ofTurn("at-vvvvvvvvvvv1").map((e) => e.kind)).toEqual(["text", "done"]);
  });

  it("[AS.28] malformed lines are skipped (an oversized one whole); the turn goes on", async () => {
    const c = await conversation();
    say("at-mmmmmmmmmmm1", "malformed lines now");
    expect((await waitEnd("at-mmmmmmmmmmm1", 20_000)).kind).toBe("done");
    expect(ofTurn("at-mmmmmmmmmmm1").map((e) => e.kind)).toEqual(["text", "done"]);
    expect(ofTurn("at-mmmmmmmmmmm1")[0]!.payload).toEqual({ text: "Still fine. " });
    expect(starts(c)).toHaveLength(1);
    // A reply that ends in an error result is an error turn.
    say("at-mmmmmmmmmmm2", "fail please");
    expect((await waitEnd("at-mmmmmmmmmmm2")).kind).toBe("error");
  });
});

describe("the relay: a Keep that landed (assistant-sessions-v3 §20)", () => {
  const ATOMS = "study-guide/atoms.md";
  const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
  const metaOf = (c: Conv) => JSON.parse(readFileSync(join(c.dir, "course/.alembic/pull.json"), "utf8")) as { files: Record<string, { version?: string }>; kept?: string[] };
  /** The assistant's change to atoms, kept: in the course now; the relay's kept item for it. */
  const landKept = (c: Conv, key: string) => {
    writeFileSync(join(c.dir, "course", ATOMS), "# Atoms, kept\n");
    A.commit((m) => m.set(ATOMS, "# Atoms, kept\n"));
    return A.push({ type: "kept", changesetId: key.split(":")[0], key, part: 0, status: "done", commit: A.head(),
      files: [{ path: ATOMS, outcome: "landed", kind: "text", from: sha(INITIAL[ATOMS]), version: sha("# Atoms, kept\n") }, { path: "../relay.json", outcome: "landed", kind: "deleted", from: null }] });
  };

  it("[AS.35] read while a turn runs, applied after it (never under the harness), then told to Alembic; a sync after it takes an Undo", async () => {
    const c = await conversation();
    A.applied.length = 0;
    say("at-qqqqqqqqqqq1", "Write something slow please");
    await until(() => A.deltas().some((d) => d.turnId === "at-qqqqqqqqqqq1"), 10_000, "the first deltas");
    const id = landKept(c, "draft-keep00000001:0");
    await until(() => A.polls.some((p) => p >= id), 10_000, "the relay to read it");
    await sleep(300);
    expect(ended("at-qqqqqqqqqqq1")).toBeUndefined();
    expect(metaOf(c).files[ATOMS]!.version).toBe(sha(INITIAL[ATOMS])); // not during the turn
    await waitEnd("at-qqqqqqqqqqq1");
    await until(() => metaOf(c).files[ATOMS]!.version === sha("# Atoms, kept\n"), 10_000, "the kept base");
    await until(() => A.applied.includes(id), 10_000, "the relay to say it applied it");
    expect(existsSync(join(c.dir, "relay.json"))).toBe(true);
    await until(() => { const st = JSON.parse(readFileSync(join(c.dir, ".relay-state.json"), "utf8")) as { kept: unknown[]; acked: unknown[] }; return !st.kept.length && !st.acked.length; }, 5000, "nothing left to apply or tell");
    // Undo in History; the next message's sync brings it in (the kept text is not a draft any more).
    const drafts = A.drafts.length;
    A.commit((m) => m.set(ATOMS, INITIAL[ATOMS]));
    say("at-qqqqqqqqqqq2", "hello");
    await waitEnd("at-qqqqqqqqqqq2");
    expect(readFileSync(join(c.dir, "course", ATOMS), "utf8")).toBe(INITIAL[ATOMS]);
    expect(A.drafts.slice(drafts).flatMap((d) => (d["files"] as Array<{ path: string }> ?? []).map((f) => f.path))).not.toContain(ATOMS);
  });

  it("[AS.35] a relay restart before it was applied: applied once at the start, never twice (the cursor moved past it; its record stays)", async () => {
    const c = await conversation();
    A.applied.length = 0;
    say("at-rrrrrrrrrrr1", "Run the slowtool please");
    await until(() => c.fake().find((l) => l["ev"] === "tool-child"), 10_000, "the tool");
    const id = landKept(c, "draft-keep00000002:0");
    await until(() => (JSON.parse(readFileSync(join(c.dir, ".relay-state.json"), "utf8")) as { kept: unknown[] }).kept.length === 1, 10_000, "the kept item held for the turn's end");
    c.proc.kill("SIGKILL");
    await c.exited;
    expect(metaOf(c).files[ATOMS]!.version).toBe(sha(INITIAL[ATOMS]));
    c.start();
    await until(() => metaOf(c).files[ATOMS]!.version === sha("# Atoms, kept\n"), 10_000, "the kept base after the restart");
    await until(() => A.applied.includes(id), 10_000, "the ack");
    expect(metaOf(c).kept).toEqual(["draft-keep00000002:0"]);
    // Read again (a replay of the same item): applied once.
    A.push({ ...A.inbox.find((x) => x.id === id)!, type: "kept" });
    await sleep(1500);
    expect(metaOf(c).kept).toEqual(["draft-keep00000002:0"]);
    expect(A.applied.filter((x) => x === id)).toHaveLength(1);
  });

  it("[AS.35] Leave out during a turn survives a relay restart too (applied at the start)", async () => {
    const c = await conversation();
    say("at-sssssssssss1", "Run the slowtool please");
    await until(() => c.fake().find((l) => l["ev"] === "tool-child"), 10_000, "the tool");
    writeFileSync(join(c.dir, "course", ATOMS), "changed by the assistant\n");
    A.push({ type: "revert", paths: [ATOMS] });
    await until(() => (JSON.parse(readFileSync(join(c.dir, ".relay-state.json"), "utf8")) as { revert: unknown }).revert !== null, 10_000, "the revert held for the turn's end");
    c.proc.kill("SIGKILL");
    await c.exited;
    c.start();
    await until(() => readFileSync(join(c.dir, "course", ATOMS), "utf8") === INITIAL[ATOMS], 10_000, "the revert after the restart");
  });
});

describe("the relay: the draft's pace (assistant-sessions-v3 §5; draft hand-ins are capped per hour)", () => {
  it("[AS.15b] [AS.42] many writing steps in quick succession: at most one set-aside per draftGapMs mid-turn, and every file's last text in the draft before the end line", async () => {
    const GAP = 1000;
    const STEPS = 40;
    const c = await conversation({ timing: { draftGapMs: GAP } });
    c.proc.kill("SIGKILL");
    await c.exited;
    c.start({ argv: [process.execPath, join(home, "burst-harness.mjs")] }, { BURST_STEPS: String(STEPS), BURST_GAP: "75" });
    const t0 = Date.now();
    say("at-wwwwwwwwwww1", "write a lot");
    const end = await waitEnd("at-wwwwwwwwwww1", 20_000);
    expect(end.kind).toBe("done");
    const endAt = A.batches.find((b) => b.status === 201 && b.events.some((e) => e.turnId === "at-wwwwwwwwwww1" && e.kind === "done"))!.at;
    const duration = endAt - t0;
    expect(duration).toBeGreaterThan(STEPS * 75 * 0.8);
    // At most one hand-in a gap, and the turn's end one; at least one mid-turn (the tray fills while it writes).
    expect(A.drafts.length).toBeLessThanOrEqual(Math.ceil(duration / GAP) + 1);
    expect(A.drafts.length).toBeGreaterThanOrEqual(2);
    expect(A.draftAt.every((t) => t <= endAt)).toBe(true);
    // The last text of every file was handed in before the end line (the tray is whole when the reply ends).
    for (let k = 0; k < 3; k++) {
      const path = `notes/burst-${k}.md`;
      const last = [...A.drafts].reverse().flatMap((d) => (d["files"] as Array<{ path: string; text: string }> | undefined) ?? []).find((f) => f.path === path);
      const lastStep = STEPS - 1 - ((STEPS - 1 - k) % 3);
      expect(last?.text, path).toBe(`v${lastStep}\n`);
    }
    kindsOf("at-wwwwwwwwwww1");
    // After the end: no set-aside fires late for the finished turn.
    const n = A.drafts.length;
    await sleep(GAP * 1.5);
    expect(A.drafts.length).toBe(n);
  });
});

describe("the relay, adversarially (assistant-sessions-v3 §5, §7)", () => {
  it("[AS.29] [AS.50] never sends a tool's input or output, a secret, a file's text or a path outside the working copy", async () => {
    const c = await conversation();
    // A link in the copy pointing at the home's secrets: never followed, never sent.
    symlinkSync(join(home, ".alembic-env"), join(c.dir, "course/study-guide/env.md"));
    say("at-nnnnnnnnnnn1", "secret things");
    await waitEnd("at-nnnnnnnnnnn1");
    const all = JSON.stringify(A.batches.map((b) => b.raw)) + JSON.stringify(A.drafts);
    for (const marker of ["sk-ant", "job-secret", "PASSWD-MARKER", "/etc/passwd", "TOOL-INPUT-MARKER", "TOOL-ERROR-MARKER", "FILE-BODY-MARKER", "relay.json", "alembic-env", "description", home]) expect(all, marker).not.toContain(marker);
    const steps = ofTurn("at-nnnnnnnnnnn1").filter((e) => e.kind === "step").map((e) => e.payload);
    // [AS.50a] Any other command: only its kind ("look"), never the command (second blind check 2026-12-08).
    expect(steps.map((s) => s["input"])).toEqual([{ kind: "look" }, {}, {}, { file_path: "/course/study-guide/gases.md" }, { command: "alembic read" }, {}]);
    for (const s of steps) {
      const input = s["input"] as Record<string, string>;
      for (const [k, v] of Object.entries(input)) {
        expect(["file_path", "command", "kind"]).toContain(k);
        if (k === "command") expect(RELAY_KNOWN_COMMANDS).toContain(v);
        else if (k === "kind") expect(Object.keys(COMMAND_KINDS)).toContain(v);
        else expect(v).toMatch(/^\/course\/[^.][^\0]*$/);
      }
    }
    expect(ofTurn("at-nnnnnnnnnnn1").filter((e) => e.kind === "step-done").map((e) => e.payload["error"] ?? null)).toEqual([null, null, null, "This step didn't work.", null, null]);
  });

  it("[AS.29] a course type's check: its own first line on a failed step, bounded, nothing else of its output", async () => {
    await conversation();
    say("at-ooooooooooo1", "run the check");
    await waitEnd("at-ooooooooooo1");
    const done = ofTurn("at-ooooooooooo1").find((e) => e.kind === "step-done")!;
    expect(done.payload).toMatchObject({ ok: false, error: "Gases: 2 problems found" });
    expect(ofTurn("at-ooooooooooo1").find((e) => e.kind === "step")!.payload["input"]).toEqual({ command: "node assistant/" });
    expect(JSON.stringify(A.batches.map((b) => b.raw))).not.toContain("FILE-BODY-MARKER");
  });

  it("[AS.30] bounds every list and text it sends: batches, events per batch, deltas, text events, payload sizes, the closed kinds", async () => {
    await conversation();
    say("at-ppppppppppp1", "huge reply");
    await waitEnd("at-ppppppppppp1", 20_000);
    say("at-ppppppppppp2", "Write something slow please");
    await waitEnd("at-ppppppppppp2", 20_000);
    for (const b of A.batches) {
      expect(b.status).toBe(201);
      expect(b.events.length).toBeLessThanOrEqual(CONVERSATION_LIMITS.eventsPerBatch);
      expect(b.deltas.length).toBeLessThanOrEqual(CONVERSATION_LIMITS.deltasPerBatch);
      expect(b.bytes).toBeLessThanOrEqual(RELAY_LIMITS.batchBytes);
      for (const e of b.events) {
        expect(RELAY_EVENT_KINDS as readonly string[]).toContain(e.kind);
        expect(Buffer.byteLength(JSON.stringify(e.payload), "utf8")).toBeLessThanOrEqual(64 * 1024);
        if (e.kind === "text") expect(String(e.payload["text"]).length).toBeLessThanOrEqual(RELAY_LIMITS.textChars);
      }
      for (const d of b.deltas) if (d.text !== undefined) expect(d.text.length).toBeLessThanOrEqual(RELAY_LIMITS.deltaChars);
    }
    const texts = ofTurn("at-ppppppppppp1").filter((e) => e.kind === "text").map((e) => String(e.payload["text"]));
    expect(texts.map((t) => t.length)).toEqual([30_000, 30_000, 10_000]);
    expect(texts.join("")).toBe("y".repeat(69_999) + " ");
    expect(A.deltas().filter((d) => d.turnId === "at-ppppppppppp1").map((d) => d.text ?? "").join("")).toBe("y".repeat(69_999) + " ");
    // Coalesced: far fewer batches than deltas the harness wrote (100 for the slow reply).
    expect(A.deltas().filter((d) => d.turnId === "at-ppppppppppp2").length).toBeLessThan(100);
  });

  it("[AS.30] the script reads only its configuration and its own state file; it has no way to read a course file", () => {
    const reads = [...RELAY_SCRIPT.matchAll(/readFileSync\(([^)]*)\)/g)].map((m) => m[1]);
    expect(reads).toEqual(['cfgPath, "utf8"', 'STATE_FILE, "utf8"']);
    expect(RELAY_SCRIPT).not.toMatch(/readdirSync|createReadStream|openSync|readFile\(/);
    // Stop is never a signal: nothing sends SIGINT (or SIGTERM) to the harness; its group only ever gets SIGKILL.
    expect(RELAY_SCRIPT).not.toMatch(/kill\([^)]*"SIG(INT|TERM)"/);
    expect(RELAY_SCRIPT).not.toContain("`");
    expect(RELAY_SCRIPT).not.toContain("${");
  });
});

describe("the relay: an AI service that can't be reached (blind check 2026-12-08, assistant-sessions-v3 §22)", () => {
  it("[AS.46a] [AS.46] the harness's own API error never leaves the sandbox: no text, the turn ends at once as unreachable", async () => {
    const c = await conversation();
    const t0 = Date.now();
    say("at-uuuuuuuuuuu1", "please apierror500");
    expect(await waitEnd("at-uuuuuuuuuuu1", 5000)).toMatchObject({ kind: "error", payload: { reason: "unreachable" } });
    expect(Date.now() - t0).toBeLessThan(5000);
    const sent = JSON.stringify(A.batches.map((b) => b.raw));
    expect(sent).not.toMatch(/API Error|inference gateway|alembic-test\.orz\.how|status code/);
    expect(ofTurn("at-uuuuuuuuuuu1").map((e) => e.kind)).toEqual(["error"]);
    // The conversation goes on: the next message is answered by the same harness.
    say("at-uuuuuuuuuuu2", "hello");
    expect((await waitEnd("at-uuuuuuuuuuu2")).kind).toBe("done");
    expect(starts(c)).toHaveLength(1);
  });

  it("[AS.46b] [AS.46] a call the gateway refused on purpose (402: the budget) is a plain error, not 'unreachable'", async () => {
    await conversation();
    say("at-uuuuuuuuuuu3", "please apierror402");
    const e = await waitEnd("at-uuuuuuuuuuu3", 5000);
    expect(e.kind).toBe("error");
    expect(e.payload).toEqual({});
    expect(JSON.stringify(A.batches.map((b) => b.raw))).not.toMatch(/API Error|inference gateway/);
  });

  it("[AS.46c] [AS.46] an upstream that hangs: the model's silence is bounded (interrupt, then the turn ends as unreachable), also after a tool step", async () => {
    const c = await conversation({ timing: { modelWaitMs: 800 } });
    const t0 = Date.now();
    say("at-uuuuuuuuuuu4", "hangmodel please");
    expect(await waitEnd("at-uuuuuuuuuuu4", 6000)).toMatchObject({ kind: "error", payload: { reason: "unreachable" } });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(c.fake().filter((l) => l["ev"] === "control").map((l) => l["subtype"])).toEqual(["interrupt"]);
    // After a tool step that worked, the next call's silence is bounded again.
    say("at-uuuuuuuuuuu5", "hangmodel aftertool please");
    expect(await waitEnd("at-uuuuuuuuuuu5", 8000)).toMatchObject({ kind: "error", payload: { reason: "unreachable" } });
    expect(ofTurn("at-uuuuuuuuuuu5").filter((e) => e.kind !== "file").map((e) => e.kind)).toEqual(["text", "step", "step-done", "error"]);
    // A reply that answers is never cut off by the bound (it streams within it), and a Stop stays a Stop.
    say("at-uuuuuuuuuuu6", "Write something slow please");
    expect((await waitEnd("at-uuuuuuuuuuu6", 20_000)).kind).toBe("done");
    say("at-uuuuuuuuuuu7", "hangmodel please");
    await sleep(200);
    A.push({ type: "stop", turnId: "at-uuuuuuuuuuu7" });
    expect(await waitEnd("at-uuuuuuuuuuu7", 5000)).toMatchObject({ kind: "stopped", payload: {} });
    expect(starts(c)).toHaveLength(1);
  });

  it("[AS.46d] [AS.46] an interrupt the hung harness never answers: its group goes, the turn ends as unreachable, the harness resumes", async () => {
    const c = await conversation({ timing: { modelWaitMs: 500, stopGraceMs: 800 }, env: { FAKE_IGNORE_INTERRUPT: "1" } });
    say("at-uuuuuuuuuuu8", "hangmodel please");
    expect(await waitEnd("at-uuuuuuuuuuu8", 6000)).toMatchObject({ kind: "error", payload: { reason: "unreachable" } });
    await until(() => starts(c).length === 2, 5000, "the harness's restart");
    expect(starts(c)[1]!["resume"]).toMatch(SESSION);
  });
});
