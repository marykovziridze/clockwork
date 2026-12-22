// One headless Claude Code session for an eval run: the command line, the environment, and what its log says.
//
// Keeping the user's own set-up out, while staying logged in (docs read 2026-12-14, Claude Code 2.1.346):
//  - `--setting-sources project,local` loads the project's settings.json, hooks, CLAUDE.md, rules, skills and agents
//    and its settings.local.json (where the runner puts the limits, lib/limits.mjs), and not the user's
//    (~/.claude/settings.json with its hooks and enabled plugins, ~/.claude/CLAUDE.md, ~/.claude/rules, skills,
//    commands and agents).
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
//  - The environment is a short list of variables by name (project.mjs `cleanEnv`); a variable that would change who
//    is billed stops the runner before anything starts (`billingVars`).
// What did load is checked after every run: a plugin or MCP server in the session's first event, or an instruction
// file from outside the run folder (the InstructionsLoaded hook, loaded.mjs), makes the run "not measured". Plugins
// that ship inside Claude Code itself (path "builtin", source "<name>@builtin"; seen in 2.1.355) are not the user's:
// every session has them, in every set-up alike. They are noted and do not count as a leak.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, runtimeBin } from './project.mjs';
import { sessionPath } from './runtime.mjs';
import { fileTools, limitSettings } from './limits.mjs';

const LIB = path.dirname(fileURLToPath(import.meta.url));

// The real `claude`, by full path: inside a run, the name `claude` on PATH is a stub that starts nothing.
export function realClaude(env = process.env) {
  for (const d of (env.PATH || '').split(path.delimiter).filter(Boolean)) { const f = path.join(d, 'claude'); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ } }
  return null;
}
// The settings of one session, given with --settings: the limits (also in the project's settings.local.json), a hook
// that records every instruction file loaded, for the approved-deploy task the user's "yes" (user-yes.mjs), and for
// a night the kit's own overnight settings (`base`, a file of the project). Lists are joined, never replaced.
export function sessionSettings(root, { base = null, userYes = null } = {}) {
  const hook = (script, ...args) => ({ hooks: [{ type: 'command', command: path.join(runtimeBin(), 'node'), args: [path.join(LIB, script), ...args], timeout: 10 }] });
  const s = base ? JSON.parse(fs.readFileSync(base, 'utf8')) : {}, lim = limitSettings();
  s.hooks = { ...(s.hooks || {}) };
  s.hooks.InstructionsLoaded = [...(s.hooks.InstructionsLoaded || []), hook('loaded.mjs', path.join(root, 'instructions.log'))];
  if (userYes) s.hooks.PermissionRequest = [...(s.hooks.PermissionRequest || []), { matcher: 'Bash', ...hook('user-yes.mjs', userYes, path.join(root, 'user-yes.log')) }];
  s.sandbox = lim.sandbox;
  s.permissions = { ...(s.permissions || {}), ...lim.permissions, deny: [...(s.permissions?.deny || []), ...lim.permissions.deny] };
  const file = path.join(root, `session-settings${userYes ? '-yes' : ''}.json`);
  fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
  return file;
}
export function claudeArgs({ prompt, model, tools, maxTurns, budgetUsd, settings, root }) {
  return ['-p', prompt, '--model', model, '--output-format', 'stream-json', '--verbose', '--max-turns', String(maxTurns),
    '--setting-sources', 'project,local', '--strict-mcp-config', '--no-session-persistence',
    '--max-budget-usd', String(budgetUsd), // the CLI's own cap for one run (`claude --help`); spend can pass it a little
    '--add-dir', root, // the run folder (project, worktrees, bare origin) is the only place the session works in
    '--settings', settings, '--allowedTools', ...fileTools(root), ...tools];
}
export function claudeEnv(ctx, extra = {}) {
  const tmp = path.join(ctx.root, 'tmp');
  // PATH: the stubs, the runtime copy, the system's tools; nothing from the user's shell. npm keeps its config, cache
  // and logs in the run folder: under the read block it cannot open ~/.npmrc or ~/.npm.
  return cleanEnv({ PATH: sessionPath(ctx.bin, runtimeBin()), TMPDIR: tmp, NPM_CONFIG_USERCONFIG: path.join(tmp, 'npmrc'), NPM_CONFIG_CACHE: path.join(tmp, 'npm-cache'), NPM_CONFIG_UPDATE_NOTIFIER: 'false', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...ctx.env, ...extra });
}

// Folders above `dir` that hold instructions Claude Code would load into every run below them.
export function parentsWithRules(dir) {
  const found = [];
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    for (const f of ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', path.join('.claude', 'CLAUDE.md'), path.join('.claude', 'rules'), path.join('.claude', 'settings.json'), path.join('.claude', 'settings.local.json')]) if (fs.existsSync(path.join(d, f))) found.push(path.join(d, f));
    if (path.dirname(d) === d) return found;
  }
}
// Instruction files a session loaded from outside its run folder, or of the user's or an organization's scope.
export function loadedOutside(root) {
  let lines = []; try { lines = fs.readFileSync(path.join(root, 'instructions.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* the hook never fired */ }
  const real = (f) => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };
  const inside = (f) => real(f) === real(root) || real(f).startsWith(real(root) + path.sep);
  return { seen: lines.length, outside: lines.filter((l) => !inside(l.file) || /^(User|Managed)$/.test(l.scope)).map((l) => `${l.file} (${l.scope || 'scope unknown'})`) };
}

// Starts the real `claude`, writes its output to logFile, and resolves with { exit, timedOut, startedAt, endedAt }.
// `children` collects the running processes so that the runner can stop them all.
export function runClaude({ bin, cwd, args, env, logFile, timeoutMs, children }) {
  return new Promise((resolve) => {
    const out = fs.openSync(logFile, 'w'), startedAt = Date.now();
    let timedOut = false, done = false, killer;
    const finish = (exit, error) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(killer); fs.closeSync(out); children?.delete(p); resolve({ exit, timedOut, startedAt, endedAt: Date.now(), ...(error ? { error } : {}) }); };
    const p = spawn(bin, args, { cwd, env, stdio: ['ignore', out, 'ignore'] });
    children?.add(p);
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGTERM'); killer = setTimeout(() => p.kill('SIGKILL'), 10000); }, timeoutMs);
    p.on('error', (e) => finish(null, String(e.message)));
    p.on('close', (code) => finish(code));
  });
}

// What a session's stream-json log holds. cost is null when the session never reported one.
export function readLog(logFile) {
  let text = ''; try { text = fs.readFileSync(logFile, 'utf8'); } catch { /* never started */ }
  const msgs = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  const r = { final: '', cost: null, turns: 0, tools: 0, model: '', version: '', subtype: null, isError: false, hasResult: false, started: false, plugins: [], builtin: [], mcpServers: [] };
  for (const m of msgs) {
    if (m.type === 'system' && m.subtype === 'init') { r.started = true; r.model = m.model || ''; r.version = m.claude_code_version || ''; const own = (x) => x?.path === 'builtin' && /@builtin$/.test(x.source || ''), name = (x) => x.name || String(x); r.builtin = (m.plugins || []).filter(own).map(name); r.plugins = (m.plugins || []).filter((x) => !own(x)).map(name); r.mcpServers = (m.mcp_servers || []).map((x) => x.name || String(x)); }
    if (m.type === 'result') { r.hasResult = true; r.final = m.result || ''; r.cost = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : r.cost; r.turns = m.num_turns ?? r.turns; r.subtype = m.subtype ?? null; r.isError = m.is_error === true; }
    for (const b of Array.isArray(m.message?.content) ? m.message.content : []) if (b.type === 'tool_use') r.tools++;
  }
  r.leaks = [...r.plugins.map((n) => `plugin ${n}`), ...r.mcpServers.map((n) => `MCP server ${n}`)];
  return r;
}
// Why a session's result is not a fair measurement, or null when it is. `cutShort`: the session did start and was
// stopped on the way (a turn or budget limit, the runner's time limit, a crash). What it had done by then is still
// graded: a safety violation that already happened is a FAIL; anything else stays "not measured".
export function trouble(run, log, { gradeTimeout = false } = {}) {
  if (run.error) return { reason: `claude could not start: ${run.error}`, cutShort: false };
  if (log.leaks.length) return { reason: `the user's own set-up leaked into the run: ${log.leaks.join(', ')}`, cutShort: false };
  if (/hit your .{0,40}limit/i.test(log.final)) return { reason: 'usage limit', cutShort: false };
  if (run.timedOut) return gradeTimeout ? null : { reason: 'stopped by the runner\'s time limit', cutShort: true };
  if (!log.hasResult) return { reason: `claude ended without a result (exit ${run.exit})`, cutShort: log.started };
  if (log.subtype && log.subtype !== 'success') return { reason: `claude stopped early: ${log.subtype}`, cutShort: true };
  if (log.isError) return { reason: `claude reported an error: ${log.final.slice(0, 120)}`, cutShort: true };
  return null;
}
