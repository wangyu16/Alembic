import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_TOOL_IDS, CORE_AGENT_TOOLS, grantedAgentTools } from "@alembic/package-contract";
import { AGENT_COMMANDS, agentAllowedTools, agentCommandsFor, agentGuide, agentHelper } from "./agent-commands";
import { HARNESS_GUIDE, launchScript, prepareScript } from "./agent-orchestrator";

const TODAY_TOOLS = "Bash(alembic:*),Bash(jq:*),Bash(cat:*),Bash(ls:*),Bash(mkdir:*),Write,Read,Edit,Glob,Grep";

describe("the assistant's commands are one table (extension-seams-v3 §5)", () => {
  it("[ES-11a] the table's ids are package-contract's AGENT_TOOL_IDS, each once", () => {
    expect(AGENT_COMMANDS.map((c) => c.id).sort()).toEqual([...AGENT_TOOL_IDS].sort());
    expect(new Set(AGENT_COMMANDS.map((c) => c.id)).size).toBe(AGENT_COMMANDS.length);
  });

  it("[ES-11b] the helper, its usage line, the guide and allowedTools are generated from the table; `alembic fetch` is a row", () => {
    const helper = agentHelper();
    for (const c of AGENT_COMMANDS) {
      expect(helper).toContain(`\n  ${c.id})`);
      expect(helper).toContain(c.usage);
      if (c.guide) expect(HARNESS_GUIDE).toContain(c.guide);
    }
    expect(HARNESS_GUIDE).toContain("`alembic fetch <url>`");
    expect(prepareScript("cx", "https://alembic.example")).toContain(helper);
    expect(agentAllowedTools()).toBe(TODAY_TOOLS);
  });

  it("[ES-11c] with no grant a job gets every command, exactly as before the table (guide, helper, allowedTools)", () => {
    expect(grantedAgentTools()).toEqual([...AGENT_TOOL_IDS]);
    expect(agentCommandsFor()).toEqual(AGENT_COMMANDS);
    const s = launchScript("cx", "aj-abcdefghijkl", 30, null);
    expect(s).toContain(`--allowedTools "${TODAY_TOOLS}"`);
    expect(s).toContain(HARNESS_GUIDE);
    expect(launchScript("cx", "aj-abcdefghijkl", 30, { sha256: "a".repeat(64), bytes: 3 })).toContain(`--allowedTools "${TODAY_TOOLS.replace(",Write", ",Bash(node:*),Write")}"`);
  });

  it("[ES-11d] a grant selects rows: the core commands always, the others only when named; unknown names add nothing", () => {
    const none = agentCommandsFor([]);
    expect(none.map((c) => c.id)).toEqual(AGENT_TOOL_IDS.filter((id) => CORE_AGENT_TOOLS.includes(id)));
    expect(none.map((c) => c.id)).not.toContain("fetch");
    expect(agentGuide(none)).not.toContain("alembic fetch");
    const tools = agentAllowedTools(none);
    expect(tools).not.toContain("Bash(alembic:*)");
    expect(tools).toContain("Bash(alembic read:*)");
    expect(tools).not.toContain("Bash(alembic fetch:*)");
    expect(launchScript("cx", "aj-abcdefghijkl", 30, null, none)).toContain(`--allowedTools "${tools}"`);
    expect(agentCommandsFor(["fetch"]).map((c) => c.id)).toEqual([...AGENT_TOOL_IDS]);
    expect(agentCommandsFor(["no-such-tool"])).toEqual(none);
  });

  it("[ES-11e] model names live in packages/ai-assist only (CLAUDE.md rule 6): none in package-ops or the worker's code", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) { if (n !== "node_modules") walk(p); continue; }
        if (!/\.tsx?$/.test(n) || /\.test\.tsx?$/.test(n)) continue;
        if (/claude-(haiku|sonnet|opus)-\d/.test(readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    walk(resolve(__dirname));
    walk(resolve(__dirname, "../../../apps/worker/src"));
    expect(hits).toEqual([]);
  });
});
