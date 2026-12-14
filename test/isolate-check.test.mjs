import './home.mjs';
// `isolate.mjs check`: the one command that runs the project's configured build, lint and test in the checkout it is
// called from, each with a throwaway home and past the project's guard, and records what happened per commit for the
// hand-in (registry.mjs status … "🔧 BUILT"). The fake checks are tiny node scripts. Offline, in temp folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TPL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates');
const INSTALL = path.join(TPL, '..', 'install.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-check-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
for (const k of Object.keys(ENV)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_|OVERNIGHT$)/.test(k)) delete ENV[k];
const SCRIPTS = {
  'ok.mjs': "console.log('home ' + process.env.HOME); console.log('all fine');\n",
  'fail.mjs': "for (let i = 1; i <= 40; i++) console.log('line ' + i); console.error('AssertionError: expected 2, got 3'); process.exit(7);\n",
  'forever.mjs': "import fs from 'node:fs'; fs.writeFileSync('.claude/.state/forever.pid', String(process.pid)); console.log('listening on 3000'); setInterval(() => {}, 1000);\n",
  'mark.mjs': "import fs from 'node:fs'; fs.writeFileSync('deployed.txt', 'x');\n",
};
let n = 0;
// A project with Clockwork installed by the kit's installer and committed, and the given commands in clockwork.json.
function project(commands, more = {}) {
  const p = path.join(TMP, `p${++n}`);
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
  assert.match(r.last, /^OK checks: test ok, with uncommitted changes \(tool ran them on [0-9a-f]{7}\) · counts for no hand-in \(\?\? new\.txt\): commit by path, then run it again$/);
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
  assert.match(fs.readFileSync(path.join(TPL, 'clockwork.json'), 'utf8'), /"checks": \{ "timeoutMinutes": 15 \}/);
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
