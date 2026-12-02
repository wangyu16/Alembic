/**
 * The course assistant's commands Alembic knows, by id (docs/specs/v3/extension-seams-v3.md §5). The commands
 * themselves (their helper text, guide lines and allowed tools) are one table in package-ops (`AGENT_COMMANDS`), whose
 * ids must equal this list (a test checks). A type's task or an add-on may name ids from here in `tools`
 * (SITE-TYPE-CONTRACT §10, reserved): a name Alembic doesn't know is refused when the definition is loaded. Pure.
 */
export const AGENT_TOOL_IDS = ["read", "handin", "figure", "status", "pull", "push", "event", "fetch", "changes", "progress"] as const;
export type AgentToolId = (typeof AGENT_TOOL_IDS)[number];

/**
 * The commands every job has whatever it is granted: without them a job can't read or hand in. A grant (`tools`)
 * selects among the others; no grant means every command, as today.
 */
export const CORE_AGENT_TOOLS: readonly AgentToolId[] = ["read", "handin", "figure", "status", "pull", "push", "event", "changes", "progress"];

/** The command ids a job gets for a grant: every known one when there is no grant; else the core ones and the granted ones. */
export function grantedAgentTools(tools?: readonly string[] | null): AgentToolId[] {
  if (!tools) return [...AGENT_TOOL_IDS];
  const want = new Set<string>([...CORE_AGENT_TOOLS, ...tools]);
  return AGENT_TOOL_IDS.filter((id) => want.has(id));
}
