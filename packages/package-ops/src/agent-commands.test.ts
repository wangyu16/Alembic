import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_TOOL_IDS, CORE_AGENT_TOOLS, grantedAgentTools } from "@alembic/package-contract";
import { AGENT_COMMANDS, agentAllowedTools, agentCommandsFor, agentGuide, agentHelper } from "./agent-commands";
import { HARNESS_GUIDE, launchScript, prepareScript } from "./agent-orchestrator";

/** The helper exactly as it was before the table (agent-orchestrator.ts at 09dd33f^), kept to hold it byte-identical. */
const HELPER_BEFORE = `#!/bin/bash
. "$HOME/.alembic-env"
# The job's headers come from a mode-600 file, never a command line (attack round 2, H1).
A=(-s -m 60 -K "$HOME/.alembic-curl")
case "$1" in
  read)    curl "\${A[@]}" --get --data-urlencode "path=$2" "$ALEMBIC_HOST/api/agent/file" ;;
  handin)  curl "\${A[@]}" -H "content-type: application/json" --data-binary "@$2" "$ALEMBIC_HOST/api/agent/changesets" ;;
  figure)  jq -nc --arg id "$2" --arg p "$3" --rawfile c <(base64 -w0 "$4") '{changesetId:$id,files:[{path:$p,encoding:"base64",content:$c}]}' | curl "\${A[@]}" -H "content-type: application/json" --data-binary @- "$ALEMBIC_HOST/api/agent/changesets" ;;
  status)  curl "\${A[@]}" "$ALEMBIC_HOST/api/agent/changesets/$2" ;;
  # Web pages through the fetch proxy (C6): GET only, the job's allowed hosts only, returned as JSON with the text.
  fetch)   curl "\${A[@]}" -m 90 --get --data-urlencode "url=$2" \${3:+--data-urlencode "raw=1"} "$ALEMBIC_HOST/api/agent/fetch" ;;
  changes) curl "\${A[@]}" --get --data-urlencode "since=$2" "$ALEMBIC_HOST/api/agent/changes" ;;
  # Node trusts its own certificate list, not the system's (where the sandbox's outbound proxy adds its own).
  pull)    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt exec node /usr/local/lib/alembic/sync.mjs pull "$2" ;;
  push)    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt exec node /usr/local/lib/alembic/sync.mjs push "$2" "$3" ;;
  event)   jq -nc --arg k "$2" --arg t "$3" '{kind:$k,payload:{text:$t}}' | curl "\${A[@]}" -H "content-type: application/json" --data-binary @- "$ALEMBIC_HOST/api/agent/events" ;;
  *) echo "usage: alembic read <path> | fetch <url> [raw] | pull <folder> | push <folder> [--dry-run] | handin <file.json> | figure <changesetId> <path> <file> | status <changesetId> | changes [<commit>] | event <progress|message|handover-note> <text>"; exit 2 ;;
esac
echo`;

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

  it("[ES-11f] with no grant the helper is byte-identical to the one before the table, its case arms and usage line in their old order (audit L5), with only `progress` appended (2026-12-01) and `sync` after `pull` (assistant sessions, phase 2)", () => {
    const progressArm = `  # One short progress line the person sees in a growing list (owner 2026-12-01): plain text, bounded, rate-limited.
  progress) jq -nc --arg t "$2" '{text:$t}' | curl "\${A[@]}" -H "content-type: application/json" --data-binary @- "$ALEMBIC_HOST/api/agent/progress" ;;`;
    const syncArm = `  sync)    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt exec node /usr/local/lib/alembic/sync.mjs sync "$2" ;;`;
    const now = HELPER_BEFORE
      .replace(`"$ALEMBIC_HOST/api/agent/events" ;;\n`, `"$ALEMBIC_HOST/api/agent/events" ;;\n${progressArm}\n`)
      .replace(`sync.mjs pull "$2" ;;\n`, `sync.mjs pull "$2" ;;\n${syncArm}\n`)
      .replace("| pull <folder> |", "| pull <folder> | sync <folder> |")
      .replace("<progress|message|handover-note> <text>\"", "<progress|message|handover-note> <text> | progress <text>\"");
    expect(now).not.toBe(HELPER_BEFORE);
    expect(agentHelper()).toBe(now);
    expect(agentHelper(agentCommandsFor())).toBe(now);
    expect(prepareScript("cx", "https://alembic.example")).toContain(now);
  });

  it("[OM.7] [PL-1] alembic progress <text> is a core command: one JSON {text} to /api/agent/progress, granted to every job", () => {
    expect(CORE_AGENT_TOOLS).toContain("progress");
    expect(agentCommandsFor([]).map((c) => c.id)).toContain("progress");
    expect(agentHelper()).toContain(`progress) jq -nc --arg t "$2" '{text:$t}'`);
    expect(HARNESS_GUIDE).toContain('`alembic progress "<text>"`');
    expect(agentAllowedTools(agentCommandsFor([]))).toContain("Bash(alembic progress:*)");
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
