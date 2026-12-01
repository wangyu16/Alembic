/**
 * A realistic per-call bound (agent-runtime-v3 §24, owner 2026-12-01; replaces §17.4's bytes-as-tokens bound for
 * the calls it can prove smaller). Before a call, the gateway sets aside its most possible cost; the person is charged
 * only what Anthropic reports. The bound is the smallest of these UPPER bounds on the request's input tokens N:
 *
 *  - bytes: every UTF-8 byte of text a token, each image at its ceiling (always available; the old bound);
 *  - counted: Anthropic's own count_tokens of the request (+2 %), cached per identical request;
 *  - prefix: the request extends this job's previous request (same model, tools, system and settings; the same
 *    messages, cache markers aside): the previous prompt's exact size (Anthropic's usage) plus every byte added.
 *
 * and prices N at the dearest rate the request can actually trigger, not the dearest any request could:
 *
 *  - the tier by N (Haiku 5.5's dearer tier only above 100,000 tokens);
 *  - input written to the cache only if the request marks something for caching, at the 1-hour rate only if a
 *    marker asks for one hour; otherwise the plain input rate;
 *  - a verified cached prefix at the cache-read rate: the previous call of the same job, under 4 minutes ago (the
 *    cache lives 5), wrote or read C tokens up to its last cache marker in the messages, and this request extends
 *    it with its own last marker at most 15 content blocks later (Anthropic looks back 20).
 *
 * Output: all of max_tokens at the tier's output rate. A crafted request can't claim a cached prefix it doesn't share
 * (the prefix is compared, not trusted). Anthropic's cache is best-effort: on a rare miss inside its lifetime the
 * call costs up to C × (write − read) more than its bound; it is still charged exactly, and at most one call can
 * overrun (each call is checked against what is left). Pure, apart from the per-job memory of the previous call.
 */
import { createHash } from "node:crypto";
import { PRICES, type Rates, type Usage } from "./pricing";

/** count_tokens is an estimate: its number is raised by this much. */
export const COUNT_MARGIN = 1.02;
/** Tokens a message's framing may add beyond its bytes (role, separators). */
export const PER_MESSAGE_TOKENS = 10;
/** A previous call's cache is trusted this long (Anthropic's 5-minute cache, refreshed on use; with a margin). */
export const CACHE_TRUST_MS = 4 * 60_000;
/** Anthropic finds a cached prefix up to 20 content blocks before a marker; the bound trusts 15. */
export const CACHE_LOOKBACK_BLOCKS = 15;
/** Haiku 5.5's dearer tier starts above this many prompt tokens. */
const TIER_TOKENS = 100_000;

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** A value without its cache markers (they don't change what is cached or counted). */
function unmarked(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(unmarked);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (k !== "cache_control") out[k] = unmarked(x);
  return out;
}

/** Every cache marker in a value. */
function markers(v: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (Array.isArray(v)) { for (const x of v) markers(x, out); return out; }
  if (!v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === "cache_control" && x && typeof x === "object") out.push(x as Record<string, unknown>);
    else markers(x, out);
  }
  return out;
}

/** What the bound needs to know about a request's shape. */
export interface Shape {
  model: string;
  /** Hash of what precedes the messages in the cache's order (tools, system) and what invalidates it (tool_choice, thinking, output format). */
  head: string;
  /** Chain hash after each message (markers aside). */
  chain: string[];
  /** Content blocks before each message, and in all. */
  blocksBefore: number[];
  /** UTF-8 bytes of each message (markers aside), and its inline images (each counted at its ceiling). */
  messageBytes: number[];
  messageImages: number[];
  /** The global index of the last content block in the messages carrying a cache marker, or null. */
  lastMarkerBlock: number | null;
  /** The request asks for caching at all (anywhere, or the top-level automatic marker), and for one hour. */
  caches: boolean;
  caches1h: boolean;
}

export function shapeOf(b: Record<string, unknown>): Shape {
  const model = typeof b["model"] === "string" ? b["model"] : "";
  const head = sha(JSON.stringify([model, unmarked(b["tools"] ?? null), unmarked(b["system"] ?? null), b["tool_choice"] ?? null, b["thinking"] ?? null, b["output_config"] ?? null]));
  const msgs = Array.isArray(b["messages"]) ? (b["messages"] as unknown[]) : [];
  const chain: string[] = [];
  const blocksBefore: number[] = [];
  const messageBytes: number[] = [];
  const messageImages: number[] = [];
  let prev = head;
  let blocks = 0;
  let lastMarkerBlock: number | null = null;
  for (const m of msgs) {
    const text = JSON.stringify(unmarked(m));
    prev = sha(prev + "\n" + text);
    chain.push(prev);
    blocksBefore.push(blocks);
    messageBytes.push(Buffer.byteLength(text, "utf8"));
    messageImages.push((text.match(/"type":"image"/g) ?? []).length);
    const content = m && typeof m === "object" ? (m as Record<string, unknown>)["content"] : undefined;
    if (Array.isArray(content)) {
      content.forEach((blk, i) => { if (markers(blk).length) lastMarkerBlock = blocks + i; });
      blocks += content.length;
    } else {
      if (m && typeof m === "object" && markers(m).length) lastMarkerBlock = blocks;
      blocks += 1;
    }
  }
  const all = markers(b);
  return {
    model, head, chain, blocksBefore, messageBytes, messageImages, lastMarkerBlock,
    caches: all.length > 0, caches1h: all.some((x) => x["ttl"] === "1h"),
  };
}

/** What the gateway remembers of a job's last call (numbers and hashes only, never text). */
export interface PrevCall {
  shape: Shape;
  /** Anthropic's own numbers for that call: the whole prompt, and the part up to its last marker (read or written). */
  promptTokens: number;
  cachedTokens: number;
  /** When it was sent (its cache was used or written then). */
  at: number;
}

/** A call's usage as the gateway's memory of it, or null when Anthropic gave no input numbers. */
export function prevFrom(shape: Shape, u: Usage, at: number): PrevCall | null {
  if (typeof u.input_tokens !== "number") return null;
  const written = (u.cache_creation?.ephemeral_5m_input_tokens ?? 0) + (u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const cachedTokens = (u.cache_read_input_tokens ?? 0) + Math.max(u.cache_creation_input_tokens ?? 0, written);
  return { shape, promptTokens: u.input_tokens + cachedTokens, cachedTokens, at };
}

/** The request extends the previous one: same model and head, its messages begin with all of the previous ones. */
function extendsPrev(s: Shape, p: Shape): boolean {
  const n = p.chain.length;
  return s.model === p.model && s.head === p.head && n > 0 && s.chain.length >= n && s.chain[n - 1] === p.chain[n - 1];
}

/** An upper bound on the input tokens from the previous call, when the request extends it (else null). */
export function prefixBound(s: Shape, prev: PrevCall | undefined, imageTokens: number): number | null {
  if (!prev || !extendsPrev(s, prev.shape)) return null;
  let added = 0;
  for (let i = prev.shape.chain.length; i < s.chain.length; i++) added += s.messageBytes[i]! + s.messageImages[i]! * imageTokens + PER_MESSAGE_TOKENS;
  return prev.promptTokens + added;
}

/** Tokens of this request that are surely cached by the previous call (see the header), or 0. */
export function verifiedCached(s: Shape, prev: PrevCall | undefined, now: number): number {
  if (!prev || prev.cachedTokens <= 0 || now - prev.at > CACHE_TRUST_MS || !extendsPrev(s, prev.shape)) return 0;
  const was = prev.shape.lastMarkerBlock;
  const is = s.lastMarkerBlock;
  if (was === null || is === null || is < was || is - was > CACHE_LOOKBACK_BLOCKS) return 0;
  return prev.cachedTokens;
}

/**
 * The request's input tokens, bounded: the smallest of the bounds available (each is an upper bound). `extra`: the
 * bytes of the request's other fields (an output format's schema adds to the prompt, and neither the count's body nor
 * the prefix covers it), added to both the counted and the prefix bound.
 */
export function inputBound(bytesBound: number, counted: number | null, prefix: number | null, hidden: number, extra = 0): number {
  let n = bytesBound;
  if (typeof counted === "number" && counted > 0) n = Math.min(n, Math.ceil(counted * COUNT_MARGIN) + hidden + extra);
  if (typeof prefix === "number" && prefix > 0) n = Math.min(n, prefix + extra);
  return n;
}

/** The fields count_tokens is given (and the prefix compares); every other field's bytes count as `extra`. */
export const COUNTED_FIELDS = ["model", "messages", "system", "tools", "tool_choice", "thinking"] as const;
export function extraBytes(b: Record<string, unknown>): number {
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(b)) if (!(COUNTED_FIELDS as readonly string[]).includes(k)) rest[k] = v;
  return Buffer.byteLength(JSON.stringify(rest), "utf8");
}

const ratesFor = (model: string, promptTokens: number): Rates => {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model}`);
  return "upTo100k" in p ? (promptTokens > TIER_TOKENS ? p.over100k : p.upTo100k) : p;
};

/** The call's most possible cost in USD: N input tokens (C of them surely cached), max_tokens output. */
export function boundUsd(model: string, s: Pick<Shape, "caches" | "caches1h">, inputTokens: number, cached: number, maxTokens: number): number {
  const r = ratesFor(model, inputTokens);
  const c = Math.min(Math.max(0, cached), inputTokens);
  const writeRate = s.caches1h ? Math.max(r.input, r.cacheWrite5m, r.cacheWrite1h) : s.caches ? Math.max(r.input, r.cacheWrite5m) : r.input;
  return (c * r.cacheRead + (inputTokens - c) * writeRate + maxTokens * r.output) / 1_000_000;
}

/** count_tokens answers, per identical request (a retry, or the same call after a refusal), a few hundred kept. */
export class CountCache {
  private readonly m = new Map<string, number>();
  constructor(private readonly max = 500) {}
  key(body: string): string { return sha(body); }
  get(k: string): number | undefined { return this.m.get(k); }
  set(k: string, n: number): void {
    this.m.delete(k);
    this.m.set(k, n);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
}
