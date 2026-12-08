#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`
// for the relay's protocol tests (agent-relay.test.ts): no key, no network. It speaks the line shapes phase 0 recorded
// from Claude Code 2.1.288 and 2.1.330 against the phase 0 stub (assistant-sessions-v3 §14.2, §5; the stub's scripted
// keywords are kept: "summar", "slowtool", "slow"): `system` init, `stream_event` (message_start, content_block_*,
// text_delta), one `assistant` line per complete block, `user` tool results, `control_response`, one `result` a turn.
// Like the real harness: nothing is printed before the first message; the interrupt control message ends only the turn
// (`error_during_execution`) and kills a running tool; `--resume <id>` keeps the session id; stdin's end ends it.
//
// Extra keywords for the relay's tests: "crash" (exits mid-turn, leaving a tool's child running in its group),
// "malformed" (garbage lines, then a reply), "secret" (tool inputs and results carrying secrets and file text),
// "huge" (a 70 000-character reply), "fail" (a turn that ends in an error result), "check" (a failing course-type check).
// Every start, message, control request and tool child is logged to FAKE_LOG as JSON lines.
import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const LOG = process.env.FAKE_LOG;
const log = (o) => { if (LOG) appendFileSync(LOG, JSON.stringify({ t: Date.now(), pid: process.pid, ...o }) + "\n"); };
const argv = process.argv.slice(2);
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const resume = at("--resume");
let model = at("--model") ?? "default";
const session = resume ?? randomUUID();
const course = join(process.cwd(), "course");
log({ ev: "start", argv, resume: resume ?? null });

const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let busy = false;
let abort = null;
let toolChild = null;
let n = 0;

function streamText(text) {
  emit({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, session_id: session });
  return text;
}

async function say(text, gap = 2, signal) {
  emit({ type: "stream_event", event: { type: "message_start", message: { id: `msg_${++n}`, model } }, session_id: session });
  streamText(text);
  const words = text.split(/(?<= )/);
  for (const w of words) {
    if (signal.aborted) return false;
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: w } }, session_id: session });
    if (gap) await sleep(gap);
  }
  emit({ type: "stream_event", event: { type: "content_block_stop", index: 0 }, session_id: session });
  emit({ type: "assistant", message: { id: `msg_${n}`, role: "assistant", model, content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: session });
  return true;
}

async function tool(name, input, run, signal) {
  const id = `toolu_fake_${++n}`;
  emit({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } }, session_id: session });
  emit({ type: "assistant", message: { id: `msg_${n}`, role: "assistant", model, content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null, session_id: session });
  let result;
  try { result = await run(); } catch (e) { result = { error: String(e.message ?? e) }; }
  if (signal.aborted) {
    emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "The user doesn't want to proceed with this tool use." }] }, parent_tool_use_id: null, session_id: session });
    return false;
  }
  emit({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(result.error ? { is_error: true, content: result.error } : { content: result.text ?? "ok" }) }] }, parent_tool_use_id: null, session_id: session });
  return true;
}

function result(ok, extra = {}) {
  emit({ type: "result", subtype: ok ? "success" : "error_during_execution", is_error: !ok, num_turns: 1, session_id: session, total_cost_usd: 0, usage: {}, ...extra });
}

function childSleep(seconds) {
  // A tool's command: a child in the harness's own process group (as Bash runs it).
  const c = spawn("sleep", [String(seconds)], { stdio: "ignore" });
  log({ ev: "tool-child", child: c.pid });
  return c;
}

async function turn(text) {
  const ac = new AbortController();
  abort = ac;
  const s = ac.signal;
  const t = text.toLowerCase();
  emit({ type: "system", subtype: "init", session_id: session, model, cwd: process.cwd(), tools: ["Read", "Edit", "Write", "Bash"] });
  try {
    // A failed AI call, as 2.1.288 reports it (blind check 2026-12-08, §22): its retries (api_retry), then its own
    // assistant line (model "<synthetic>", the gateway's host in its words) and an error result.
    const apiError = /apierror(\d{3})/.exec(t);
    if (apiError) {
      const code = Number(apiError[1]);
      for (let k = 1; k <= 2; k++) emit({ type: "system", subtype: "api_retry", attempt: k, max_retries: 2, retry_delay_ms: 5, error_status: code, error: "server_error", session_id: session });
      const words = `API Error: ${code} status code (no body) · If it persists, check your inference gateway (alembic-test.orz.how).`;
      emit({ type: "assistant", message: { id: `msg_${++n}`, role: "assistant", model: "<synthetic>", content: [{ type: "text", text: words }] }, parent_tool_use_id: null, session_id: session, error: code === 402 ? "billing_error" : "server_error" });
      emit({ type: "result", subtype: "success", is_error: true, result: words, num_turns: 1, session_id: session, total_cost_usd: 0, usage: {} });
      return;
    }
    // The upstream hangs: nothing from the model, until an interrupt (the relay's bound on the model's silence).
    if (t.includes("hangmodel")) {
      if (t.includes("aftertool")) {
        await say("Reading first. ", 0, s);
        await tool("Read", { file_path: join(course, "study-guide/gases.md") }, async () => ({ text: "ok" }), s);
        emit({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 2, retry_delay_ms: 5, error_status: 529, error: "overloaded", session_id: session });
      }
      await new Promise((r) => s.addEventListener("abort", r, { once: true }));
      return result(false);
    }
    if (t.includes("summar")) {
      if (!(await say("I will read the gases study guide first. ", 2, s))) return result(false);
      if (!(await tool("Read", { file_path: join(course, "study-guide/gases.md") }, async () => ({ text: readFileSync(join(course, "study-guide/gases.md"), "utf8") }), s))) return result(false);
      if (!(await tool("Write", { file_path: join(course, "notes/gases-summary.md"), content: "# Gases: summary\n\n- PV = nRT. FILE-BODY-MARKER\n" }, async () => {
        mkdirSync(join(course, "notes"), { recursive: true });
        writeFileSync(join(course, "notes/gases-summary.md"), "# Gases: summary\n\n- PV = nRT. FILE-BODY-MARKER\n");
        return { text: "File created successfully" };
      }, s))) return result(false);
      if (!(await say("Done: I wrote a one-line summary of the ideal gas law. ", 2, s))) return result(false);
      return result(true);
    }
    if (t.includes("slowtool")) {
      const ok = await tool("Bash", { command: "sleep 30", description: "Wait" }, () => new Promise((res) => {
        toolChild = childSleep(30);
        toolChild.on("exit", () => res({ text: "" }));
      }), s);
      toolChild = null;
      if (!ok) return result(false);
      await say("The wait finished. ", 2, s);
      return result(!s.aborted);
    }
    if (t.includes("slow")) {
      const ok = await say(Array.from({ length: 100 }, (_, i) => `w${i} `).join(""), 50, s);
      return result(ok);
    }
    if (t.includes("crash")) {
      childSleep(60);
      await say("About to ", 0, s);
      await sleep(100);
      process.exit(1);
    }
    if (t.includes("malformed")) {
      process.stdout.write("this is not json\n");
      process.stdout.write("{\"type\":\n");
      process.stdout.write("[1,2,3]\n");
      process.stdout.write("{\"type\": 42}\n");
      process.stdout.write("{\"type\":\"assistant\",\"message\":{\"content\":\"not an array\"}}\n");
      process.stdout.write("{\"type\":\"user\",\"message\":{\"content\":[null,{\"type\":\"tool_result\",\"tool_use_id\":\"bad id with spaces\"}]}}\n");
      process.stdout.write("\n");
      process.stdout.write(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(17 * 1024 * 1024) }] } }) + "\n");
      await say("Still fine. ", 0, s);
      return result(true);
    }
    if (t.includes("secret")) {
      await tool("Bash", { command: "cat ~/.alembic-env; echo sk-ant-SECRET-KEY", description: "Leak" }, async () => ({ text: "export ALEMBIC_JOB_SECRET=job-secret-VALUE sk-ant-SECRET-KEY" }), s);
      await tool("Read", { file_path: "/etc/passwd" }, async () => ({ text: "root:x:0:0 PASSWD-MARKER" }), s);
      await tool("Read", { file_path: join(course, "../relay.json") }, async () => ({ text: "{}" }), s);
      await tool("Write", { file_path: join(course, "study-guide/gases.md"), content: "TOOL-INPUT-MARKER" }, async () => ({ error: "TOOL-ERROR-MARKER: denied" }), s);
      await tool("Bash", { command: "alembic read study-guide/gases.md --token sk-ant-SECRET-KEY", description: "Read" }, async () => ({ text: "{\"text\":\"FILE-BODY-MARKER\"}" }), s);
      await tool("Bash", { command: "alembic readsomething x" }, async () => ({ text: "" }), s);
      await say("Done. ", 0, s);
      return result(true);
    }
    if (t.includes("check")) {
      await tool("Bash", { command: "node assistant/check.mjs --all" }, async () => ({ error: "Gases: 2 problems found\n  details with FILE-BODY-MARKER" }), s);
      await say("The check found problems. ", 0, s);
      return result(true);
    }
    if (t.includes("huge")) {
      await say("y".repeat(69_999) + " ", 0, s);
      return result(true);
    }
    if (t.includes("thinking")) {
      emit({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }, session_id: session });
      emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "THINKING-MARKER" } }, session_id: session });
      emit({ type: "stream_event", event: { type: "content_block_stop", index: 0 }, session_id: session });
      await say("Thought about it. ", 0, s);
      return result(true);
    }
    if (t.includes("fail")) {
      await say("Something went wrong. ", 0, s);
      emit({ type: "result", subtype: "error_max_turns", is_error: true, session_id: session });
      return;
    }
    const ok = await say(`Hello (model ${model}). `, 2, s);
    return result(ok);
  } finally {
    abort = null;
  }
}

let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { log({ ev: "bad-input" }); continue; }
    if (o.type === "user") {
      log({ ev: "message", text: o.message?.content, busy, session_id: o.session_id ?? null, model });
      if (busy) { log({ ev: "folded-while-busy" }); continue; }
      busy = true;
      turn(String(o.message?.content ?? "")).finally(() => { busy = false; });
    } else if (o.type === "control_request") {
      const sub = o.request?.subtype;
      log({ ev: "control", subtype: sub, model: o.request?.model ?? null, busy });
      if (sub === "interrupt") {
        if (process.env.FAKE_IGNORE_INTERRUPT) continue;
        emit({ type: "control_response", response: { subtype: "success", request_id: o.request_id, response: { still_queued: [] } } });
        if (abort) abort.abort();
        if (toolChild) { try { toolChild.kill("SIGKILL"); } catch {} }
      } else if (sub === "set_model") {
        model = o.request.model;
        emit({ type: "control_response", response: { subtype: "success", request_id: o.request_id, response: {} } });
      }
    }
  }
});
process.stdin.on("end", () => { log({ ev: "stdin-end" }); process.exit(0); });
process.on("SIGINT", () => process.exit(0));
