/**
 * The gateway's one route, POST /v1/messages (I11):
 * 1. the caller's key (x-api-key) must belong to a running job with an open
 *    hold, and allow the requested model;
 * 2. only known request fields pass (no server tools, fast mode, regions,
 *    containers, MCP, fallbacks or betas: things billed outside the token
 *    counts); `max_tokens` is required and capped;
 * 3. the call's most possible cost (bound.ts: its input counted, priced at the
 *    rates it can trigger; agent-runtime §24) must fit what is left of the hold,
 *    and a key runs one call at a time, so a job can't spend past its hold;
 * 4. the request goes to Anthropic with the master key, the answer streams
 *    back unchanged;
 * 5. usage (Anthropic's own fields; an estimate if a stream ends early) is
 *    written durably, then charged to the job (ledger_capture by message id),
 *    also when the caller disconnects. A failed charge is retried later.
 *    A caller that stops a streamed reply (G-1, owner 2026-11-30): the call
 *    is cancelled upstream at once (nothing more is read or passed on), then
 *    charged once: the input exactly as message_start gave it, the output as
 *    an estimate of what was generated (everything read counts, passed on or
 *    not): the text read counted by Anthropic's own count_tokens (never below
 *    ASCII/3 + other bytes); without that count in 3 s, every ASCII character
 *    a token and other text its UTF-8 bytes (audit B-M1); at least one token
 *    per delta, thinking at least its time × 250 tokens/s
 *    (its text may be summarised or hidden); +20 % and +32 tokens; never
 *    above max_tokens. Final usage already seen: charged exactly. Stopped
 *    before message_start: it reads on (passing nothing) until it comes, up
 *    to 3 s. Any other early end keeps the max_tokens rule (review r4 M3).
 *    Estimates are recorded as such (gateway_usage.estimated). The job's
 *    next call, arriving while a finished call's usage is being written,
 *    waits for it (up to 5 s) instead of getting 429.
 *    If the usage itself can't be written (a few quick tries), the job stays
 *    locked: its further calls are refused until a background retry writes
 *    it (fail closed, ledger G8 M1). Before the first retry the numbers are
 *    logged and appended to a local journal, replayed at the next start
 *    (G8 round 2, L-B), so a restart doesn't lose them.
 * Prompts and answers are never logged or stored.
 */
import { createHash } from "node:crypto";
import { costUsd, knownModel, type Usage } from "./pricing";
import { boundUsd, COUNTED_FIELDS, CountCache, extraBytes, inputBound, prefixBound, prevFrom, shapeOf, verifiedCached, type PrevCall, type Shape } from "./bound";
import { chargeableUsage, stoppedOutputTokens, StreamUsage } from "./usage";

/** A call's usage that couldn't be written yet (numbers only). */
export interface UnrecordedUsage {
  jobId: string; callId: string; model: string; usage: Usage; usd: number; credits: number;
  /** G-1: the usage is the gateway's estimate, not Anthropic's report (absent: reported). */
  estimated?: boolean;
}

/** Durable note of unrecorded usage (journal.ts): `add` before the first retry, `done` once written. */
export interface UsageJournal {
  add(e: UnrecordedUsage): void;
  done(e: UnrecordedUsage): void;
}

export interface GatewayDeps {
  checkKey(hash: string): Promise<{ jobId: string; models: string[]; remaining: number } | null>;
  /**
   * Record a call's usage (numbers only) before charging; returns false if it was already recorded. `estimated`: the
   * gateway's estimate (a stopped or broken call, G-1), not Anthropic's report.
   */
  recordUsage(jobId: string, callId: string, model: string, usage: Usage, usd: number, credits: number, estimated: boolean): Promise<boolean>;
  /** Charge credits to the job (idempotent per call id) and mark the usage captured. */
  capture(jobId: string, callId: string, credits: number): Promise<void>;
  /** USD per credit now. */
  usdPerCredit(): Promise<number>;
  upstream(body: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response>;
  /**
   * Anthropic's own count of a request's input tokens (the free count_tokens endpoint), or null if it can't be had.
   * Used to bound a large call's worst case by its real input instead of one token per byte (C4 §17.4).
   */
  countTokens?(body: string, betas?: readonly string[]): Promise<number | null>;
  log?(m: string): void;
  /** Waits between quick tries of recordUsage (default 250 ms, 1 s, 3 s). */
  retryDelaysMs?: number[];
  /** After the quick tries fail: how often the background retry runs (default 30 s). */
  pendingRetryMs?: number;
  journal?: UsageJournal;
  /** Wall-clock milliseconds, for how old the job's last call is (the realistic bound; default Date.now). */
  wallNow?(): number;
  /** A clock in milliseconds, for the thinking-time bound (G-1; default performance.now). */
  now?(): number;
  /** G-1 waits, for tests: MESSAGE_START_WAIT_MS and STOP_SETTLE_WAIT_MS by default. */
  messageStartWaitMs?: number;
  settleWaitMs?: number;
  countWaitMs?: number;
  recordTimeoutMs?: number;
}

/** Credits for a cost, rounded UP to the ledger's 4 decimals (a float's last-digit noise doesn't add a step). */
export const creditsFor = (usd: number, perCredit: number) => Math.ceil((usd / perCredit) * 10_000 - 1e-6) / 10_000;

export const MAX_TOKENS_CAP = 32_000;
/** The upstream call's time limit. */
const UPSTREAM_TIMEOUT_MS = 10 * 60_000;
/** G-1: a call stopped before message_start reads on (passing nothing) this long for its exact input. */
export const MESSAGE_START_WAIT_MS = 3_000;
/** G-1: the job's next call waits this long for a finished call's usage to be written before it is refused. */
export const STOP_SETTLE_WAIT_MS = 5_000;
/** G-1: how long a stopped call waits for Anthropic's count of the text it read (then the per-character bound). */
export const STOP_COUNT_WAIT_MS = 3_000;
/** A usage write that takes longer than this counts as failed (journaled, retried; audit B-L1). */
export const RECORD_TIMEOUT_MS = 10_000;
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** Request fields that pass through. Anything else (speed, service_tier, inference_geo, container, mcp_servers, fallbacks, …) is refused. */
const ALLOWED_FIELDS = new Set([
  "model", "messages", "system", "max_tokens", "stream", "metadata", "stop_sequences",
  "temperature", "top_p", "top_k", "tools", "tool_choice", "thinking", "output_config", "cache_control",
]);

/**
 * Betas that change no billing (everything they do is counted in the usage fields): what the official Claude Code
 * harness sends (C4, agent-runtime §16; captured from Claude Code 2.1.288). Any other beta is refused.
 */
export const ALLOWED_BETAS: ReadonlySet<string> = new Set([
  "claude-code-20250219", "interleaved-thinking-2025-05-14", "effort-2025-11-24", "mid-conversation-system-2026-04-07",
]);

export const keyHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

const json = (status: number, message: string) =>
  new Response(JSON.stringify({ type: "error", error: { type: status === 402 ? "budget_exhausted" : "gateway_error", message } }), { status, headers: { "content-type": "application/json" } });

/**
 * The AI service can't be reached from here (no DNS, no connection, a reset before any answer: blind check 2026-12-08,
 * §22, when the gateway's container lost its DNS): answered at once with 503 and Anthropic's own error shape, so the
 * harness sees a retryable server error (and gives up after its bounded retries), never a hang or a bodiless 500.
 * Nothing was sent upstream to charge.
 */
export const UNREACHABLE_MESSAGE = "the AI service can't be reached from Alembic just now";
export const unreachable = () =>
  new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: UNREACHABLE_MESSAGE } }), { status: 503, headers: { "content-type": "application/json", "retry-after": "30" } });

/** Each job's last call (shape hashes and Anthropic's numbers only), for the realistic bound of the next (bound.ts). */
const lastCall = new Map<string, PrevCall>();
/** count_tokens answers per identical request. */
const counts = new CountCache();
/** Forget calls whose cache can't be trusted any more (a job's memory lasts minutes, never its text). */
const forgetOld = (now: number) => { for (const [k, v] of lastCall) if (now - v.at > 10 * 60_000) lastCall.delete(k); };

/** Calls in flight, per job (one gateway instance on testing; several instances would need a shared lock). */
const inFlight = new Set<string>();
/**
 * Jobs whose last call's usage couldn't be written (ledger G8 M1, fail closed): the job keeps its lock, so it can't
 * spend past its hold on calls nobody recorded, and a background retry writes the usage, then frees it.
 */
const unrecorded = new Map<string, number>();
/**
 * Stream calls that have ended (finished, stopped or broken) and are writing their usage, per job (G-1): resolves
 * once the usage is written (lock released) or its quick tries failed (job kept locked, G8 M1).
 */
const settling = new Map<string, Promise<void>>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Write a call's usage, then charge it. If writing fails: log and journal the numbers before the first retry, retry a
 * few times, then keep the job locked and retry in the background until it is written. `release` frees the job's
 * in-flight lock once written. `journaled`: the entry is already in the journal (a replay).
 */
async function settleUsage(deps: GatewayDeps, e: UnrecordedUsage, release: () => void, journaled = false): Promise<void> {
  const { jobId, callId } = e;
  const recordAndCapture = async () => {
    // A write that hangs (a stuck connection) counts as failed, so it is journaled before anything else (audit B-L1);
    // a late success is harmless: the row is unique per call and the charge is skipped when it is already there.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hung = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("usage write timed out")), deps.recordTimeoutMs ?? RECORD_TIMEOUT_MS); });
    try { await Promise.race([recordOnce(), hung]); } finally { clearTimeout(timer); }
  };
  const recordOnce = async () => {
    if (!(await deps.recordUsage(jobId, callId, e.model, e.usage, e.usd, e.credits, e.estimated === true))) return; // already written (a replay)
    try { await deps.capture(jobId, callId, e.credits); } catch (err) {
      deps.log?.(`charge pending for job ${jobId}: ${(err as Error).message}`); // the worker retries recorded, uncaptured usage
    }
  };
  const written = () => {
    if (journaled) try { deps.journal?.done(e); } catch (err) { deps.log?.(`usage journal: ${(err as Error).message}`); }
  };
  const delays = deps.retryDelaysMs ?? [250, 1000, 3000];
  for (let i = 0; ; i++) {
    try { await recordAndCapture(); written(); release(); return; } catch (err) {
      if (!journaled) {
        journaled = true;
        deps.log?.(`UNRECORDED_USAGE ${JSON.stringify(e)}`);
        try { deps.journal?.add(e); } catch (je) { deps.log?.(`usage journal not written: ${(je as Error).message}`); }
      }
      if (i >= delays.length) { deps.log?.(`usage not recorded for job ${jobId}: ${(err as Error).message}`); break; }
      await sleep(delays[i]!);
    }
  }
  // Still not written: keep the job locked (no further calls), and keep trying.
  unrecorded.set(jobId, (unrecorded.get(jobId) ?? 0) + 1);
  const timer = setInterval(() => {
    recordAndCapture().then(() => {
      clearInterval(timer);
      const n = (unrecorded.get(jobId) ?? 1) - 1;
      if (n > 0) unrecorded.set(jobId, n); else unrecorded.delete(jobId);
      written();
      deps.log?.(`usage recorded late for job ${jobId} (${callId})`);
      release();
    }, () => { /* still failing: try again next time */ });
  }, deps.pendingRetryMs ?? 30_000);
  timer.unref?.();
}

/**
 * At startup, before serving: replay the journal's unrecorded usage through the same path. Each is written (or, if
 * still failing, its job stays locked and is retried in the background). Returns once each had its quick tries.
 */
export async function replayUnrecorded(deps: GatewayDeps, entries: UnrecordedUsage[]): Promise<void> {
  await Promise.all(entries.map((e) => settleUsage(deps, e, () => {}, true)));
}

/** Read a body with a size cap (stop reading past it). */
export async function readCapped(req: Request, max = MAX_BODY_BYTES): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Why a request can't pass, or null. Server tools (typed tools such as web_search) bill outside tokens. */
export function refuseFields(b: Record<string, unknown>): string | null {
  for (const k of Object.keys(b)) if (!ALLOWED_FIELDS.has(k)) return `field "${k}" is not allowed through the gateway`;
  if (Array.isArray(b["tools"])) {
    for (const t of b["tools"] as Array<Record<string, unknown>>) {
      if (typeof t !== "object" || t === null || ("type" in t && t["type"] !== "custom")) return "only your own tools are allowed (no server tools)";
    }
  }
  const oc = b["output_config"] as Record<string, unknown> | undefined;
  if (oc && Object.keys(oc).some((k) => k !== "effort" && k !== "format")) return "output_config allows effort and format only";
  return null;
}

/** Per-image ceiling (tokens): images are resized to ≤1568 px on the long edge, ≈3.3k tokens; generous. */
export const IMAGE_TOKEN_CEILING = 5000;
/** Tool definitions and structured outputs add a system prompt not in the body. */
const HIDDEN_PROMPT_TOKENS = 1000;
/** Requests larger than this are counted by Anthropic before their worst case is bounded. */
export const COUNT_ABOVE_BYTES = 16 * 1024;

/**
 * Content the estimate can't bound (review r2 H2): a url or file source makes
 * Anthropic fetch something whose size we don't see, and a PDF is billed per
 * page as text plus an image. Base64 images are allowed and counted at a
 * fixed ceiling. Returns a refusal, or the number of images.
 */
export function inspectContent(b: Record<string, unknown>): { refuse: string } | { images: number; base64Bytes: number } {
  // 1. Anywhere in the request: refuse what the estimate can't bound.
  const deny = (v: unknown): string | null => {
    if (Array.isArray(v)) { for (const x of v) { const r = deny(x); if (r) return r; } return null; }
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    if (o["type"] === "document") return "documents (PDF) aren't allowed through the gateway";
    if (o["type"] === "redacted_thinking") return "redacted thinking blocks aren't allowed through the gateway";
    if (o["type"] === "container_upload" || o["type"] === "search_result") return `content of type ${String(o["type"])} isn't allowed`;
    const src = o["source"] as Record<string, unknown> | undefined;
    if (o["type"] === "image" && src?.["type"] !== "base64") return "images must be inline (base64), not by url or file";
    for (const x of Object.values(o)) { const r = deny(x); if (r) return r; }
    return null;
  };
  const r = deny(b["messages"]) ?? deny(b["system"]);
  if (r) return { refuse: r };
  // 2. Only real image blocks count as images (review r3 H): a message's content list, or a tool result's.
  //    Anything shaped like an image elsewhere (e.g. inside tool_use input) stays text and is counted by its bytes.
  let images = 0;
  let base64Bytes = 0;
  const countBlocks = (content: unknown) => {
    if (!Array.isArray(content)) return;
    for (const blk of content as Array<Record<string, unknown>>) {
      if (!blk || typeof blk !== "object") continue;
      if (blk["type"] === "image") {
        const data = (blk["source"] as Record<string, unknown>)["data"];
        images++;
        base64Bytes += typeof data === "string" ? data.length : 0;
      } else if (blk["type"] === "tool_result") {
        countBlocks(blk["content"]);
      }
    }
  };
  if (Array.isArray(b["messages"])) for (const m of b["messages"] as Array<Record<string, unknown>>) if (m && typeof m === "object") countBlocks(m["content"]);
  return { images, base64Bytes };
}

/** Read a body with a size cap and a time limit. */
async function readBody(req: Request, ms = 15_000): Promise<string | null | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), ms); });
  try { return await Promise.race([readCapped(req), timeout]); } finally { clearTimeout(timer); }
}

export async function handleMessages(req: Request, deps: GatewayDeps): Promise<Response> {
  const token = req.headers.get("x-api-key") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!/^agk_[A-Za-z0-9_-]{30,}$/.test(token)) return json(401, "missing or malformed gateway key");
  const key = await deps.checkKey(keyHash(token));
  if (!key) return json(401, "this key is not valid now (expired, revoked, or its job ended)");
  const jobId = key.jobId;
  const betas = (req.headers.get("anthropic-beta") ?? "").split(",").map((b) => b.trim()).filter(Boolean);
  const unknownBeta = betas.find((b) => !ALLOWED_BETAS.has(b));
  if (unknownBeta) return json(400, `beta feature ${unknownBeta.slice(0, 80)} is not available through the gateway`);

  // The job's last call has ended and its usage is being written (a Stop, then the next call at once, G-1): wait for
  // it, briefly, rather than refuse. A call still streaming isn't settling: the next one gets 429 at once.
  const pendingSettle = settling.get(key.jobId);
  if (pendingSettle && inFlight.has(key.jobId)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([pendingSettle, new Promise((r) => { timer = setTimeout(r, deps.settleWaitMs ?? STOP_SETTLE_WAIT_MS); })]);
    clearTimeout(timer);
  }
  if (unrecorded.has(key.jobId)) return json(503, "this job's last call isn't recorded yet; it can continue once it is");
  // Lock the job first, then read the body and re-check the credit under the lock (review r2 H1).
  if (inFlight.has(key.jobId)) return json(429, "this job already has a call in progress");
  inFlight.add(key.jobId);
  let released = false;
  const release = () => { if (!released) { released = true; inFlight.delete(key.jobId); } };
  let handedOff = false;
  try {
    const body = await readBody(req);
    if (body === "timeout") return json(408, "the request body took too long");
    if (body === null) return json(413, "request too large");
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { return json(400, "body is not JSON"); }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return json(400, "body must be an object");
    const model = typeof parsed["model"] === "string" ? parsed["model"] : "";
    if (!knownModel(model) || !key.models.includes(model)) return json(403, `model ${model || "(none)"} is not allowed for this key`);
    const refused = refuseFields(parsed);
    if (refused) return json(400, refused);
    const content = inspectContent(parsed);
    if ("refuse" in content) return json(400, content.refuse);
    const maxTokens = parsed["max_tokens"];
    if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS_CAP) {
      return json(400, `max_tokens is required (1–${MAX_TOKENS_CAP})`);
    }
    // What is sent is exactly what was checked (review r2 M3: no duplicate-key games).
    const outBody = JSON.stringify(parsed);
    // The call's most possible cost (bound.ts, agent-runtime §24): its input tokens bounded by the smallest of the
    // byte bound, Anthropic's own count and the job's previous call, priced at the rates this request can trigger;
    // all of max_tokens — against the credit left now, read under the lock.
    const fresh = await deps.checkKey(keyHash(token));
    if (!fresh || fresh.jobId !== key.jobId) return json(401, "this key is not valid now");
    const perCredit = await deps.usdPerCredit();
    const textBytes = Buffer.byteLength(outBody, "utf8") - content.base64Bytes;
    const bytesBound = textBytes + content.images * IMAGE_TOKEN_CEILING + HIDDEN_PROMPT_TOKENS;
    const shape = shapeOf(parsed);
    const clock = deps.wallNow?.() ?? Date.now();
    forgetOld(clock);
    const prev = lastCall.get(jobId);
    const prefix = prefixBound(shape, prev, IMAGE_TOKEN_CEILING);
    let counted: number | null = null;
    // A large request the previous call doesn't already bound closely (it adds more than 16 KB to it): Anthropic's
    // count (free), once per identical request; with the harness's betas when it is refused without them. Any failure
    // keeps the other bounds. Most of a harness's steps add a short tool result, so most calls need no count.
    const closeByPrefix = prefix !== null && prev !== undefined && prefix - prev.promptTokens <= COUNT_ABOVE_BYTES;
    if (deps.countTokens && textBytes > COUNT_ABOVE_BYTES && !closeByPrefix) {
      const forCount: Record<string, unknown> = {};
      for (const k of COUNTED_FIELDS) if (k in parsed) forCount[k] = parsed[k];
      const countBody = JSON.stringify(forCount);
      const ck = counts.key(countBody);
      counted = counts.get(ck) ?? null;
      if (counted === null) {
        counted = await deps.countTokens(countBody).catch(() => null);
        if ((typeof counted !== "number" || counted <= 0) && betas.length) counted = await deps.countTokens(countBody, betas).catch(() => null);
        if (typeof counted === "number" && counted > 0) counts.set(ck, counted); else counted = null;
      }
    }
    const inputTokens = inputBound(bytesBound, counted, prefix, HIDDEN_PROMPT_TOKENS, extraBytes(parsed));
    const cached = verifiedCached(shape, prev, clock);
    const worstCredits = boundUsd(model, shape, inputTokens, cached, maxTokens) / perCredit;
    if (worstCredits > fresh.remaining) {
      return json(402, `this call could cost up to ${worstCredits.toFixed(4)} credits; ${Math.max(0, fresh.remaining).toFixed(4)} are left for this job (lower max_tokens or shorten the request)`);
    }
    handedOff = true;
    return await forward(outBody, parsed, model, perCredit, { input_tokens: inputTokens, output_tokens: maxTokens }, shape, clock);
  } finally {
    if (!handedOff) release();
  }

  async function forward(outBody: string, parsed: Record<string, unknown>, model: string, perCredit: number, worst: Usage, shape: Shape, sentAt: number): Promise<Response> {
  const charge = async (usage: Usage, callId: string, estimated: boolean) => {
    // Remembered for the next call's bound only when Anthropic gave the input numbers (message_start or the answer).
    const p = usage === worst ? null : prevFrom(shape, usage, sentAt);
    if (p) lastCall.set(jobId, p);
    const usd = costUsd(model, usage);
    // Write the usage first, then charge it (settleUsage); a failed charge stays recorded for the worker's retry.
    await settleUsage(deps, { jobId, callId, model, usage, usd, credits: creditsFor(usd, perCredit), estimated }, release);
  };
  const fallbackId = `call_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  // G-1: a Stop aborts the upstream call (with the time limit, whichever comes first).
  const upstreamAbort = new AbortController();
  let up: Response;
  try {
    up = await deps.upstream(outBody, { "content-type": "application/json", "anthropic-version": "2023-06-01", ...(betas.length ? { "anthropic-beta": betas.join(",") } : {}) },
      AbortSignal.any([upstreamAbort.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]));
  } catch (e) {
    release();
    // A Stop before the answer started is the client's own going (nothing to say to it); anything else is the AI service
    // out of reach: said at once, plainly (no call was made, nothing is charged).
    if (upstreamAbort.signal.aborted || req.signal.aborted) throw e;
    deps.log?.(`upstream unreachable for job ${jobId}: ${(e as Error).message}${(e as { cause?: { code?: string } }).cause?.code ? ` (${(e as { cause: { code: string } }).cause.code})` : ""}`);
    return unreachable();
  }
  if (!up.ok || !up.body) {
    release();
    return new Response(up.body, { status: up.status, headers: { "content-type": up.headers.get("content-type") ?? "application/json" } });
  }

  if (parsed["stream"] === true) {
    const now = deps.now ?? (() => performance.now());
    const maxTokens = worst.output_tokens ?? MAX_TOKENS_CAP;
    const reader = up.body.getReader();
    const meter = new StreamUsage(now);
    const dec = new TextDecoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let clientGone = false; // nothing more is passed on
    let stopped = false; // the client stopped the call before it ended: charged by the G-1 rule
    let charged: Promise<void> | undefined;
    let startWait: ReturnType<typeof setTimeout> | undefined;
    let stopAt: number | null = null;
    // A stopped call's visible output counted by Anthropic's own count (free) when it can be had in time; else every
    // ASCII character a token (audit 2026-11-30 B-M1: dense ASCII is below 3 characters a token).
    const countStopped = async (u: Usage, at: number): Promise<Usage> => {
      const text = meter.seenText();
      let counted: number | null = null;
      if (text && deps.countTokens) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        counted = await Promise.race([
          deps.countTokens(JSON.stringify({ model, messages: [{ role: "user", content: text }] })).catch(() => null),
          new Promise<null>((r) => { timer = setTimeout(() => r(null), deps.countWaitMs ?? STOP_COUNT_WAIT_MS); }),
        ]);
        clearTimeout(timer);
      } else if (text === "") counted = 0;
      return { ...u, output_tokens: stoppedOutputTokens(meter, at, maxTokens, typeof counted === "number" && counted >= 0 ? counted : null) };
    };
    // While this call's usage is being written, the job's next call waits for it instead of getting 429 (G-1).
    let ended!: () => void;
    const endedP = new Promise<void>((r) => { ended = r; });
    void endedP.then(() => { if (settling.get(jobId) === endedP) settling.delete(jobId); });
    const markEnding = () => { settling.set(jobId, endedP); };
    // Stop reading and abort the call upstream. The read loop then ends at once (a cancelled reader's reads are done)
    // and charges: a chunk already read is counted before the numbers are taken.
    const stopUpstream = () => { upstreamAbort.abort(); void reader.cancel().catch(() => {}); };

    // Charge once (G-1): the first caller (the loop's end, normally after a Stop) takes the numbers; any later call
    // returns the same promise, so a Stop racing the end, a second Stop or a late one never charges twice.
    const finish = (): Promise<void> => {
      if (charged) return charged;
      clearTimeout(startWait);
      req.signal.removeEventListener("abort", onCancel);
      markEnding();
      let usage: Usage;
      let estimated = true;
      if (meter.sawFinalUsage) {
        usage = meter.usage; // Anthropic's own count, also when stopped after it arrived
        estimated = false;
      } else if (stopped && meter.sawMessageStart) {
        // Stopped: exact input, the output generated so far with the margin (counted below, before charging).
        usage = { ...meter.usage, output_tokens: stoppedOutputTokens(meter, now(), maxTokens) };
        stopAt = now();
      } else {
        // Any other end with no final usage (reset, abort, a Stop with no message_start): all of max_tokens (review r4 M3).
        const u = chargeableUsage(meter);
        usage = { ...u, output_tokens: Math.max(u.output_tokens ?? 0, maxTokens) };
      }
      charged = (stopAt !== null ? countStopped(usage, stopAt) : Promise.resolve(usage))
        .then((u) => charge(u, meter.messageId ?? fallbackId, estimated))
        .catch((e) => { deps.log?.(`usage settle failed for job ${jobId}: ${(e as Error).message}`); })
        .finally(ended);
      return charged;
    };

    const onCancel = () => {
      if (clientGone) return;
      clientGone = true;
      if (charged) return; // the stream had already ended: its charge stands
      stopped = true;
      markEnding();
      // The exact input comes with message_start: if it hasn't come yet, read on (passing nothing) until it does,
      // up to MESSAGE_START_WAIT_MS; then stop regardless (charged by the max_tokens rule).
      if (meter.sawMessageStart) stopUpstream();
      else startWait = setTimeout(stopUpstream, deps.messageStartWaitMs ?? MESSAGE_START_WAIT_MS);
    };

    const pump = async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          meter.push(dec.decode(value, { stream: true })); // everything read counts, passed on or not (G-1)
          if (clientGone) {
            if (stopped && meter.sawMessageStart) stopUpstream(); // a Stop waiting for message_start: it has come
            continue;
          }
          try { controller.enqueue(value); } catch { onCancel(); }
        }
      } catch (e) {
        if (!stopped) deps.log?.(`upstream stream ended early: ${(e as Error).message}`);
      } finally {
        await finish();
        if (!clientGone) try { controller.close(); } catch { /* already closed */ }
      }
    };

    const out = new ReadableStream<Uint8Array>({
      start(c) { controller = c; void pump(); },
      // The client stopped (index.ts cancels the body when its connection closes).
      cancel() { onCancel(); },
    });
    // A close before the body is read (index.ts aborts the request's signal) is a Stop too.
    if (req.signal.aborted) onCancel(); else req.signal.addEventListener("abort", onCancel, { once: true });
    return new Response(out, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }

  // Not streamed: the answer is read whole, whatever the client does (aborting it would hide output already made).
  let text: string;
  try {
    text = await up.text();
  } catch (e) {
    // The answer couldn't be read (reset, timeout): charge the conservative estimate; the lock is released (review r3 M).
    await charge(worst, fallbackId, true);
    throw e;
  }
  let usage: Usage | null = null;
  let id = fallbackId;
  try { const r = JSON.parse(text) as { id?: string; usage?: Usage }; usage = r.usage ?? null; id = r.id ?? id; } catch { /* not JSON: nothing to charge */ }
  await charge(usage ?? {}, id, usage === null); // no usage in the answer: recorded as zero, and not as Anthropic's count
  return new Response(text, { status: up.status, headers: { "content-type": "application/json" } });
}
}
