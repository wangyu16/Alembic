/**
 * The course assistant's models (agent-runtime §17). The one place that names them (CLAUDE.md rule 6): the
 * orchestrator's harness settings and the worker's gateway-key allowance read them from here. Pure.
 * Owner 2026-12-04: Sonnet 5.5 by default (was Haiku 5.5, owner 2026-11-02) — every job, conversation and Coursewerk
 * check runs on it; Haiku 5.5 stays the harness's small fast model (its own background calls: titles, summaries);
 * "More careful" uses Opus 5.5.
 */
export const ASSISTANT_MODEL = "claude-sonnet-5-5";
export const ASSISTANT_STRONG_MODEL = "claude-opus-5-5";
/** The harness's small fast model (`ANTHROPIC_SMALL_FAST_MODEL`). */
export const ASSISTANT_FAST_MODEL = "claude-haiku-5-5";
/** The models a job's gateway key allows. */
export const ASSISTANT_MODELS: readonly string[] = [...new Set([ASSISTANT_MODEL, ASSISTANT_STRONG_MODEL, ASSISTANT_FAST_MODEL])];

/**
 * The course assistant's harness, pinned (assistant-sessions-v3 §7 "Harness version", §14.3 G-3). Claude Code 2.1.288
 * is the version of the agent-runtime §17 spike and of the gateway's beta list; phase 0 verified the stream-json
 * protocol (streaming, follow-ups, the interrupt control message, `--resume` after a kill) on 2.1.288 and 2.1.330.
 * Prepare checks the box's `claude --version` against this and a mismatch refuses warm-up (operator alert);
 * `DISABLE_AUTOUPDATER=1` in the harness's environment keeps it from moving on its own. An upgrade is deliberate: run
 * the phase 0 stub tests with the new version on a laptop first, then install it on the box, then change this value.
 */
export const ASSISTANT_HARNESS_VERSION = "2.1.288";
/** The npm package the harness is installed from (`npm i -g <package>@<ASSISTANT_HARNESS_VERSION>`). */
export const ASSISTANT_HARNESS_PACKAGE = "@anthropic-ai/claude-code";
