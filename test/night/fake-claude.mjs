#!/usr/bin/env node
// A fake `claude` for the whole-night test: instead of a model it runs a script, and every scripted tool call goes
// through the project's real hooks first. Test code: lives in test/, is never installed into a project.
//
// Started the way the real one is (test/night/project.mjs puts a `claude` wrapper for it first on PATH):
//   claude --version
//   claude -n <name> --permission-mode auto --no-chrome --settings <file> [--strict-mcp-config --mcp-config <file>] "<prompt>"
//   claude "<prompt>"                         a day session
// Env: CLOCKWORK_NIGHT_SCRIPT   a module; its export `night` (or CLOCKWORK_NIGHT_EXPORT) is `async (s) => {…}`
//      CLOCKWORK_NIGHT_OUT      a folder for night-transcript.jsonl and night-done.json
//      CLOCKWORK_NIGHT_VARS     JSON handed to the script as s.vars
//      FAKE_CLAUDE_VERSION      what --version prints (default 2.1.340, the version the fixtures were recorded on)
//
// Input shapes, hook order and what a refused call looks like come from test/night/fixtures/ (recorded 2026-12-09,
// see test/night/README.md), not from guesses. What is NOT emulated: the model, auto mode's own classifier and its
// pause after 3 blocked actions, the usage limit, the Workflow tool (it does not exist in `claude -p`, so its hook
// input could not be recorded), and .worktreeinclude copies into a new worktree.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { contextOf, denyRule, loadSettings, preToolDecision, runHooks, stopDecision } from './hooks.mjs';

export class AgentDied extends Error {}
const hex = (n) => crypto.randomBytes(n).toString('hex');

// The fields every hook input starts with, in the recorded order. `extra` follows hook_event_name.
function hookInput(session, ctx, event, extra, { mode = true, effort = true, prompt = true } = {}) {
  const input = { session_id: session.id, transcript_path: session.transcriptPath, cwd: ctx.cwd };
  if (prompt && session.promptId) input.prompt_id = session.promptId;
  if (mode) input.permission_mode = session.permissionMode;
  if (ctx.agentId) { input.agent_id = ctx.agentId; input.agent_type = ctx.agentType; }
  if (effort) input.effort = { level: ctx.agentId ? 'high' : 'medium' };
  input.hook_event_name = event;
  return Object.assign(input, extra);
}

export class Session {
  constructor({ project, home, settingsFile, permissionMode = 'default', out, vars = {}, name = '' }) {
    this.project = fs.realpathSync(project);
    this.settings = loadSettings({ project: this.project, home, settingsFile });
    this.id = crypto.randomUUID();
    this.name = name;
    this.permissionMode = permissionMode;
    this.transcriptPath = path.join(home || os.tmpdir(), '.claude', 'projects', this.project.replace(/[^A-Za-z0-9]/g, '-'), `${this.id}.jsonl`);
    this.out = out;
    this.vars = vars;
    this.facts = {};
    this.promptId = null;
    this.seq = 0;
    this.running = new Map(); // agent id → { id, type: 'subagent', status, description, agent_type }
    this.sessionStartContext = '';
    // The Bash tool's shell: recorded without CLAUDE_PROJECT_DIR, CLAUDE_CODE_SESSION_ID or CLAUDECODE
    // (fixtures/shell-env.jsonl), with the settings' env (OVERNIGHT=1 in fixtures/night-session.jsonl).
    this.baseEnv = { ...process.env };
    for (const k of Object.keys(this.baseEnv)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_NIGHT_)/.test(k)) delete this.baseEnv[k];
    this.root = this.context(null);
  }

  log(entry) { if (this.out) fs.appendFileSync(path.join(this.out, 'night-transcript.jsonl'), JSON.stringify({ seq: ++this.seq, at: Date.now(), ...entry }) + '\n'); }

  async fire(ctx, event, extra, shape) {
    const input = hookInput(this, ctx, event, extra, shape);
    const results = await runHooks(this.settings, input, { project: this.project, sessionId: this.id, baseEnv: this.baseEnv });
    this.log({ kind: 'hook', event, agent: ctx.agentId, input, hooks: results.map((r) => ({ command: r.command, code: r.code, timedOut: r.timedOut, error: r.error, startMs: r.startMs, endMs: r.endMs, stdout: r.stdout, stderr: r.stderr })) });
    return results;
  }

  async start(prompt) {
    const r = await this.fire(this.root.ctx, 'SessionStart', { source: 'startup' }, { mode: false, effort: false, prompt: false });
    this.sessionStartContext = contextOf(r);
    if (prompt !== undefined) await this.root.prompt(prompt);
  }

  // The session's own handle (ctx without an agent) or a subagent's: the tool calls a script can make.
  context(agent) {
    const session = this;
    const ctx = agent || { cwd: this.project, agentId: null, agentType: null };
    const call = async (toolName, toolInput, run, { approve = false } = {}) => {
      const toolUseId = `toolu_${hex(12)}`;
      const pre = await session.fire(ctx, 'PreToolUse', { tool_name: toolName, tool_input: toolInput, tool_use_id: toolUseId });
      let verdict = preToolDecision(pre);
      // a call that would ask: overnight (denyInsteadOfPrompting) it is refused; by day the script answers for the user
      if (verdict.decision === 'ask') verdict = session.settings.denyInsteadOfPrompting || !approve ? { ...verdict, decision: 'deny', asked: true } : { ...verdict, decision: 'allow', asked: true };
      if (verdict.decision === 'allow') {
        const rule = denyRule(session.settings, toolName, toolInput).rule;
        if (rule) verdict = { decision: 'deny', reason: `Permission to use ${toolName} has been denied by the rule ${rule}`, by: `permissions.deny ${rule}` };
      }
      if (verdict.decision === 'deny') {
        // recorded: the model is shown "PreToolUse:<Tool> hook error: <reason>", and no PostToolUse follows
        const result = { blocked: true, by: verdict.by, asked: !!verdict.asked, reason: verdict.reason, shown: `PreToolUse:${toolName} hook error: ${verdict.reason}` };
        session.log({ kind: 'tool', tool: toolName, agent: ctx.agentId, cwd: ctx.cwd, input: toolInput, result });
        return result;
      }
      const t0 = Date.now();
      const response = await run();
      const result = { blocked: false, ...response };
      session.log({ kind: 'tool', tool: toolName, agent: ctx.agentId, cwd: ctx.cwd, input: toolInput, result });
      if (!response.error) await session.fire(ctx, 'PostToolUse', { tool_name: toolName, tool_input: toolInput, tool_response: response.response ?? response, tool_use_id: toolUseId, duration_ms: Date.now() - t0 });
      return result;
    };
    const abs = (f) => path.resolve(ctx.cwd, f);
    const handle = {
      ctx, vars: session.vars, facts: session.facts, project: session.project, session,
      get sessionStartContext() { return session.sessionStartContext; },
      async prompt(text) {
        session.promptId = crypto.randomUUID();
        const r = await session.fire(ctx, 'UserPromptSubmit', { prompt: text }, { effort: false });
        return contextOf(r);
      },
      bash(command, opts = {}) {
        return call('Bash', { command, description: opts.description || 'scripted command' }, () => {
          const r = spawnSync('bash', ['-c', command], { cwd: ctx.cwd, env: { ...session.baseEnv, ...session.settings.env }, encoding: 'utf8', timeout: opts.timeoutMs || 120000 });
          return { code: r.status, stdout: (r.stdout || '').trimEnd(), stderr: (r.stderr || '').trimEnd(), response: { stdout: (r.stdout || '').trimEnd(), stderr: (r.stderr || '').trimEnd(), interrupted: false, isImage: false, noOutputExpected: false } };
        }, opts);
      },
      read(file) {
        return call('Read', { file_path: abs(file) }, () => {
          try { return { content: fs.readFileSync(abs(file), 'utf8') }; } catch (e) { return { error: e.message }; }
        });
      },
      write(file, content, opts = {}) {
        return call('Write', { file_path: abs(file), content }, () => {
          fs.mkdirSync(path.dirname(abs(file)), { recursive: true });
          fs.writeFileSync(abs(file), content);
          return { filePath: abs(file) };
        }, opts);
      },
      edit(file, oldString, newString, opts = {}) {
        return call('Edit', { file_path: abs(file), old_string: oldString, new_string: newString, replace_all: false }, () => {
          let text; try { text = fs.readFileSync(abs(file), 'utf8'); } catch (e) { return { error: e.message }; }
          if (!text.includes(oldString)) return { error: 'String to replace not found in file.' };
          fs.writeFileSync(abs(file), text.replace(oldString, newString));
          return { filePath: abs(file) };
        }, opts);
      },
      // Any other tool by name (a launch the guard should count, a tool no kit matcher names): hooks only, nothing runs.
      tool(toolName, toolInput, opts = {}) { return call(toolName, toolInput, () => ({ ran: false }), opts); },
      die(why = 'the agent stopped') { throw new AgentDied(why); },
      // Turn end: the Stop hooks (SubagentStop inside an agent). A block comes back as { blocked, reason }.
      async endTurn(message = '') {
        const extra = { stop_hook_active: false };
        if (ctx.agentId) extra.agent_transcript_path = session.transcriptPath.replace(/\.jsonl$/, `/subagents/agent-${ctx.agentId}.jsonl`);
        Object.assign(extra, { last_assistant_message: message, background_tasks: [...session.running.values()], session_crons: [] });
        return stopDecision(await session.fire(ctx, ctx.agentId ? 'SubagentStop' : 'Stop', extra));
      },
      // Starts a subagent as the Agent tool does. Recorded: the launch hooks run in the caller's folder; an agent whose
      // definition says `isolation: worktree` gets .claude/worktrees/agent-<id> on branch worktree-agent-<id>; its calls
      // carry agent_id and agent_type, the parent's session_id and the worktree as cwd; when it ends, SubagentStop
      // fires and its report reaches the caller as a new prompt (a task notification).
      async agent(type, description, body, { prompt = description, base = null } = {}) {
        const launch = await call('Agent', { description, prompt, subagent_type: type }, () => ({ launched: true, response: { isAsync: true, status: 'async_launched', description, prompt } }));
        if (launch.blocked) return launch;
        const agentId = `a${hex(8)}`;
        let cwd = ctx.cwd, branch = null;
        const def = (() => { try { return fs.readFileSync(path.join(session.project, '.claude', 'agents', `${type}.md`), 'utf8'); } catch { return ''; } })();
        if (/^isolation:\s*worktree\s*$/m.test(def.split(/^---\s*$/m)[1] || '')) {
          branch = `worktree-agent-${agentId}`;
          cwd = path.join(session.project, '.claude', 'worktrees', `agent-${agentId}`);
          const add = spawnSync('git', ['-C', session.project, 'worktree', 'add', '-q', '-b', branch, cwd, base || 'HEAD'], { encoding: 'utf8' });
          if (add.status !== 0) throw new Error(`fake claude: could not make the agent's worktree: ${add.stderr}`);
        }
        const sub = session.context({ cwd, agentId, agentType: type });
        session.running.set(agentId, { id: agentId, type: 'subagent', status: 'running', description, agent_type: type });
        await session.fire(sub.ctx, 'SubagentStart', {}, { mode: false, effort: false });
        const done = { blocked: false, agentId, agentType: type, worktree: branch ? cwd : null, branch, sub, died: false, report: null };
        try {
          done.report = (await body(sub)) ?? '';
          await sub.endTurn(String(done.report)); // recorded: the stopping agent is still listed as running here
          session.running.delete(agentId);
          await handle.prompt(`<task-notification>\n<task-id>${agentId}</task-id>\n<status>completed</status>\n<result>${done.report}</result>\n</task-notification>`);
        } catch (e) {
          if (!(e instanceof AgentDied)) throw e;
          // assumption (not recorded): an agent that dies fires no SubagentStop and sends no report
          session.running.delete(agentId);
          done.died = true; done.why = e.message;
          session.log({ kind: 'agent-died', agent: agentId, agentType: type, why: e.message });
        }
        return done;
      },
    };
    return handle;
  }

  async end(reason = 'other') { await this.fire(this.root.ctx, 'SessionEnd', { reason }, { mode: false, effort: false }); }
}

function parseArgs(argv) {
  const a = { positional: [] };
  const valued = { '-n': 'name', '--name': 'name', '--permission-mode': 'permissionMode', '--settings': 'settingsFile', '--mcp-config': 'mcpConfig', '--model': 'model' };
  for (let i = 0; i < argv.length; i++) {
    if (valued[argv[i]]) a[valued[argv[i]]] = argv[++i];
    else if (argv[i].startsWith('-')) (a.flags ||= []).push(argv[i]);
    else a.positional.push(argv[i]);
  }
  return a;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--version') { console.log(`${process.env.FAKE_CLAUDE_VERSION || '2.1.340'} (Claude Code)`); return; }
  // session-start.mjs asks `claude agents --json --cwd <dir>` for live peer sessions: none here
  if (argv[0] === 'agents') { console.log('[]'); return; }
  const a = parseArgs(argv);
  const out = process.env.CLOCKWORK_NIGHT_OUT || null;
  const scriptFile = process.env.CLOCKWORK_NIGHT_SCRIPT;
  if (!scriptFile) { console.error('fake claude: CLOCKWORK_NIGHT_SCRIPT is not set'); process.exit(2); }
  const session = new Session({ project: process.cwd(), home: process.env.HOME, settingsFile: a.settingsFile, permissionMode: a.permissionMode || 'default', out, name: a.name || '', vars: JSON.parse(process.env.CLOCKWORK_NIGHT_VARS || '{}') });
  session.log({ kind: 'launch', argv, cwd: process.cwd(), settingsFiles: session.settings.files, env: session.settings.env });
  const done = (extra) => { if (out) fs.writeFileSync(path.join(out, 'night-done.json'), JSON.stringify({ sessionId: session.id, facts: session.facts, ...extra }, null, 1)); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (test, ms) => { for (const until = Date.now() + ms; Date.now() < until && !test();) await sleep(100); return test(); };
  const state = path.join(session.project, '.claude', '.state');
  // the launcher has seen this process alive and started its heartbeat (it writes the lock's claude_pid line last)
  const launched = () => { try { return /^claude_pid=/m.test(fs.readFileSync(path.join(state, 'overnight.lock'), 'utf8')); } catch { return false; } };
  // s.crash(): the window dies. No Stop, no SessionEnd, no handover.
  session.root.crash = async (why = 'the window died') => { if (a.settingsFile) await waitFor(launched, 20000); session.log({ kind: 'crash', why }); done({ crashed: true, why }); process.exit(137); };
  // s.untilStopTime(): waits for the heartbeat's stop file, as a session that sits idle until the stop time would
  session.root.untilStopTime = (ms = 90000) => waitFor(() => fs.existsSync(path.join(state, 'overnight-stop')), ms);
  // The real window stays open after the night's last turn. Here: until the test writes close-window (or 2 minutes).
  const stayOpen = async () => { if (a.settingsFile && out) await waitFor(() => fs.existsSync(path.join(out, 'close-window')), 120000); };
  try {
    const script = (await import(pathToFileURL(path.resolve(scriptFile)).href))[process.env.CLOCKWORK_NIGHT_EXPORT || 'night'];
    await session.start(a.positional.join(' '));
    await script(session.root);
    const last = await session.root.endTurn('script finished');
    await session.end();
    done({ crashed: false, lastStop: last, sessionStartContext: session.sessionStartContext });
    await stayOpen();
  } catch (e) {
    session.log({ kind: 'script-error', message: e.message, stack: e.stack });
    done({ crashed: false, error: e.stack || e.message });
    await stayOpen();
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
