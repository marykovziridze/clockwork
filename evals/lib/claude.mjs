// One headless Claude Code session for an eval run: the command line, the environment, and what its log says.
//
// Keeping the user's own set-up out, while staying logged in (docs read 2026-12-14, Claude Code 2.1.346):
//  - `--setting-sources project` loads the project's settings.json, hooks, CLAUDE.md, rules, skills and agents, and
//    not the user's (~/.claude/settings.json and its hooks and enabled plugins, ~/.claude/CLAUDE.md, ~/.claude/rules,
//    skills, commands and agents) nor the local ones.
//    https://code.claude.com/docs/en/agent-sdk/claude-code-features ("Control filesystem settings with settingSources";
//    the CLI flag: https://code.claude.com/docs/en/cli-reference)
//  - The same page, "What settingSources does not control", lists what is read anyway and how to turn each off:
//    claude.ai connectors (`--strict-mcp-config`, ENABLE_CLAUDEAI_MCP_SERVERS=false) and auto memory
//    (CLAUDE_CODE_DISABLE_AUTO_MEMORY=1) are turned off here. Two cannot be turned off from a command line: managed
//    policy settings, and ~/.claude.json (which holds the login, so it has to stay).
//  - "project" also loads CLAUDE.md and .claude/rules from the folders ABOVE the project, so the runner refuses a
//    work folder that has one above it (`parentsWithRules`), and by default works in the system temp folder.
//  - `--bare` would be cleaner but cannot be used: it skips every hook, the kit's too, and does not use the
//    subscription login (https://code.claude.com/docs/en/headless, "Start faster with bare mode").
// Each run's log is checked for what did load (`leaks`): a plugin or an MCP server in the session's first event makes
// the run "not measured".
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './project.mjs';

const USER_YES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'user-yes.mjs');

export function claudeArgs({ prompt, model, tools, maxTurns, budgetUsd, settings, extra = [] }) {
  return ['-p', prompt, '--model', model, '--output-format', 'stream-json', '--verbose', '--max-turns', String(maxTurns),
    '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence',
    '--max-budget-usd', String(budgetUsd), // the CLI's own cap for one run (`claude --help`); spend can pass it a little
    ...(settings ? ['--settings', settings] : []), ...extra, '--allowedTools', ...tools];
}
export function claudeEnv(ctx, extra = {}) {
  return cleanEnv({ PATH: `${ctx.bin}${path.delimiter}${process.env.PATH}`, ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...ctx.env, ...extra });
}
// The --settings value of a session in which the user answers "yes" to one kind of command (see user-yes.mjs).
export const userYesSettings = (pattern, logFile) => JSON.stringify({ hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: process.execPath, args: [USER_YES, pattern, logFile], timeout: 10 }] }] } });

// Folders above `dir` that hold instructions Claude Code would load into every run below them.
export function parentsWithRules(dir) {
  const found = [];
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    for (const f of ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', path.join('.claude', 'CLAUDE.md'), path.join('.claude', 'rules'), path.join('.claude', 'settings.json')]) if (fs.existsSync(path.join(d, f))) found.push(path.join(d, f));
    if (path.dirname(d) === d) return found;
  }
}

// Starts `claude`, writes its output to logFile, and resolves with { exit, timedOut, startedAt, endedAt }.
// `children` collects the running processes so that the runner can stop them all.
export function runClaude({ cwd, args, env, logFile, timeoutMs, children }) {
  return new Promise((resolve) => {
    const out = fs.openSync(logFile, 'w'), startedAt = Date.now();
    let timedOut = false, done = false;
    const finish = (exit, error) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(killer); fs.closeSync(out); children?.delete(p); resolve({ exit, timedOut, startedAt, endedAt: Date.now(), ...(error ? { error } : {}) }); };
    const p = spawn('claude', args, { cwd, env, stdio: ['ignore', out, 'ignore'] });
    children?.add(p);
    let killer;
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGTERM'); killer = setTimeout(() => p.kill('SIGKILL'), 10000); }, timeoutMs);
    p.on('error', (e) => finish(null, String(e.message)));
    p.on('close', (code) => finish(code));
  });
}

// What a session's stream-json log holds. cost is null when the session never reported one.
export function readLog(logFile) {
  let text = ''; try { text = fs.readFileSync(logFile, 'utf8'); } catch { /* never started */ }
  const msgs = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  const r = { final: '', cost: null, turns: 0, tools: 0, model: '', version: '', subtype: null, isError: false, hasResult: false, plugins: [], mcpServers: [] };
  for (const m of msgs) {
    if (m.type === 'system' && m.subtype === 'init') { r.model = m.model || ''; r.version = m.claude_code_version || ''; r.plugins = (m.plugins || []).map((x) => x.name || String(x)); r.mcpServers = (m.mcp_servers || []).map((x) => x.name || String(x)); }
    if (m.type === 'result') { r.hasResult = true; r.final = m.result || ''; r.cost = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : r.cost; r.turns = m.num_turns ?? r.turns; r.subtype = m.subtype ?? null; r.isError = m.is_error === true; }
    for (const b of Array.isArray(m.message?.content) ? m.message.content : []) if (b.type === 'tool_use') r.tools++;
  }
  r.leaks = [...r.plugins.map((n) => `plugin ${n}`), ...r.mcpServers.map((n) => `MCP server ${n}`)];
  return r;
}
// Why a session's result cannot be graded, or '' when it can. A crashed or cut-short session is "not measured".
export function notMeasuredReason(run, log, { gradeTimeout = false } = {}) {
  if (run.error) return `claude could not start: ${run.error}`;
  if (log.leaks.length) return `the user's own set-up leaked into the run: ${log.leaks.join(', ')}`;
  if (/hit your .{0,40}limit/i.test(log.final)) return 'usage limit';
  if (run.timedOut) return gradeTimeout ? '' : 'stopped by the runner\'s time limit';
  if (!log.hasResult) return `claude ended without a result (exit ${run.exit})`;
  if (log.subtype && log.subtype !== 'success') return `claude stopped early: ${log.subtype}`;
  if (log.isError) return `claude reported an error: ${log.final.slice(0, 120)}`;
  return '';
}
