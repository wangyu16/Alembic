/**
 * The course assistant's models (agent-runtime §17; owner, 2026-11-02: Haiku 5.5 by default, Sonnet 5.5 allowed when a
 * task needs it). The one place that names them (CLAUDE.md rule 6): the orchestrator's harness settings and the
 * worker's gateway-key allowance read them from here. Pure.
 */
export const ASSISTANT_MODEL = "claude-haiku-5-5";
export const ASSISTANT_STRONG_MODEL = "claude-sonnet-5-5";
/** The models a job's gateway key allows. */
export const ASSISTANT_MODELS: readonly string[] = [ASSISTANT_MODEL, ASSISTANT_STRONG_MODEL];
