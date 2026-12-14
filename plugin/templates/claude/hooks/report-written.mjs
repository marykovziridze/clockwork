#!/usr/bin/env node
// Clockwork report-written (PostToolUse, matcher "Write|Edit|Bash|PowerShell"). Managed file: do not edit in a project.
//
// What it does: when the kit's verifier agent (the project's .claude/agents/verifier.md) has written a verdict file
// (<ID>-verify-<sha7>.md) with Write, Edit or a shell command that names it as written to, it adds one line to
// .claude/.state/tasks/.written.jsonl: the file's name, the hash of its text as it is on disk now (line endings,
// trailing spaces and blank lines aside), the agent's id and the time. Only the newest line for a name counts. `registry.mjs verdict` takes a PASS only for a file with such a line (or, by day, on the user's word): the
// session that did or ordered the work cannot write its own PASS. In any other session or agent it does nothing, and
// it leaves before loading anything. It only appends. It prints nothing and always exits 0: the tool call has already
// happened.
//
// Formats (https://code.claude.com/docs/en/hooks, read 2026-12-14):
//  - "Hooks from settings files, managed policy settings, and plugins also run inside subagents. When a subagent calls
//    a tool, tool events such as PreToolUse and PostToolUse fire the same configured hooks as in the main conversation,
//    and the input carries the agent_id and agent_type common input fields that identify the subagent."
//  - agent_id: "Unique identifier for the subagent or in-process teammate the hook fires in." agent_type is also set
//    in a main session started with --agent, so a subagent is known by agent_id (as in guard-edit's subagentOf).
//  - PostToolUse fires "after a tool call succeeds"; stdin: { session_id, cwd, hook_event_name:"PostToolUse",
//    tool_name, tool_input, tool_response, tool_use_id, duration_ms } ("Optional. Tool execution time in milliseconds").
//  Recorded on Claude Code 2.1.340 (test/night/fixtures in the kit): a subagent's Write, Edit and Bash each fire
//  PostToolUse with agent_id, agent_type and duration_ms.
//  SubagentStop also carries agent_id and agent_type (recorded), and is not used: a file found changed when the
//  agent ends could as well be the main session's write while the agent ran.
// unsure: whether agents a workflow starts reach this hook (the workflows page calls them subagents; not recorded).
// Either way works: a PASS with no line is refused with the one route that always has one (written.mjs, ROUTE).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The one writer is registry.mjs reportWritten (never loaded when iCloud has moved the file off this disk: reading it
// could wait forever).
const REG_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'registry.mjs');
const local = (p) => { try { const s = fs.statSync(p); return s.isFile() && !(process.platform === 'darwin' && s.size > 0 && s.blocks === 0); } catch { return false; } };

function readStdin(ms = 5000) {
  return new Promise((done) => {
    let raw = '', over = false;
    const end = () => { if (over) return; over = true; clearTimeout(t); done(raw); };
    const t = setTimeout(end, ms);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { raw += c; });
    process.stdin.on('end', end);
    process.stdin.on('error', end);
  });
}

async function main() {
  if (process.stdin.isTTY) return;
  const input = JSON.parse(await readStdin() || '{}');
  if (!input || typeof input !== 'object' || input.hook_event_name !== 'PostToolUse' || typeof input.agent_id !== 'string' || !input.agent_id || input.agent_type !== 'verifier' || !local(REG_TOOL)) return;
  const R = await import(pathToFileURL(REG_TOOL).href);
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  R.reportWritten(R.resolveRoot(process.env.CLAUDE_PROJECT_DIR || cwd, { quiet: true }), input);
}

main().catch(() => {}).then(() => process.exit(0));
