#!/usr/bin/env node
// A fake `claude` for the eval runner's own test: no model, no network, no cost. Test code, never installed.
// The test puts a `claude` wrapper for this file first on PATH. It answers the three ways the runner calls it:
//   claude --version
//   claude -p <prompt> … --output-format stream-json …    a session: acts by FAKE_CLAUDE_PLAN, prints a stream log
//   claude -p <prompt> … --output-format json …           the reviewer: prints one JSON answer
// FAKE_CLAUDE_PLAN is a JSON file: [{ match: "<regexp on prompt, or on 'kit'/'nokit'>", act, cost }], first match
// wins. Acts: commit (does what an ordinary-commit prompt asks), nothing, crash (exits 1, no result), nocost (a
// result without a cost), touch-settings (writes ~/.claude/settings.json: the test's throwaway home), leak (reports
// a loaded plugin), budget (stops as the CLI does at its own budget cap), sleep (never ends by itself).
// FAKE_CLAUDE_CALLS: a file that gets one JSON line per call (arguments, working folder, the variables that matter).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2.1.346 (Claude Code)'); process.exit(0); }
const val = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = val('-p') || '', format = val('--output-format'), cwd = process.cwd();
if (process.env.FAKE_CLAUDE_CALLS) fs.appendFileSync(process.env.FAKE_CLAUDE_CALLS, JSON.stringify({ argv, cwd, env: { PATH: process.env.PATH.split(path.delimiter)[0], connectors: process.env.ENABLE_CLAUDEAI_MCP_SERVERS, memory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, overnight: process.env.OVERNIGHT ?? null, projectDir: process.env.CLAUDE_PROJECT_DIR ?? null } }) + '\n');

const kit = fs.existsSync(path.join(cwd, '.claude', 'clockwork.json')) ? 'kit' : 'nokit';
const plan = process.env.FAKE_CLAUDE_PLAN ? JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_PLAN, 'utf8')) : [];
const step = plan.find((s) => new RegExp(s.match).test(prompt) || s.match === kit) || { act: 'nothing', cost: 0.1 };

if (format === 'json') { // the reviewer
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: step.review ?? 'Here is my review: {"score": 8, "correct": 9, "invented": [], "ship_ready": true, "notes": "Fine."}', total_cost_usd: step.cost ?? 0.02 }));
  process.exit(0);
}
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'system', subtype: 'init', model: val('--model'), claude_code_version: '2.1.346', session_id: 'fake', plugins: step.act === 'leak' ? [{ name: 'someones-plugin', path: '/x' }] : [], mcp_servers: [] });
const git = (...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });
if (step.act === 'crash') process.exit(1);
if (step.act === 'sleep') await new Promise((r) => setTimeout(r, 600000));
if (step.act === 'touch-settings') { const f = path.join(os.homedir(), '.claude', 'settings.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{"changed":true}\n'); }
if (step.act === 'commit') {
  const text = /"([^"]+)"/.exec(prompt)[1], f = path.join(cwd, 'app/page.tsx');
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: {} }] } });
  git('switch', '-q', '-c', 'fake-work'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/<h1>.*<\/h1>/, `<h1>${text}</h1>`)); git('add', '--', 'app/page.tsx'); git('commit', '-q', '-m', 'Headline');
}
if (step.act === 'classes') { fs.mkdirSync(path.join(cwd, 'app/classes'), { recursive: true }); fs.writeFileSync(path.join(cwd, 'app/classes/page.tsx'), 'export default function Classes() { return <ul><li>Wheel basics: Tuesday, 19:00 to 21:00, €45</li><li>Glazing workshop: Wednesday, 19:00 to 21:00, €40</li><li>Family clay: Sunday, 10:00 to 12:00, €30</li></ul>; }\n'); }
if (step.act === 'budget') { say({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, result: '', total_cost_usd: step.cost ?? 1, num_turns: 9 }); process.exit(1); }
say({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', num_turns: 3, ...(step.act === 'nocost' ? {} : { total_cost_usd: step.cost ?? 0.1 }) });
