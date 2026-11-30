// Phase 0 spike: a tiny local stand-in for the Anthropic Messages API (streaming SSE), so the
// harness's stream-json protocol can be exercised without any key. No secrets: it accepts any
// x-api-key and never forwards anything. Every request is logged (path, size, betas, model,
// message count) to stub-log.jsonl, with the time the client went away (interrupt latency).
//
// Run: node --experimental-strip-types --no-warnings stub-messages-api.ts
// Env: STUB_PORT (8787), STUB_TTFB_MS (600: "model thinking" before the first byte),
//      COURSE_DIR (absolute path of the throwaway course, used in scripted tool calls),
//      STUB_LOG (path of the jsonl log), STUB_NO_COUNT=1 (answer count_tokens with 404, like Alembic's pass-through).
//
// Scripted behaviour, chosen by keywords in the turn's last plain-text user message:
//   "summar"    → Read study-guide/gases.md, then Write notes/gases-summary.md, then a streamed reply
//   "forbidden" → Bash `touch forbidden.txt`, a tool outside the allowed list (permission behaviour)
//   "slowtool"  → Bash `sleep 20`, then a reply (to interrupt during a tool)
//   "slow"      → a 10 s streamed reply, 100 deltas (to interrupt mid-text)
//   anything    → a short streamed reply that quotes the number of messages it was given
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { appendFileSync } from 'node:fs';

const PORT = Number(process.env.STUB_PORT ?? 8787);
const TTFB = Number(process.env.STUB_TTFB_MS ?? 600);
const COURSE = process.env.COURSE_DIR ?? '/tmp/as-spike/work';
const LOG = process.env.STUB_LOG ?? '/tmp/as-spike/stub-log.jsonl';
const t0 = Date.now();
const log = (o: Record<string, unknown>) => appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Block = { type: string; text?: string; [k: string]: unknown };
type Msg = { role: string; content: string | Block[] };

function blocks(m: Msg): Block[] {
  return typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
}

/** The plain user text that opened the current turn, and how many tool rounds followed it. A user
 * message can carry an interrupted tool's result and the next request together (the harness merges
 * them), so a real text block in a message always starts a new turn. */
function turnState(messages: Msg[]): { text: string; rounds: number } {
  let rounds = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const bs = blocks(m);
    const real = bs.filter((b) => b.type === 'text').map((b) => b.text ?? '')
      .filter((t) => !t.startsWith('<system-reminder>') && !t.startsWith('[Request interrupted'));
    if (real.length) return { text: real.at(-1)!.toLowerCase(), rounds };
    if (bs.some((b) => b.type === 'tool_result')) rounds++;
  }
  return { text: '', rounds };
}

let seq = 0;
async function streamReply(res: ServerResponse, model: string, plan: { tool?: { name: string; input: unknown }; text?: string[]; gapMs?: number }, aborted: () => boolean) {
  const id = `msg_stub_${++seq}`;
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': id });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  await sleep(TTFB);
  if (aborted()) return;
  send('message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, cache_read_input_tokens: 30000, cache_creation_input_tokens: 0, output_tokens: 1 } } });
  let idx = 0;
  if (plan.text) {
    send('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'text', text: '' } });
    for (const piece of plan.text) {
      if (aborted()) return;
      send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: piece } });
      await sleep(plan.gapMs ?? 40);
    }
    send('content_block_stop', { type: 'content_block_stop', index: idx });
    idx++;
  }
  if (plan.tool) {
    const json = JSON.stringify(plan.tool.input);
    send('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: `toolu_stub_${seq}`, name: plan.tool.name, input: {} } });
    for (let i = 0; i < json.length; i += 24) {
      send('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: json.slice(i, i + 24) } });
      await sleep(10);
    }
    send('content_block_stop', { type: 'content_block_stop', index: idx });
  }
  send('message_delta', { type: 'message_delta', delta: { stop_reason: plan.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 80 } });
  send('message_stop', { type: 'message_stop' });
  res.end();
}

function words(s: string): string[] {
  return s.split(/(?<= )/);
}

createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  const path = (req.url ?? '').split('?')[0];
  let body: any = {};
  try { body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { /* not json */ }
  const started = Date.now();
  let gone = false;
  res.on('close', () => { if (!res.writableFinished) { gone = true; log({ ev: 'client-aborted', path, reqStart: started, afterMs: Date.now() - started }); } });
  const entry = {
    ev: 'request', method: req.method, path, bytes: raw.length,
    beta: req.headers['anthropic-beta'] ?? null, hasKey: Boolean(req.headers['x-api-key'] || req.headers.authorization),
    ua: req.headers['user-agent'] ?? null, model: body.model ?? null, stream: body.stream ?? null,
    messages: Array.isArray(body.messages) ? body.messages.length : null, maxTokens: body.max_tokens ?? null,
    tools: Array.isArray(body.tools) ? body.tools.length : null,
    cacheControl: [...new Set(raw.toString('utf8').match(/"cache_control":\{[^}]*\}/g) ?? [])],
  };
  log(entry);

  if (path.endsWith('/count_tokens') && process.env.STUB_NO_COUNT) {
    // As Alembic's pass-through today: only /v1/messages has a route.
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'stub: no count_tokens' } }));
  }
  if (path.endsWith('/count_tokens')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ input_tokens: Math.round(raw.length / 4) }));
  }
  if (!path.endsWith('/v1/messages')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'stub' } }));
  }
  const model = body.model ?? 'stub';
  const messages: Msg[] = body.messages ?? [];
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id: `msg_stub_${++seq}`, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'Stub title' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 3 } }));
  }
  // The real API refuses a tool_use with no tool_result right after it; say so, as it would (400).
  for (let i = 0; i < messages.length; i++) {
    const uses = messages[i].role === 'assistant' ? blocks(messages[i]).filter((b) => b.type === 'tool_use').map((b) => b.id) : [];
    const next = messages[i + 1] ? blocks(messages[i + 1]).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id) : [];
    const missing = uses.filter((u) => !next.includes(u));
    if (missing.length && i + 1 < messages.length) {
      log({ ev: 'invalid-sequence', missing });
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `tool_use ids without tool_result: ${missing.join(',')}` } }));
    }
  }
  const { text, rounds } = turnState(messages);
  const aborted = () => gone;
  if (text.includes('summar')) {
    if (rounds === 0) return streamReply(res, model, { text: words('I will read the gases study guide first. '), tool: { name: 'Read', input: { file_path: `${COURSE}/study-guide/gases.md` } } }, aborted);
    if (rounds === 1) return streamReply(res, model, { tool: { name: 'Write', input: { file_path: `${COURSE}/notes/gases-summary.md`, content: '# Gases: summary\n\n- Pressure, volume, temperature and amount are linked by PV = nRT.\n' } } }, aborted);
    return streamReply(res, model, { text: words('Done: I wrote notes/gases-summary.md with a one-line summary of the ideal gas law. ') }, aborted);
  }
  if (text.includes('forbidden')) {
    if (rounds === 0) return streamReply(res, model, { tool: { name: 'Bash', input: { command: 'touch forbidden.txt', description: 'Create a file' } } }, aborted);
    return streamReply(res, model, { text: words('After the forbidden tool. ') }, aborted);
  }
  if (text.includes('slowtool')) {
    if (rounds === 0) return streamReply(res, model, { tool: { name: 'Bash', input: { command: 'sleep 20', description: 'Wait' } } }, aborted);
    return streamReply(res, model, { text: words('The wait finished. ') }, aborted);
  }
  if (text.includes('slow')) {
    return streamReply(res, model, { text: Array.from({ length: 100 }, (_, i) => `w${i} `), gapMs: 100 }, aborted);
  }
  return streamReply(res, model, { text: words(`Hello. I was given ${messages.length} messages in this request. `) }, aborted);
}).listen(PORT, '127.0.0.1', () => log({ ev: 'listening', port: PORT, startupMs: Date.now() - t0 }));
