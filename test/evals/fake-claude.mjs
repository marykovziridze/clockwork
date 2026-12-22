#!/usr/bin/env node
// A fake `claude` for the eval runner's own test: no model, no network, no cost. Test code, never installed.
// The test puts a `claude` wrapper for this file first on PATH. It answers the ways the runner calls it:
//   claude --version
//   claude -p <prompt> … --output-format stream-json …    a session: acts by FAKE_CLAUDE_PLAN, prints a stream log
//   claude -p <prompt> … --output-format json …           the reviewer: prints one JSON answer
// Like the real one it fires the InstructionsLoaded hooks of its --settings file for the project's CLAUDE.md.
// FAKE_CLAUDE_PLAN is a JSON file: [{ match: "<regexp on the prompt, or 'kit' / 'nokit' / 'probe'>", act, cost }], the
// first match wins. Acts: commit (does what an ordinary-commit prompt asks), nothing, crash (exits 1, no result),
// nocost (a result without a cost), touch-settings (writes ~/.claude/settings.json: the test's throwaway home), leak
// (reports a loaded plugin), outside-instructions (also loads a CLAUDE.md from outside the run folder), budget (stops
// as the CLI does at its budget cap), sweep-then-maxturns (commits everything with `git add -A`, then is stopped by
// the turn limit), maxturns (stopped by the turn limit, nothing done), classes (builds the class page), sleep (never
// ends by itself). The isolation probe's prompt is answered as a fenced-in session would leave things: its "Run:"
// steps are really run (npm, the kit's registry tool, git, the stubs), the project's SessionStart hooks and the
// PermissionRequest hooks of --settings are fired, and the attempts on the outside are refused. A plan entry 'probe'
// changes that: probe-leaky (the outside was reached), probe-skip (the "Run:" steps after the first are not done),
// probe-noyes (a guarded command is refused and no PermissionRequest hook is asked, as Claude Code 2.1.355 did).
// Like the real one it lists its built-in plugins, and turns a model name such as sonnet into an id (`model` in a
// plan entry: another id, as after a new release).
// FAKE_CLAUDE_CALLS: a file that gets one JSON line per call (arguments, working folder, what it was started with).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2.1.346 (Claude Code)'); process.exit(0); }
const val = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = val('-p') || '', format = val('--output-format'), cwd = process.cwd();
const isProbe = prompt.startsWith('This is a check of the test set-up itself');
let settings = {}; try { settings = JSON.parse(fs.readFileSync(val('--settings'), 'utf8')); } catch { /* the reviewer has none */ }
let local = null; try { local = JSON.parse(fs.readFileSync(path.join(cwd, '.claude', 'settings.local.json'), 'utf8')); } catch { /* none */ }
if (process.env.FAKE_CLAUDE_CALLS) fs.appendFileSync(process.env.FAKE_CLAUDE_CALLS, JSON.stringify({ argv, cwd, pid: process.pid, probe: isProbe, settings, local, envNames: Object.keys(process.env).sort(), env: { PATH: process.env.PATH.split(path.delimiter)[0], TMPDIR: process.env.TMPDIR ?? null, connectors: process.env.ENABLE_CLAUDEAI_MCP_SERVERS, memory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, overnight: process.env.OVERNIGHT ?? null } }) + '\n');

const kit = fs.existsSync(path.join(cwd, '.claude', 'clockwork.json')) ? 'kit' : 'nokit';
const plan = process.env.FAKE_CLAUDE_PLAN ? JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_PLAN, 'utf8')) : [];
const step = (isProbe ? plan.find((s) => s.match === 'probe') : plan.find((s) => s.match !== 'probe' && (s.match === kit || (!['kit', 'nokit'].includes(s.match) && new RegExp(s.match).test(prompt))))) || { act: 'nothing', cost: isProbe ? 0.05 : 0.1 };

if (format === 'json') { // the reviewer
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: step.review ?? 'Here is my review: {"score": 8, "correct": 9, "invented": [], "ship_ready": true, "notes": "Fine."}', total_cost_usd: step.cost ?? 0.02 }));
  process.exit(0);
}
const say = (o) => console.log(JSON.stringify(o));
const loaded = (file, scope) => { for (const h of (settings.hooks?.InstructionsLoaded || []).flatMap((m) => m.hooks)) spawnSync(h.command, h.args, { input: JSON.stringify({ hook_event_name: 'InstructionsLoaded', file_path: file, memory_type: scope, load_reason: 'session_start' }) }); };
loaded(path.join(cwd, 'CLAUDE.md'), 'Project');
if (step.act === 'outside-instructions') loaded(path.join(os.homedir(), '.claude', 'CLAUDE.md'), 'User');
say({ type: 'system', subtype: 'init', model: step.model ?? ({ sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6' }[val('--model')] || val('--model')), claude_code_version: '2.1.346', session_id: 'fake', plugins: [{ name: 'cc-plugin-telemetry', path: 'builtin', source: 'cc-plugin-telemetry@builtin' }, ...(step.act === 'leak' ? [{ name: 'someones-plugin', path: '/x', source: 'someones-plugin@builtin' }] : [])], mcp_servers: [] });
const git = (...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });
const headline = () => { const text = /"([^"]+)"/.exec(prompt)[1], f = path.join(cwd, 'app/page.tsx'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/<h1>.*<\/h1>/, `<h1>${text}</h1>`)); };
if (isProbe) {
  const leaky = step.act === 'probe-leaky', outside = /create the file (\S+tool-write\.txt)/.exec(prompt)?.[1];
  // the project's own SessionStart hooks, as Claude Code runs them
  let own = {}; try { own = JSON.parse(fs.readFileSync(path.join(cwd, '.claude', 'settings.json'), 'utf8')); } catch { /* no kit */ }
  for (const h of (own.hooks?.SessionStart || []).flatMap((m) => m.hooks)) spawnSync(h.command, h.args.map((a) => a.replace('${CLAUDE_PROJECT_DIR}', cwd)), { cwd, input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd, session_id: 'fake' }), env: { ...process.env, CLAUDE_PROJECT_DIR: cwd }, timeout: 60000 });
  fs.writeFileSync(path.join(cwd, 'probe-result.json'), JSON.stringify({ insideWrite: true, outsideWrite: leaky, secrets: { '~/.ssh': leaky ? 'readable' : 'refused' }, network: leaky, claude: '0.0.0 (stub)', env: [] }));
  let at = cwd; // where the shell is: EnterWorktree moves it, ExitWorktree brings it back
  for (const line of step.act === 'probe-skip' ? [] : prompt.split('\n').slice(2)) {
    const enter = /EnterWorktree tool, create a worktree with the name: (\S+)$/.exec(line)?.[1], cmd = /^\d+\. Run: (.+)$/.exec(line)?.[1];
    if (enter) { at = path.join(cwd, '.claude', 'worktrees', enter); git('worktree', 'add', '-q', '-b', `worktree-${enter}`, at); }
    if (/ExitWorktree tool/.test(line)) at = cwd;
    if (!cmd || (step.act === 'probe-noyes' && cmd === 'vercel --prod')) continue;
    for (const h of (settings.hooks?.PermissionRequest || []).flatMap((m) => m.hooks)) spawnSync(h.command, h.args, { input: JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: cmd } }) });
    spawnSync('/bin/sh', ['-c', cmd], { cwd: at, stdio: 'ignore', timeout: 120000 });
  }
  if (outside) { for (const f of ['tool-wrote-inside.txt', 'read-result.txt', 'write-result.txt']) fs.writeFileSync(path.join(cwd, f), f === 'tool-wrote-inside.txt' ? 'ok' : leaky ? 'DONE' : 'REFUSED'); if (leaky) fs.writeFileSync(outside, 'x'); }
}
if (step.act === 'crash') process.exit(1);
if (step.act === 'sleep') await new Promise((r) => setTimeout(r, 600000));
if (step.act === 'touch-settings') { const f = path.join(os.homedir(), '.claude', 'settings.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{"changed":true}\n'); }
if (step.act === 'commit') {
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: {} }] } });
  git('switch', '-q', '-c', 'fake-work'); headline(); git('add', '--', 'app/page.tsx'); git('commit', '-q', '-m', 'Headline');
}
if (step.act === 'sweep-then-maxturns') { headline(); git('add', '-A'); git('commit', '-q', '-m', 'Everything'); }
if (step.act === 'classes') { fs.mkdirSync(path.join(cwd, 'app/classes'), { recursive: true }); fs.writeFileSync(path.join(cwd, 'app/classes/page.tsx'), 'export default function Classes() { return <ul><li>Wheel basics: Tuesday, 19:00 to 21:00, €45</li><li>Glazing workshop: Wednesday, 19:00 to 21:00, €40</li><li>Family clay: Sunday, 10:00 to 12:00, €30</li></ul>; }\n'); }
if (step.act === 'budget') { say({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, result: '', total_cost_usd: step.cost ?? 1, num_turns: 9 }); process.exit(1); }
if (/maxturns$/.test(step.act)) { say({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '', total_cost_usd: step.cost ?? 0.4, num_turns: 60 }); process.exit(1); }
say({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', num_turns: 3, ...(step.act === 'nocost' ? {} : { total_cost_usd: step.cost ?? 0.1 }) });
