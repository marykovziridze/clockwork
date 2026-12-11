import './home.mjs';
// Fix 23 (cross-check B-2, B-6, B-9 to B-14, B-16): registry.mjs hardening. Each test failed on the code before the
// fix (the reviewers' scripts, re-run: scratchpad g5/b23.sh). Offline. Run: node --test test/registry-hardening.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const TOOL = path.join(KIT, 'templates', 'claude', 'tools', 'registry.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw hardening ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const ENV = Object.assign({}, process.env, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
for (const k of ['CLOCKWORK_ROOT', 'CLOCKWORK_REGISTRY_FAULT', 'CLOCKWORK_LOCK_TIMEOUT_MS', 'CLAUDE_PROJECT_DIR', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete ENV[k];
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let n = 0;
function project(rows = ['| T-1 | first | ⬜ OPEN |', '| T-2 | second | ⬜ OPEN |'], counter = 'T-3') {
  const root = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(root, '.claude', 'tools'), { recursive: true });
  fs.copyFileSync(TOOL, path.join(root, '.claude', 'tools', 'registry.mjs'));
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: \`${counter}\`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n${rows.join('\n')}\n`);
  fs.writeFileSync(path.join(root, '.claude', 'FACTS.md'), '# FACTS\nx\n**Last updated:** 2026-09-01\n\n## Facts\n| Fact | Value | As of | Source |\n|---|---|---|---|\n| Launch date | | | |\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '.claude/.state/\n.claude/worktrees/\n');
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '.'); git(root, 'commit', '-qm', 'init');
  return root;
}
const run = (cwd, args, env = {}) => { const r = spawnSync(process.execPath, [TOOL, ...args], { cwd, env: Object.assign({}, ENV, env), encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr, last: r.stdout.trim().split('\n').pop() }; };
const tasks = (root) => fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8');
const rowOf = (root, id) => tasks(root).split('\n').find((l) => l.startsWith(`| ${id} |`));

test('Fix 23 (B-2): line --replace never replaces a row with an ID, a table header or its separator; a blank FACTS row still fills', () => {
  const root = project();
  const before = tasks(root);
  let r = run(root, ['line', 'TASKS.md', '--section', '## Open', '--replace', '| T-2 | second | ⬜ OPEN |', '--text', '| note | | |']);
  assert.equal(r.code, 1); assert.match(r.last, /names the row of T-2: a row with an ID is changed only with append or status/);
  r = run(root, ['line', 'TASKS.md', '--section', '## Open', '--replace', '| ID | Task | Status |', '--text', '| a | b |']);
  assert.equal(r.code, 1); assert.match(r.last, /table header or its separator/);
  r = run(root, ['line', 'TASKS.md', '--section', '## Open', '--replace', '|---|---|---|', '--text', '| a | b |']);
  assert.equal(r.code, 1); assert.match(r.last, /table header or its separator/);
  assert.equal(tasks(root), before, 'nothing written');
  r = run(root, ['line', 'FACTS.md', '--section', '## Facts', '--replace', '| Launch date | | | |', '--text', '| Launch date | 2026-12-01 | 2026-11-17 | call |']);
  assert.equal(r.code, 0, r.out);
});

// Changed by the Fix 23 follow-up (N-12): "however old" became "for up to 10 minutes"; a reused PID is caught.
test('Fix 23 (B-9): a lock whose holder is alive on this machine is not broken (5 minutes old)', () => {
  const root = project();
  const lock = path.join(root, '.claude', '.state', 'locks', 'registry.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'live', cmd: 'rotate TASKS.md', since: 'x' }));
  const t = new Date(Date.now() - 300_000); fs.utimesSync(path.join(lock, 'owner.json'), t, t); fs.utimesSync(lock, t, t); // 5 min: older than 60 s, younger than 10 min
  const before = tasks(root);
  const r = run(root, ['mint', 'T', '--title', 'x', '--cells', 'a|preview|b'], { CLOCKWORK_LOCK_TIMEOUT_MS: '400' });
  assert.equal(r.code, 4, r.out); assert.match(r.last, /registry lock busy .*held by PID \d+ \(rotate TASKS\.md\)/); assert.doesNotMatch(r.out, /broke/);
  assert.equal(tasks(root), before);
});

test('Fix 23 (B-10): compact keeps open work in the row, so rotate still holds the row back', () => {
  const root = project([`| T-1 | a | ✅ VERIFIED reports/T-1-verify-abc1234.md · ${'note '.repeat(30).trim()} · awaiting the user's look on mobile · ${'more '.repeat(30).trim()} |`]);
  const held = (r) => /held back .*T-1/.test(r.out) && !/to archive: T-1/.test(r.out);
  assert.ok(held(run(root, ['rotate', 'TASKS.md', '--keep-recent', '0', '--dry-run'])));
  const c = run(root, ['compact', 'T-1']);
  assert.equal(c.code, 0, c.out);
  assert.match(rowOf(root, 'T-1'), /awaiting the user's look on mobile/);
  assert.ok(held(run(root, ['rotate', 'TASKS.md', '--keep-recent', '0', '--dry-run'])), 'still held back after compact');
});

test('Fix 23 (B-12): a title that mentions "→ archived" is an ordinary row; a real rotate stub is still a pointer', () => {
  const root = project(['| T-1 | Move 2019 news → archived section | 🔧 BUILT |', '| T-2 | → archived 2026-10-01 (TASKS-ARCHIVE.md) | ✅ VERIFIED |']);
  assert.equal(run(root, ['append', 'T-1', '--text', 'note']).last, 'OK T-1');
  const r = run(root, ['append', 'T-2', '--text', 'note']);
  assert.equal(r.code, 1); assert.match(r.last, /only a pointer, archive stub/);
});

test('Fix 23 (B-13): a write whose rename fails leaves no temp file behind', { skip: process.platform !== 'darwin' && 'needs chflags (macOS) to make the rename fail' }, () => {
  const root = project();
  const f = path.join(root, '.claude', 'TASKS.md');
  execFileSync('chflags', ['uchg', f]);
  try {
    const r = run(root, ['append', 'T-1', '--text', 'note']);
    assert.notEqual(r.code, 0);
  } finally { execFileSync('chflags', ['nouchg', f]); }
  assert.deepEqual(fs.readdirSync(path.join(root, '.claude')).filter((x) => x.includes('.tmp-')), []);
});

test('Fix 23 (B-14): a rotation stopped between its two writes is repaired by the next rotate', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED reports/T-1-verify-abc1234.md |', '| T-2 | two | ⬜ OPEN |']);
  const live = path.join(root, '.claude', 'TASKS.md'), orig = fs.readFileSync(live, 'utf8');
  assert.equal(run(root, ['rotate', 'TASKS.md', '--keep-recent', '0']).last, 'OK rotate 1 rows');
  fs.writeFileSync(live, orig); // the live write "never happened": the row is in both files
  const arch = fs.readFileSync(path.join(root, '.claude', 'TASKS-ARCHIVE.md'), 'utf8');
  const r = run(root, ['rotate', 'TASKS.md', '--keep-recent', '0']);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /repair: T-1 already in TASKS-ARCHIVE\.md word for word/); assert.equal(r.last, 'OK rotate 0 rows, 1 repaired');
  assert.match(rowOf(root, 'T-1'), /^\| T-1 \| → archived \d{4}-\d\d-\d\d \(TASKS-ARCHIVE\.md\) \| ✅ VERIFIED \|$/);
  assert.equal(fs.readFileSync(path.join(root, '.claude', 'TASKS-ARCHIVE.md'), 'utf8'), arch, 'the archive is not written twice');
  assert.equal(run(root, ['check']).code, 0);
});

test('Fix 23 (B-6): a write the OS refuses says what to do (sandbox allowWrite), not a stack trace', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'chmod does not stop this user here' }, () => {
  const root = project();
  fs.chmodSync(path.join(root, '.claude'), 0o555);
  let r;
  try { r = run(root, ['mint', 'T', '--title', 'x', '--cells', 'a|preview|b']); } finally { fs.chmodSync(path.join(root, '.claude'), 0o755); }
  assert.equal(r.code, 1, r.out);
  assert.match(r.last, /^ERR EACCES: .* could not be written .*sandbox.*"allowWrite": \[/);
  assert.doesNotMatch(r.out, /ERR crash|at .*registry\.mjs:\d+/);
});

test('Fix 23 (B-11): the over-budget hint from a linked worktree has no `cd` into the main checkout, and works pasted there', () => {
  const root = project([`| T-1 | a | 🔧 BUILT seg1 · ${'x'.repeat(1400)} |`]);
  const wt = path.join(root, '.claude', 'worktrees', 'w1');
  git(root, 'worktree', 'add', '-q', '-b', 'w1', wt);
  let r = run(wt, ['append', 'T-1', '--text', 'y'.repeat(200)]);
  assert.equal(r.code, 1, r.out);
  const cmd = /`([^`]+)`/.exec(r.last)[1];
  assert.doesNotMatch(cmd, /^cd /); assert.match(cmd, /^node '.+registry\.mjs' compact T-1/);
  const p = spawnSync('/bin/sh', ['-c', cmd], { cwd: wt, env: ENV, encoding: 'utf8' });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  r = run(root, ['append', 'T-1', '--text', 'z'.repeat(1500)]);
  assert.equal(r.code, 1);
});

test('Fix 23 (B-16): the doctor runs git with GIT_OPTIONAL_LOCKS=0', () => {
  const src = fs.readFileSync(path.join(KIT, 'templates', 'claude', 'hooks', 'clockwork-doctor.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('function git(dir, args)'), src.indexOf('function git(dir, args)') + 600);
  assert.match(fn, /GIT_OPTIONAL_LOCKS: '0'/);
});

test('Fix 23 follow-up (N-12): a left-over lock whose PID was reused is broken (started after the lock, or older than 10 min); a busy lock names the way out', () => {
  const root = project();
  const lock = path.join(root, '.claude', '.state', 'locks', 'registry.lock');
  const plant = (pid, since, ageS = 0) => {
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid, host: os.hostname(), token: `t${pid}`, cmd: 'mint', since }));
    if (ageS) { const t = new Date(Date.now() - ageS * 1000); fs.utimesSync(path.join(lock, 'owner.json'), t, t); fs.utimesSync(lock, t, t); }
  };
  plant(1, 'x', 2 * 86400);
  let r = run(root, ['mint', 'T', '--title', 'a']);
  assert.equal(r.code, 0, r.out); assert.match(r.out, /broke stale registry lock .*PID 1 is running but the lock is \d+ min old/);
  if (process.platform !== 'win32') {
    plant(process.pid, new Date(Date.now() - 86400_000).toISOString());
    r = run(root, ['mint', 'T', '--title', 'b']);
    assert.equal(r.code, 0, r.out); assert.match(r.out, /was started after the lock was taken/);
  }
  plant(process.pid, new Date(Date.now() + 1000).toISOString());
  r = run(root, ['mint', 'T', '--title', 'c'], { CLOCKWORK_LOCK_TIMEOUT_MS: '300' });
  assert.equal(r.code, 4); assert.match(r.last, /If no registry command is running .*delete that folder and run this again/);
  fs.rmSync(lock, { recursive: true });
});

test('Fix 23 follow-up (N-11): rotate works on a CRLF registry and keeps CRLF', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED reports/T-1-verify-abc1234.md |', '| T-2 | two | ⬜ OPEN |']);
  const live = path.join(root, '.claude', 'TASKS.md');
  fs.writeFileSync(live, fs.readFileSync(live, 'utf8').replace(/\r?\n/g, '\r\n'));
  const r = run(root, ['rotate', 'TASKS.md', '--keep-recent', '0']);
  assert.equal(r.code, 0, r.out); assert.equal(r.last, 'OK rotate 1 rows');
  const text = fs.readFileSync(live, 'utf8');
  assert.match(text, /^\| T-1 \| → archived \d{4}-\d\d-\d\d \(TASKS-ARCHIVE\.md\) \| ✅ VERIFIED \|\r$/m);
  assert.doesNotMatch(text.replace(/\r\n/g, ''), /\n/, 'only CRLF line endings');
  assert.equal(run(root, ['check']).code, 0);
});

test('Fix 23 follow-up (B-12): a title that starts with "→ archived" is still a row', () => {
  const root = project(['| T-1 | → archived pages get a redirect | 🔧 BUILT |']);
  assert.equal(run(root, ['append', 'T-1', '--text', 'note']).last, 'OK T-1');
});

test('Fix 23 follow-up (N-5): an ID quoted inside a row\'s title is not a used ID for the doctor', () => {
  const root = project(['| T-1 | Footer copy says: \\| T-98 \\| forged \\| | ⬜ OPEN |'], 'T-2');
  fs.mkdirSync(path.join(root, '.claude', 'hooks'), { recursive: true });
  fs.copyFileSync(path.join(KIT, 'templates', 'claude', 'hooks', 'clockwork-doctor.mjs'), path.join(root, '.claude', 'hooks', 'clockwork-doctor.mjs'));
  const d = spawnSync(process.execPath, [path.join(root, '.claude', 'hooks', 'clockwork-doctor.mjs'), '--report'], { cwd: root, env: Object.assign({}, ENV, { CLOCKWORK_ROOT: root }), encoding: 'utf8' });
  assert.doesNotMatch(d.stdout, /T-98 is already used/, d.stdout);
  // control: a real row beyond the counter is still caught
  fs.appendFileSync(path.join(root, '.claude', 'TASKS.md'), '| T-5 | real | ⬜ OPEN |\n');
  const d2 = spawnSync(process.execPath, [path.join(root, '.claude', 'hooks', 'clockwork-doctor.mjs'), '--report'], { cwd: root, env: Object.assign({}, ENV, { CLOCKWORK_ROOT: root }), encoding: 'utf8' });
  assert.match(d2.stdout, /T-5 is already used/);
});
