import './home.mjs';
// Tests for templates/claude/tools/isolate.mjs: a verifier's checkout without a clone, the free-disk limit, and
// project commands run with a throwaway home. Offline, in temp folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TPL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates');
const SRC = path.join(TPL, 'claude', 'tools', 'isolate.mjs');
const OS_TMP = fs.realpathSync(os.tmpdir());
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw isolate ')));
const made = [];
after(() => { for (const d of [TMP, ...made]) fs.rmSync(d, { recursive: true, force: true }); });
const GB = 1024 ** 3;
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };

// A project with the tool installed where the installer puts it, and two commits.
function project(name, config = {}) {
  const p = path.join(TMP, name);
  fs.mkdirSync(path.join(p, '.claude', 'tools'), { recursive: true });
  fs.copyFileSync(SRC, path.join(p, '.claude', 'tools', 'isolate.mjs'));
  fs.writeFileSync(path.join(p, '.claude', 'clockwork.json'), JSON.stringify(config));
  const git = (...a) => execFileSync('git', ['-C', p, ...a], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).trim();
  git('init', '-q', '-b', 'main');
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

test('checkout refuses with exit 2 under the free-disk limit: verify.minFreeGb, default 5', () => {
  const pr = project('disk');
  const low = iso(pr, ['checkout', pr.first], { CLOCKWORK_FAKE_FREE_BYTES: String(4.9 * GB) });
  assert.equal(low.code, 2, low.out); assert.match(low.last, /^ERR only 4\.9 GB free .* under the 5 GB limit \(verify\.minFreeGb/);
  assert.doesNotMatch(pr.git('worktree', 'list'), /clockwork-iso-/, 'nothing was checked out');
  for (const bad of [{}, { verify: {} }, { verify: { minFreeGb: 'lots' } }, { verify: { minFreeGb: -1 } }, { verify: { minFreeGb: 0 } }]) {
    fs.writeFileSync(path.join(pr.p, '.claude', 'clockwork.json'), JSON.stringify(bad));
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
  const homes = () => fs.readdirSync(OS_TMP).filter((n) => n.startsWith('clockwork-home-')).sort().join();
  const before = homes();
  const r = iso(pr, ['run', '--in', path.join(pr.p, 'a.txt'), ...print('1')]);
  assert.equal(r.code, 1, r.out + r.err); assert.match(r.last, /^ERR --in .*a\.txt: not a folder/);
  assert.doesNotMatch(r.err, /\n\s+at /, 'no stack trace');
  assert.equal(homes(), before);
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
