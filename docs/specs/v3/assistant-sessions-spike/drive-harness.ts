// Phase 0 spike: drive one long-running `claude -p --input-format stream-json --output-format stream-json`
// process the way the relay would, and time everything. Writes a timeline (every stdout line with its
// ms offset) and a summary to OUT_DIR. No secrets: the harness talks to whatever ANTHROPIC_BASE_URL says
// (the local stub by default) with a dummy key, or, with MODE=real, uses the machine's existing login
// and no base URL at all.
//
// Run: node --experimental-strip-types --no-warnings drive-harness.ts <scenario>
// Scenarios: protocol (a, b, c, queue, then kill and resume = d), repeat, toolint, sigint, queue, killmid, real
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const scenario = process.argv[2] ?? 'protocol';
const OUT = process.env.OUT_DIR ?? `/tmp/as-spike/out-${scenario}`;
const CWD = process.env.COURSE_DIR ?? '/tmp/as-spike/work';
const MODE = process.env.MODE ?? 'stub';
const MODEL = process.env.MODEL ?? 'sonnet';
mkdirSync(OUT, { recursive: true });
const TL = `${OUT}/timeline.jsonl`;
writeFileSync(TL, '');
const T0 = Date.now();
const now = () => Date.now() - T0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const notes: string[] = [];
const note = (s: string) => { const l = `[${String(now()).padStart(6)} ms] ${s}`; notes.push(l); console.log(l); };

function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  delete e.NODE_OPTIONS;
  Object.assign(e, {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
  });
  if (MODE !== 'real') {
    Object.assign(e, { ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? 'http://127.0.0.1:8787', ANTHROPIC_API_KEY: 'sk-stub-not-a-key', CLAUDE_CONFIG_DIR: '/tmp/as-spike/config' });
  }
  return e;
}

type Line = Record<string, any>;
class Harness {
  p: ChildProcessWithoutNullStreams;
  lines: { t: number; o: Line }[] = [];
  waiters: { pred: (o: Line) => boolean; res: (o: Line) => void }[] = [];
  sessionId = '';
  exited: Promise<number | null>;
  spawnedAt = now();
  constructor(extra: string[] = []) {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', MODEL, '--allowedTools', 'Read,Edit,Write,Bash(sleep *),Bash(cat *)',
      ...(MODE === 'real' ? ['--strict-mcp-config', '--setting-sources', 'project'] : []), ...extra];
    this.p = spawn('claude', args, { cwd: CWD, env: env() });
    note(`spawned pid ${this.p.pid}: claude ${args.join(' ')}`);
    createInterface({ input: this.p.stdout }).on('line', (l) => {
      let o: Line; try { o = JSON.parse(l); } catch { o = { raw: l }; }
      const t = now();
      this.lines.push({ t, o });
      appendFileSync(TL, JSON.stringify({ t, pid: this.p.pid, o }) + '\n');
      if (o.session_id && !this.sessionId) this.sessionId = o.session_id;
      for (const w of [...this.waiters]) if (w.pred(o)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.res(o); }
    });
    this.p.stderr.on('data', (d) => appendFileSync(`${OUT}/stderr.txt`, d));
    this.exited = new Promise((r) => this.p.on('exit', (c, s) => { note(`pid ${this.p.pid} exited code=${c} signal=${s}`); r(c); }));
  }
  write(o: Line) { this.p.stdin.write(JSON.stringify(o) + '\n'); }
  user(text: string) { const t = now(); this.write({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: this.sessionId }); return t; }
  wait(pred: (o: Line) => boolean, ms = 60000): Promise<Line | null> {
    return Promise.race([new Promise<Line>((res) => this.waiters.push({ pred, res })), sleep(ms).then(() => null)]);
  }
  since(t: number) { return this.lines.filter((l) => l.t >= t); }
}

const isResult = (o: Line) => o.type === 'result';
const isDelta = (o: Line) => o.type === 'stream_event' && o.event?.delta?.type === 'text_delta';
const isToolStart = (o: Line) => o.type === 'stream_event' && o.event?.type === 'content_block_start' && o.event.content_block?.type === 'tool_use';
const isAnyStream = (o: Line) => o.type === 'stream_event';

/** Per-turn timing: first stream event, first text delta, first tool_use start, tool results, result. */
function turnReport(h: Harness, label: string, sentAt: number, endAt: number) {
  const ls = h.lines.filter((l) => l.t >= sentAt && l.t <= endAt);
  const first = (p: (o: Line) => boolean) => { const l = ls.find((x) => p(x.o)); return l ? l.t - sentAt : null; };
  const steps = ls.filter((l) => l.o.type === 'assistant' || (l.o.type === 'user' && Array.isArray(l.o.message?.content) && l.o.message.content.some((b: any) => b.type === 'tool_result')));
  const stepGaps = steps.map((l, i) => `${l.o.type === 'assistant' ? (l.o.message.content.map((b: any) => b.type === 'tool_use' ? `tool_use:${b.name}` : b.type).join('+')) : 'tool_result'}@${l.t - sentAt}${i ? ` (+${l.t - steps[i - 1].t})` : ''}`);
  const res = ls.find((l) => isResult(l.o));
  note(`${label}: first stream event ${first(isAnyStream)} ms, first text delta ${first(isDelta)} ms, first tool_use ${first(isToolStart)} ms, result ${res ? res.t - sentAt : null} ms (subtype=${res?.o.subtype}, is_error=${res?.o.is_error}, turns=${res?.o.num_turns}, session=${res?.o.session_id?.slice(0, 8)})`);
  note(`${label}: steps ${stepGaps.join(' | ')}`);
  const types = new Map<string, number>();
  for (const l of ls) { const k = l.o.type === 'stream_event' ? `stream_event:${l.o.event?.type}` : `${l.o.type}${l.o.subtype ? ':' + l.o.subtype : ''}`; types.set(k, (types.get(k) ?? 0) + 1); }
  note(`${label}: line types ${[...types].map(([k, v]) => `${k}×${v}`).join(', ')}`);
}

async function turn(h: Harness, label: string, text: string, timeout = 90000) {
  const sent = h.user(text);
  const r = await h.wait(isResult, timeout);
  turnReport(h, label, sent, now());
  return r;
}

async function protocol() {
  // Spawn → first line (process start cost; stream-json mode prints init only once a message arrives?)
  let h = new Harness();
  await sleep(3000);
  note(`lines before any input: ${h.lines.length} (${h.lines.map((l) => `${l.o.type}:${l.o.subtype ?? ''}@${l.t}`).join(', ')})`);

  // (a) streaming + tool events, with a real file read and write in the course copy
  await turn(h, 'T1 summarise (a)', 'Please summarise the gases study guide into notes/gases-summary.md');
  // (b) follow-up in the same process and session
  await turn(h, 'T2 follow-up (b)', 'Thanks. Anything else?');

  // (c1) interrupt mid-text with a control_request on stdin
  let sent = h.user('Write something slow please');
  await h.wait(isDelta);
  await sleep(1500);
  const ti = now();
  h.write({ type: 'control_request', request_id: 'int-1', request: { subtype: 'interrupt' } });
  note('sent control_request interrupt (mid-text)');
  const cr = await h.wait((o) => o.type === 'control_response', 5000);
  note(`control_response after ${now() - ti} ms: ${JSON.stringify(cr)?.slice(0, 200)}`);
  const r1 = await h.wait(isResult, 10000);
  note(`result after interrupt: ${now() - ti} ms, subtype=${r1?.subtype} is_error=${r1?.is_error} stop_reason=${r1?.stop_reason} result=${JSON.stringify(r1?.result)?.slice(0, 120)}`);
  turnReport(h, 'T3 slow+interrupt (c)', sent, now());
  note(`process alive after interrupt: ${h.p.exitCode === null}`);
  await turn(h, 'T4 after interrupt (c)', 'Are you still there?');

  // (c2) interrupt during a tool (Bash sleep 20)
  sent = h.user('Run the slowtool please');
  await h.wait((o) => o.type === 'assistant' && o.message.content.some((b: any) => b.type === 'tool_use'));
  await sleep(1500);
  const ti2 = now();
  h.write({ type: 'control_request', request_id: 'int-2', request: { subtype: 'interrupt' } });
  note('sent control_request interrupt (during Bash sleep 20)');
  const r2 = await h.wait(isResult, 25000);
  note(`result after tool interrupt: ${now() - ti2} ms, subtype=${r2?.subtype} is_error=${r2?.is_error}`);
  turnReport(h, 'T5 slowtool+interrupt (c)', sent, now());
  await turn(h, 'T6 after tool interrupt (c)', 'Hello again');

  // Queue: a second message while the first is still answering
  sent = h.user('Write something slow please');
  await h.wait(isDelta);
  const tq = h.user('A queued follow-up while you work');
  note('sent a second user message mid-reply');
  const q1 = await h.wait(isResult, 30000);
  note(`first result (queue test) at +${now() - sent} ms subtype=${q1?.subtype}`);
  const q2 = await h.wait(isResult, 30000);
  note(`second result (queue test) at +${now() - tq} ms after the queued message, subtype=${q2?.subtype}`);
  turnReport(h, 'T7/T8 queued', sent, now());

  // (d) kill -9 and resume
  const sid = h.sessionId;
  h.p.kill('SIGKILL');
  await h.exited;
  const tr = now();
  h = new Harness(['--resume', sid]);
  await sleep(200);
  const sentR = h.user('After the restart: do you remember what we did?');
  const firstLine = await h.wait(() => true, 30000);
  note(`resume: spawn→first stdout line ${now() - tr} ms (${firstLine?.type}:${firstLine?.subtype ?? ''})`);
  await h.wait(isResult, 60000);
  turnReport(h, 'T9 resumed (d)', sentR, now());
  note(`resumed session id ${h.sessionId} (was ${sid}); same=${h.sessionId === sid}`);
  // A second turn in the resumed process (warm again)
  await turn(h, 'T10 resumed follow-up', 'One more thing?');

  // Clean end: close stdin, process should exit by itself
  const te = now();
  h.p.stdin.end();
  await Promise.race([h.exited, sleep(10000)]);
  note(`stdin closed → exit after ${now() - te} ms (alive=${h.p.exitCode === null && h.p.signalCode === null})`);
}

async function sigint() {
  const h = new Harness();
  const sent = h.user('Write something slow please');
  await h.wait(isDelta);
  await sleep(1500);
  const ti = now();
  h.p.kill('SIGINT');
  note('sent SIGINT mid-text');
  const r = await h.wait(isResult, 5000);
  note(`after SIGINT: result=${r ? `${r.subtype} @${now() - ti} ms` : 'none in 5 s'}, alive=${h.p.exitCode === null && h.p.signalCode === null}`);
  await Promise.race([h.exited, sleep(3000)]);
  turnReport(h, 'SIGINT', sent, now());
  if (h.p.exitCode === null && h.p.signalCode === null) {
    await turn(h, 'after SIGINT', 'Are you still there?', 20000);
    h.p.kill('SIGKILL');
  }
}

async function real() {
  // The machine's own login, no proxy, small reads only: realistic latency for a warm process.
  let h = new Harness();
  await turn(h, 'R1 read+answer', 'Read study-guide/gases.md and tell me in two sentences what its first section covers. Do not change any file.', 180000);
  await turn(h, 'R2 follow-up', 'In one sentence: which gas law does slides/gases.slides.md introduce first? Do not change any file.', 180000);
  let sent = h.user('Write a 400-word paragraph about the history of the gas laws. Do not use any tool.');
  await h.wait(isDelta, 60000);
  await sleep(2000);
  const ti = now();
  h.write({ type: 'control_request', request_id: 'int-r', request: { subtype: 'interrupt' } });
  const cr = await h.wait((o) => o.type === 'control_response', 5000);
  note(`real: control_response after ${now() - ti} ms`);
  const r = await h.wait(isResult, 10000);
  note(`real: result after interrupt ${now() - ti} ms subtype=${r?.subtype}`);
  turnReport(h, 'R3 interrupt', sent, now());
  await turn(h, 'R4 after interrupt', 'Reply with just the word "ok".', 120000);
  const sid = h.sessionId;
  h.p.kill('SIGKILL');
  await h.exited;
  const tr = now();
  h = new Harness(['--resume', sid]);
  await turn(h, 'R5 resumed', 'Reply with just the name of the file you read first in this conversation.', 120000);
  note(`real resume: spawn→result ${now() - tr} ms; same session=${h.sessionId === sid}`);
  h.p.stdin.end();
  await Promise.race([h.exited, sleep(10000)]);
}

async function repeat() {
  // Repeated measurements on one warm process: 5 plain turns, 3 text interrupts, 3 tool interrupts.
  const h = new Harness();
  const spawnAt = now();
  await turn(h, 'cold first turn', 'Hello');
  note(`spawn → first result ${now() - spawnAt} ms`);
  for (let i = 0; i < 5; i++) await turn(h, `warm ${i}`, 'Hello again');
  for (let i = 0; i < 3; i++) {
    h.user('Write something slow please');
    await h.wait(isDelta); await sleep(1000);
    const ti = now();
    h.write({ type: 'control_request', request_id: `t${i}`, request: { subtype: 'interrupt' } });
    await h.wait((o) => o.type === 'control_response', 5000); const ack = now() - ti;
    await h.wait(isResult, 10000);
    note(`text interrupt ${i}: ack ${ack} ms, result ${now() - ti} ms`);
  }
  for (let i = 0; i < 3; i++) {
    h.user('Run the slowtool please');
    await h.wait((o) => o.type === 'assistant' && o.message.content.some((b: any) => b.type === 'tool_use'));
    await sleep(1000);
    const ti = now();
    h.write({ type: 'control_request', request_id: `b${i}`, request: { subtype: 'interrupt' } });
    await h.wait((o) => o.type === 'control_response', 5000); const ack = now() - ti;
    await h.wait(isResult, 25000);
    note(`tool interrupt ${i}: ack ${ack} ms, result ${now() - ti} ms`);
  }
  h.p.stdin.end();
  await Promise.race([h.exited, sleep(10000)]);
}

async function toolint() {
  // Interrupt during a running Bash tool at different delays after the tool_use arrives.
  const h = new Harness(process.env.DEBUG_FILE ? ['--debug-file', process.env.DEBUG_FILE] : []);
  await turn(h, 'warm-up', 'Hello');
  for (const d of [300, 1000, 2000, 4000, 1000, 1000]) {
    h.user('Run the slowtool please');
    const tu = await h.wait((o) => o.type === 'assistant' && o.message.content.some((b: any) => b.type === 'tool_use'), 20000);
    if (!tu) { note('no tool_use seen'); continue; }
    await sleep(d);
    const ti = now();
    h.write({ type: 'control_request', request_id: `b${d}-${ti}`, request: { subtype: 'interrupt' } });
    await h.wait((o) => o.type === 'control_response', 5000); const ack = now() - ti;
    const tr = await h.wait((o) => o.type === 'user' && Array.isArray(o.message?.content) && o.message.content.some((b: any) => b.type === 'tool_result'), 25000);
    const trAt = now() - ti;
    await h.wait(isResult, 25000);
    note(`tool interrupt ${d} ms after tool_use: ack ${ack} ms, tool_result ${tr ? trAt : 'none'} ms, result ${now() - ti} ms`);
    await sleep(300);
  }
  h.p.stdin.end();
  await Promise.race([h.exited, sleep(10000)]);
}

async function queue() {
  // (1) A follow-up sent while a multi-step turn is between tools: is it folded into the running turn
  //     (steering) or answered after it? (2) Stop with a queued follow-up: is the follow-up kept?
  const h = new Harness();
  await turn(h, 'warm-up', 'Hello');
  let sent = h.user('Please summarise the gases study guide into notes/gases-summary.md');
  await h.wait((o) => o.type === 'assistant' && o.message.content.some((b: any) => b.type === 'tool_use'));
  h.user('Also mention Boyle please');
  note('sent a follow-up right after the first tool_use');
  const a = await h.wait(isResult, 30000);
  note(`first result: ${a?.subtype} turns=${a?.num_turns}`);
  const b = await h.wait(isResult, 15000);
  note(`second result: ${b ? `${b.subtype} turns=${b.num_turns}` : 'none (follow-up was folded into the running turn)'}`);
  turnReport(h, 'steer', sent, now());

  sent = h.user('Write something slow please');
  await h.wait(isDelta);
  h.user('A queued follow-up');
  await sleep(500);
  const ti = now();
  h.write({ type: 'control_request', request_id: 'iq', request: { subtype: 'interrupt' } });
  const cr = await h.wait((o) => o.type === 'control_response', 5000);
  note(`interrupt with a queued follow-up: control_response ${JSON.stringify(cr?.response)}`);
  const r1 = await h.wait(isResult, 10000);
  note(`result 1 after ${now() - ti} ms: ${r1?.subtype}`);
  const r2 = await h.wait(isResult, 10000);
  note(`result 2: ${r2 ? `${r2.subtype} after ${now() - ti} ms (queued follow-up answered)` : 'none in 10 s (queued follow-up dropped)'}`);
  turnReport(h, 'stop-with-queue', sent, now());
  h.p.stdin.end();
  await Promise.race([h.exited, sleep(10000)]);
}

async function killmid() {
  // Crash in the middle of a turn (SIGKILL while a tool runs), then --resume: does the next turn work?
  let h = new Harness();
  await turn(h, 'warm-up', 'Hello');
  h.user('Run the slowtool please');
  await h.wait((o) => o.type === 'assistant' && o.message.content.some((b: any) => b.type === 'tool_use'));
  await sleep(500);
  const sid = h.sessionId;
  h.p.kill('SIGKILL');
  await h.exited;
  h = new Harness(['--resume', sid]);
  const r = await turn(h, 'after mid-turn kill + resume', 'Hello after the crash', 30000);
  note(`resume after mid-turn kill: ${r ? `${r.subtype} is_error=${r.is_error} result=${JSON.stringify(r.result)?.slice(0, 160)}` : 'no result'}`);
  h.p.stdin.end();
  await Promise.race([h.exited, sleep(10000)]);
}

const run = { protocol, sigint, real, repeat, toolint, queue, killmid }[scenario as 'protocol'];
await run();
writeFileSync(`${OUT}/summary.txt`, notes.join('\n') + '\n');
process.exit(0);
