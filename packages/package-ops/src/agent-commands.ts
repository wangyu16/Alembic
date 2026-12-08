/**
 * The course assistant's commands (agent-runtime §16, docs/specs/v3/extension-seams-v3.md §5): one table that
 * generates the sandbox's `alembic` helper, the harness's guide and its allowed tools. A new command is one row here
 * (and its id in package-contract's `AGENT_TOOL_IDS`); a grant (a task's or add-on's `tools`, reserved) selects rows.
 * The helper only shapes what the assistant is given and told: the server's checks on every request stay the boundary.
 */
import { grantedAgentTools, type AgentToolId } from "@alembic/package-contract";

export interface AgentCommand {
  /** The id a grant names (`AGENT_TOOL_IDS`). */
  readonly id: AgentToolId;
  /** Its part of the helper's usage line. */
  readonly usage: string;
  /** Its arm(s) of the helper's `case` (bash; comment lines allowed). */
  readonly helper: string;
  /** Its line in the harness's guide, if it has one (`changes` is the sync script's own). */
  readonly guide?: string;
}

export const AGENT_COMMANDS: readonly AgentCommand[] = [
  {
    id: "read",
    usage: "read <path>",
    helper: `  read)    curl "\${A[@]}" --get --data-urlencode "path=$2" "$ALEMBIC_HOST/api/agent/file" ;;`,
    guide: "- `alembic read <path>` prints JSON {path, head, version, text}",
  },
  {
    id: "handin",
    usage: "handin <file.json>",
    helper: `  handin)  curl "\${A[@]}" -H "content-type: application/json" --data-binary "@$2" "$ALEMBIC_HOST/api/agent/changesets" ;;`,
    guide: '- `alembic handin <file.json>` hands in a change. The JSON is {"changesetId": "<8-64 chars of A-Za-z0-9_->", "files": [{"path": "...", "baseVersion": "<the version from read>", "text": "<the whole new text>"}]}; build it with jq so the text is escaped.',
  },
  {
    id: "figure",
    usage: "figure <changesetId> <path> <file>",
    helper: `  figure)  jq -nc --arg id "$2" --arg p "$3" --rawfile c <(base64 -w0 "$4") '{changesetId:$id,files:[{path:$p,encoding:"base64",content:$c}]}' | curl "\${A[@]}" -H "content-type: application/json" --data-binary @- "$ALEMBIC_HOST/api/agent/changesets" ;;`,
    guide: "- `alembic figure <changesetId> <course path> <local file>` adds a picture (PNG, JPEG, GIF, WebP or a safe SVG; at most 4 MB) at that path, e.g. assets/<chapter>/figure.png; then refer to it from the page as usual",
  },
  {
    id: "status",
    usage: "status <changesetId>",
    helper: `  status)  curl "\${A[@]}" "$ALEMBIC_HOST/api/agent/changesets/$2" ;;`,
    guide: "- `alembic status <changesetId>` shows what became of it",
  },
  {
    id: "pull",
    usage: "pull <folder> | sync <folder>",
    // `sync` (assistant-sessions-v3 §3, phase 2): the folder brought up to the course's head, unsaved changes kept.
    helper: `  # Node trusts its own certificate list, not the system's (where the sandbox's outbound proxy adds its own).
  pull)    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt exec node /usr/local/lib/alembic/sync.mjs pull "$2" ;;
  sync)    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt exec node /usr/local/lib/alembic/sync.mjs sync "$2" ;;`,
    guide: "- `alembic pull <folder>` puts the whole course in a folder; edit the files there (or run tools on them), then `alembic push <folder>` hands in what changed and pulls again. `alembic push <folder> --dry-run` shows what it would hand in. Pull again before more work if the course may have changed.",
  },
  {
    id: "push",
    usage: "push <folder> [--dry-run]",
    helper: `  push)    NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt exec node /usr/local/lib/alembic/sync.mjs push "$2" "$3" ;;`,
  },
  {
    id: "event",
    usage: "event <progress|message|handover-note> <text>",
    helper: `  event)   jq -nc --arg k "$2" --arg t "$3" '{kind:$k,payload:{text:$t}}' | curl "\${A[@]}" -H "content-type: application/json" --data-binary @- "$ALEMBIC_HOST/api/agent/events" ;;`,
    guide: '- `alembic event progress "<text>"` tells the person what you are doing',
  },
  {
    id: "fetch",
    usage: "fetch <url> [raw]",
    helper: `  # Web pages through the fetch proxy (C6): GET only, the job's allowed hosts only, returned as JSON with the text.
  fetch)   curl "\${A[@]}" -m 90 --get --data-urlencode "url=$2" \${3:+--data-urlencode "raw=1"} "$ALEMBIC_HOST/api/agent/fetch" ;;`,
    guide: "- `alembic fetch <url>` reads a web page (only the hosts this course allows, e.g. Wikipedia and the course's own linked sources) and prints JSON {url, finalUrl, status, contentType, text, truncated}; a web page comes back as plain text (add `raw` after the address for its HTML). Nothing else on the internet is reachable. A refusal prints {error} and says why.",
  },
  {
    id: "changes",
    usage: "changes [<commit>]",
    helper: `  changes) curl "\${A[@]}" --get --data-urlencode "since=$2" "$ALEMBIC_HOST/api/agent/changes" ;;`,
  },
  {
    id: "progress",
    usage: "progress <text>",
    helper: `  # One short progress line the person sees in a growing list (owner 2026-12-01): plain text, bounded, rate-limited.
  progress) jq -nc --arg t "$2" '{text:$t}' | curl "\${A[@]}" -H "content-type: application/json" --data-binary @- "$ALEMBIC_HOST/api/agent/progress" ;;`,
    guide: '- `alembic progress "<text>"` adds one short line to the progress list the person watches (plain words, at most 200 characters, e.g. "Chapter 5 Gases: checked"); use it after each step of a long task, not more than a few times a minute',
  },
];

/** The commands a grant selects (no grant: every one, as today), in the table's order. */
export function agentCommandsFor(tools?: readonly string[] | null): AgentCommand[] {
  const ids = new Set<string>(grantedAgentTools(tools));
  return AGENT_COMMANDS.filter((c) => ids.has(c.id));
}

/**
 * The order of the helper's case arms and of its usage line, as the helper was written before the table, so it stays
 * byte-identical (audit round 1 L5) but for the commands added since (`progress`, 2026-12-01), each appended. A command
 * missing from a list goes last, in the table's order.
 */
const HELPER_ARM_ORDER: readonly string[] = ["read", "handin", "figure", "status", "fetch", "changes", "pull", "push", "event", "progress"];
const HELPER_USAGE_ORDER: readonly string[] = ["read", "fetch", "pull", "push", "handin", "figure", "status", "changes", "event", "progress"];
const inOrder = (cmds: readonly AgentCommand[], order: readonly string[]): AgentCommand[] => {
  const at = (c: AgentCommand) => { const i = order.indexOf(c.id); return i < 0 ? order.length : i; };
  return [...cmds].sort((a, b) => at(a) - at(b));
};

/** The sandbox's `alembic` helper: the course assistant's one way to Alembic (every request carries the job's headers). */
export function agentHelper(cmds: readonly AgentCommand[] = AGENT_COMMANDS): string {
  return `#!/bin/bash
. "$HOME/.alembic-env"
# The job's headers come from a mode-600 file, never a command line (attack round 2, H1).
A=(-s -m 60 -K "$HOME/.alembic-curl")
case "$1" in
${inOrder(cmds, HELPER_ARM_ORDER).map((c) => c.helper).join("\n")}
  *) echo "usage: alembic ${inOrder(cmds, HELPER_USAGE_ORDER).map((c) => c.usage).join(" | ")}"; exit 2 ;;
esac
echo`;
}

/** What the harness is told about its one tool (a type package adds its own skills, §16). */
export function agentGuide(cmds: readonly AgentCommand[] = AGENT_COMMANDS): string {
  return `You are a course assistant working on one course through the command \`alembic\` (run it with Bash):
${cmds.flatMap((c) => (c.guide ? [c.guide] : [])).join("\n")}
You never write to the course any other way. Keep each file's header block exactly as it is.
The course's chapters are its chapter list (in alembic.json, "units": each chapter's slug and title, in order), never its files: a page for a chapter the list doesn't have shows as a course-wide file. Never create a chapter's pages yourself. To add chapters, hand in course operations: {"changesetId": "<id>", "courseOps": [{"op": "addChapters", "titles": ["<title>", ...], "startParts": true}]} adds them in that order, each with its pages started from the course type's starters (a page that already exists is kept as it is; add "slugs": [...] beside "titles" to give each chapter's short name). Also {"op": "renameChapter", "slug": "<slug>", "title": "<title>"}, {"op": "moveChapter", "slug": "<slug>", "toIndex": <0-based>} and {"op": "removeChapter", "slug": "<slug>"}. Then write into the pages it started.
The teacher's own files (PDFs, pictures, notes, data they uploaded; under private/files/ in the course \`alembic pull\` gives you) are references for you: read them with the Read tool (it opens PDFs and pictures) and use them; never change, move or delete them. A Word or PowerPoint file can't be opened here: say so and ask for a PDF of it. Which of these files are sources is the course type's to say, never yours to guess: the teacher registers a file or a folder (every file in it, now and later) through the course type, which keeps the register among its records; you may read that register to know which files are sources, and a task started on files names them in its request as \`Scope: files <path>\` (a folder's path ends in /).
Where private work goes: exams, quizzes and their answer keys are pages under private/exams/ (private, never published), never anywhere public; other instructor-only notes are pages under private/. A past exam the teacher releases to students for review is a public page of the current term, under current/<term>/past-exams/; write one there only when the teacher asks to release it.
End with one or two plain sentences for the teacher who asked: what you changed, and in which page or chapter. Never mention changesets, statuses, versions, files' JSON, commands, scripts, file paths, codes such as hashes, or words like push, pull, commit or branch, even when the request used them; the teacher sees your last message as the result.
`;
}

/** The harness's own tools besides \`alembic\` (Claude Code's names); \`node\` only when the course type's release is in the job. */
const HARNESS_SHELL = ["jq", "cat", "ls", "mkdir"] as const;
const HARNESS_FILES = ["Write", "Read", "Edit", "Glob", "Grep"] as const;

/**
 * The harness's `--allowedTools`: the helper (all of it when every command is granted, as today; else only the granted
 * commands), its shell tools, node with a release, its file tools. The sandbox's helper itself is shared by every course
 * user and carries every command; a grant narrows what this job's harness may run and is told.
 */
export function agentAllowedTools(cmds: readonly AgentCommand[] = AGENT_COMMANDS, release = false): string {
  const all = AGENT_COMMANDS.every((c) => cmds.includes(c));
  return [
    ...(all ? ["Bash(alembic:*)"] : cmds.map((c) => `Bash(alembic ${c.id}:*)`)),
    ...HARNESS_SHELL.map((t) => `Bash(${t}:*)`),
    ...(release ? ["Bash(node:*)"] : []),
    ...HARNESS_FILES,
  ].join(",");
}

