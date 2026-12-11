/**
 * Read usage out of a Messages API SSE stream as it passes through:
 * message_start carries the input side (and the message id), message_delta
 * carries the cumulative output_tokens. The stream itself is forwarded
 * untouched; only these events are parsed.
 *
 * For a call stopped before its final usage (G-1) it also keeps what bounds
 * the output generated so far: the visible text, thinking and tool input
 * (ASCII characters and the UTF-8 bytes of everything else, kept apart for
 * thinking and the rest), the number of delta events, and the time spent
 * inside thinking blocks, whose text may not be streamed in full (summarised,
 * omitted, redacted). It keeps the streamed text itself only in memory, for the
 * call's lifetime, so a stopped call's output can be counted by Anthropic's
 * own count (audit 2026-11-30 B-M1); never logged or stored.
 */
import type { Usage } from "./pricing";

/** Visible output of one kind: ASCII characters, UTF-8 bytes of non-ASCII code points, delta events. */
interface Seen { ascii: number; bytes: number; deltas: number }

/** G-1: margin added to a stopped call's output estimate: +20 %, then +32 tokens. */
export const STOP_MARGIN_PERCENT = 20;
export const STOP_MARGIN_TOKENS = 32;
/** G-1: hidden thinking is bounded by time at this rate (generous: models stream well under it). */
export const THINKING_TOKENS_PER_SECOND = 250;

export class StreamUsage {
  usage: Usage = {};
  messageId: string | null = null;
  sawMessageStart = false;
  sawFinalUsage = false;
  /** Visible output seen, thinking blocks apart from text and tool input. */
  readonly thinking: Seen = { ascii: 0, bytes: 0, deltas: 0 };
  readonly other: Seen = { ascii: 0, bytes: 0, deltas: 0 };
  /** Milliseconds spent inside closed thinking blocks; open ones are counted up to the time asked (thinkingMsAt). */
  private closedThinkingMs = 0;
  private openThinking = new Map<number, number>();
  private lastEventAt: number;
  private buf = "";
  /** The visible text read (in memory only, at most SEEN_TEXT_MAX characters; past it `textComplete` is false). */
  private readonly texts: string[] = [];
  private textChars = 0;
  textComplete = true;

  /** `now`: a clock in milliseconds (injectable for tests). */
  constructor(private readonly now: () => number = () => performance.now()) {
    this.lastEventAt = now();
  }

  push(chunk: string): void {
    this.buf += chunk;
    const t = this.now();
    let i: number;
    while ((i = this.buf.indexOf("\n\n")) >= 0) {
      const event = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      const data = event.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
      if (!data) continue;
      let e: {
        type?: string; index?: number; message?: { id?: string; usage?: Usage }; usage?: Usage;
        content_block?: { type?: string }; delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
      };
      try { e = JSON.parse(data); } catch { continue; }
      if (!e || typeof e !== "object") continue;
      if (e.type === "message_start" && e.message) {
        this.sawMessageStart = true;
        this.messageId = e.message.id ?? null;
        this.usage = { ...this.usage, ...(e.message.usage ?? {}) };
      } else if (e.type === "message_delta" && e.usage) {
        // Cumulative counts: the last delta wins.
        this.usage = { ...this.usage, ...e.usage };
        this.sawFinalUsage = true;
      } else if (e.type === "content_block_start") {
        const kind = e.content_block?.type;
        const idx = typeof e.index === "number" ? e.index : -1;
        // A thinking block's clock starts with it; a redacted one arrives whole, so its clock starts at the event
        // before it (the silent gap is when it was generated).
        if (kind === "thinking") this.openThinking.set(idx, t);
        else if (kind === "redacted_thinking") this.openThinking.set(idx, this.lastEventAt);
      } else if (e.type === "content_block_stop") {
        const idx = typeof e.index === "number" ? e.index : -1;
        const start = this.openThinking.get(idx);
        if (start !== undefined) { this.closedThinkingMs += Math.max(0, t - start); this.openThinking.delete(idx); }
      } else if (e.type === "content_block_delta") {
        const d = e.delta;
        const isThinking = d?.type === "thinking_delta" || d?.type === "signature_delta" || typeof d?.thinking === "string";
        const seen = isThinking ? this.thinking : this.other;
        seen.deltas++;
        for (const s of [d?.text, d?.thinking, d?.partial_json]) if (typeof s === "string") { countText(s, seen); this.keep(s); }
      }
      this.lastEventAt = t;
    }
  }

  private keep(s: string): void {
    if (!this.textComplete) return;
    if (this.textChars + s.length > SEEN_TEXT_MAX) { this.textComplete = false; this.texts.length = 0; return; }
    this.texts.push(s);
    this.textChars += s.length;
  }

  /** Every visible text read, in order (null when it outgrew what is kept). */
  seenText(): string | null {
    return this.textComplete ? this.texts.join("") : null;
  }

  /** Time spent inside thinking blocks up to `at` (open blocks counted up to it). */
  thinkingMsAt(at: number): number {
    let ms = this.closedThinkingMs;
    for (const start of this.openThinking.values()) ms += Math.max(0, at - start);
    return ms;
  }
}

/** The most streamed text kept for a stopped call's count (32k tokens of output are far below it). */
export const SEEN_TEXT_MAX = 2_000_000;

/** ASCII characters count a third of a token each; any other code point its UTF-8 byte length (tokens never exceed bytes). */
function countText(s: string, seen: Seen): void {
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) seen.ascii++;
    else seen.bytes += cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
}

/** Tokens a kind of visible output can't be below: its text estimate, or one per delta event, whichever is more. */
export const visibleTokens = (s: Seen) => Math.max(Math.ceil(s.ascii / 3) + s.bytes, s.deltas);

/** Usage to charge: if the stream ended before its final usage, estimate output from what was streamed (no margin). */
export function chargeableUsage(m: StreamUsage): Usage {
  if (m.sawFinalUsage) return m.usage;
  return { ...m.usage, output_tokens: Math.max(m.usage.output_tokens ?? 0, visibleTokens(m.other) + visibleTokens(m.thinking)) };
}

/**
 * G-1: the output to charge for a call the client stopped at `at`, before its final usage, with the margin; never below
 * message_start's own count, never above the call's max_tokens. The visible output (text, tool input, thinking text)
 * is `counted` by Anthropic's own count of the text read when the gateway could get it (never below the heuristic);
 * without it, every ASCII character counts a whole token (the only bound that holds without a tokenizer: dense ASCII
 * such as base64 or hex runs well under 3 characters a token; audit 2026-11-30 B-M1) and other code points their UTF-8
 * bytes. Hidden thinking adds its time bound beyond its visible text.
 */
export function stoppedOutputTokens(m: StreamUsage, at: number, maxTokens: number, counted: number | null = null): number {
  const heuristic = visibleTokens(m.other) + visibleTokens(m.thinking);
  const bytesBound = m.other.ascii + m.other.bytes + m.thinking.ascii + m.thinking.bytes;
  const visible = Math.max(counted !== null ? Math.max(counted, heuristic) : bytesBound, m.other.deltas + m.thinking.deltas);
  const thinkingByTime = Math.ceil((m.thinkingMsAt(at) * THINKING_TOKENS_PER_SECOND) / 1000);
  const seen = visible + Math.max(0, thinkingByTime - visibleTokens(m.thinking));
  const withMargin = Math.ceil((seen * (100 + STOP_MARGIN_PERCENT)) / 100) + STOP_MARGIN_TOKENS; // integers: no float noise
  return Math.min(maxTokens, Math.max(withMargin, m.usage.output_tokens ?? 0));
}
