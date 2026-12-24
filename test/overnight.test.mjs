import './home.mjs';
// Tests for templates/claude/tools/overnight.sh and the overnight skill files.
// Offline. Mock pmset / claude / caffeinate on PATH, mock osascript via CLOCKWORK_OSASCRIPT,
// fake HOME. No Terminal window is ever opened; nothing outside os.tmpdir() is written.
// Run: node --test test/overnight.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const SCRIPT = path.join(ROOT, 'templates/claude/tools/overnight.sh');
const SKILL_DIR = path.join(ROOT, 'templates/claude/skills/overnight');
const SETTINGS_TEMPLATE = path.join(ROOT, 'templates/claude/overnight-settings.json');
const darwin = process.platform === 'darwin';
const opts = { skip: darwin ? false : 'overnight.sh is macOS-only (pmset, Terminal.app)' };

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-overnight-'));
const spawned = [];
after(() => {
  for (const p of spawned) { try { process.kill(p, 'SIGKILL'); } catch {} }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const VALID_PLAN = `# Overnight plan

Goal: all 12 pages pass the mobile check at 390px
Verification command: node scripts/check-mobile.mjs
Stop time: 06:00
Launch cap: 40
Ledger: PM/overnight/OVERNIGHT-LEDGER.md

## Authority scope
- Allowed: edit code in worktrees; preview deploys.
- Not allowed: production deploy, merge to main, client messages.

## Bucket 1: has a pass/fail
- T-12: footer overflow, check: check-mobile.mjs

## Bucket 2: is a judgement
- none

## Bucket 3: needs the user
- none yet
`;

let counter = 0;
function fixture({ plan = VALID_PLAN, power = 'ac', version = '2.1.326', settingsFile = true, projectSettings, localSettings, userSettings, claudeSecs = 3, guard = true, files = {} } = {}) {
  const dir = path.join(tmpRoot, `fx${++counter}`);
  const project = path.join(dir, 'Casa Lumen'); // a space on purpose
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const mocklog = path.join(dir, 'mocklog');
  for (const d of [path.join(project, '.claude'), bin, path.join(home, '.claude'), mocklog]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(project, '.claude/clockwork.json'), JSON.stringify({ overnight: { stopAt: '06:00', sessionName: 'casa-lumen-overnight', noDeployRoute: true } }));
  if (settingsFile) fs.copyFileSync(SETTINGS_TEMPLATE, path.join(project, '.claude/overnight-settings.json'));
  if (guard) { fs.mkdirSync(path.join(project, '.claude/hooks'), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'templates/claude/hooks/guard-bash.mjs'), path.join(project, '.claude/hooks/guard-bash.mjs')); }
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }); fs.writeFileSync(path.join(project, f), c); }
  if (plan !== null) { fs.mkdirSync(path.join(project, 'PM/overnight'), { recursive: true }); fs.writeFileSync(path.join(project, 'PM/overnight/OVERNIGHT-PLAN.md'), plan); }
  if (projectSettings) fs.writeFileSync(path.join(project, '.claude/settings.json'), projectSettings);
  if (localSettings) fs.writeFileSync(path.join(project, '.claude/settings.local.json'), localSettings);
  if (userSettings) fs.writeFileSync(path.join(home, '.claude/settings.json'), userSettings);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [fs.realpathSync(project)]: { hasTrustDialogAccepted: true } } }));

  const sh = (name, body) => { const f = path.join(bin, name); fs.writeFileSync(f, `#!/usr/bin/env bash\n${body}\n`); fs.chmodSync(f, 0o755); };
  sh('pmset', power === 'ac'
    ? `echo "Now drawing from 'AC Power'"; echo " -InternalBattery-0 (id=1)	100%; charged; 0:00 remaining present: true"`
    : `echo "Now drawing from 'Battery Power'"; echo " -InternalBattery-0 (id=1)	34%; discharging; 1:06 remaining present: true"`);
  sh('claude', `if [ "\${1:-}" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi
{ pwd; for a in "$@"; do printf '%s\\n' "$a"; done; } > "${mocklog}/claude-args.txt"
sleep ${claudeSecs}`);
  sh('caffeinate', `echo "$@" > "${mocklog}/caffeinate-args.txt"
while [ "\${1:-}" != "-w" ] && [ $# -gt 0 ]; do shift; done
pid="\${2:-}"; while kill -0 "$pid" 2>/dev/null; do sleep 1; done`);
  // mock osascript: pulls the `do script "..."` argument and runs it in the background instead of opening a window
  sh('osascript-mock', `touch "${mocklog}/osascript-called"
cmd=""
for a in "$@"; do case "$a" in 'do script "'*) cmd="\${a#do script \\"}"; cmd="\${cmd%\\"}";; esac; done
[ -n "\${MOCK_OSA_FAIL:-}" ] && { echo "osascript: not allowed" >&2; exit 1; }
cmd=$(printf '%s' "$cmd" | sed -e 's/\\\\\\\\/\\\\/g' -e 's/\\\\"/"/g')
printf '%s\\n' "$cmd" > "${mocklog}/osascript-cmd.txt"
nohup bash -c "$cmd" </dev/null >/dev/null 2>&1 &`);

  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    CLOCKWORK_OSASCRIPT: path.join(bin, 'osascript-mock'),
    CLOCKWORK_HEARTBEAT_SECS: '1',
    CLOCKWORK_TICK_SECS: '1',
    CLOCKWORK_MANAGED_SETTINGS: path.join(dir, 'managed-settings.json'), // never read this Mac's real managed file
  };
  delete env.CLAUDE_CONFIG_DIR;
  return { dir, project, bin, home, mocklog, env, plan: path.join(project, 'PM/overnight/OVERNIGHT-PLAN.md') };
}

function run(fx, args = [], extraEnv = {}) {
  const r = spawnSync('bash', [SCRIPT, '--project', fx.project, '--plan', fx.plan, ...args], {
    env: { ...fx.env, ...extraEnv }, encoding: 'utf8', timeout: 120000,
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const has = (out, re) => assert.match(out, re, out);

test('dry-run on AC power with a complete plan passes and writes nothing', opts, () => {
  const fx = fixture();
  const r = run(fx, ['--dry-run']);
  assert.equal(r.code, 0, r.out);
  has(r.out, /PASS {2}AC power connected/);
  has(r.out, /PASS {2}claude 2\.1\.326/);
  has(r.out, /PASS {2}plan: goal set/);
  has(r.out, /PASS {2}stop time 06:00/);
  has(r.out, /WARN {2}keep the lid OPEN/);
  has(r.out, /WARN {2}weekly usage limit/);
  has(r.out, /WARN {2}background commands stop after 30 min/);
  has(r.out, /Mac sleep|after >30 min of Mac sleep/);
  has(r.out, /DRY-RUN OK/);
  assert.ok(!fs.existsSync(path.join(fx.project, '.claude/.state')), 'dry-run must not create .state');
  assert.ok(!fs.existsSync(path.join(fx.mocklog, 'osascript-called')), 'dry-run must not call osascript');
});

test('battery power is refused, and only --allow-battery turns it into a warning', opts, () => {
  const fx = fixture({ power: 'battery' });
  const refused = run(fx, ['--dry-run']);
  assert.equal(refused.code, 1, refused.out);
  has(refused.out, /FAIL {2}on battery power/);
  has(refused.out, /PREFLIGHT FAILED/);
  const allowed = run(fx, ['--dry-run', '--allow-battery']);
  assert.equal(allowed.code, 0, allowed.out);
  has(allowed.out, /WARN {2}ON BATTERY, allowed by --allow-battery/);
});

// verify-g1 N6, N12: the guards need onFailure (Claude Code 2.1.295) and exec-form args (2.1.139); below 2.1.295 a guard
// that cannot run lets the command through, so the preflight refuses the night.
// Fix 10c: the minimum is now 2.1.319 (permissions.denyInsteadOfPrompting, settings-reference, read 2026-11-17).
test('claude older than 2.1.319 fails (denyInsteadOfPrompting, onFailure, args); 2.1.319 itself passes', opts, () => {
  for (const v of ['2.1.234', '2.1.294', '2.1.318']) {
    const old = run(fixture({ version: v }), ['--dry-run']);
    assert.equal(old.code, 1, old.out);
    has(old.out, new RegExp(`FAIL {2}claude ${v.replace(/\./g, '\\.')} is older than 2\\.1\\.319`));
    has(old.out, /denyInsteadOfPrompting.*onFailure/);
  }
  const edge = run(fixture({ version: '2.1.319' }), ['--dry-run']);
  assert.equal(edge.code, 0, edge.out);
  has(edge.out, /PASS {2}claude 2\.1\.319 \(>= 2\.1\.319.*denyInsteadOfPrompting.*onFailure/);
});

// verify-g1 N5: a clockwork.json that does not parse made every command of the night refuse; the preflight said PASS.
test('a clockwork.json that is not valid JSON (or not an object) fails the preflight with the parser message', opts, () => {
  const bad = run(fixture({ files: { '.claude/clockwork.json': '{"overnight": {"stopAt": "06:00"},}' } }), ['--dry-run']);
  assert.equal(bad.code, 1, bad.out);
  has(bad.out, /FAIL {2}\.claude\/clockwork\.json is not valid JSON \(.+\)/);
  const list = run(fixture({ files: { '.claude/clockwork.json': '[]' } }), ['--dry-run']);
  assert.equal(list.code, 1, list.out);
  has(list.out, /FAIL {2}\.claude\/clockwork\.json is not a JSON object/);
});

test('each missing plan field fails by name', opts, () => {
  const cases = [
    [/^Goal:.*\n/m, /FAIL {2}plan: 'Goal:'/],
    [/^Verification command:.*\n/m, /FAIL {2}plan: 'Verification command:'/],
    [/^Stop time:.*\n/m, /FAIL {2}plan: 'Stop time:' must be HH:MM/],
    [/^Launch cap:.*\n/m, /FAIL {2}plan: 'Launch cap:'/],
    [/## Authority scope[\s\S]*?(?=## Bucket 1)/, /FAIL {2}plan: '## Authority scope'/],
    [/## Bucket 2[\s\S]*?(?=## Bucket 3)/, /FAIL {2}plan: '## Bucket 2'/],
  ];
  for (const [remove, expected] of cases) {
    const fx = fixture({ plan: VALID_PLAN.replace(remove, '') });
    const r = run(fx, ['--dry-run']);
    assert.equal(r.code, 1, `${expected}\n${r.out}`);
    has(r.out, expected);
  }
});

test('the unfilled plan template is refused', opts, () => {
  const tpl = fs.readFileSync(path.join(SKILL_DIR, 'plan-template.md'), 'utf8');
  const r = run(fixture({ plan: tpl }), ['--dry-run']);
  assert.equal(r.code, 1, r.out);
  has(r.out, /FAIL {2}plan: 'Goal:'/);
  has(r.out, /FAIL {2}plan: 'Verification command:'/);
  has(r.out, /FAIL {2}plan: 'Launch cap:'/);
  has(r.out, /FAIL {2}plan: '## Bucket 1'/);
});

test('missing plan file and missing overnight-settings.json fail', opts, () => {
  const a = run(fixture({ plan: null }), ['--dry-run']);
  assert.equal(a.code, 1, a.out);
  has(a.out, /FAIL {2}plan file not found/);
  const b = run(fixture({ settingsFile: false }), ['--dry-run']);
  assert.equal(b.code, 1, b.out);
  has(b.out, /FAIL {2}\.claude\/overnight-settings\.json is missing/);
});

test('--until overrides the plan stop time and is reported', opts, () => {
  const r = run(fixture(), ['--dry-run', '--until', '07:30']);
  assert.equal(r.code, 0, r.out);
  has(r.out, /WARN {2}--until 07:30 overrides the plan's stop time 06:00/);
  has(r.out, /PASS {2}stop time 07:30/);
  const bad = run(fixture(), ['--dry-run', '--until', '7pm']);
  assert.equal(bad.code, 1, bad.out);
  has(bad.out, /FAIL {2}stop time '7pm' is not HH:MM/);
});

test('stale lock (dead PID) warns; a live run holding the lock fails', opts, () => {
  const fx = fixture();
  fs.mkdirSync(path.join(fx.project, '.claude/.state'), { recursive: true });
  const lock = path.join(fx.project, '.claude/.state/overnight.lock');
  // a PID that is certainly dead
  const dead = spawnSync('bash', ['-c', 'sleep 0 & echo $!; wait']).stdout.toString().trim();
  fs.writeFileSync(lock, `pid=${dead}\nclaude_pid=${dead}\nname=old-run\n`);
  const stale = run(fx, ['--dry-run']);
  assert.equal(stale.code, 0, stale.out);
  has(stale.out, /WARN {2}stale lock from a dead run/);
  assert.ok(fs.existsSync(lock), 'dry-run must not delete the stale lock');

  // a live process whose command line contains overnight.sh
  const live = spawn('bash', ['-c', 'exec -a overnight.sh sleep 60'], { stdio: 'ignore', detached: true });
  spawned.push(live.pid);
  fs.writeFileSync(lock, `pid=${live.pid}\nname=live-run\n`);
  const busy = run(fx, ['--dry-run']);
  assert.equal(busy.code, 1, busy.out);
  has(busy.out, /FAIL {2}another overnight run is live/);
  has(busy.out, /live-run/);

  // a live PID that is NOT overnight.sh/claude (recycled PID) does not block
  const other = spawn('sleep', ['60'], { stdio: 'ignore', detached: true });
  spawned.push(other.pid);
  fs.writeFileSync(lock, `pid=${other.pid}\nname=recycled\n`);
  const recycled = run(fx, ['--dry-run']);
  assert.equal(recycled.code, 0, recycled.out);
  has(recycled.out, /WARN {2}stale lock/);
});

test('a project or local autoContinueAtUsageLimit override is detected', opts, () => {
  const a = run(fixture({ projectSettings: '{ "autoContinueAtUsageLimit": true }' }), ['--dry-run']);
  assert.equal(a.code, 1, a.out);
  has(a.out, /FAIL .*settings\.json sets autoContinueAtUsageLimit: a project\/local value turns auto-continue OFF/);
  const b = run(fixture({ localSettings: '{ "autoContinueAtUsageLimit": false }' }), ['--dry-run']);
  assert.equal(b.code, 1, b.out);
  has(b.out, /FAIL .*settings\.local\.json sets autoContinueAtUsageLimit/);
  const c = run(fixture({ userSettings: '{ "autoContinueAtUsageLimit": false }' }), ['--dry-run']);
  assert.equal(c.code, 1, c.out);
  has(c.out, /FAIL {2}user settings .* turn autoContinueAtUsageLimit OFF/);
  const clean = run(fixture({ projectSettings: '{ "hooks": {} }' }), ['--dry-run']);
  assert.equal(clean.code, 0, clean.out);
  has(clean.out, /PASS {2}no settings file turns autoContinueAtUsageLimit off/);
});

test('project override is only a warning when overnight-settings.json sets it true', opts, () => {
  const fx = fixture({ projectSettings: '{ "autoContinueAtUsageLimit": false }' });
  const f = path.join(fx.project, '.claude/overnight-settings.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.autoContinueAtUsageLimit = true;
  fs.writeFileSync(f, JSON.stringify(j));
  const r = run(fx, ['--dry-run']);
  assert.equal(r.code, 0, r.out);
  has(r.out, /WARN {2}settings\.json sets autoContinueAtUsageLimit, but/);
});

test('auto mode turned off by any settings file fails the preflight; the fallback to Manual is a WARN to look at the window', opts, () => {
  const fx = fixture({ localSettings: JSON.stringify({ permissions: { disableAutoMode: 'disable' } }) });
  const r = run(fx, ['--dry-run']);
  assert.equal(r.code, 1, r.out);
  has(r.out, /FAIL {2}auto mode is turned off by disableAutoMode "disable" in: .*settings\.local\.json/);
  const fx2 = fixture();
  fs.writeFileSync(fx2.env.CLOCKWORK_MANAGED_SETTINGS, JSON.stringify({ disableAutoMode: 'disable' }));
  has(run(fx2, ['--dry-run']).out, /FAIL {2}auto mode is turned off .*managed-settings\.json/);
  const ok = run(fixture(), ['--dry-run']);
  has(ok.out, /PASS {2}no settings file turns auto mode off/); has(ok.out, /WARN {2}auto mode can still be unavailable.*confirm its mode shows auto/);
});

test('an empty commands.previewDeploy is a WARN naming how to get a preview; a set one passes', opts, () => {
  has(run(fixture(), ['--dry-run']).out, /WARN {2}clockwork\.json commands\.previewDeploy is empty.*git push -u origin <branch>.*every item ends FLAGGED/);
  const fx = fixture();
  fs.writeFileSync(path.join(fx.project, '.claude/clockwork.json'), JSON.stringify({ stack: 'nextjs', commands: { previewDeploy: 'vercel deploy' }, overnight: { stopAt: '06:00', sessionName: 'x-overnight' } }));
  has(run(fx, ['--dry-run']).out, /PASS {2}clockwork\.json commands\.previewDeploy is set/);
  // no web page: the verifier's `checks` route closes the task, so the launch does not say that every item ends FLAGGED
  fs.writeFileSync(path.join(fx.project, '.claude/clockwork.json'), JSON.stringify({ stack: 'other', commands: {}, overnight: { stopAt: '06:00', sessionName: 'x-overnight' } }));
  const other = run(fx, ['--dry-run']).out;
  has(other, /WARN {2}clockwork\.json commands\.previewDeploy is empty \(stack other\): fine for a project without a web page/); assert.doesNotMatch(other, /every item ends FLAGGED/);
});

test('usage errors exit 2', opts, () => {
  const a = spawnSync('bash', [SCRIPT, '--plan', 'x'], { encoding: 'utf8' });
  assert.equal(a.status, 2);
  const b = spawnSync('bash', [SCRIPT, '--bogus'], { encoding: 'utf8' });
  assert.equal(b.status, 2);
  const c = spawnSync('bash', [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(c.status, 0);
  assert.match(c.stdout, /--allow-battery/);
});

async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); }
  return null;
}

test('launch with mocks: window command, PID handoff, caffeinate -w, heartbeat, stop time, lock release', opts, async () => {
  const fx = fixture({ claudeSecs: 7 });
  const stopEpoch = Math.floor(Date.now() / 1000) + 3;
  const r = run(fx, [], { CLOCKWORK_STOP_EPOCH: String(stopEpoch) });
  assert.equal(r.code, 0, r.out);
  has(r.out, /LAUNCHED name=casa-lumen-overnight claude_pid=\d+/);
  const claudePid = Number(r.out.match(/claude_pid=(\d+)/)[1]);
  spawned.push(claudePid);

  const state = path.join(fx.project, '.claude/.state');
  const log = fs.readdirSync(state).find((f) => /^overnight-\d{4}-\d{2}-\d{2}\.log$/.test(f));
  assert.ok(log, 'dated heartbeat log exists');
  const logPath = path.join(state, log);
  assert.ok(fs.existsSync(path.join(state, 'overnight.lock')), 'lock exists while running');
  assert.match(fs.readFileSync(path.join(state, 'overnight.lock'), 'utf8'), /^pid=\d+\nclaude_pid=\d+/);

  // the mock claude got exactly the documented flags, the project as cwd, and /goal as the initial prompt
  const args = await waitFor(() => fs.existsSync(path.join(fx.mocklog, 'claude-args.txt')) && fs.readFileSync(path.join(fx.mocklog, 'claude-args.txt'), 'utf8'));
  assert.ok(args, 'claude mock was started by the launcher');
  const lines = args.trim().split('\n');
  assert.equal(fs.realpathSync(lines[0]), fs.realpathSync(fx.project), 'cwd is the project (path has a space)');
  assert.deepEqual(lines.slice(1, 7), ['-n', 'casa-lumen-overnight', '--permission-mode', 'auto', '--no-chrome', '--settings']);
  assert.equal(lines[7], '.claude/.state/overnight-settings.json', 'the merged, gitignored settings file');
  const merged = JSON.parse(fs.readFileSync(path.join(fx.project, '.claude/.state/overnight-settings.json'), 'utf8'));
  assert.deepEqual(merged.permissions.deny.slice(0, 3), JSON.parse(fs.readFileSync(SETTINGS_TEMPLATE, 'utf8')).permissions.deny.slice(0, 3));
  assert.ok(merged.permissions.deny.includes('Bash(git push * main)'), 'a git push pair per production branch is added at launch');
  assert.match(lines.at(-1), /every Bucket 1 item in PM\/overnight\/OVERNIGHT-PLAN\.md/);
  assert.match(lines.at(-1), /^\/goal all 12 pages pass the mobile check at 390px/);
  assert.match(lines.at(-1), /node scripts\/check-mobile\.mjs/);
  assert.match(lines.at(-1), /stop time 06:00/);
  assert.match(lines.at(-1), /launch cap of 40 agents is used up/);
  assert.ok(!args.includes('bypassPermissions') && !args.includes('--dangerously-skip-permissions'));
  assert.match(fs.readFileSync(path.join(fx.mocklog, 'osascript-cmd.txt'), 'utf8'), /overnight-launch\.sh/);

  // caffeinate -i -s -w <claude pid>
  const caff = await waitFor(() => fs.existsSync(path.join(fx.mocklog, 'caffeinate-args.txt')) && fs.readFileSync(path.join(fx.mocklog, 'caffeinate-args.txt'), 'utf8'));
  assert.equal(caff.trim(), `-i -s -w ${claudePid}`);

  // heartbeat streams lines; STOP TIME REACHED is written; heartbeat ends when claude dies; lock released
  const stopped = await waitFor(() => /STOP TIME REACHED/.test(fs.readFileSync(logPath, 'utf8')));
  assert.ok(stopped, 'STOP TIME REACHED written\n' + fs.readFileSync(logPath, 'utf8'));
  const exited = await waitFor(() => /CLAUDE EXITED/.test(fs.readFileSync(logPath, 'utf8')), 30000);
  const text = fs.readFileSync(logPath, 'utf8');
  assert.ok(exited, 'heartbeat noticed the exit\n' + text);
  assert.match(text, /OVERNIGHT START name=casa-lumen-overnight/);
  assert.match(text, /heartbeat claude_pid=\d+ alive=yes minutes_to_stop=/);
  assert.match(text, /ledger: \(none at /);
  const gone = await waitFor(() => !fs.existsSync(path.join(state, 'overnight.lock')), 10000);
  assert.ok(gone, 'lock removed after claude exits');
});

test('the heartbeat prints the last ledger lines', opts, async () => {
  const fx = fixture({ claudeSecs: 4 });
  fs.writeFileSync(path.join(fx.project, 'PM/overnight/OVERNIGHT-LEDGER.md'), '| 02:10 | T-5 built | $12 |\n| 02:40 | T-5 verified | $15 |\n');
  const r = run(fx, [], { CLOCKWORK_STOP_EPOCH: String(Math.floor(Date.now() / 1000) + 600) });
  assert.equal(r.code, 0, r.out);
  spawned.push(Number(r.out.match(/claude_pid=(\d+)/)[1]));
  const state = path.join(fx.project, '.claude/.state');
  const logPath = path.join(state, fs.readdirSync(state).find((f) => f.endsWith('.log')));
  assert.ok(await waitFor(() => /ledger: \| 02:40 \| T-5 verified/.test(fs.readFileSync(logPath, 'utf8'))), fs.readFileSync(logPath, 'utf8'));
  assert.ok(await waitFor(() => /CLAUDE EXITED/.test(fs.readFileSync(logPath, 'utf8')), 30000));
});

test('a failing window opener aborts the launch and releases the lock', opts, () => {
  const fx = fixture();
  const r = run(fx, [], { MOCK_OSA_FAIL: '1' });
  assert.equal(r.code, 1, r.out);
  has(r.out, /FAIL {2}opening the Terminal window failed/);
  assert.ok(!fs.existsSync(path.join(fx.project, '.claude/.state/overnight.lock')), 'lock released');
});

test('a second launch while one is live is refused before any window opens', opts, async () => {
  const fx = fixture({ claudeSecs: 6 });
  const far = String(Math.floor(Date.now() / 1000) + 600);
  const first = run(fx, [], { CLOCKWORK_STOP_EPOCH: far });
  assert.equal(first.code, 0, first.out);
  spawned.push(Number(first.out.match(/claude_pid=(\d+)/)[1]));
  fs.rmSync(path.join(fx.mocklog, 'osascript-called'), { force: true });
  const second = run(fx, [], { CLOCKWORK_STOP_EPOCH: far });
  assert.equal(second.code, 1, second.out);
  has(second.out, /FAIL {2}another overnight run is live/);
  assert.ok(!fs.existsSync(path.join(fx.mocklog, 'osascript-called')), 'no second window');
  assert.ok(await waitFor(() => !fs.existsSync(path.join(fx.project, '.claude/.state/overnight.lock')), 30000), 'first run cleans up');
});

test('skill files: frontmatter, size budgets, verified facts named', () => {
  const skill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const plan = fs.readFileSync(path.join(SKILL_DIR, 'plan-template.md'), 'utf8');
  assert.match(skill, /^---\nname: overnight\n/);
  assert.match(skill, /\ndisable-model-invocation: true\n/);
  assert.match(skill, /\ndescription: .{40,}/);
  assert.ok(Buffer.byteLength(skill) <= 10240, `SKILL.md ${Buffer.byteLength(skill)} B > 10 KB`);
  // a second run of a verifier on one commit: the same report name again would be refused (report-changed) or count as already recorded
  assert.match(skill, /A dead verifier: [^.]*new report label \(`-r2`\)/);
  assert.ok(Buffer.byteLength(plan) <= 3072, `plan-template.md ${Buffer.byteLength(plan)} B > 3 KB`);
  for (const needle of ['overnight.sh', '--dry-run', 'date', 'OPEN-ASKS', '/schedule', 'handover', 'sitemap/IA', 'never override a design sign-off', '3 blocked actions in a row', 'Remote Control', 'every Bucket 1 item', '06:00']) {
    assert.ok(skill.includes(needle), `SKILL.md mentions ${needle}`);
  }
  assert.ok(!/no other order has a source|then project rules, then current code/.test(skill + plan), 'the unsourced ranking (L35 failed verification) is gone');
  assert.ok(plan.includes('sitemap/IA'), 'plan-template carries the sourced ranking');
  assert.ok(!/long builds go through a subagent/.test(skill), 'no unsupported subagent advice');
  assert.ok(!/bypassPermissions/.test(skill.replace(/never[^.\n]*bypassPermissions[^.\n]*/i, '')), 'skill never tells anyone to use bypassPermissions');
  // the plan template carries every field the launcher checks
  for (const field of ['Goal:', 'Verification command:', 'Stop time:', 'Launch cap:', '## Authority scope', '## Bucket 1', '## Bucket 2', '## Bucket 3']) {
    assert.ok(plan.includes(field), `plan-template has ${field}`);
  }
});

test('overnight.sh is executable and passes bash -n', opts, () => {
  assert.ok(fs.statSync(SCRIPT).mode & 0o111, 'executable bit set');
  const r = spawnSync('bash', ['-n', SCRIPT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('preflight: Remote Control, unknown MCP servers, deploy scripts the guard misses, /goal length', opts, () => {
  const fx = fixture({ userSettings: '{"remoteControlAtStartup": true}', files: { '.claude/scripts/deploy-theme-ftp.py': 'x', '.claude/scripts/measure.py': 'x' } });
  fs.writeFileSync(path.join(fx.home, '.claude.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(fx.home, '.claude.json'), 'utf8')), mcpServers: { 'resend-agency': {}, 'mailer-x': {}, 'chrome-devtools': {} } }));
  const r = run(fx, ['--dry-run']);
  has(r.out, /PASS {2}Remote Control off for the night window/);
  // Fix 10c: servers the night does not name are simply not loaded; no per-server WARN, no per-Mac deny file
  assert.doesNotMatch(r.out, /resend-agency|mailer-x|clockwork-overnight-deny/);
  has(r.out, /WARN {2}clockwork\.json has no overnight\.mcpServers/);
  has(r.out, /PASS {2}deploy scripts refused overnight by guard-bash \(each checked by what it runs, not only its name\): python3 \.claude\/scripts\/deploy-theme-ftp\.py/);
  has(r.out, /PASS {2}\/goal condition is \d+ characters/);
  has(r.out, /WARN {2}auto mode pauses and waits for a person after 3 blocked actions in a row or 20 in total/);
  has(r.out, /WARN {2}the first launch of each saved workflow in auto mode asks for consent once: run \/verify-change and \/build-slices/);
  assert.equal(r.code, 0, r.out);

  const noRc = fixture({ userSettings: '{"remoteControlAtStartup": true}' });
  const f = path.join(noRc.project, '.claude/overnight-settings.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8')); delete j.remoteControlAtStartup; fs.writeFileSync(f, JSON.stringify(j));
  has(run(noRc, ['--dry-run']).out, /FAIL {2}user settings turn Remote Control on at startup/);

  const open = fixture({ files: { '.claude/clockwork.json': JSON.stringify({ commands: { productionDeploy: 'lftp -f push.txt' }, productionPatterns: ['vercel --prod'] }) } });
  const o = run(open, ['--dry-run']);
  assert.equal(o.code, 0, 'productionDeploy is turned into a pattern, so it is covered\n' + o.out);
  const noGuard = fixture({ guard: false });
  has(run(noGuard, ['--dry-run']).out, /FAIL {2}.*guard-bash\.mjs is missing/);

  const long = fixture({ plan: VALID_PLAN.replace('Goal: all 12 pages pass the mobile check at 390px', `Goal: ${'x'.repeat(4100)}`) });
  has(run(long, ['--dry-run']).out, /FAIL {2}the \/goal condition is \d+ characters, over the 4,000 limit/);
});

test('the heartbeat writes a STALLED line when the ledger does not change', opts, async () => {
  const fx = fixture({ claudeSecs: 5 });
  const r = run(fx, [], { CLOCKWORK_STOP_EPOCH: String(Math.floor(Date.now() / 1000) + 600), CLOCKWORK_STALL_SECS: '1' });
  assert.equal(r.code, 0, r.out);
  spawned.push(Number(r.out.match(/claude_pid=(\d+)/)[1]));
  const state = path.join(fx.project, '.claude/.state');
  const logPath = path.join(state, fs.readdirSync(state).find((f) => f.endsWith('.log')));
  assert.ok(await waitFor(() => /STALLED\? no ledger change/.test(fs.readFileSync(logPath, 'utf8'))), fs.readFileSync(logPath, 'utf8'));
  assert.ok(await waitFor(() => /CLAUDE EXITED/.test(fs.readFileSync(logPath, 'utf8')), 30000));
});

test('--plan elsewhere: the /goal names that file, not a fixed path', opts, async () => {
  const fx = fixture({ claudeSecs: 3 });
  const other = path.join(fx.dir, 'plans', 'tonight plan.md');
  fs.mkdirSync(path.dirname(other), { recursive: true }); fs.writeFileSync(other, VALID_PLAN);
  fs.rmSync(fx.plan);
  const r = spawnSync('bash', [SCRIPT, '--project', fx.project, '--plan', other], { env: { ...fx.env, CLOCKWORK_STOP_EPOCH: String(Math.floor(Date.now() / 1000) + 600) }, encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  spawned.push(Number(r.stdout.match(/claude_pid=(\d+)/)[1]));
  const args = await waitFor(() => fs.existsSync(path.join(fx.mocklog, 'claude-args.txt')) && fs.readFileSync(path.join(fx.mocklog, 'claude-args.txt'), 'utf8'));
  const goal = args.trim().split('\n').at(-1);
  assert.ok(goal.includes(fs.realpathSync(other)), goal);
  assert.doesNotMatch(goal, /OVERNIGHT-PLAN\.md/, 'no file the preflight never read');
});

// verify-g1 N11: a guard that cannot run blocks every call of the night (onFailure "block"); the preflight finds it first,
// and docs/install.md says how to see why and get out.
test('a guard that does not answer a sample call fails the preflight and points to docs/install.md', opts, () => {
  const ok = run(fixture(), ['--dry-run']);
  has(ok.out, /PASS {2}guard-bash\.mjs answers a sample call overnight \(\d+ ms\)/);
  const crash = run(fixture({ files: { '.claude/hooks/guard-bash.mjs': 'throw new Error("boom");\n' } }), ['--dry-run']);
  assert.equal(crash.code, 1, crash.out);
  has(crash.out, /FAIL {2}guard-bash\.mjs does not answer a sample call \(EXIT 1 .*boom.*\): overnight Claude Code would block every call it guards\. See docs\/install\.md "Every command is blocked"/);
});

test('docs/install.md explains the all-blocked state: the message, both causes, how to see why and recover on each OS', () => {
  const doc = fs.readFileSync(path.join(ROOT, '..', 'docs', 'install.md'), 'utf8');
  const sec = /## Every command is blocked\n([\s\S]*?)\n## /.exec(doc)?.[1] || '';
  for (const re of [/blocking because onFailure is "block"/, /timed out/, /`node` is not on the PATH/, /macOS and Linux:.*command -v node/, /Windows \(PowerShell\):.*Get-Command node/,
    /"onFailure": "continue"/, /Set it back to `"block"`/]) assert.match(sec, re);
});

// ---------------------------------------------------------------- Fix 10b (cross-check C-1, C-2, C-10)
test('Fix 10b: no dollar cap anywhere; the launch cap is required and the preflight says plainly there is no money cap (C-1)', opts, () => {
  const skill = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const plan = fs.readFileSync(path.join(SKILL_DIR, 'plan-template.md'), 'utf8');
  for (const t of [skill, plan, fs.readFileSync(SCRIPT, 'utf8')]) {
    assert.doesNotMatch(t, /Spend cap|spend so far|running spend|spend total/i);
  }
  assert.match(plan, /^Launch cap: </m);
  const r = run(fixture(), ['--dry-run']);
  has(r.out, /PASS {2}plan: launch cap 40 \(enforced: the guard counts agents and refuses a launch past it; a kit workflow counts the maxAgents it is given, any other workflow counts as 1\)/);
  has(r.out, /WARN {2}no money cap: Claude Code has none for an interactive session/);
  const noCap = run(fixture({ plan: VALID_PLAN.replace(/^Launch cap:.*\n/m, '') }), ['--dry-run']);
  has(noCap.out, /FAIL {2}plan: 'Launch cap:' needs a number/);
  const old = run(fixture({ plan: VALID_PLAN.replace(/^Launch cap:.*\n/m, 'Spend cap: $100\nTurn cap: 150\n') }), ['--dry-run']);
  has(old.out, /FAIL {2}plan: 'Launch cap:' needs a number/);
});

test('Fix 10b: a verification command that proves nothing is refused (C-10)', opts, () => {
  for (const v of ['echo looks good', 'true', 'exit 0', 'echo ok && true', ':', 'printf done', 'sleep 1; echo fine']) {
    const r = run(fixture({ plan: VALID_PLAN.replace('node scripts/check-mobile.mjs', v) }), ['--dry-run']);
    has(r.out, /FAIL {2}plan: the verification command .* proves nothing/);
  }
  for (const v of ['npm test', 'node scripts/check.mjs && echo ok', 'pytest -q']) {
    const r = run(fixture({ plan: VALID_PLAN.replace('node scripts/check-mobile.mjs', v) }), ['--dry-run']);
    has(r.out, /PASS {2}plan: verification command set/);
  }
});

test('Fix 10b: an unknown deploy route is a FAIL; a detected platform is named; noDeployRoute clears it (C-2)', opts, () => {
  const none = fixture({ files: { '.claude/clockwork.json': JSON.stringify({ overnight: { sessionName: 'x-overnight' } }) } });
  const r = run(none, ['--dry-run']);
  assert.equal(r.code, 1, r.out);
  has(r.out, /FAIL {2}no deploy route found/);
  assert.doesNotMatch(r.out, /PASS {2}production deploy paths blocked overnight \(0 found/);
  const net = fixture({ files: { '.claude/clockwork.json': JSON.stringify({ overnight: { sessionName: 'x-overnight' } }), 'netlify.toml': '[build]\n' } });
  has(run(net, ['--dry-run']).out, /PASS {2}deploy routes refused overnight: Netlify \(netlify\.toml\)/);
  const many = fixture({ files: { '.claude/clockwork.json': JSON.stringify({ overnight: { sessionName: 'x-overnight' } }), 'wrangler.toml': '', 'fly.toml': '', 'supabase/config.toml': '', 'infra/main.tf': '' } });
  has(run(many, ['--dry-run']).out, /PASS {2}deploy routes refused overnight: .*Cloudflare.*Fly.*Supabase.*Terraform/);
  const flag = fixture({ files: { '.claude/clockwork.json': JSON.stringify({ overnight: { sessionName: 'x-overnight', noDeployRoute: true } }) } });
  has(run(flag, ['--dry-run']).out, /PASS {2}no deploy route: clockwork\.json overnight\.noDeployRoute is true/);
});

test('Fix 10b: at the stop time new work is refused in code, and after the grace caffeinate ends (C-10)', opts, async () => {
  const fx = fixture({ claudeSecs: 8 });
  const now = Math.floor(Date.now() / 1000);
  const r = run(fx, [], { CLOCKWORK_STOP_EPOCH: String(now + 2), CLOCKWORK_STOP_GRACE_SECS: '2' });
  assert.equal(r.code, 0, r.out);
  spawned.push(Number(r.out.match(/claude_pid=(\d+)/)[1]));
  const state = path.join(fx.project, '.claude/.state');
  const limits = JSON.parse(fs.readFileSync(path.join(state, 'overnight-limits.json'), 'utf8'));
  assert.equal(limits.launchCap, 40);
  // the launch record the morning report is keyed on (registry.mjs night): start time, plan, ledger
  assert.deepEqual(Object.keys(limits), ['launchCap', 'stopEpoch', 'startEpoch', 'plan', 'ledger']);
  assert.ok(limits.startEpoch >= now && limits.startEpoch <= now + 60 && limits.stopEpoch === now + 2);
  assert.equal(limits.plan, fs.realpathSync(fx.plan)); assert.equal(path.basename(limits.ledger), 'OVERNIGHT-LEDGER.md');
  const logPath = path.join(state, fs.readdirSync(state).find((f) => f.endsWith('.log')));
  assert.ok(await waitFor(() => fs.existsSync(path.join(state, 'overnight-stop')), 20000), 'stop file written at the stop time');
  assert.ok(await waitFor(() => /STOP GRACE OVER: the keep-awake helper ended/.test(fs.readFileSync(logPath, 'utf8')), 20000), fs.readFileSync(logPath, 'utf8'));
  assert.match(fs.readFileSync(logPath, 'utf8'), /STOP GRACE OVER: the keep-awake helper ended \(pid=\d+\)/, 'the heartbeat knew the caffeinate pid');
});

test('Fix 10b: the guard refuses new work after the stop file and launches past the cap (overnight only)', () => {
  const GUARD = path.join(ROOT, 'templates/claude/hooks/guard-bash.mjs');
  const proj = path.join(tmpRoot, `stop-${++counter}`);
  fs.mkdirSync(path.join(proj, '.claude/.state'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude/clockwork.json'), '{}');
  fs.writeFileSync(path.join(proj, '.claude/.state/overnight-limits.json'), JSON.stringify({ launchCap: 2 }));
  const call = (tool, input, night = true) => spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ session_id: 's', cwd: proj, tool_name: tool, tool_input: input }), encoding: 'utf8',
    env: { ...process.env, OVERNIGHT: night ? '1' : '', CLAUDE_PROJECT_DIR: proj, CLOCKWORK_ROOT: '' } });
  assert.equal(call('Agent', { prompt: 'x' }).status, 0);
  assert.equal(call('Workflow', { name: 'build-slices' }).status, 0);
  const third = call('Agent', { prompt: 'x' });
  assert.equal(third.status, 2); assert.match(third.stderr, /launch cap of 2/);
  assert.equal(call('Agent', { prompt: 'x' }, false).status, 0, 'by day nothing is counted or refused');
  fs.writeFileSync(path.join(proj, '.claude/.state/overnight-stop'), 'stop\n');
  const after = call('Bash', { command: 'npm run build' });
  assert.equal(after.status, 2); assert.match(after.stderr, /stop time/);
  for (const ok of ['date', 'git status', 'git add src/a.ts && git commit -m wip', 'node .claude/tools/registry.mjs check', 'node "$CLOCKWORK_TOOLS/registry.mjs" status T-1 "x"', 'cat PM/overnight/OVERNIGHT-LEDGER.md']) {
    assert.equal(call('Bash', { command: ok }).status, 0, ok);
  }
  assert.equal(call('Bash', { command: 'npm run build' }, false).status, 0, 'by day the stop file means nothing');
});

// ---------------------------------------------------------------- Fix 10c (cross-check C-2, C-16; design section 4)
const withServers = (fx, servers, overnight = {}) => {
  const j = JSON.parse(fs.readFileSync(path.join(fx.home, '.claude.json'), 'utf8'));
  fs.writeFileSync(path.join(fx.home, '.claude.json'), JSON.stringify({ ...j, mcpServers: servers }));
  const c = JSON.parse(fs.readFileSync(path.join(fx.project, '.claude/clockwork.json'), 'utf8'));
  fs.writeFileSync(path.join(fx.project, '.claude/clockwork.json'), JSON.stringify({ ...c, overnight: { ...c.overnight, ...overnight } }));
  return fx;
};
const SERVERS = { slack: { command: 'npx', args: ['slack-mcp'] }, stripe: { type: 'http', url: 'https://mcp.stripe.example/mcp' }, 'postgres-prod': { command: 'pg-mcp', args: ['--url', 'postgres://prod'] },
  'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@latest'] } };

test('Fix 10c: the kit settings file is an allow-list with no connector names (C-2, C-16; design 45)', () => {
  const j = JSON.parse(fs.readFileSync(SETTINGS_TEMPLATE, 'utf8'));
  const text = JSON.stringify(j);
  assert.doesNotMatch(text, /mcp__claude_ai_|mcp__plugin_/);
  assert.equal(j.crossSessionInbound, undefined, 'no "accept" for messages from other sessions');
  assert.equal(j.disableClaudeAiConnectors, true);
  assert.deepEqual(j.allowedMcpServers, []);
  assert.equal(j.permissions.denyInsteadOfPrompting, true);
  assert.equal(j.remoteControlAtStartup, false);
  assert.doesNotMatch(text, /vercel/i);
  // no author-specific names in the shipped overnight files
  const shipped = [SETTINGS_TEMPLATE, SCRIPT, path.join(SKILL_DIR, 'SKILL.md'), path.join(SKILL_DIR, 'plan-template.md'), path.join(ROOT, '..', 'docs', 'install.md')];
  for (const f of shipped) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /obsidian|ads-competitor|clockwork-overnight-deny|Higgsfield|SE_Ranking|Magento|claude_ai_/i, f);
});

test('Fix 10c: preflight: a named server that is not configured, a non-browser server without --allow-servers, old claude (design 48)', opts, () => {
  const miss = withServers(fixture(), { 'chrome-devtools': SERVERS['chrome-devtools'] }, { mcpServers: ['chrome-devtools', 'playwright'] });
  has(run(miss, ['--dry-run']).out, /FAIL {2}overnight\.mcpServers names server\(s\) configured in neither ~\/\.claude\.json nor \.mcp\.json: playwright/);
  const extra = withServers(fixture(), SERVERS, { mcpServers: ['chrome-devtools', 'stripe'] });
  const r = run(extra, ['--dry-run']);
  assert.equal(r.code, 1, r.out);
  has(r.out, /FAIL {2}overnight\.mcpServers holds server\(s\) that are not a browser: stripe/);
  const allowed = run(extra, ['--dry-run', '--allow-servers', 'stripe']);
  assert.equal(allowed.code, 0, allowed.out);
  has(allowed.out, /PASS {2}MCP servers for the night, and only these: chrome-devtools, stripe \(trusted whole by --allow-servers: stripe\)/);
  has(run(fixture({ version: '2.1.318' }), ['--dry-run']).out, /FAIL {2}claude 2\.1\.318 is older than 2\.1\.319/);
  has(run(fixture(), ['--dry-run']).out, /WARN {2}clockwork\.json has no overnight\.mcpServers/);
  has(run(fixture(), ['--dry-run']).out, /PASS {2}claude\.ai connectors off and no prompts for the night/);
});

test('Fix 10c: launch writes only the named servers and the allow-list settings; the launch line has the MCP flags (design 46, 47, 51)', opts, async () => {
  const fx = withServers(fixture({ claudeSecs: 3 }), SERVERS, { mcpServers: ['chrome-devtools'], deny: ['mcp__chrome-devtools__evaluate_script'] });
  const r = run(fx, [], { CLOCKWORK_STOP_EPOCH: String(Math.floor(Date.now() / 1000) + 600) });
  assert.equal(r.code, 0, r.out);
  spawned.push(Number(r.out.match(/claude_pid=(\d+)/)[1]));
  const state = path.join(fx.project, '.claude/.state');
  const mcp = JSON.parse(fs.readFileSync(path.join(state, 'overnight-mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers), ['chrome-devtools'], 'slack, stripe and postgres-prod stay out');
  const s = JSON.parse(fs.readFileSync(path.join(state, 'overnight-settings.json'), 'utf8'));
  assert.equal(s.disableClaudeAiConnectors, true);
  assert.equal(s.permissions.denyInsteadOfPrompting, true);
  assert.deepEqual(s.allowedMcpServers, [{ serverName: 'chrome-devtools' }]);
  for (const rule of ['mcp__chrome-devtools__evaluate_script', 'Bash(git push * main)', 'Bash(git push *:master)']) assert.ok(s.permissions.deny.includes(rule), rule);
  const args = await waitFor(() => fs.existsSync(path.join(fx.mocklog, 'claude-args.txt')) && fs.readFileSync(path.join(fx.mocklog, 'claude-args.txt'), 'utf8'));
  const lines = args.trim().split('\n');
  const i = lines.indexOf('--strict-mcp-config');
  assert.ok(i > 0, args);
  assert.equal(lines[i + 1], '--mcp-config'); assert.equal(lines[i + 2], '.claude/.state/overnight-mcp.json');
  assert.match(fs.readFileSync(path.join(state, 'overnight-launch.sh'), 'utf8'), /export ENABLE_CLAUDEAI_MCP_SERVERS=false/);
});

test('Fix 10c: under a managed MCP file the launch line has no MCP flags; the settings keys stay (design 50)', opts, async () => {
  const fx = withServers(fixture({ claudeSecs: 3 }), SERVERS, { mcpServers: ['chrome-devtools'] });
  const managed = path.join(fx.dir, 'managed-mcp.json'); fs.writeFileSync(managed, '{"mcpServers":{}}');
  const r = run(fx, [], { CLOCKWORK_STOP_EPOCH: String(Math.floor(Date.now() / 1000) + 600), CLOCKWORK_MANAGED_MCP: managed });
  assert.equal(r.code, 0, r.out);
  has(r.out, /WARN {2}a managed MCP file is deployed/);
  spawned.push(Number(r.out.match(/claude_pid=(\d+)/)[1]));
  const args = await waitFor(() => fs.existsSync(path.join(fx.mocklog, 'claude-args.txt')) && fs.readFileSync(path.join(fx.mocklog, 'claude-args.txt'), 'utf8'));
  assert.doesNotMatch(args, /--strict-mcp-config|--mcp-config/);
  const s = JSON.parse(fs.readFileSync(path.join(fx.project, '.claude/.state/overnight-settings.json'), 'utf8'));
  assert.equal(s.disableClaudeAiConnectors, true); assert.deepEqual(s.allowedMcpServers, [{ serverName: 'chrome-devtools' }]);
});

test('C-24: workflows turned off (a settings file or CLAUDE_CODE_DISABLE_WORKFLOWS) and an untrusted folder fail the preflight', opts, () => {
  const fx = fixture({ userSettings: JSON.stringify({ disableWorkflows: true }) });
  const r = run(fx, ['--dry-run']);
  assert.equal(r.code, 1, r.out);
  has(r.out, /FAIL {2}workflows are turned off by "disableWorkflows": true in: .*settings\.json/);
  const fx2 = fixture(); fx2.env.CLAUDE_CODE_DISABLE_WORKFLOWS = '1';
  has(run(fx2, ['--dry-run']).out, /FAIL {2}CLAUDE_CODE_DISABLE_WORKFLOWS is set/);
  const fx3 = fixture(); fs.writeFileSync(path.join(fx3.env.HOME, '.claude.json'), JSON.stringify({ projects: {} }));
  const u = run(fx3, ['--dry-run']);
  assert.equal(u.code, 1); has(u.out, /FAIL {2}project folder is not trusted yet/);
  const ok = run(fixture(), ['--dry-run']);
  has(ok.out, /PASS {2}no settings file turns workflows off/); has(ok.out, /WARN {2}on a Pro plan workflows stay off until turned on in \/config/);
});

test('the preflight runs the project\'s checks once before the night: red stops the launch and says which, unless the plan allows it; green and "none set up" pass', opts, () => {
  const tool = fs.readFileSync(path.join(ROOT, 'templates/claude/tools/isolate.mjs'), 'utf8');
  const withChecks = (test, plan = VALID_PLAN) => fixture({ plan, files: { '.claude/tools/isolate.mjs': tool, 'scripts/t.mjs': `console.log('2 of 9 tests failed'); process.exit(${test});\n`,
    '.claude/clockwork.json': JSON.stringify({ commands: { build: '', lint: '', test: 'node scripts/t.mjs' }, overnight: { stopAt: '06:00', sessionName: 'casa-lumen-overnight', noDeployRoute: true } }) } });
  const red = run(withChecks(1), ['--dry-run']);
  assert.equal(red.code, 1, red.out);
  has(red.out, /^FAIL {2}the project's checks are RED before the night starts \(ERR checks: test failed \(exit 1\) \(not a git checkout: no commit to record\)\): overnight no task is handed in on red checks\. Make them green \(node \.claude\/tools\/isolate\.mjs check shows which and why\), or add the plan line 'Red checks at launch: allowed'$/m);
  const allowed = run(withChecks(1, VALID_PLAN.replace('Ledger:', 'Red checks at launch: allowed (the suite is red on main, known)\nLedger:')), ['--dry-run']);
  assert.equal(allowed.code, 0, allowed.out);
  has(allowed.out, /^WARN {2}the project's checks are RED before the night starts \(test failed \(exit 1\) .*\); the plan allows it, and no task is handed in overnight while they are red: each one waits for you in the morning, and the report says what had already failed$/m);
  const green = run(withChecks(0), ['--dry-run']);
  assert.equal(green.code, 0, green.out);
  has(green.out, /^PASS {2}the project's checks before the night starts: test ok \(not a git checkout: no commit to record\)$/m);
  const none = run(fixture({ files: { '.claude/tools/isolate.mjs': tool } }), ['--dry-run']);
  has(none.out, /^PASS {2}the project's checks before the night starts: none set up /m);
  // a project without the tool (an older install) is told, not stopped
  has(run(fixture(), ['--dry-run']).out, /^WARN {2}the project's checks were not run before the night \(no answer from \.claude\/tools\/isolate\.mjs check\)$/m);
});
