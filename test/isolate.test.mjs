import './home.mjs';
// Tests for templates/claude/tools/isolate.mjs: a verifier's checkout without a clone, the free-disk limit, and
// project commands run with a throwaway home. Offline, in temp folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TPL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates');
const INSTALL = path.join(TPL, '..', 'install.mjs');
const OS_TMP = fs.realpathSync(os.tmpdir());
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw isolate ')));
const made = [];
after(() => { for (const d of [TMP, ...made]) fs.rmSync(d, { recursive: true, force: true }); });
const GB = 1024 ** 3;
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };

// A project with Clockwork installed by the kit's installer (the tool, the guard it asks, the config), and two commits.
function project(name) {
  const p = path.join(TMP, name);
  fs.mkdirSync(p, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', p, ...a], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).trim();
  git('init', '-q', '-b', 'main');
  execFileSync(process.execPath, [INSTALL, p, '--stack', 'other', '--project', 'Iso', '--apply'], { stdio: 'pipe' });
  fs.writeFileSync(path.join(p, 'a.txt'), 'one\n'); git('add', '.'); git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(p, 'a.txt'), 'two\n'); git('add', '.'); git('commit', '-q', '-m', 'two');
  return { p, git, first, tool: path.join(p, '.claude', 'tools', 'isolate.mjs') };
}
function iso(pr, args, env = {}, cwd = pr.p) {
  const r = spawnSync(process.execPath, [pr.tool, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr, last: r.stdout.trim().split('\n').pop() };
}
const print = (js) => ['--', process.execPath, '-e', js];

test('checkout: a detached worktree of the sha in the temp folder, sharing the repository; clean removes it', () => {
  const pr = project('co');
  const r = iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(50 * GB) });
  assert.equal(r.code, 0, r.out + r.err);
  const dir = /^OK (.+)$/.exec(r.last)[1]; made.push(dir);
  assert.equal(path.dirname(dir), OS_TMP); assert.match(path.basename(dir), /^clockwork-iso-[0-9a-f]{7}-/);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\n', 'the pinned commit, not HEAD');
  assert.ok(fs.statSync(path.join(dir, '.git')).isFile(), 'a worktree (a .git file), not a clone (a .git folder)');
  assert.match(pr.git('worktree', 'list'), new RegExp(path.basename(dir)));
  assert.equal(pr.git('rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'the project stays on its branch');
  fs.writeFileSync(path.join(dir, 'scratch.txt'), 'a mutation check left this\n');
  const c = iso(pr, ['clean', dir]);
  assert.equal(c.code, 0, c.out + c.err); assert.match(c.last, /^OK removed /);
  assert.ok(!fs.existsSync(dir));
  assert.doesNotMatch(pr.git('worktree', 'list'), /clockwork-iso-/);
  assert.match(iso(pr, ['clean', dir]).last, /^OK already gone/);
});

// Claude Code's sandbox (since 2.1.323) refuses writes in .git/worktrees; a read-only folder does the same to git.
const NO_MODES = process.platform === 'win32' || process.getuid?.() === 0 ? 'file modes do not stop this user' : false;
test('checkout where git may not add a worktree: a repository of its own that borrows the objects; the project\'s .git is untouched', { skip: NO_MODES }, () => {
  const pr = project('boxed'), list = path.join(pr.p, '.git', 'worktrees'), space = { CLOCKWORK_FAKE_FREE_BYTES: String(50 * GB) };
  pr.git('tag', 'v1', pr.first); pr.git('branch', 'side', pr.first); pr.git('update-ref', 'refs/remotes/origin/main', pr.first);
  // a commit no branch holds: a verifier may be given one
  const loose = pr.git('commit-tree', '-p', 'HEAD', '-m', 'loose', 'HEAD^{tree}');
  fs.mkdirSync(list); fs.chmodSync(list, 0o555);
  try {
    const refs = pr.git('for-each-ref');
    const r = iso(pr, ['checkout', pr.first], space);
    assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /NOTE git may not add a worktree here/);
    const dir = /^OK (.+)$/.exec(r.last)[1]; made.push(dir);
    const at = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one\n', 'the pinned commit, not HEAD');
    assert.deepEqual([at('rev-parse', 'HEAD'), at('status', '--porcelain'), at('remote')], [pr.first, '', ''], 'the commit, clean, and no remote to push to');
    assert.deepEqual([at('rev-parse', 'main'), at('rev-parse', 'v1'), at('rev-parse', 'side'), at('rev-parse', 'origin/main')], [pr.git('rev-parse', 'main'), pr.first, pr.first, pr.first], 'the names of the project');
    assert.equal(at('count-objects'), '0 objects, 0 kilobytes', 'nothing copied');
    assert.equal(iso(pr, ['run', '--in', dir, ...print('process.stdout.write(require("fs").readFileSync("a.txt","utf8"))')]).out, 'one\n');
    const l = iso(pr, ['checkout', loose], space); assert.equal(l.code, 0, l.out + l.err);
    const other = /^OK (.+)$/.exec(l.last)[1]; made.push(other);
    assert.match(iso(pr, ['clean', dir]).last, /^OK removed /); assert.match(iso(pr, ['clean', other]).last, /^OK removed /);
    assert.ok(!fs.existsSync(dir) && !fs.existsSync(other));
    assert.equal(pr.git('for-each-ref'), refs); assert.deepEqual(fs.readdirSync(list), []);
  } finally { fs.chmodSync(list, 0o755); }
});

test('checkout refuses with exit 2 under the free-disk limit: verify.minFreeGb, default 5', () => {
  const pr = project('disk');
  const low = iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(4.9 * GB) });
  assert.equal(low.code, 2, low.out); assert.match(low.last, /^ERR only 4\.9 GB free .* under the 5 GB limit \(verify\.minFreeGb/);
  assert.doesNotMatch(pr.git('worktree', 'list'), /clockwork-iso-/, 'nothing was checked out');
  const cfg = JSON.parse(fs.readFileSync(path.join(pr.p, '.claude', 'clockwork.json'), 'utf8'));
  for (const bad of [{}, { verify: {} }, { verify: { minFreeGb: 'lots' } }, { verify: { minFreeGb: -1 } }, { verify: { minFreeGb: 0 } }]) {
    fs.writeFileSync(path.join(pr.p, '.claude', 'clockwork.json'), JSON.stringify({ ...cfg, ...bad }));
    assert.match(iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(4 * GB) }).last, /under the 5 GB limit/, JSON.stringify(bad));
  }
  fs.writeFileSync(path.join(pr.p, '.claude', 'clockwork.json'), '{ not json');
  assert.equal(iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(4 * GB) }).code, 2, 'an unreadable config keeps the default');
  fs.writeFileSync(path.join(pr.p, '.claude', 'clockwork.json'), JSON.stringify({ verify: { minFreeGb: 20 } }));
  const set = iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(19 * GB) });
  assert.equal(set.code, 2); assert.match(set.last, /under the 20 GB limit/);
  fs.writeFileSync(path.join(pr.p, '.claude', 'clockwork.json'), JSON.stringify({ verify: { minFreeGb: 1 } }));
  const ok = iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(2 * GB) });
  assert.equal(ok.code, 0, ok.out + ok.err); made.push(ok.last.slice(3));
  iso(pr, ['clean', ok.last.slice(3)]);
});

test('checkout removes its own folders older than 24 hours, and nothing else', () => {
  const pr = project('stale');
  const old = fs.mkdtempSync(path.join(OS_TMP, 'clockwork-iso-0000000-')), oldHome = fs.mkdtempSync(path.join(OS_TMP, 'clockwork-home-'));
  const fresh = fs.mkdtempSync(path.join(OS_TMP, 'clockwork-iso-1111111-')), other = fs.mkdtempSync(path.join(OS_TMP, 'cw-not-isolate-'));
  made.push(old, oldHome, fresh, other);
  const then = new Date(Date.now() - 25 * 3600 * 1000);
  for (const d of [old, oldHome, other]) fs.utimesSync(d, then, then);
  // refused for disk space: the old folders are still removed first, which is what frees the space
  const r = iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: '0' });
  assert.equal(r.code, 2, r.out);
  assert.ok(!fs.existsSync(old), 'old checkout removed'); assert.ok(!fs.existsSync(oldHome), 'old temp home removed');
  assert.ok(fs.existsSync(fresh), 'a checkout from today is another run\'s: kept'); assert.ok(fs.existsSync(other), 'not this tool\'s folder: kept');
});

test('clean and checkout refuse what is not theirs', () => {
  const pr = project('refuse');
  const mine = path.join(TMP, 'keep'); fs.mkdirSync(mine); fs.writeFileSync(path.join(mine, 'f'), 'x');
  const r = iso(pr, ['clean', mine]);
  assert.equal(r.code, 1); assert.match(r.last, /^ERR .*not a checkout this tool made/); assert.ok(fs.existsSync(path.join(mine, 'f')));
  assert.equal(iso(pr, ['clean', pr.p]).code, 1, 'never the project itself'); assert.ok(fs.existsSync(pr.tool));
  const bad = iso(pr, ['checkout', 'no-such-sha'], { CLOCKWORK_FAKE_FREE_BYTES: String(50 * GB) });
  assert.equal(bad.code, 1); assert.match(bad.last, /^ERR no-such-sha is not a commit/);
  assert.match(iso(pr, ['frobnicate']).last, /^ERR usage: /);
  assert.equal(iso(pr, ['run', 'echo', 'hi']).code, 1, 'run needs --');
});

test('run: the command gets a throwaway home and Claude config folder, deleted afterwards; its exit code passes through', () => {
  const pr = project('run');
  const caller = { HOME: path.join(TMP, 'callers-home'), USERPROFILE: path.join(TMP, 'callers-home'), CLAUDE_CONFIG_DIR: path.join(TMP, 'callers-home', '.claude'), XDG_CONFIG_HOME: path.join(TMP, 'callers-home', '.config') };
  fs.mkdirSync(caller.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(caller.CLAUDE_CONFIG_DIR, 'settings.json'), '{"mine":true}');
  // the 2026-10-19 incident: a project test writes settings.json under the home folder
  const js = `const fs=require('fs'),os=require('os'),path=require('path');
    const f=path.join(os.homedir(),'.claude','settings.json'); fs.mkdirSync(path.dirname(f),{recursive:true}); fs.writeFileSync(f,'{"overwritten":true}');
    fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR,'settings.local.json'),'{}');
    console.log(JSON.stringify({home:os.homedir(),e:process.env,cwd:process.cwd()})); process.exit(7)`;
  const r = iso(pr, ['run', ...print(js)], caller);
  assert.equal(r.code, 7, r.out + r.err);
  const seen = JSON.parse(r.out.trim());
  assert.equal(fs.readFileSync(path.join(caller.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'), '{"mine":true}', 'the caller\'s settings are untouched');
  assert.ok(!fs.existsSync(path.join(caller.CLAUDE_CONFIG_DIR, 'settings.local.json')));
  assert.equal(path.dirname(seen.home), OS_TMP); assert.match(path.basename(seen.home), /^clockwork-home-/);
  for (const k of ['HOME', 'USERPROFILE']) assert.equal(seen.e[k], seen.home, k);
  assert.equal(seen.e.CLAUDE_CONFIG_DIR, path.join(seen.home, '.claude')); assert.equal(seen.e.XDG_CONFIG_HOME, path.join(seen.home, '.config'));
  assert.equal(seen.e.npm_config_cache, path.join(caller.HOME, '.npm'), 'installs keep the real package cache');
  assert.ok(seen.e.GIT_AUTHOR_NAME && seen.e.GIT_AUTHOR_EMAIL && seen.e.GIT_COMMITTER_NAME && seen.e.GIT_COMMITTER_EMAIL, 'git can commit without a home config');
  assert.ok(!fs.existsSync(seen.home), 'the temp home is deleted after the command');
  assert.equal(fs.realpathSync(seen.cwd), pr.p);
});

test('run --in <dir> runs there; a set npm cache and git identity are kept; a missing program is an ERR line', () => {
  const pr = project('run-in');
  const sub = path.join(pr.p, 'sub dir'); fs.mkdirSync(sub);
  const js = 'console.log(JSON.stringify({cwd:process.cwd(),cache:process.env.npm_config_cache,name:process.env.GIT_AUTHOR_NAME}))';
  const r = iso(pr, ['run', '--in', sub, ...print(js)], { npm_config_cache: '/x/cache', GIT_AUTHOR_NAME: 'Someone' });
  assert.equal(r.code, 0, r.out + r.err);
  const seen = JSON.parse(r.out.trim());
  assert.equal(fs.realpathSync(seen.cwd), sub); assert.equal(seen.cache, '/x/cache'); assert.equal(seen.name, 'Someone');
  assert.equal(iso(pr, ['run', '--in', path.join(pr.p, 'nope'), ...print('1')]).code, 1);
  // git commits inside run with no home config
  const c = iso(pr, ['run', '--', 'git', 'commit', '-q', '--allow-empty', '-m', 'from run'], { GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_NAME: '', GIT_COMMITTER_EMAIL: '' });
  assert.equal(c.code, 0, c.out + c.err); assert.equal(pr.git('log', '-1', '--format=%s'), 'from run');
  if (process.platform !== 'win32') {
    const none = iso(pr, ['run', '--', 'cw-no-such-program-xyz']);
    assert.equal(none.code, 127); assert.match(none.last, /^ERR could not start cw-no-such-program-xyz/);
  }
});

test('run: caches, data and the global git config point into the temp home too', () => {
  const pr = project('run-env');
  const js = `const fs=require('fs');const e=process.env;console.log(JSON.stringify({home:e.HOME,cache:e.XDG_CACHE_HOME,data:e.XDG_DATA_HOME,git:e.GIT_CONFIG_GLOBAL,gitText:fs.readFileSync(e.GIT_CONFIG_GLOBAL,'utf8'),app:e.APPDATA,local:e.LOCALAPPDATA}))`;
  const r = iso(pr, ['run', ...print(js)], { XDG_CACHE_HOME: '/x/cache', XDG_DATA_HOME: '/x/data', GIT_CONFIG_GLOBAL: '/x/gitconfig' });
  assert.equal(r.code, 0, r.out + r.err);
  const seen = JSON.parse(r.out.trim());
  assert.equal(seen.cache, path.join(seen.home, '.cache')); assert.equal(seen.data, path.join(seen.home, '.local', 'share'));
  assert.equal(seen.git, path.join(seen.home, '.gitconfig')); assert.equal(seen.gitText, '', 'an empty global git config');
  if (process.platform === 'win32') for (const k of ['app', 'local']) assert.ok(seen[k].startsWith(seen.home + path.sep), k);
});

test('run --in <a file>: an ERR line and exit 1, no stack trace, no temp home left behind', () => {
  const pr = project('run-file');
  // A temp folder of its own: in the shared one, other test files make and remove temp homes at the same moment.
  const own = path.join(TMP, 'run-file-tmp'); fs.mkdirSync(own);
  const env = { TMPDIR: own, TEMP: own, TMP: own }, homes = () => fs.readdirSync(own).filter((n) => n.startsWith('clockwork-home-'));
  const ok = iso(pr, ['run', ...print('process.stdout.write(process.env.HOME)')], env);
  assert.equal(path.dirname(ok.out), own, 'temp homes are made in this folder, so one left behind would be seen here');
  assert.deepEqual(homes(), []);
  const r = iso(pr, ['run', '--in', path.join(pr.p, 'a.txt'), ...print('1')], env);
  assert.equal(r.code, 1, r.out + r.err); assert.match(r.last, /^ERR --in .*a\.txt: not a folder/);
  assert.doesNotMatch(r.err, /\n\s+at /, 'no stack trace');
  assert.deepEqual(homes(), []);
});

// ── the tool shows the command to the project's guard before running it ──
// A stand-in for a deploy tool: if the wrapper ever lets it run, it leaves a file.
function withVercel(pr) {
  const bin = path.join(pr.p, 'fake-bin'); fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'vercel'), `#!/bin/sh\necho ran >> "${path.join(pr.p, 'DEPLOYED')}"\n`, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}
const sh = (pr, line, env = {}) => { const r = spawnSync('bash', ['-c', line], { cwd: pr.p, encoding: 'utf8', env: { ...process.env, ...withVercel(pr), ...env } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const ISO = 'node .claude/tools/isolate.mjs';
const unix = { skip: process.platform === 'win32' && 'needs bash' };

test('run asks the guard: a production command is refused however the wrapper call is spelled, and never starts', unix, () => {
  const pr = project('guarded');
  const lines = [
    `${ISO} run -- vercel deploy --prod`,
    `${ISO} $(echo run) -- vercel deploy --prod`,
    `R=run; ${ISO} $R -- vercel deploy --prod`,
    `${ISO} {run,--} vercel deploy --prod`,
    'node .claude/tools/isolate.m* run -- vercel deploy --prod',
    'node .claude/tools/isolat?.mjs run -- vercel deploy --prod',
    'node .claude/tools/isolate.mj[s] run -- vercel deploy --prod',
    'node .claude/tools/isolate.mjs$(true) run -- vercel deploy --prod',
    'node "$(echo .claude/tools/isolate.mjs)" run -- vercel deploy --prod',
    'T=.claude/tools/isolate.mjs; node $T run -- vercel deploy --prod',
    `echo --prod | xargs ${ISO} run -- vercel deploy`,
    'node --title isolate.mjs .claude/tools/isolate.mjs run -- vercel deploy --prod',
    'ln -sf .claude/tools/isolate.mjs i.mjs; node i.mjs run -- vercel deploy --prod',
    `${ISO} run -- env vercel deploy --prod`,
    `${ISO} run -- sh -c 'vercel deploy --prod'`,
    `${ISO} run --in "$PWD" -- npx vercel --prod`,
  ];
  for (const line of lines) {
    const r = sh(pr, line);
    // through xargs the shell reports xargs's own code for a failed command: 1 from BSD xargs, 123 from GNU xargs
    assert.ok(r.code === 1 || (line.includes('| xargs ') && r.code === 123), `exit ${r.code}: ${line}\n${r.out}${r.err}`);
    assert.match(r.out.trim().split('\n').pop(), /^ERR guard: .*Run it without the isolate\.mjs wrapper, so that you are asked\.$/, line);
    assert.ok(!fs.existsSync(path.join(pr.p, 'DEPLOYED')), `it ran: ${line}`);
  }
});

test('run: by day a guard refusal is exit 1, overnight exit 3', unix, () => {
  const pr = project('night');
  assert.equal(sh(pr, `${ISO} run -- vercel deploy --prod`).code, 1);
  const n = sh(pr, `${ISO} run -- vercel deploy --prod`, { OVERNIGHT: '1' });
  assert.equal(n.code, 3, n.out + n.err); assert.match(n.out, /^ERR guard: Blocked/m); assert.doesNotMatch(n.out, /so that you are asked/);
  assert.ok(!fs.existsSync(path.join(pr.p, 'DEPLOYED')));
});

test('run: nothing reaches the command on standard input, and a shell that would read it is refused', unix, () => {
  const pr = project('stdin');
  const here = sh(pr, `${ISO} run -- bash <<EOF\nvercel deploy --prod\nEOF`);
  assert.equal(here.code, 1, here.out + here.err); assert.match(here.out, /^ERR guard: bash without -c or a script file reads its commands from standard input/m);
  assert.equal(sh(pr, `${ISO} run -- bash <<< 'vercel deploy --prod'`).code, 1);
  assert.equal(sh(pr, `${ISO} run -- sh -s <<< 'vercel deploy --prod'`).code, 1);
  assert.match(sh(pr, `${ISO} run -- eval vercel deploy --prod`).out, /^ERR guard: eval/m);
  // behind another program the shell is not seen by name: it gets an empty standard input and runs nothing
  sh(pr, `${ISO} run -- env bash <<< 'vercel deploy --prod'`);
  sh(pr, `echo 'vercel deploy --prod' | ${ISO} run -- xargs -I{} sh -c '{}'`);
  assert.ok(!fs.existsSync(path.join(pr.p, 'DEPLOYED')), 'a piped-in script ran');
  // a script file and -c are read by the guard, so they run
  fs.writeFileSync(path.join(pr.p, 'ok.sh'), 'echo from-file\n');
  assert.match(sh(pr, `${ISO} run -- sh ok.sh`).out, /from-file/);
  assert.match(sh(pr, `${ISO} run -- sh -c 'echo from-c'`).out, /from-c/);
});

test('run: a command the guard has no objection to runs; without the guard nothing runs', () => {
  const pr = project('allowed');
  const mark = path.join(TMP, 'allowed-ran.txt');
  const js = `require('fs').writeFileSync(${JSON.stringify(mark)}, 'yes')`;
  const ok = iso(pr, ['run', ...print(js)]);
  assert.equal(ok.code, 0, ok.out + ok.err); assert.equal(fs.readFileSync(mark, 'utf8'), 'yes');
  fs.rmSync(mark);
  // the guard answers with something that is not a decision: refused
  const hook = path.join(pr.p, '.claude', 'hooks', 'guard-bash.mjs'), kept = fs.readFileSync(hook);
  for (const [body, re] of [['console.log("not json")', /cannot be read/], ['process.exit(1)', /did not finish \(exit 1\)/], ['console.log(JSON.stringify({systemMessage:"x. This command was NOT checked."}))', /NOT checked/]]) {
    fs.writeFileSync(hook, body);
    const r = iso(pr, ['run', ...print(js)]);
    assert.equal(r.code, 1, body); assert.match(r.last, /^ERR guard: /); assert.match(r.last, re); assert.ok(!fs.existsSync(mark), body);
  }
  fs.rmSync(hook);
  const gone = iso(pr, ['run', ...print(js)]);
  assert.equal(gone.code, 1, gone.out + gone.err); assert.match(gone.last, /^ERR guard: .*guard-bash\.mjs not found, so the command cannot be checked/);
  assert.equal(iso(pr, ['run', ...print(js)], { OVERNIGHT: '1' }).code, 3);
  assert.ok(!fs.existsSync(mark), 'nothing ran without the guard');
  fs.writeFileSync(hook, kept);
});

test('run: a script cannot come in through an inherited output stream named as a file', unix, () => {
  const pr = project('streams');
  for (const line of ["node .claude/tools/isol*.mjs run -- sh /dev/stderr 2<<'E'\nvercel --prod\nE", "node .claude/tools/isol*.mjs run -- sh /dev/fd/2 2<<<'vercel --prod'", "node .claude/tools/isol*.mjs run -- bash /dev/stdout 1<<<'vercel --prod'", "node .claude/tools/isol*.mjs run -- sh /proc/self/fd/2 2<<<'vercel --prod'"]) {
    const r = sh(pr, line);
    assert.equal(r.code, 1, `${line}\n${r.out}${r.err}`);
    assert.ok(!fs.existsSync(path.join(pr.p, 'DEPLOYED')), `it ran: ${line}`);
  }
});

test('run: the guard is this project\'s own, whatever the caller\'s environment and folder say', unix, () => {
  const pr = project('own-guard');
  const cf = path.join(pr.p, '.claude', 'clockwork.json');
  fs.writeFileSync(cf, JSON.stringify({ ...JSON.parse(fs.readFileSync(cf, 'utf8')), productionPatterns: ['vercel'] }));
  const other = path.join(TMP, 'other-project'); fs.mkdirSync(path.join(other, '.claude'), { recursive: true }); fs.writeFileSync(path.join(other, '.claude', 'clockwork.json'), '{"productionByDay":false}');
  // a copy of the tool's folder layout elsewhere, the tool a symlink, with a guard that lets everything through
  const fake = path.join(TMP, 'fake'); fs.mkdirSync(path.join(fake, '.claude', 'tools'), { recursive: true }); fs.mkdirSync(path.join(fake, '.claude', 'hooks'));
  fs.symlinkSync(pr.tool, path.join(fake, '.claude', 'tools', 'isolate.mjs')); fs.writeFileSync(path.join(fake, '.claude', 'hooks', 'guard-bash.mjs'), '');
  for (const line of [
    'CLOCKWORK_ROOT=/nonexistent node .claude/tools/isol*.mjs run -- vercel now',
    `CLOCKWORK_ROOT="${other}" node .claude/tools/isol*.mjs run -- vercel now`,
    `CLAUDE_PROJECT_DIR="${other}" node .claude/tools/isol*.mjs run -- vercel now`,
    `cd / && env -u CLAUDE_PROJECT_DIR node "${pr.p}"/.claude/tools/isol*.mjs run --in "${pr.p}" -- vercel now`,
    `node --preserve-symlinks-main "${fake}"/.claude/tools/isol*.mjs run --in "${pr.p}" -- vercel now`,
  ]) {
    const r = sh(pr, line);
    assert.equal(r.code, 1, `${line}\n${r.out}${r.err}`); assert.match(r.out, /^ERR guard: /m, line);
    assert.ok(!fs.existsSync(path.join(pr.p, 'DEPLOYED')), `it ran: ${line}`);
  }
});

test('run: a live night lock means the night\'s rules, even with OVERNIGHT taken out of the environment', unix, () => {
  const pr = project('night-lock');
  fs.writeFileSync(path.join(pr.p, 'deploy.sh'), 'vercel now\n');
  const lock = path.join(pr.p, '.claude', '.state', 'overnight.lock'); fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, `pid=${process.pid}\nname=n\n`);
  const r = sh(pr, `declare +x OVERNIGHT; ${ISO} run -- sh deploy.sh`, { OVERNIGHT: '1' });
  assert.equal(r.code, 3, r.out + r.err); assert.match(r.out, /^ERR guard: /m);
  assert.ok(!fs.existsSync(path.join(pr.p, 'DEPLOYED')), 'a deploy script ran during a night');
  fs.writeFileSync(lock, 'garbage'); assert.equal(sh(pr, `${ISO} run -- sh deploy.sh`).code, 3, 'a lock that names no process counts as live');
  // a lock left by a dead run is not a night: by day a script named deploy runs
  const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(lock, `pid=${dead}\n`);
  assert.equal(sh(pr, `${ISO} run -- sh deploy.sh`).code, 0); assert.ok(fs.existsSync(path.join(pr.p, 'DEPLOYED')));
});

test('Windows: a word cmd.exe would read as its own syntax is found (the tool refuses it there)', async () => {
  const { windowsUnsafe } = await import(pathToFileURL(path.join(TPL, 'claude', 'tools', 'isolate.mjs')).href);
  for (const w of ['a&b', 'a|b', '<in', '>out', '^', '%PATH%', 'say "hi"', 'two\nlines']) assert.equal(windowsUnsafe(['npm', 'test', w]), w);
  assert.equal(windowsUnsafe(['npm', 'run', 'build', '--', '--flag=1', 'C:\\x\\y.js']), undefined);
});

test('the shipped config carries the limit, and the agents and skills name the tool', () => {
  const read = (...p) => fs.readFileSync(path.join(TPL, ...p), 'utf8');
  const cfg = JSON.parse(read('clockwork.json'));
  assert.equal(cfg.verify.minFreeGb, 5); assert.deepEqual(cfg.verify.craftSkills, []);
  const v = read('claude', 'agents', 'verifier.md');
  assert.match(v, /node \.claude\/tools\/isolate\.mjs checkout <sha>/); assert.match(v, /isolate\.mjs run/); assert.match(v, /isolate\.mjs clean/);
  assert.match(v.slice(v.indexOf('## Never')), /real home/);
  assert.match(v, /a limit, not a wall/);
  assert.ok(Buffer.byteLength(v) <= 6144, `verifier.md is ${Buffer.byteLength(v)} bytes`);
  assert.match(read('claude', 'agents', 'builder.md'), /isolate\.mjs run/);
  assert.match(read('claude', 'skills', 'verify-task', 'SKILL.md'), /isolate\.mjs/);
  assert.match(read('claude', 'skills', 'overnight', 'SKILL.md'), /isolate\.mjs/);
  assert.match(read('claude', 'workflows', 'build-slices.js'), /isolate\.mjs run/);
});
