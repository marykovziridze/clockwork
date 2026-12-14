import './home.mjs';
// `isolate.mjs check`: the one command that runs the project's configured build, lint and test in the checkout it is
// called from, each with a throwaway home and past the project's guard, and records what happened per commit for the
// hand-in (registry.mjs status … "🔧 BUILT"). The fake checks are tiny node scripts. Offline, in temp folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TPL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates');
const INSTALL = path.join(TPL, '..', 'install.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-check-')));
const projects = [];
// a test that fails midway must not leave its never-ending command running: every forever.mjs wrote its pid
after(() => {
  for (const p of projects) { try { process.kill(Number(fs.readFileSync(path.join(p, '.claude', '.state', 'forever.pid'), 'utf8')), 'SIGKILL'); } catch { /* none, or ended */ } }
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
});
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
for (const k of Object.keys(ENV)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_|OVERNIGHT$)/.test(k)) delete ENV[k];
const SCRIPTS = {
  'ok.mjs': "console.log('home ' + process.env.HOME); console.log('all fine');\n",
  'fail.mjs': "for (let i = 1; i <= 40; i++) console.log('line ' + i); console.error('AssertionError: expected 2, got 3'); process.exit(7);\n",
  'forever.mjs': "import fs from 'node:fs'; fs.writeFileSync('.claude/.state/forever.pid', String(process.pid)); fs.writeFileSync('.claude/.state/forever.home', process.env.HOME); console.log('listening on 3000'); setInterval(() => {}, 1000);\n",
  'env.mjs': "console.log('SKIP_E2E=' + process.env.SKIP_E2E + ' CI=' + process.env.CI + ' TOOL=' + process.env.MY_TOOL_HOME + ' PATH=' + (process.env.PATH ? 'set' : 'none'));\n",
  'leave.mjs': "import fs from 'node:fs'; fs.mkdirSync('coverage', { recursive: true }); fs.writeFileSync('coverage/out.txt', 'x'); fs.appendFileSync('lock.txt', 'touched\\n');\n",
  'big.mjs': "const line = 'x'.repeat(1023) + '\\n'; console.log('first line'); for (let i = 0; i < 3072; i++) process.stdout.write(line); console.log('last line');\n",
  // a healthy start: a setup command that counts its runs per checkout, and a suite with one old failure, one more
  // while broken.txt is there, none once fixed.txt is; the lines are as test runners print them
  'setup.mjs': "import fs from 'node:fs'; fs.mkdirSync('.claude/.state', { recursive: true }); fs.appendFileSync('.claude/.state/setup.log', 'ran\\n'); console.log('installed');\n",
  'suite.mjs': "import fs from 'node:fs'; const bad = []; if (!fs.existsSync('fixed.txt')) bad.push('not ok 1 - the old one'); if (fs.existsSync('broken.txt')) bad.push('not ok 2 - the page'); console.log('ok 3 - fine'); for (const l of bad) console.log(l); process.exit(bad.length ? 1 : 0);\n",
  'runners.mjs': "for (const l of ['\\x1b[31m✖ adds numbers (1.234ms)\\x1b[39m', 'not ok 3 - legacy date parser', ' FAIL  src/a.test.ts > suite > name 12ms', '--- FAIL: TestX (0.00s)', 'test foo::bar ... FAILED', '● Suite › renders', 'ok 1 - fine', 'Error: expected 2', '✖ adds numbers (7.5ms)', '✖ waits 100ms (3ms)', '✖ waits 200ms (3ms)', 'FAILED tests/a.py::test_x - AssertionError: <Obj at 0x7f3a1c> in /tmp/pytest-12/x.txt', 'ERROR tests/b.py::test_y - fixture failed', 'ERROR 12:00 a log line', 'Tests: 2 failed, 5 passed', '=== 7 failed, 1 passed in 0.5s ===']) console.log(l); process.exit(1);\n",
  'long.mjs': "console.log('not ok 1 - early'); const line = 'x'.repeat(1023) + '\\n'; for (let i = 0; i < 1024; i++) process.stdout.write(line); console.log('not ok 2 - in the middle'); for (let i = 0; i < 2048; i++) process.stdout.write(line); console.log('not ok 3 - late'); process.exit(1);\n",
  'dep.mjs': "import fs from 'node:fs'; if (!fs.existsSync('.claude/.state/dep')) { console.log('not ok 1 - the page'); process.exit(1); }\n",
  'mark.mjs': "import fs from 'node:fs'; fs.writeFileSync('deployed.txt', 'x');\n",
};
let n = 0;
// A project with Clockwork installed by the kit's installer and committed, and the given commands in clockwork.json.
function project(commands, more = {}) {
  const p = path.join(TMP, `p${++n}`);
  projects.push(p);
  fs.mkdirSync(path.join(p, 'scripts'), { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', p, ...a], { encoding: 'utf8', env: ENV }).trim();
  git('init', '-q', '-b', 'main');
  execFileSync(process.execPath, [INSTALL, p, '--stack', 'other', '--project', 'Check', '--apply'], { stdio: 'pipe', env: ENV });
  for (const [f, text] of Object.entries(SCRIPTS)) fs.writeFileSync(path.join(p, 'scripts', f), text);
  const cfgFile = path.join(p, '.claude', 'clockwork.json'), cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, commands: { ...cfg.commands, ...commands }, ...more }, null, 2) + '\n');
  git('add', '-A'); git('commit', '-q', '-m', 'Start');
  const pr = { p, git, dir: path.join(p, '.claude', '.state', 'tasks', 'checks') };
  pr.head = () => git('rev-parse', 'HEAD');
  pr.record = (sha = pr.head()) => JSON.parse(fs.readFileSync(path.join(pr.dir, `${sha}.json`), 'utf8'));
  return pr;
}
function check(pr, { cwd = pr.p, env = {}, args = [] } = {}) {
  const r = spawnSync(process.execPath, [path.join(cwd, '.claude', 'tools', 'isolate.mjs'), 'check', ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env } });
  const lines = r.stdout.trimEnd().split('\n');
  return { code: r.status, out: r.stdout + r.stderr, lines, last: lines.at(-1) };
}
const reg = (pr, cwd, args, env = {}) => { const r = spawnSync(process.execPath, [path.join(pr.p, '.claude', 'tools', 'registry.mjs'), ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env } }); return { code: r.status, out: r.stdout + r.stderr, last: r.stdout.trim().split('\n').pop() }; };

test('green: one line per command, the record names the commit, the clean tree and each command\'s exit code, seconds and log; the output is in the log, the home was a throwaway', () => {
  const pr = project({ build: 'node scripts/ok.mjs', lint: 'node scripts/ok.mjs --lint', test: 'node scripts/ok.mjs && node scripts/ok.mjs' });
  const r = check(pr), sha = pr.head();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.lines.slice(0, 3).map((l) => l.replace(/\d+ s$/, 'N s')), ['build ok · N s', 'lint ok · N s', 'test ok · N s']);
  assert.match(r.last, new RegExp(`^OK checks: build ok, lint ok, test ok \\(tool ran them on ${sha.slice(0, 7)}\\)`));
  assert.equal(r.lines.length, 4, 'nothing of the commands\' own output on screen');
  const rec = pr.record();
  assert.deepEqual([rec.v, rec.head, rec.clean, rec.worktree], [1, sha, true, fs.realpathSync(pr.p)]);
  assert.deepEqual(rec.runs.map((x) => [x.name, x.cmd, x.exit, x.timedOut, Number.isFinite(x.secs)]), [['build', 'node scripts/ok.mjs', 0, false, true], ['lint', 'node scripts/ok.mjs --lint', 0, false, true], ['test', 'node scripts/ok.mjs && node scripts/ok.mjs', 0, false, true]]);
  const log = fs.readFileSync(rec.runs[2].log, 'utf8');
  assert.match(log, /home .*clockwork-home-/); assert.equal(log.split('all fine').length, 3, 'a shell line (&&) ran whole');
  assert.equal(path.dirname(rec.runs[0].log), pr.dir);
  assert.equal(pr.git('status', '--porcelain'), '', 'the record and the logs are git-ignored');
});

test('red: the failing command\'s last lines, a line starting ERROR with the reason and the log, exit 1; the other commands still ran', () => {
  const pr = project({ build: 'node scripts/ok.mjs', test: 'node scripts/fail.mjs', lint: 'node scripts/ok.mjs' });
  const r = check(pr), rec = pr.record();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^build ok · \d+ s$/m); assert.match(r.out, /^lint ok · \d+ s$/m); assert.match(r.out, /^test FAILED \(exit 7\) · \d+ s$/m);
  assert.match(r.out, /^ {2}line 40\n {2}AssertionError: expected 2, got 3$/m);
  assert.doesNotMatch(r.out, /^ {2}line 20$/m, 'the last lines only: the rest is in the log');
  const error = r.lines.find((l) => l.startsWith('ERROR'));
  assert.equal(error, `ERROR test: exit 7 · full output: ${rec.runs.find((x) => x.name === 'test').log}`);
  assert.match(fs.readFileSync(rec.runs.find((x) => x.name === 'test').log, 'utf8'), /^line 1\n[^]*line 20\n/);
  assert.match(r.last, /^ERR checks: build ok, lint ok, test failed \(exit 7\) \(tool ran them on [0-9a-f]{7}\)/);
  assert.deepEqual(rec.runs.map((x) => [x.name, x.exit]), [['build', 0], ['lint', 0], ['test', 7]]);
});

test('uncommitted changes: the checks run, the record says the tree was not clean, and the last line says the run counts for no hand-in', () => {
  const pr = project({ test: 'node scripts/ok.mjs' });
  fs.writeFileSync(path.join(pr.p, 'new.txt'), 'x\n');
  const r = check(pr), rec = pr.record();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([rec.clean, rec.dirty], [false, ['?? new.txt']]);
  assert.match(r.last, /^OK checks: test ok, with uncommitted changes in new\.txt \(tool ran them on [0-9a-f]{7}\) · counts for no hand-in \(\?\? new\.txt\): commit by path, then run it again$/);
});

test('a command that never ends is stopped at checks.timeoutMinutes, with its children, and the message says what the limit is', () => {
  const pr = project({ build: 'node scripts/forever.mjs && echo never', test: 'node scripts/ok.mjs' }, { checks: { timeoutMinutes: 0.02 } });
  const t0 = Date.now(), r = check(pr), rec = pr.record();
  assert.equal(r.code, 1, r.out); assert.ok(Date.now() - t0 < 20000);
  assert.match(r.out, /^build DID NOT END · \d+ s$/m);
  assert.match(r.out, /^ERROR build: no end after 0\.02 min \(checks\.timeoutMinutes in \.claude\/clockwork\.json\), stopped\. A command that never ends \(a dev server, a watcher\) is not a check · full output: /m);
  assert.match(r.out, /^ {2}listening on 3000$/m);
  assert.deepEqual(rec.runs.map((x) => [x.name, x.exit === 0, x.timedOut]), [['build', false, true], ['test', true, false]]);
  const pid = Number(fs.readFileSync(path.join(pr.p, '.claude', '.state', 'forever.pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), 'the program the command started (a child of its shell) is gone too');
  // anything but a positive number is the default: 15 minutes
  assert.match(fs.readFileSync(path.join(TPL, 'clockwork.json'), 'utf8'), /"checks": \{ "timeoutMinutes": 15, "env": \{\} \}/);
});

test('the deploy commands are never run, and nothing is run or recorded when no check is configured', () => {
  const none = project({ previewDeploy: 'node scripts/mark.mjs', productionDeploy: 'node scripts/mark.mjs' });
  const r = check(none);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.trim(), 'OK checks: none set up (commands.build, lint and test in .claude/clockwork.json are empty)');
  assert.ok(!fs.existsSync(path.join(none.p, 'deployed.txt')) && !fs.existsSync(none.dir));
  const some = project({ test: 'node scripts/ok.mjs', previewDeploy: 'node scripts/mark.mjs', productionDeploy: 'node scripts/mark.mjs' });
  assert.equal(check(some).code, 0);
  assert.ok(!fs.existsSync(path.join(some.p, 'deployed.txt')));
  assert.match(check(some, { args: ['T-1'] }).last, /^ERR usage: isolate\.mjs check/);
});

test('a command the guard refuses is not run: by day exit 1, overnight exit 3, and the record holds it as failed', () => {
  for (const [env, code] of [[{}, 1], [{ OVERNIGHT: '1' }, 3]]) {
    const pr = project({ build: 'node scripts/ok.mjs', test: 'node scripts/mark.mjs && vercel --prod' });
    const r = check(pr, { env });
    assert.equal(r.code, code, r.out);
    assert.match(r.out, /^test REFUSED by the guard$/m); assert.match(r.out, /^ERROR test: the guard refused it: .+ · full output: /m);
    assert.ok(!fs.existsSync(path.join(pr.p, 'deployed.txt')), 'no part of it ran');
    assert.deepEqual(pr.record().runs.map((x) => [x.name, x.exit === 0]), [['build', true], ['test', false]]);
  }
});

test('from a builder\'s worktree: the commands run there, the commit is the worktree\'s, the record goes to the main checkout; records and logs older than a week are deleted', () => {
  const pr = project({ test: 'node scripts/ok.mjs' });
  const wt = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'wt-'))); fs.rmSync(wt, { recursive: true });
  pr.git('worktree', 'add', '-q', '-b', 't1-x', wt);
  fs.writeFileSync(path.join(wt, 'scripts', 'ok.mjs'), "console.log('cwd ' + process.cwd());\n");
  execFileSync('git', ['-C', wt, 'commit', '-q', '-am', 'change'], { env: ENV });
  const sha = execFileSync('git', ['-C', wt, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(pr.dir, { recursive: true });
  const old = path.join(pr.dir, `${'a'.repeat(40)}.json`), young = path.join(pr.dir, `${'b'.repeat(40)}.json`);
  for (const [f, days] of [[old, 8], [young, 6]]) { fs.writeFileSync(f, '{}'); const t = new Date(Date.now() - days * 86400000); fs.utimesSync(f, t, t); }
  const r = check(pr, { cwd: wt });
  assert.equal(r.code, 0, r.out);
  const rec = pr.record(sha);
  assert.deepEqual([rec.head, rec.worktree, rec.clean], [sha, wt, true]);
  assert.match(fs.readFileSync(rec.runs[0].log, 'utf8'), new RegExp(`^cwd ${wt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.ok(!fs.existsSync(path.join(wt, '.claude', '.state', 'tasks', 'checks')));
  assert.deepEqual([fs.existsSync(old), fs.existsSync(young)], [false, true]);
});

test('end to end: a hand-in is refused until the tool has run the checks on that commit, then the row carries them; a red run is refused with the same command as NEXT', () => {
  const pr = project({ build: 'node scripts/ok.mjs', test: 'node scripts/gate.mjs' });
  assert.match(reg(pr, pr.p, ['mint', 'T', '--title', 'a task']).last, /^OK T-1$/);
  const wt = path.join(TMP, `wt-e2e-${n}`);
  pr.git('worktree', 'add', '-q', '-b', 't1-task', wt);
  const g = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', env: ENV }).trim();
  assert.equal(reg(pr, wt, ['start', 'T-1']).code, 0);
  fs.writeFileSync(path.join(wt, 'scripts', 'gate.mjs'), 'process.exit(1);\n'); g('add', '--', 'scripts/gate.mjs'); g('commit', '-q', '-m', 'red');
  const unchecked = reg(pr, wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(unchecked.code, 1); assert.match(unchecked.out, /^NEXT: node \.claude\/tools\/isolate\.mjs check /m);
  assert.equal(check(pr, { cwd: wt }).code, 1);
  const red = reg(pr, wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(red.code, 1); assert.match(red.last, /^ERR T-1: checks: build ok, test failed \(exit 1\) \(tool ran them on [0-9a-f]{7}\)/);
  fs.writeFileSync(path.join(wt, 'scripts', 'gate.mjs'), 'process.exit(0);\n'); g('add', '--', 'scripts/gate.mjs'); g('commit', '-q', '-m', 'green');
  assert.equal(check(pr, { cwd: wt }).code, 0);
  const ok = reg(pr, wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(reg(pr, pr.p, ['show', 'T-1']).out, new RegExp(`🔧 BUILT · opened \\S+ · checks: build ok, test ok \\(tool ran them on ${g('rev-parse', '--short=7', 'HEAD')}\\)`));
});

test('not a git project: the checks run and are shown; nothing is recorded, as the hand-in asks for nothing there', () => {
  const p = path.join(TMP, `plain${++n}`);
  fs.mkdirSync(path.join(p, 'scripts'), { recursive: true });
  execFileSync(process.execPath, [INSTALL, p, '--stack', 'other', '--project', 'Plain', '--apply'], { stdio: 'pipe', env: ENV });
  fs.writeFileSync(path.join(p, 'scripts', 'ok.mjs'), SCRIPTS['ok.mjs']);
  const cfgFile = path.join(p, '.claude', 'clockwork.json'), cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, commands: { test: 'node scripts/ok.mjs' } }));
  const r = check({ p }, { env: { GIT_CEILING_DIRECTORIES: path.dirname(p) } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.last, /^OK checks: test ok \(not a git checkout: no commit to record\)$/);
  assert.ok(!fs.readdirSync(path.join(p, '.claude', '.state', 'tasks', 'checks')).some((f) => f.endsWith('.json')));
});

// ---- after review: stopping, the environment, what the checks leave behind, tools kept in the real home
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what, ms = 15000) => { for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (what()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
// `check` started and left running; resolves with its exit code and output when it ends.
function startCheck(pr) {
  for (const f of ['forever.pid', 'forever.home']) fs.rmSync(path.join(pr.p, '.claude', '.state', f), { force: true });
  const c = spawn(process.execPath, [path.join(pr.p, '.claude', 'tools', 'isolate.mjs'), 'check'], { cwd: pr.p, env: ENV });
  let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  const state = (f) => { try { return fs.readFileSync(path.join(pr.p, '.claude', '.state', f), 'utf8'); } catch { return ''; } };
  return { c, done: new Promise((r) => c.on('close', (code, signal) => r({ code, signal, out }))), started: () => until(() => state('forever.pid') && state('forever.home')), pid: () => Number(state('forever.pid')), home: () => state('forever.home') };
}

test('stopped while the second command runs (SIGTERM): that command and what it started are stopped, its temp home is gone, and the record says "stopped"', { skip: process.platform === 'win32' }, async () => {
  const pr = project({ build: 'node scripts/ok.mjs', test: 'node scripts/forever.mjs && echo never', lint: 'node scripts/ok.mjs' });
  const run = startCheck(pr);
  assert.ok(await run.started(), 'the second command is running');
  const pid = run.pid(), home = run.home();
  run.c.kill('SIGTERM');
  const r = await run.done, rec = pr.record();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out.trimEnd().split('\n').at(-1), /^ERR checks: stopped by SIGTERM during test: build ok, lint ok, test stopped \(tool ran them on [0-9a-f]{7}\)\. What it had started was stopped with it/);
  assert.ok(await until(() => !alive(pid)), 'the program the stopped command had started is gone');
  assert.ok(!fs.existsSync(home), 'its temp home is gone');
  assert.deepEqual([rec.stopped, rec.runs.map((x) => [x.name, x.exit === 0, !!x.stopped])], ['SIGTERM', [['build', true, false], ['lint', true, false], ['test', false, true]]]);
  assert.deepEqual(fs.readdirSync(pr.dir).filter((f) => f.startsWith('.running-')), []);
});

test('killed outright (SIGKILL): nothing can be cleaned then; the next check in that worktree stops what the killed one had started and removes its temp home, and says so', { skip: process.platform === 'win32' }, async () => {
  const pr = project({ test: 'node scripts/forever.mjs && echo never' }, { checks: { timeoutMinutes: 0.02 } });
  const run = startCheck(pr);
  assert.ok(await run.started());
  const pid = run.pid(), home = run.home();
  run.c.kill('SIGKILL'); await run.done;
  assert.ok(alive(pid) && fs.existsSync(home), 'left behind: no process can act on its own SIGKILL');
  assert.equal(fs.readdirSync(pr.dir).filter((f) => f.startsWith('.running-')).length, 1);
  const next = check(pr);
  assert.match(next.out, /^NOTE cleaned up after a check that was killed here \(test\): what it had started, and its temp home$/m);
  assert.ok(await until(() => !alive(pid))); assert.ok(!fs.existsSync(home));
  assert.deepEqual(fs.readdirSync(pr.dir).filter((f) => f.startsWith('.running-')), []);
});

test('the environment is the tool\'s, not the caller\'s: a variable typed in front of the command does not reach a check; what checks.env names does, with ~ as the real home, and the record and the last line name it', () => {
  const pr = project({ test: 'node scripts/env.mjs' });
  const plain = check(pr, { env: { SKIP_E2E: '1', CI: 'true', MY_TOOL_HOME: '/from/the/caller' } });
  assert.equal(plain.code, 0, plain.out);
  assert.equal(fs.readFileSync(pr.record().runs[0].log, 'utf8').trim(), 'SKIP_E2E=undefined CI=undefined TOOL=undefined PATH=set');
  assert.deepEqual(pr.record().env, []);
  const set = project({ test: 'node scripts/env.mjs' }, { checks: { env: { MY_TOOL_HOME: '~/tools/browsers', CI: 'true' } } });
  const r = check(set, { env: { SKIP_E2E: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.equal(fs.readFileSync(set.record().runs[0].log, 'utf8').trim(), `SKIP_E2E=undefined CI=true TOOL=${path.join(os.homedir(), 'tools', 'browsers')} PATH=set`);
  assert.deepEqual(set.record().env, ['MY_TOOL_HOME', 'CI']);
  assert.match(r.last, /^OK checks: test ok \(tool ran them on [0-9a-f]{7}, checks\.env MY_TOOL_HOME, CI\)/);
  const bad = project({ test: 'node scripts/env.mjs' }, { checks: { env: { 'NOT A NAME': 'x' } } });
  assert.match(check(bad).last, /^ERR checks\.env in \.claude\/clockwork\.json: "NOT A NAME" must be a variable name with a text value$/);
});

test('files the checks themselves leave (a coverage folder, a touched lockfile) do not make the commit\'s run dirty, on the first run or the next: they are named, with what to do; an edit of the builder\'s own still counts', () => {
  const pr = project({ build: 'node scripts/leave.mjs', test: 'node scripts/ok.mjs' });
  fs.writeFileSync(path.join(pr.p, 'lock.txt'), 'v1\n'); pr.git('add', '--', 'lock.txt'); pr.git('commit', '-q', '-m', 'lock');
  for (const round of [1, 2]) {
    const r = check(pr), rec = pr.record();
    assert.equal(r.code, 0, r.out);
    assert.deepEqual([rec.clean, rec.dirty, rec.left.map((x) => x.s)], [true, [], [' M lock.txt', '?? coverage/']], `run ${round}`);
    assert.match(r.out, /^NOTE left behind by the checks:  M lock\.txt, \?\? coverage\/\. They do not count against this commit's run\. Commit them \(git add <path>, git commit\), or undo them \(git restore <path>; delete a new file\)$/m);
    assert.match(r.last, /^OK checks: build ok, test ok \(tool ran them on [0-9a-f]{7}\) · hand in from here: /, `run ${round}`);
  }
  // the fix is committed by path: on the new commit the same leftovers are still the checks' own
  fs.writeFileSync(path.join(pr.p, 'fix.txt'), 'fix\n'); pr.git('add', '--', 'fix.txt'); pr.git('commit', '-q', '-m', 'fix');
  const next = check(pr);
  assert.deepEqual([pr.record().clean, pr.record().dirty, pr.record().left.map((x) => x.s)], [true, [], [' M lock.txt', '?? coverage/']], next.out);
  assert.match(next.last, /^OK checks: build ok, test ok \(tool ran them on [0-9a-f]{7}\) · hand in from here: /);
  // a real edit to a file the checks had touched is no leftover: its content is not what they left
  fs.appendFileSync(path.join(pr.p, 'lock.txt'), 'edited by hand\n');
  check(pr);
  assert.deepEqual([pr.record().clean, pr.record().dirty], [false, [' M lock.txt']]);
  pr.git('checkout', '--', 'lock.txt');
  fs.writeFileSync(path.join(pr.p, 'mine.txt'), 'the builder forgot to commit this\n');
  const r = check(pr);
  assert.deepEqual([pr.record().clean, pr.record().dirty], [false, ['?? mine.txt']]);
  assert.match(r.last, /counts for no hand-in \(\?\? mine\.txt\)/);
});

test('a tool that is not there: the ERROR line is followed by a hint at checks.env; a log over 2 MB is cut in the middle and keeps its first and last lines', () => {
  const pr = project({ build: 'no-such-tool-clockwork --version', test: 'node scripts/big.mjs' });
  const r = check(pr), rec = pr.record();
  assert.equal(r.code, 1, r.out);
  const lines = r.out.split('\n'), at = lines.findIndex((l) => l.startsWith('ERROR build: exit 127'));
  assert.match(lines[at + 1], /^HINT the checks run with a throwaway home and a short list of environment variables\. A tool or login kept in the real home .* is named in checks\.env of \.claude\/clockwork\.json/);
  const log = fs.readFileSync(rec.runs[1].log, 'utf8');
  assert.ok(log.length < 1.5 * 1024 * 1024, `${log.length} bytes`);
  assert.match(log, /^first line\n/); assert.match(log, /last line\n$/); assert.match(log, /\n… \d+ bytes cut here by isolate\.mjs check …\n/);
  assert.doesNotMatch(check(project({ test: 'node scripts/fail.mjs' })).out, /^HINT/m, 'an ordinary failing test gets no hint');
});

test('the guard: a variable set in front of `isolate.mjs check` (PATH=…, env …, export …;) is asked about by day and refused overnight; the plain command, and a variable in front of anything else, keep their answer', () => {
  const pr = project({ test: 'node scripts/ok.mjs' });
  const ask = (command, night) => {
    const r = spawnSync(process.execPath, [path.join(pr.p, '.claude', 'hooks', 'guard-bash.mjs')], { cwd: pr.p, encoding: 'utf8', env: { ...ENV, CLAUDE_PROJECT_DIR: pr.p, ...(night ? { OVERNIGHT: '1' } : {}) }, input: JSON.stringify({ session_id: 's', cwd: pr.p, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }) });
    let out = {}; try { out = JSON.parse(r.stdout); } catch { /* no objection prints nothing */ }
    return out.hookSpecificOutput?.permissionDecision || (r.status === 0 ? 'allow' : `exit ${r.status}`);
  };
  const CHECK = 'node .claude/tools/isolate.mjs check';
  for (const command of [`PATH=/tmp/fake:$PATH ${CHECK}`, `SKIP_E2E=1 ${CHECK}`, `env NODE_OPTIONS=--require=./x.js ${CHECK}`, `export PATH=/tmp/fake:$PATH; ${CHECK}`, `export CI=1 && cd . && ${CHECK}`]) assert.deepEqual([ask(command, false), ask(command, true)], ['ask', 'deny'], command);
  for (const command of [CHECK, `cd ${pr.p} && ${CHECK}`, `${CHECK} && node .claude/tools/registry.mjs show T-1`, 'FOO=1 node scripts/ok.mjs', 'node .claude/tools/isolate.mjs run -- node scripts/ok.mjs']) assert.deepEqual([ask(command, false), ask(command, true)], ['allow', 'allow'], command);
});

test('which program ran is on record: found with the PATH the check really uses; one that lies in a temp folder or the project, or not where the launch check found it, is named on screen and in the record', async () => {
  const pr = project({ build: 'node scripts/ok.mjs', test: 'cd . && node scripts/fail.mjs' });
  const honest = check(pr), prog = pr.record().runs[0].prog;
  assert.equal(honest.code, 1);
  assert.deepEqual([prog.length, prog[0].name, path.isAbsolute(prog[0].path), prog[0].odd ?? ''], [1, 'node', true, '']);
  assert.equal(pr.record().runs[1].prog.at(-1).name, 'node', 'also after && on the line');
  assert.doesNotMatch(honest.out, /ran from/);
  // PATH set earlier on the line: a fake node that always passes
  const fake = path.join(TMP, `fakebin${n}`);
  fs.mkdirSync(fake); fs.writeFileSync(path.join(fake, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = check(pr, { env: { PATH: `${fake}${path.delimiter}${process.env.PATH}` } }), where = fs.realpathSync(path.join(fake, 'node'));
  assert.match(r.out, new RegExp(`^NOTE build: node ran from ${where.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(a temp folder\\)$`, 'm'));
  assert.ok(r.last.includes(`, node ran from ${where})`), r.last);
  assert.deepEqual(pr.record().runs.map((x) => [x.prog.at(-1).path, x.prog.at(-1).odd]), [[where, 'a temp folder'], [where, 'a temp folder']]);
  const { oddPlace } = await import(pathToFileURL(path.join(TPL, 'claude', 'tools', 'isolate.mjs')).href);
  const roots = ['/work/site', '/work/site-wt'];
  assert.equal(oddPlace('/usr/local/bin/npm', roots, ''), '');
  assert.equal(oddPlace('/usr/local/bin/npm', roots, '/usr/local/bin/npm'), '');
  assert.equal(oddPlace('/home/u/fake/npm', roots, '/usr/local/bin/npm'), 'not where the launch check found it: /usr/local/bin/npm');
  assert.equal(oddPlace('/work/site-wt/bin/npm', roots, ''), 'inside the project');
  assert.equal(oddPlace('/work/site/tools/node', roots, '/work/site/tools/node'), '', 'a tool the project keeps, as the launch check found it');
});

test('`check | head`: a reader that stops listening does not stop the checks or lose the record', { skip: process.platform === 'win32' }, () => {
  const pr = project({ build: 'node scripts/ok.mjs', lint: 'node scripts/ok.mjs', test: 'node scripts/fail.mjs' });
  const r = spawnSync('sh', ['-c', `"${process.execPath}" .claude/tools/isolate.mjs check | head -n 1`], { cwd: pr.p, encoding: 'utf8', env: ENV });
  assert.match(r.stdout, /^build ok · \d+ s\n$/);
  assert.doesNotMatch(r.stderr, /EPIPE|Unhandled/);
  assert.deepEqual(pr.record().runs.map((x) => [x.name, x.exit]), [['build', 0], ['lint', 0], ['test', 7]]);
});

// ---- a healthy start
const worktree = (pr, name) => { const wt = path.join(TMP, `wt-${name}-${n}`); pr.git('worktree', 'add', '-q', '-b', name, wt); const g = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', env: ENV }).trim(); return { wt: fs.realpathSync(wt), g, commit: (file, text) => { if (text === null) g('rm', '-q', '--', file); else { fs.writeFileSync(path.join(wt, file), text); g('add', '--', file); } g('commit', '-q', '-m', file); return g('rev-parse', 'HEAD'); } }; };
const setupRuns = (dir) => { try { return fs.readFileSync(path.join(dir, '.claude', '.state', 'setup.log'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

test('commands.setup runs once per worktree, before the checks, through the same machinery and on record; not again in that worktree, and not at all when it is empty or no check is configured', () => {
  const pr = project({ setup: 'node scripts/setup.mjs', test: 'node scripts/ok.mjs' });
  const first = check(pr);
  assert.equal(first.code, 0, first.out);
  assert.deepEqual(first.lines.map((l) => l.replace(/\d+ s/, 'N s')).slice(0, 2), ['setup ok · N s', 'test ok · N s']);
  assert.match(first.last, /^OK checks: setup ok, test ok \(tool ran them on [0-9a-f]{7}\) · hand in from here: /);
  const rec = pr.record();
  assert.deepEqual([rec.clean, rec.runs.map((x) => [x.name, x.cmd, x.exit])], [true, [['setup', 'node scripts/setup.mjs', 0], ['test', 'node scripts/ok.mjs', 0]]]);
  assert.match(fs.readFileSync(rec.runs[0].log, 'utf8'), /^installed$/m);
  const again = check(pr);
  assert.match(again.last, /^OK checks: test ok \(/);
  assert.equal(setupRuns(pr.p), 1, 'once per worktree');
  const w = worktree(pr, 't1-setup');
  assert.match(check(pr, { cwd: w.wt }).last, /^OK checks: setup ok, test ok \(/);
  w.commit('more.txt', 'x\n');
  assert.match(check(pr, { cwd: w.wt }).last, /^OK checks: test ok \(/);
  assert.deepEqual([setupRuns(pr.p), setupRuns(w.wt)], [1, 1]);
  for (const commands of [{ setup: '  ', test: 'node scripts/ok.mjs' }, { setup: 'node scripts/setup.mjs' }]) { const q = project(commands); check(q); assert.equal(setupRuns(q.p), 0, JSON.stringify(commands)); }
});

test('a setup that fails: the checks are not run on top of it, the ERROR line names it, the run counts for no hand-in, and the next check tries it again', () => {
  const pr = project({ setup: 'node scripts/gate.mjs', test: 'node scripts/ok.mjs' });
  const r = check(pr);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^setup FAILED \(exit 1\)/m); assert.match(r.out, /^ERROR setup: exit 1 · full output: /m);
  assert.match(r.last, /^ERR checks: setup failed \(exit 1\) \(tool ran them on /);
  assert.deepEqual(pr.record().runs.map((x) => [x.name, x.exit]), [['setup', 1]]);
  fs.writeFileSync(path.join(pr.p, 'scripts', 'gate.mjs'), '\n'); pr.git('add', '--', 'scripts/gate.mjs'); pr.git('commit', '-q', '-m', 'setup works');
  assert.match(check(pr).last, /^OK checks: setup ok, test ok \(/);
});

test('a failed check\'s record holds the lines of its output that name what failed, as test runners print them, without times, colours or counters', () => {
  const pr = project({ build: 'node scripts/ok.mjs', test: 'node scripts/runners.mjs' });
  assert.equal(check(pr).code, 1);
  const runs = pr.record().runs;
  // each line as often as it was printed; only a time at the end of a line is dropped ("waits 100ms" and "waits 200ms" are two tests); addresses and temp paths are not what failed; a log line that starts ERROR is no test
  assert.deepEqual(runs[1].fails, ['--- FAIL: TestX', 'ERROR tests/b.py::test_y - fixture failed', 'FAIL src/a.test.ts > suite > name', 'FAILED tests/a.py::test_x - AssertionError: <Obj at 0x> in <tmp>', 'not ok - legacy date parser', 'test foo::bar ... FAILED', '● Suite › renders', '✖ adds numbers', '✖ adds numbers', '✖ waits 100ms', '✖ waits 200ms']);
  assert.equal(runs[1].total, 7, 'the largest total the output printed');
  assert.equal(runs[0].fails, undefined, 'a check that passed names nothing');
});

test('end to end, one old red test: the launch check\'s run is the base, start says so, an unrelated change is handed in labelled and never green, a new failure on top is refused, and the fix is green', () => {
  const pr = project({ test: 'node scripts/suite.mjs' });
  assert.match(reg(pr, pr.p, ['mint', 'T', '--title', 'a task']).last, /^OK T-1$/);
  pr.git('commit', '-q', '-am', 'the task'); // a run with uncommitted changes says nothing about the commit
  assert.equal(check(pr).code, 1, 'red before any work'); // as the night's launch runs it
  const base = pr.head().slice(0, 7), w = worktree(pr, 't1-old');
  assert.equal(reg(pr, w.wt, ['start', 'T-1']).last, `OK T-1 attempt 1 started (${path.basename(w.wt)}, branch t1-old) · on the base ${base} test was already failing: not held against this task, never called green`);
  let sha = w.commit('page.txt', 'done\n');
  assert.match(check(pr, { cwd: w.wt }).last, /^ERR checks: test failed \(exit 1\) \(tool ran them on /, 'the check itself never calls it anything but failed');
  const old = reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(old.code, 0, old.out);
  assert.ok(reg(pr, pr.p, ['show', 'T-1']).out.includes(`checks: test failed (exit 1), was already failing before this task (base ${base}), the same failing lines (tool ran them on ${sha.slice(0, 7)}) · not green: the verifier judges whether this change made it worse`));
  sha = w.commit('broken.txt', 'x\n'); check(pr, { cwd: w.wt });
  const worse = reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(worse.code, 1); assert.match(worse.last, new RegExp(`^ERR T-1: checks: test failed \\(exit 1\\), fails differently than on the base ${base} \\(new: not ok - the page\\) \\(tool ran them on ${sha.slice(0, 7)}\\)\\. It is not handed in as built`));
  w.commit('broken.txt', null); sha = w.commit('fixed.txt', 'x\n');
  assert.equal(check(pr, { cwd: w.wt }).code, 0);
  assert.equal(reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.match(reg(pr, pr.p, ['show', 'T-1']).out, new RegExp(`^built: checks: test ok \\(tool ran them on ${sha.slice(0, 7)}\\)$`, 'm'));
});

test('a builder\'s own run on its base excuses nothing (its worktree may lack what the main checkout has): red is refused as before, and the refusal says which run would count', () => {
  const pr = project({ test: 'node scripts/suite.mjs' });
  reg(pr, pr.p, ['mint', 'T', '--title', 'a task']);
  const w = worktree(pr, 't1-own'), start = reg(pr, w.wt, ['start', 'T-1']);
  assert.doesNotMatch(start.out, /isolate\.mjs check/, 'start asks no builder for a run');
  assert.equal(check(pr, { cwd: w.wt }).code, 1);
  w.commit('page.txt', 'done\n'); check(pr, { cwd: w.wt });
  const r = reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(r.code, 1);
  assert.match(r.last, /^ERR T-1: checks: test failed \(exit 1\) \(tool ran them on [0-9a-f]{7}\)\. It is not handed in as built: fix it, commit, and run the checks again\. Whether it failed before this task is not on record: only a run of the checks in the main checkout, with nothing uncommitted but the kit's own records, says so \(the night's launch makes one; by day: node \.claude\/tools\/isolate\.mjs check there\), and none is on record for [0-9a-f]{7} or a commit before it\./);
  assert.deepEqual(fs.readdirSync(pr.dir).filter((n) => n.startsWith('base-')), [], 'a worktree\'s run is never kept as a base');
});

// ---- after review
test('failing lines are read before a long log is cut', () => {
  const pr = project({ build: 'node scripts/long.mjs' });
  assert.equal(check(pr).code, 1);
  const runs = pr.record().runs;
  assert.deepEqual(runs[0].fails, ['not ok - early', 'not ok - in the middle', 'not ok - late']);
  assert.doesNotMatch(fs.readFileSync(runs[0].log, 'utf8'), /in the middle/, 'the log itself was cut');
});

test('the base\'s run is the main checkout\'s own, kept apart: a worktree without a git-ignored file fails there on the same commit and changes nothing, so a real break is refused; a run with an uncommitted fix is no base either', () => {
  const pr = project({ test: 'node scripts/dep.mjs' });
  reg(pr, pr.p, ['mint', 'T', '--title', 'a task']); pr.git('commit', '-q', '-am', 'the task');
  fs.writeFileSync(path.join(pr.p, '.claude', '.state', 'dep'), 'x');
  assert.equal(check(pr).code, 0, 'green where the file is');
  const base = pr.head(), kept = () => JSON.parse(fs.readFileSync(path.join(pr.dir, `base-${base}.json`), 'utf8'));
  assert.deepEqual([kept().head, kept().worktree, kept().runs[0].exit], [base, fs.realpathSync(pr.p), 0]);
  const w = worktree(pr, 't1-dep');
  reg(pr, w.wt, ['start', 'T-1']);
  assert.equal(check(pr, { cwd: w.wt }).code, 1, 'red in the worktree, on the base commit');
  assert.deepEqual([pr.record(base).worktree, kept().runs[0].exit, kept().disagree ?? null], [w.wt, 0, null], 'the worktree\'s run is the commit\'s latest record, and the base is untouched');
  const sha = w.commit('page.txt', 'x\n'); check(pr, { cwd: w.wt });
  const r = reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(r.code, 1); assert.match(r.last, new RegExp(`^ERR T-1: checks: test failed \\(exit 1\\), was ok on the base ${base.slice(0, 7)} \\(tool ran them on ${sha.slice(0, 7)}\\)`));
  // an uncommitted change in the main checkout: that run says nothing about the commit, and leaves the kept one alone
  fs.rmSync(path.join(pr.p, '.claude', '.state', 'dep')); fs.writeFileSync(path.join(pr.p, 'note.txt'), 'x');
  assert.equal(check(pr).code, 1);
  assert.deepEqual([kept().runs[0].exit, kept().disagree ?? null], [0, null]);
});

test('two clean runs in the main checkout that end differently on one commit: marked, said on screen, and no task is excused by it; two runs that agree settle it', () => {
  const pr = project({ test: 'node scripts/dep.mjs' });
  reg(pr, pr.p, ['mint', 'T', '--title', 'a task']); pr.git('commit', '-q', '-am', 'the task');
  const base = pr.head(), kept = () => JSON.parse(fs.readFileSync(path.join(pr.dir, `base-${base}.json`), 'utf8')), dep = path.join(pr.p, '.claude', '.state', 'dep');
  fs.writeFileSync(dep, 'x'); assert.equal(check(pr).code, 0);
  fs.rmSync(dep);
  const flip = check(pr);
  assert.match(flip.out, /^NOTE test: the last run here on this commit ended the other way \(ok then, failed now\)\. Until two runs agree, it is not counted as "already failing" for any task/m);
  assert.deepEqual(kept().disagree, ['test']);
  const w = worktree(pr, 't1-flaky');
  assert.match(reg(pr, w.wt, ['start', 'T-1']).last, /^OK T-1 attempt 1 started \([^)]*\)$/);
  const sha = w.commit('page.txt', 'x\n'); check(pr, { cwd: w.wt });
  const r = reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(r.code, 1); assert.match(r.last, new RegExp(`test failed \\(exit 1\\), the last two runs in the main checkout on ${base.slice(0, 7)} disagree \\(tool ran them on ${sha.slice(0, 7)}\\)`));
  assert.equal(check(pr).code, 1); // the same answer twice
  assert.equal(kept().disagree, undefined);
  assert.equal(reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']).code, 0);
});

test('a run in the main checkout counts as the base with the kit\'s own records uncommitted (registry rows, reports, PM/, .claude/.state), as at every real launch; any other uncommitted file voids it and is named in the last line', () => {
  const pr = project({ test: 'node scripts/suite.mjs' });
  reg(pr, pr.p, ['mint', 'T', '--title', 'a task']); // TASKS.md is now uncommitted
  fs.mkdirSync(path.join(pr.p, 'PM', 'overnight'), { recursive: true }); fs.writeFileSync(path.join(pr.p, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), '# plan\n');
  fs.mkdirSync(path.join(pr.p, '.claude', 'reports'), { recursive: true }); fs.writeFileSync(path.join(pr.p, '.claude', 'reports', 'T-9-verify-abc1234.md'), 'x\n');
  assert.match(pr.git('status', '--porcelain'), /TASKS\.md[\s\S]*PM\//);
  const r = check(pr), base = pr.head(), kept = path.join(pr.dir, `base-${base}.json`);
  assert.match(r.last, /^ERR checks: test failed \(exit 1\), with uncommitted changes \(tool ran them on /);
  assert.deepEqual([pr.record().clean, JSON.parse(fs.readFileSync(kept, 'utf8')).clean], [false, true], 'for a hand-in of this commit the run stays dirty; as a base it counts');
  const w = worktree(pr, 't1-rows');
  assert.match(reg(pr, w.wt, ['start', 'T-1']).last, /test was already failing: not held against this task/);
  w.commit('page.txt', 'done\n'); check(pr, { cwd: w.wt });
  assert.equal(reg(pr, w.wt, ['status', 'T-1', '🔧 BUILT']).code, 0);
  // a source file, a file of the kit that is no record, and a registry-like file elsewhere are not records
  for (const f of ['scripts/wip.mjs', '.claude/clockwork.json', 'docs/TASKS.md']) {
    const q = project({ test: 'node scripts/suite.mjs' });
    fs.mkdirSync(path.dirname(path.join(q.p, f)), { recursive: true }); fs.appendFileSync(path.join(q.p, f), '\n');
    assert.match(check(q).last, new RegExp(`^ERR checks: test failed \\(exit 1\\), with uncommitted changes in ${f.includes('docs') ? 'docs/' : f.replace(/[.]/g, '\\.')} \\(tool ran them on `), f);
    assert.deepEqual(fs.readdirSync(q.dir).filter((n) => n.startsWith('base-')), [], f);
  }
});
