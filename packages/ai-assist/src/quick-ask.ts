/**
 * Quick asks through Alembic's metered AI gateway (ledger-v3 §11). The one
 * place that knows which model each workspace ask uses and what its worst
 * case costs, so the web app's hold always covers what the gateway lets
 * through (CLAUDE.md rule 6: model names live in this package).
 *
 * The gateway speaks the Anthropic Messages API (`POST /v1/messages`) with a
 * per-job key. Pure: no IO.
 */
import type { GenerateOptions } from "./provider";

export const QUICK_ASK_FAST = "claude-haiku-5-5";
export const QUICK_ASK_STRONG = "claude-sonnet-5-5";

/** Kinds that need a strong model (the routing's content-generation kinds); everything else runs on the fast one. */
const STRONG_KINDS = new Set(["draft-section", "editor-ai-edit", "worksheet", "import-blocks", "coherence-agent", "assessment-item"]);

/** The model a quick ask of this kind uses (owner, 2026-11-02: Haiku 5.5 by default, Sonnet 5.5 when the task needs it). */
export function quickAskModel(kind: string): string {
  return STRONG_KINDS.has(kind) ? QUICK_ASK_STRONG : QUICK_ASK_FAST;
}

/** The gateway's cap on max_tokens. */
export const QUICK_ASK_MAX_TOKENS_CAP = 32_000;

/** `max_tokens` for a call: the workflow's own, else 8,192 for strong kinds and 4,096 for the rest; capped. */
export function quickAskMaxTokens(kind: string, requested?: number): number {
  const n = requested ?? (STRONG_KINDS.has(kind) ? 8_192 : 4_096);
  return Math.max(1, Math.min(QUICK_ASK_MAX_TOKENS_CAP, Math.ceil(n)));
}

/**
 * Highest USD per token each quick-ask model can be charged (input: the top of
 * the input, 5-minute and 1-hour cache-write rates and the long-prompt tier;
 * output: its output rate). Mirrors the gateway's price table
 * (apps/gateway/src/pricing.ts `worstInputRate` / `worstOutputRate`); a web
 * test checks they agree.
 */
export const QUICK_ASK_WORST_RATES: Readonly<Record<string, { input: number; output: number }>> = {
  [QUICK_ASK_FAST]: { input: 1 / 1_000_000, output: 2.5 / 1_000_000 },
  [QUICK_ASK_STRONG]: { input: 4 / 1_000_000, output: 10 / 1_000_000 },
};

/**
 * The time all of one action's quick asks may take together, in ms: inside the
 * page's 300 s limit (Vercel), leaving room for the hold, the finish and the
 * action's own work. Each call's deadline is what is left of it (§11.6).
 */
export const QUICK_ASK_ACTION_MS = 270_000;

/** Seconds allowed before the first token (queueing, reading the prompt); generous. */
const FIRST_TOKEN_SECONDS = 15;

/**
 * A floor on each model's output speed (tokens a second), used only to refuse
 * an ask that might not finish in time (§11.6). Configuration: deliberately
 * below the speeds seen in practice, so an ask let through finishes; tune from
 * the gateway's measured call times.
 */
export const QUICK_ASK_MIN_TOKENS_PER_SECOND: Readonly<Record<string, number>> = {
  [QUICK_ASK_FAST]: 100,
  [QUICK_ASK_STRONG]: 50,
};

/** The longest a quick ask can take, in ms: the first token, then all of max_tokens at the model's slowest speed. */
export function quickAskWorstMs(body: Pick<QuickAskBody, "model" | "max_tokens">): number {
  const rate = QUICK_ASK_MIN_TOKENS_PER_SECOND[body.model];
  if (!rate) throw new Error(`no quick-ask speed for ${body.model}`);
  return Math.ceil((FIRST_TOKEN_SECONDS + body.max_tokens / rate) * 1000);
}

/** Tokens the gateway adds for a prompt it can't see (tool definitions, structured output). */
const HIDDEN_PROMPT_TOKENS = 1000;
/** Slack for fields a client library may add to the body it sends (e.g. `stream: true`). */
const BODY_SLACK = 256;

/** A quick ask's Messages request body (what the gateway checks and forwards). */
export interface QuickAskBody {
  model: string;
  max_tokens: number;
  system?: string;
  messages: Array<{ role: "user"; content: string }>;
}

/**
 * The request body a quick ask sends. No sampling parameters: the 5-generation
 * models refuse `temperature` (a 400), so a workflow's temperature is dropped.
 */
export function quickAskBody(model: string, maxTokens: number, options: GenerateOptions): QuickAskBody {
  return {
    model,
    max_tokens: maxTokens,
    ...(options.system ? { system: options.system } : {}),
    messages: [{ role: "user", content: options.prompt }],
  };
}

/**
 * The call's worst-case cost in USD, bounded the way the gateway bounds it
 * before forwarding: every UTF-8 byte of the body a token, plus the hidden
 * prompt, at the highest input rate, plus all of max_tokens at the output rate.
 */
export function quickAskWorstUsd(body: QuickAskBody): number {
  const rates = QUICK_ASK_WORST_RATES[body.model];
  if (!rates) throw new Error(`no quick-ask rates for ${body.model}`);
  const inputTokens = new TextEncoder().encode(JSON.stringify(body)).length + HIDDEN_PROMPT_TOKENS + BODY_SLACK;
  return inputTokens * rates.input + body.max_tokens * rates.output;
}
