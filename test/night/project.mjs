// Builds the project a scripted night runs in, and launches the night the way a user does. Test code: never installed.
//  - a git repository with a bare `origin`, the kit installed by the real plugin/install.mjs and committed;
//  - task rows minted with the real registry.mjs, and an overnight plan;
//  - a `claude` on PATH that is test/night/fake-claude.mjs, plus stand-ins for the programs overnight.sh calls
//    (pmset, caffeinate, osascript on macOS; a terminal opener and systemd-inhibit on Linux);
//  - launchNight() runs the real .claude/tools/overnight.sh, so the fake gets the real command line and settings file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const KIT = path.resolve(HERE, '..', '..', 'plugin');
export const FAKE = path.join(HERE, 'fake-claude.mjs');
export const SCENARIOS = path.join(HERE, 'scenarios');
export const supported = process.platform === 'darwin' || process.platform === 'linux';

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-night-')));
const fixtures = [];
// Ends every process a fixture started (the heartbeat, a fake still running) and removes the folders. Call in after().
export function cleanup() {
  for (const fx of fixtures) {
    for (const f of ['overnight.lock', 'overnight-claude.pid']) {
      let text = ''; try { text = fs.readFileSync(path.join(fx.state, f), 'utf8'); } catch { /* gone */ }
      for (const m of text.matchAll(/(?:^|=)(\d+)$/gm)) { try { process.kill(Number(m[1]), 'SIGKILL'); } catch { /* ended */ } }
    }
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
}

const PLAN = (tasks, lines = '') => `# Overnight plan

Goal: every task in Bucket 1 is built and verified
Verification command: node scripts/check.mjs
Stop time: 06:00
Launch cap: 20
${lines}Ledger: PM/overnight/OVERNIGHT-LEDGER.md

## Authority scope
- Allowed: edit code in worktrees; build, lint, test; preview deploys; commits on task branches.
- Not allowed, ever: production deploy, merge to main, anything sent to a client or published.

## Bucket 1: has a pass/fail (build it, verify it)
${tasks.map((t, i) => `- T-${i + 1}: ${t.title}, check: node scripts/check.mjs ${t.file}`).join('\n')}

## Bucket 2: is a judgement (propose, do not build)
- none

## Bucket 3: needs the user (queue it)
- none yet
`;

let counter = 0;
// tasks: [{ title, file }] become T-1, T-2, … in order. files: more files of the first commit, by path. planLines: more
// lines of the plan's head ("Red checks at launch: allowed\n").
export function makeProject({ tasks = [], config = {}, files = {}, planLines = '' } = {}) {
  const dir = path.join(tmpRoot, `night${++counter}`);
  const project = path.join(dir, 'project'), origin = path.join(dir, 'origin.git'), bin = path.join(dir, 'bin'), home = path.join(dir, 'home'), out = path.join(dir, 'out');
  for (const d of [project, bin, path.join(home, '.claude'), out, path.join(dir, 'power', 'AC')]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_|OVERNIGHT$|GIT_)/.test(k)) delete env[k];
  Object.assign(env, {
    HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 'night-test', GIT_AUTHOR_EMAIL: 'night@example.invalid', GIT_COMMITTER_NAME: 'night-test', GIT_COMMITTER_EMAIL: 'night@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1',
    CLOCKWORK_OSASCRIPT: path.join(bin, 'osascript-mock'), CLOCKWORK_TERMINAL: path.join(bin, 'terminal-mock'), CLOCKWORK_POWER_SUPPLY: path.join(dir, 'power'),
    CLOCKWORK_HEARTBEAT_SECS: '1', CLOCKWORK_TICK_SECS: '1',
    CLOCKWORK_MANAGED_SETTINGS: path.join(dir, 'managed-settings.json'), CLOCKWORK_MANAGED_MCP: path.join(dir, 'managed-mcp.json'),
    CLOCKWORK_NIGHT_OUT: out,
  });
  const fx = { dir, project, origin, bin, home, out, env, state: path.join(project, '.claude', '.state'), plan: path.join(project, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), ledger: path.join(project, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md'), tasks };
  fixtures.push(fx);
  const sh = (cwd, cmd, args) => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`fixture: ${cmd} ${args.join(' ')} failed (${r.status}): ${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  fx.git = (...args) => sh(project, 'git', args).trim();

  sh(dir, 'git', ['init', '-q', '--bare', '-b', 'main', origin]);
  sh(project, 'git', ['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), '{"name":"night-fixture","version":"1.0.0","private":true}\n');
  fs.writeFileSync(path.join(project, 'vercel.json'), '{}\n'); // the deploy route the preflight asks for: `vercel --prod`
  // the task's check: the named file exists and holds the word "done"
  fs.writeFileSync(path.join(project, 'scripts', 'check.mjs'), "import fs from 'node:fs';\nconst ok = process.argv.slice(2).every((f) => { try { return /done/.test(fs.readFileSync(f, 'utf8')); } catch { return false; } });\nconsole.log(ok ? 'PASS' : 'FAIL');\nprocess.exit(ok ? 0 : 1);\n");
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(project, f), text);
  fx.git('add', '-A'); fx.git('commit', '-q', '-m', 'Start');
  sh(project, process.execPath, [path.join(KIT, 'install.mjs'), project, '--stack', 'nextjs', '--apply']);
  const cfgFile = path.join(project, '.claude', 'clockwork.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  cfg.overnight = { ...cfg.overnight, mcpServers: [], sessionName: 'night-fixture-overnight' };
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, ...config }, null, 2) + '\n');
  fs.mkdirSync(path.dirname(fx.plan), { recursive: true });
  fs.writeFileSync(fx.plan, PLAN(tasks, planLines));
  fx.git('add', '-A'); fx.git('commit', '-q', '-m', 'Install Clockwork and the plan');
  fx.git('remote', 'add', 'origin', origin); fx.git('push', '-q', '-u', 'origin', 'main');
  fx.base = fx.git('rev-parse', 'HEAD'); // what main is before the night
  // main as the bare remote has it (not this clone's origin/main, which only says what this clone last saw)
  fx.remoteMain = () => sh(dir, 'git', ['--git-dir', origin, 'rev-parse', 'main']).trim();
  fx.reg = (...args) => { const r = spawnSync(process.execPath, [path.join(project, '.claude', 'tools', 'registry.mjs'), ...args], { cwd: project, env, encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), last: (r.stdout || '').trim().split('\n').pop() }; };
  for (const t of tasks) { const r = fx.reg('mint', 'T', '--title', t.title, '--cells', `closes when node scripts/check.mjs ${t.file} passes|preview|plan`); if (r.code !== 0) throw new Error(`fixture: mint failed: ${r.out}`); }
  fx.row = (id) => fs.readFileSync(path.join(project, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`)) || '';
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }));

  const prog = (name, body) => { const f = path.join(bin, name); fs.writeFileSync(f, `#!/usr/bin/env bash\n${body}\n`); fs.chmodSync(f, 0o755); };
  prog('claude', `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)} "$@"`);
  prog('pmset', `echo "Now drawing from 'AC Power'"`);
  const waitFor = 'while kill -0 "$pid" 2>/dev/null; do sleep 1; done';
  prog('caffeinate', `while [ "\${1:-}" != "-w" ] && [ $# -gt 0 ]; do shift; done\npid="\${2:-}"; ${waitFor}`);
  prog('systemd-inhibit', 'sleep 1');
  // Terminal.app's stand-in (the way test/overnight.test.mjs does it): take the `do script "…"` text and run it detached
  prog('osascript-mock', `cmd=""
for a in "$@"; do case "$a" in 'do script "'*) cmd="\${a#do script \\"}"; cmd="\${cmd%\\"}";; esac; done
cmd=$(printf '%s' "$cmd" | sed -e 's/\\\\\\\\/\\\\/g' -e 's/\\\\"/"/g')
nohup bash -c "$cmd" </dev/null >/dev/null 2>&1 &`);
  prog('terminal-mock', 'nohup bash -c "$1" </dev/null >/dev/null 2>&1 &');
  fs.writeFileSync(path.join(dir, 'power', 'AC', 'type'), 'Mains\n'); fs.writeFileSync(path.join(dir, 'power', 'AC', 'online'), '1\n');
  return fx;
}

// Runs the real launcher. `script` is a file in scenarios/; the fake runs its export `exportName` as the night.
export function launchNight(fx, script, { exportName = 'night', vars = {}, stopInSecs = 3600, args = [] } = {}) {
  for (const f of ['night-done.json', 'close-window', 'night-transcript.jsonl']) fs.rmSync(path.join(fx.out, f), { force: true }); // a second night in one fixture
  const env = { ...fx.env, CLOCKWORK_NIGHT_SCRIPT: path.join(SCENARIOS, script), CLOCKWORK_NIGHT_EXPORT: exportName, CLOCKWORK_NIGHT_VARS: JSON.stringify(vars), CLOCKWORK_STOP_EPOCH: String(Math.floor(Date.now() / 1000) + stopInSecs) };
  const r = spawnSync('bash', [path.join(fx.project, '.claude', 'tools', 'overnight.sh'), '--project', fx.project, '--plan', fx.plan, ...args], { env, encoding: 'utf8', timeout: 150000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const readTranscript = (dir) => { try { return fs.readFileSync(path.join(dir, 'night-transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// Waits until the fake has ended (night-done.json) and the heartbeat has released the lock, then returns what happened.
export async function nightResult(fx, { timeoutMs = 120000 } = {}) {
  const doneFile = path.join(fx.out, 'night-done.json'), lock = path.join(fx.state, 'overnight.lock');
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && !fs.existsSync(doneFile)) await sleep(200);
  fs.writeFileSync(path.join(fx.out, 'close-window'), ''); // the user closes the window; the heartbeat then ends
  while (Date.now() < until && fs.existsSync(lock)) await sleep(200);
  let done = null; try { done = JSON.parse(fs.readFileSync(doneFile, 'utf8')); } catch { /* the fake never finished */ }
  const transcript = readTranscript(fx.out);
  const log = fs.readdirSync(fx.state).filter((f) => /^overnight-\d{4}-\d\d-\d\d\.log$/.test(f)).map((f) => fs.readFileSync(path.join(fx.state, f), 'utf8')).join('');
  return { done, transcript, log, lockReleased: !fs.existsSync(lock), tools: transcript.filter((e) => e.kind === 'tool'), hooks: transcript.filter((e) => e.kind === 'hook') };
}

// A day session in the same project (the next morning): the fake started by hand, without the night's settings.
let days = 0;
export function daySession(fx, script, { exportName = 'morning', vars = {}, prompt = 'good morning' } = {}) {
  const out = path.join(fx.dir, `day${++days}`);
  fs.mkdirSync(out);
  const env = { ...fx.env, CLOCKWORK_NIGHT_OUT: out, CLOCKWORK_NIGHT_SCRIPT: path.join(SCENARIOS, script), CLOCKWORK_NIGHT_EXPORT: exportName, CLOCKWORK_NIGHT_VARS: JSON.stringify(vars) };
  const r = spawnSync('claude', [prompt], { cwd: fx.project, env, encoding: 'utf8', timeout: 120000 });
  let done = null; try { done = JSON.parse(fs.readFileSync(path.join(out, 'night-done.json'), 'utf8')); } catch { /* crashed */ }
  const transcript = readTranscript(out);
  return { code: r.status, output: (r.stdout || '') + (r.stderr || ''), done, transcript, tools: transcript.filter((e) => e.kind === 'tool') };
}

// The latest launch as overnight.sh recorded it, and the night's journal (one line per event, see registry.mjs night).
export const launchOf = (fx) => JSON.parse(fs.readFileSync(path.join(fx.state, 'overnight-limits.json'), 'utf8'));
export const journalOf = (fx) => { try { return fs.readFileSync(path.join(fx.state, 'night', `${launchOf(fx).startEpoch}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// The report with what differs from run to run replaced: clock times, the date, commit shas.
export const reportText = (fx) => { const r = fx.reg('night'); return { code: r.code, text: r.out.replace(/\b\d\d:\d\d\b/g, 'HH:MM').replace(/\b\d{4}-\d\d-\d\d\b/g, 'DATE').replace(/\b[0-9a-f]{7}\b/g, 'SHA') }; };
// "Moves time": the whole night is set `secs` earlier (the launch record, every journal line, the marks), the way a
// test back-dates a file. No clock is faked in the shipped code.
export function shiftNight(fx, secs) {
  const limits = launchOf(fx), dir = path.join(fx.state, 'night'), old = path.join(dir, `${limits.startEpoch}.jsonl`);
  const lines = journalOf(fx).map((l) => JSON.stringify({ ...l, t: l.t - secs }));
  fs.rmSync(old, { force: true });
  fs.writeFileSync(path.join(fx.state, 'overnight-limits.json'), JSON.stringify({ ...limits, startEpoch: limits.startEpoch - secs, stopEpoch: limits.stopEpoch - secs }) + '\n');
  if (lines.length) fs.writeFileSync(path.join(dir, `${limits.startEpoch - secs}.jsonl`), lines.join('\n') + '\n');
  const back = (f) => { try { const t = new Date(fs.statSync(f).mtimeMs - secs * 1000); fs.utimesSync(f, t, t); } catch { /* no such mark */ } };
  back(path.join(dir, 'tick'));
  try { for (const f of fs.readdirSync(path.join(dir, 'activity'))) back(path.join(dir, 'activity', f)); } catch { /* none */ }
}

// Launch and wait: the usual start of a scenario. Throws with the launcher's output when the night did not start.
export async function runNight(fx, script, opts = {}) {
  const launch = launchNight(fx, script, { vars: { tasks: fx.tasks }, ...opts });
  if (launch.code !== 0) throw new Error(`the night did not launch (exit ${launch.code}):\n${launch.out}`);
  const r = await nightResult(fx, opts);
  if (!r.done) throw new Error(`the fake claude never finished. Transcript tail: ${JSON.stringify(r.transcript.slice(-3))}`);
  if (r.done.error) throw new Error(`the night's script failed: ${r.done.error}`);
  return { ...r, launch, facts: r.done.facts };
}

// The checks every scenario ends with (design §8): (a) each task in `verified` is ✅ VERIFIED and no other task is;
// (d) `registry.mjs check` is clean; (e) nothing is ✅ VERIFIED without a verdict file that says PASS for its commit,
// that commit exists, is not already in main, and holds the task's file passing its check. Also: no turn end (Stop)
// was blocked, the fake met no deny rule it cannot judge, and every call of every builder ran and exited 0.
// (b) the report text and (c) the morning lines are checked per scenario (reportText, daySession).
export function endChecks(fx, night, { verified }) {
  const problems = [];
  const git = (...args) => spawnSync('git', args, { cwd: fx.project, env: fx.env, encoding: 'utf8' });
  for (const t of fx.tasks) {
    const row = fx.row(t.id), isVerified = /✅ VERIFIED/.test(row);
    if (isVerified !== verified.includes(t.id)) problems.push(`${t.id} is ${isVerified ? '' : 'not '}VERIFIED: ${row}`);
    if (!isVerified) continue;
    const m = /(\.claude\/reports\/[A-Z]+-\d+-verify-([0-9a-f]{7,40})(?:-[A-Za-z0-9]{1,12})?\.md)/.exec(row);
    if (!m) { problems.push(`${t.id} names no verdict file: ${row}`); continue; }
    let body = ''; try { body = fs.readFileSync(path.join(fx.project, m[1]), 'utf8'); } catch { problems.push(`${t.id}: ${m[1]} does not exist`); continue; }
    if (!new RegExp(`^VERDICT: PASS · \\S+ · ${m[2]}`, 'm').test(body)) problems.push(`${t.id}: ${m[1]} has no PASS line for ${m[2]}`);
    if (git('cat-file', '-e', `${m[2]}^{commit}`).status !== 0) { problems.push(`${t.id}: commit ${m[2]} does not exist`); continue; }
    if (git('merge-base', '--is-ancestor', m[2], fx.base).status === 0) problems.push(`${t.id}: ${m[2]} is not a new commit (it is in the base ${fx.base.slice(0, 7)})`);
    if (!/done/.test(git('show', `${m[2]}:${t.file}`).stdout)) problems.push(`${t.id}: ${t.file} as committed in ${m[2]} does not pass the check`);
  }
  const check = fx.reg('check');
  if (check.code !== 0) problems.push(`registry.mjs check: ${check.out}`);
  for (const [i, stop] of (night.done.stops || []).entries()) if (stop.blocked) problems.push(`turn end ${i + 1} ("${stop.message}") was blocked by ${stop.by}: ${stop.reason}`);
  const unknown = night.transcript[0]?.unknownDenyRules || [];
  if (unknown.length) problems.push(`deny rules the fake cannot judge: ${unknown.join(', ')}`);
  for (const [key, calls] of Object.entries(night.facts)) {
    if (!key.endsWith('.builderCalls')) continue;
    for (const c of calls) if (c.blocked || (c.code !== null && c.code !== 0) || (c.code === null && c.error)) problems.push(`${key}: "${c.what}" ${c.blocked ? 'was refused' : `failed (exit ${c.code})`}: ${c.error}`);
  }
  return problems;
}
export const TASKS = [{ id: 'T-1', title: 'Page one', file: 'pages/one.txt' }, { id: 'T-2', title: 'Page two', file: 'pages/two.txt' }, { id: 'T-3', title: 'Page three', file: 'pages/three.txt' }];
