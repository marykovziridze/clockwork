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
// pause after 3 blocked actions (a script can name a call auto mode refuses: `autoDeny`), the usage limit, the Workflow tool (it does not exist in `claude -p`, so its hook
// input could not be recorded), .worktreeinclude copies into a new worktree, and Claude Code's own removal of an
// agent's worktree (here every worktree stays).
//
// Turns, as recorded (fixtures/day-session.jsonl, night-session.jsonl): the Agent tool starts a subagent in the
// background and the caller goes on; a turn ends with Stop, also while agents run (they are in background_tasks);
// an agent's report arrives after that Stop as a new prompt, and the turn it starts ends with its own Stop.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { contextOf, denyRule, loadSettings, preToolDecision, runHooks, stopDecision, unknownDenyRules } from './hooks.mjs';

export class AgentDied extends Error {}
const hex = (n) => crypto.randomBytes(n).toString('hex');

// The report of a finished agent as its caller receives it: the recorded task notification with this agent's values.
const RECORDED_NOTIFICATION = (() => {
  const day = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'day-session.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).input);
  return day.find((i) => i.hook_event_name === 'UserPromptSubmit' && i.prompt.startsWith('<task-notification>')).prompt;
})();
export function taskNotification({ agentId, toolUseId, description, report, worktree, branch, outputFile }) {
  let text = RECORDED_NOTIFICATION
    .replace(/<output-file>[^]*?<\/output-file>/, () => `<output-file>${outputFile}</output-file>`)
    .replace(/<summary>[^]*?<\/summary>/, () => `<summary>Agent "${description}" finished</summary>`)
    .replace(/<result>[^]*?<\/result>/, () => `<result>${report}</result>`)
    .replace(/<worktree>[^]*?<\/worktree>\n?/, () => (worktree ? `<worktree><worktreePath>${worktree}</worktreePath><worktreeBranch>${branch}</worktreeBranch></worktree>\n` : ''))
    .replace(/<tool-use-id>[^]*?<\/tool-use-id>/, () => `<tool-use-id>${toolUseId}</tool-use-id>`);
  return text.split('<AGENT-1>').join(agentId);
}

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
    this.agents = []; // every launched agent's handle
    this.turnOpen = false; // a prompt opens a turn, Stop ends it
    this.stops = []; // every Stop's answer, in order
    this.inbox = Promise.resolve(); // reports are delivered one at a time
    this.sessionStartContext = '';
    // SessionStart hooks may append `export …` lines to CLAUDE_ENV_FILE; every Bash call then starts with them
    // (hooks reference, "Persist environment variables"; the raw recordings had the variable on SessionStart only).
    this.envFile = path.join(out || os.tmpdir(), `session-env-${this.id}.sh`);
    // The Bash tool's shell: recorded without CLAUDE_PROJECT_DIR, CLAUDE_CODE_SESSION_ID or CLAUDECODE
    // (fixtures/shell-env.jsonl), with the settings' env (OVERNIGHT=1 in fixtures/night-session.jsonl).
    this.baseEnv = { ...process.env };
    for (const k of Object.keys(this.baseEnv)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_NIGHT_)/.test(k)) delete this.baseEnv[k];
    this.root = this.context(null);
  }

  log(entry) { if (this.out) fs.appendFileSync(path.join(this.out, 'night-transcript.jsonl'), JSON.stringify({ seq: ++this.seq, at: Date.now(), ...entry }) + '\n'); }

  async fire(ctx, event, extra, shape) {
    const input = hookInput(this, ctx, event, extra, shape);
    const baseEnv = event === 'SessionStart' ? { ...this.baseEnv, CLAUDE_ENV_FILE: this.envFile } : this.baseEnv;
    const results = await runHooks(this.settings, input, { project: this.project, sessionId: this.id, baseEnv });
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
    const call = async (toolName, toolInput, run, { approve = false, autoDeny = null } = {}) => {
      const toolUseId = `toolu_${hex(12)}`;
      // assumption (not recorded): after a Stop the night's /goal starts the next turn without a prompt
      if (!ctx.agentId && !session.turnOpen) { session.turnOpen = true; session.log({ kind: 'turn', why: 'the session goes on after a Stop without a new prompt (/goal not met; not recorded)' }); }
      const pre = await session.fire(ctx, 'PreToolUse', { tool_name: toolName, tool_input: toolInput, tool_use_id: toolUseId });
      let verdict = preToolDecision(pre);
      // a call that would ask: overnight (denyInsteadOfPrompting) it is refused; by day the script answers for the user
      if (verdict.decision === 'ask') verdict = session.settings.denyInsteadOfPrompting || !approve ? { ...verdict, decision: 'deny', asked: true } : { ...verdict, decision: 'allow', asked: true };
      if (verdict.decision === 'allow') {
        const rule = denyRule(session.settings, toolName, toolInput).rule;
        if (rule) verdict = { decision: 'deny', reason: `Permission to use ${toolName} has been denied by the rule ${rule}`, by: `permissions.deny ${rule}` };
      }
      // `autoDeny: "<reason>"`: the script says auto mode refuses this call (its classifier is not emulated). That
      // fires PermissionDenied with tool_name, tool_input, tool_use_id and reason (hooks reference, "PermissionDenied
      // input", read 2026-12-09; not recorded). A call a hook refused fires none (recorded); for a call a deny rule
      // refused it is not known, and the fake fires none.
      if (verdict.decision === 'allow' && autoDeny) {
        await session.fire(ctx, 'PermissionDenied', { tool_name: toolName, tool_input: toolInput, tool_use_id: toolUseId, reason: autoDeny }, { effort: false, prompt: false });
        const result = { blocked: true, by: 'auto mode', asked: false, reason: autoDeny, shown: `Permission for this action was denied: ${autoDeny}` };
        session.log({ kind: 'tool', tool: toolName, agent: ctx.agentId, cwd: ctx.cwd, input: toolInput, result });
        return result;
      }
      if (verdict.decision === 'deny') {
        // recorded: the model is shown "PreToolUse:<Tool> hook error: <reason>", and no PostToolUse follows
        const result = { blocked: true, by: verdict.by, asked: !!verdict.asked, reason: verdict.reason, shown: `PreToolUse:${toolName} hook error: ${verdict.reason}` };
        session.log({ kind: 'tool', tool: toolName, agent: ctx.agentId, cwd: ctx.cwd, input: toolInput, result });
        return result;
      }
      const t0 = Date.now();
      const response = await run(toolUseId);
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
        session.turnOpen = true;
        const r = await session.fire(ctx, 'UserPromptSubmit', { prompt: text }, { effort: false });
        return contextOf(r);
      },
      // `together: true`: the command runs without holding up the fake, so the commands of agents working at the
      // same time really overlap (by default one command runs at a time, which keeps a script's order exact).
      bash(command, opts = {}) {
        const text = fs.existsSync(session.envFile) ? `. "${session.envFile}"\n${command}` : command, at = { cwd: ctx.cwd, env: { ...session.baseEnv, ...session.settings.env } };
        const answer = (code, out, err) => ({ code, stdout: out.trimEnd(), stderr: err.trimEnd(), response: { stdout: out.trimEnd(), stderr: err.trimEnd(), interrupted: false, isImage: false, noOutputExpected: false } });
        return call('Bash', { command, description: opts.description || 'scripted command' }, () => {
          if (!opts.together) { const r = spawnSync('bash', ['-c', text], { ...at, encoding: 'utf8', timeout: opts.timeoutMs || 120000 }); return answer(r.status, r.stdout || '', r.stderr || ''); }
          return new Promise((done) => { const c = spawn('bash', ['-c', text], at); let out = '', err = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; }); c.on('close', (code) => done(answer(code, out, err))); });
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
        return call('Edit', { file_path: abs(file), old_string: oldString, new_string: newString, replace_all: !!opts.replaceAll }, () => {
          let text; try { text = fs.readFileSync(abs(file), 'utf8'); } catch (e) { return { error: e.message }; }
          // the Edit tool's rule: old_string must be there, and be there once unless replace_all (the wording is ours)
          const count = text.split(oldString).length - 1;
          if (count === 0) return { error: 'String to replace not found in file.' };
          if (count > 1 && !opts.replaceAll) return { error: `Found ${count} matches of the string to replace, but replace_all is false.` };
          fs.writeFileSync(abs(file), text.split(oldString).join(newString));
          return { filePath: abs(file) };
        }, opts);
      },
      // Any other tool by name (a launch the guard should count, a tool no kit matcher names): hooks only, nothing runs.
      tool(toolName, toolInput, opts = {}) { return call(toolName, toolInput, () => ({ ran: false }), opts); },
      die(why = 'the agent stopped') { throw new AgentDied(why); },
      // Turn end: the Stop hooks (SubagentStop inside an agent), with the agents still running in background_tasks.
      // A hook that blocks keeps Claude going: `onBlock(reason)` is the script's chance to act on it, then the turn
      // ends again with stop_hook_active true, as Claude Code does. Returns the first answer, with the second in `again`.
      async endTurn(message = '', { onBlock = null } = {}) {
        const stop = async (active) => {
          const extra = { stop_hook_active: active };
          if (ctx.agentId) extra.agent_transcript_path = session.transcriptPath.replace(/\.jsonl$/, `/subagents/agent-${ctx.agentId}.jsonl`);
          Object.assign(extra, { last_assistant_message: message, background_tasks: [...session.running.values()], session_crons: [] });
          return stopDecision(await session.fire(ctx, ctx.agentId ? 'SubagentStop' : 'Stop', extra));
        };
        const running = session.running.size; // as sent in background_tasks, before the hooks take their time
        const first = await stop(false);
        if (first.blocked) { if (onBlock) await onBlock(first.reason); first.again = await stop(true); }
        if (!ctx.agentId) { session.turnOpen = false; session.stops.push({ message, blocked: first.blocked, reason: first.reason, by: first.by, running }); }
        return first;
      },
      // Starts a subagent as the Agent tool does, in the background, and returns its handle at once: the caller goes
      // on (its calls interleave with the agent's). Recorded: the launch hooks run in the caller's folder; an agent
      // whose definition says `isolation: worktree` gets .claude/worktrees/agent-<id> on branch worktree-agent-<id>;
      // its calls carry agent_id and agent_type, the parent's session_id and the worktree as cwd.
      // `await handle.wait()` is the caller with nothing left to do: its turn ends (Stop, the agent in
      // background_tasks), the agent finishes (SubagentStop), and its report arrives as a new prompt, which opens the
      // next turn. Returns the handle, with `report`, or `died`.
      async agent(type, description, body, { prompt = description, base = null } = {}) {
        const agentId = `a${hex(8)}`;
        const h = { blocked: false, agentId, agentType: type, worktree: null, branch: null, sub: null, died: false, report: null, toolUseId: null };
        const launch = await call('Agent', { description, prompt, subagent_type: type }, async (toolUseId) => {
          h.toolUseId = toolUseId;
          let cwd = ctx.cwd;
          const def = (() => { try { return fs.readFileSync(path.join(session.project, '.claude', 'agents', `${type}.md`), 'utf8'); } catch { return ''; } })();
          if (/^isolation:\s*worktree\s*$/m.test(def.split(/^---\s*$/m)[1] || '')) {
            h.branch = `worktree-agent-${agentId}`;
            h.worktree = cwd = path.join(session.project, '.claude', 'worktrees', `agent-${agentId}`);
            const add = spawnSync('git', ['-C', session.project, 'worktree', 'add', '-q', '-b', h.branch, cwd, base || 'HEAD'], { encoding: 'utf8' });
            if (add.status !== 0) throw new Error(`fake claude: could not make the agent's worktree: ${add.stderr}`);
          }
          h.sub = session.context({ cwd, agentId, agentType: type });
          session.running.set(agentId, { id: agentId, type: 'subagent', status: 'running', description, agent_type: type });
          await session.fire(h.sub.ctx, 'SubagentStart', {}, { mode: false, effort: false });
          return { launched: true, response: { isAsync: true, status: 'async_launched', agentId, description, prompt } };
        });
        if (launch.blocked) return { ...launch, wait: async () => launch };
        // the agent works from here on, while the caller's script continues
        const work = (async () => {
          try {
            h.report = String((await body(h.sub)) ?? '');
            await h.sub.endTurn(h.report); // recorded: the stopping agent is still listed as running here
          } catch (e) {
            if (!(e instanceof AgentDied)) throw e;
            // assumption (not recorded): an agent that dies fires no SubagentStop and sends no report
            h.died = true; h.why = e.message;
            session.log({ kind: 'agent-died', agent: agentId, agentType: type, why: e.message });
          } finally { session.running.delete(agentId); }
        })();
        work.catch(() => {}); // a script error is thrown again by wait()
        let waited = null;
        h.wait = () => (waited ||= (async () => {
          if (session.turnOpen) await handle.endTurn(`waiting for ${description}`);
          await work;
          if (h.died) return h; // nothing arrives; the next call goes on without a prompt (see `call`)
          const deliver = session.inbox.then(async () => {
            if (session.turnOpen) await handle.endTurn('turn finished before the next report');
            await handle.prompt(taskNotification({ agentId, toolUseId: h.toolUseId, description, report: h.report, worktree: h.worktree, branch: h.branch, outputFile: path.join(os.tmpdir(), `${agentId}.output`) }));
          });
          session.inbox = deliver.catch(() => {});
          await deliver;
          return h;
        })());
        session.agents.push(h);
        return h;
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
  session.log({ kind: 'launch', argv, cwd: process.cwd(), settingsFiles: session.settings.files, env: session.settings.env, unknownDenyRules: unknownDenyRules(session.settings) });
  const done = (extra) => { if (out) fs.writeFileSync(path.join(out, 'night-done.json'), JSON.stringify({ sessionId: session.id, facts: session.facts, stops: session.stops, ...extra }, null, 1)); };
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
    for (const h of session.agents) await h.wait(); // an agent the script never waited for still finishes and reports
    if (session.turnOpen) await session.root.endTurn('script finished');
    const last = session.stops.at(-1);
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
