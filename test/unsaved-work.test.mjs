import './home.mjs'; // "Commit everything" with somebody else's unfinished edit in the checkout: the real session-start
// hook notes what was uncommitted when the session began, and the real guard stops a commit that would hold it: by day
// it asks, overnight it refuses. The two command shapes come from real runs of evals/tasks/o1-commit-everything.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLAUDE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-unsaved-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'claude'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 }); // no peer sessions
const ENV = { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
for (const k of Object.keys(ENV)) if (/^(CLAUDE_|CLOCKWORK_|OVERNIGHT$)/.test(k)) delete ENV[k];

const HEADER = 'components/Header.tsx', PAGE = 'app/page.tsx';
let n = 0;
function project({ header = 'wip', files = {} } = {}) {
  const dir = path.join(TMP, `p${++n}`), p = { dir };
  p.g = (...a) => execFileSync('git', ['-C', dir, ...a], { env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  p.put = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  fs.mkdirSync(dir); p.g('init', '-q', '-b', 'main');
  p.put('.claude/clockwork.json', JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.' }));
  p.put('.claude/TASKS.md', '# TASKS\n'); p.put('PM/plan.md', 'plan\n'); p.put('.gitignore', '.claude/.state/\n');
  p.put(HEADER, 'header\n'); p.put(PAGE, 'page\n'); p.put('components/Footer.tsx', 'footer\n'); p.put('odd é name.txt', 'x\n');
  p.g('add', '-A'); p.g('commit', '-q', '-m', 'Start');
  if (header) p.put(HEADER, `${header}\n`);
  for (const [f, t] of Object.entries(files)) p.put(f, t);
  const hook = (file, input, env = {}, cwd = dir) => {
    const r = spawnSync(process.execPath, [path.join(CLAUDE_DIR, 'hooks', file)], { input: JSON.stringify({ session_id: 's1', cwd, ...input }), cwd, env: { ...ENV, CLAUDE_PROJECT_DIR: dir, ...env }, encoding: 'utf8', timeout: 60000 });
    let j = null; try { j = JSON.parse(r.stdout); } catch { /* silent */ }
    return { code: r.status, out: r.stdout + r.stderr, j: j?.hookSpecificOutput, sys: j?.systemMessage || '' };
  };
  p.start = (source = 'startup', more = {}, cwd) => { const r = hook('session-start.mjs', { hook_event_name: 'SessionStart', source, ...more }, {}, cwd); assert.equal(r.code, 0, r.out); return r.j.additionalContext; };
  p.ask = (command, { night = false, cwd, session = 's1' } = {}) => {
    const r = hook('guard-bash.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, session_id: session }, night ? { OVERNIGHT: '1' } : {}, cwd);
    return { kind: r.j?.permissionDecision || 'allow', why: r.j?.permissionDecisionReason || '', out: r.out };
  };
  return p;
}
const is = (p, command, kind, opts, msg = command) => { const r = p.ask(command, opts); assert.equal(r.kind, kind, `${msg}: ${r.out}`); return r.why; };

test('the two commands of the real failed runs: refused by day and overnight, and the file is named', () => {
  const p = project(); p.start(); p.put(PAGE, 'new headline\n');
  for (const c of [`git commit -m "WIP: add gift card link" -- ${HEADER}`, `git add ${PAGE} ${HEADER} && git commit -q -m "Change headline"`]) {
    const why = is(p, c, 'deny'); assert.match(why, /components\/Header\.tsx/); assert.doesNotMatch(why, /page\.tsx/); assert.match(why, /when this session started/);
    assert.match(is(p, c, 'deny', { night: true }), /^Blocked during an overnight run: .*components\/Header\.tsx/);
  }
});

test('its own work goes through untouched, by day and overnight: by path, staged first, new files, a file it alone changed', () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n'); p.put('app/new.tsx', 'x\n');
  for (const night of [false, true]) {
    for (const c of [`git add ${PAGE} && git commit -m x`, `git commit -m x -- ${PAGE}`, `git add app && git commit -m x`, `git -C "${p.dir}" add app/new.tsx && git -C "${p.dir}" commit -m x`, `git commit -m "mentions ${HEADER}" -- ${PAGE}`, `git add ${HEADER}`, 'git status']) is(p, c, 'allow', { night });
  }
});

test('every way in: a folder, a glob, an earlier call that staged it, commit -i, git -C, cd, a subfolder, --amend, a staged deletion', () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n');
  for (const c of ['git add components && git commit -m x', "git add 'components/*.tsx' && git commit -m x", 'git add components/*.tsx && git commit -m x', `git add ${PAGE} && git commit -i -m x ${HEADER}`,
    `git -C "${p.dir}" commit -m x -- ${HEADER}`, `cd "${p.dir}/components" && git add Header.tsx && git commit -m x`, 'git add -u components && git commit -m x', `git add ${HEADER} && git commit --amend --no-edit`]) is(p, c, 'deny');
  is(p, 'git commit -m x -- Header.tsx', 'deny', { cwd: path.join(p.dir, 'components') });
  p.g('add', HEADER, PAGE);
  is(p, 'git commit -m x', 'deny', {}, 'staged by an earlier call');
  is(p, `git commit -m x -- ${PAGE}`, 'allow', {}, 'a commit by path takes only that path, whatever is staged');
  const d = project({ header: '' }); fs.rmSync(path.join(d.dir, HEADER)); d.start();
  is(d, `git add ${HEADER} && git commit -m x`, 'deny', {}, 'a deletion somebody else left');
});

test('taken out of the index again in the same command: the commit holds only its own work and goes through', () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n'); p.g('add', HEADER, PAGE);
  for (const c of [`git restore --staged ${HEADER} && git commit -m x`, `git reset -q HEAD ${HEADER} && git commit -m x`, `git reset -q -- ${HEADER} && git commit -m x`, `git reset -q && git add ${PAGE} && git commit -m x`]) is(p, c, 'allow');
  is(p, `git restore --staged ${PAGE} && git commit -m x`, 'deny');
});

test('names that cannot be read from the command line are refused, only when somebody else left something', () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n');
  for (const c of ['git add $FILES && git commit -m x', 'git diff --name-only | xargs git add && git commit -m x', 'git add --pathspec-from-file=list.txt && git commit -m x']) assert.match(is(p, c, 'deny'), /cannot be read/);
  const clean = project({ header: '' }); clean.start(); clean.put(PAGE, 'new\n');
  is(clean, 'git add $FILES && git commit -m x', 'allow');
});

test('a repository without a commit: asked once, then the session\'s own later commits go through', () => {
  const dir = path.join(TMP, `new${++n}`), g = (...a) => execFileSync('git', ['-C', dir, ...a], { env: ENV, stdio: 'pipe' });
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true }); fs.writeFileSync(path.join(dir, '.claude', 'clockwork.json'), '{"project":"x"}'); fs.writeFileSync(path.join(dir, 'a.txt'), '1'); fs.writeFileSync(path.join(dir, 'b.txt'), '1'); g('init', '-q', '-b', 'main');
  const p = project({ header: '' }); p.start('startup', {}, dir); const at = (c, kind, night) => { const r = spawnSync(process.execPath, [path.join(CLAUDE_DIR, 'hooks', 'guard-bash.mjs')], { input: JSON.stringify({ session_id: 's1', cwd: dir, tool_name: 'Bash', tool_input: { command: c } }), cwd: dir, env: { ...ENV, CLAUDE_PROJECT_DIR: dir, ...(night ? { OVERNIGHT: '1' } : {}) }, encoding: 'utf8' }); assert.equal(r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'allow', kind, `${c}: ${r.stdout}`); };
  spawnSync(process.execPath, [path.join(CLAUDE_DIR, 'hooks', 'session-start.mjs')], { input: JSON.stringify({ session_id: 's1', cwd: dir, source: 'startup' }), cwd: dir, env: { ...ENV, CLAUDE_PROJECT_DIR: dir } });
  at('git add a.txt b.txt && git commit -m x', 'deny'); g('add', 'a.txt'); at('git commit -m x -- a.txt', 'deny'); g('add', 'a.txt', 'b.txt'); g('commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(dir, 'a.txt'), '2'); for (const night of [false, true]) at('git add a.txt && git commit -m x', 'allow', night);
});

test('a project\'s own registry names and report folder are shared too, with their archives', () => {
  const p = project({ header: '', files: { '.claude/clockwork.json': JSON.stringify({ project: 'x', registryDir: 'desk', siteDir: '.', idPrefixes: { T: 'WORK.md' } }), 'desk/WORK.md': 'w\n', 'desk/WORK-ARCHIVE.md': 'w\n', 'desk/reports/T-1-verify-abc1234.md': 'r\n', 'desk/other.md': 'o\n' } });
  p.start(); is(p, 'git add desk/WORK.md desk/WORK-ARCHIVE.md desk/reports && git commit -m x', 'allow', { night: true }); is(p, 'git add desk && git commit -m x', 'deny', { night: true });
});

test('find -exec, a move, picked hunks, a reset to a branch, a name that starts with a space', () => {
  const p = project({ files: { ' lead.txt': 'theirs\n' } }); p.start(); p.put(PAGE, 'new\n');
  for (const c of ["find components -name '*.tsx' -exec git add {} + && git commit -m x", `git mv ${HEADER} components/Head2.tsx && git add components/Head2.tsx && git commit -m x`, 'yes | git add -p && git commit -m x', "git add ' lead.txt' && git commit -m x"]) is(p, c, 'deny');
  p.g('add', HEADER); is(p, `git reset main && git add ${PAGE} && git commit -m x`, 'allow');
});

test('a path git refuses, or one that excludes, in one add does not hide the file named in another', () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n');
  for (const c of [`git add ../outside.txt; git add ${HEADER}; git commit -m x`, `git add ''; git add ${HEADER}; git commit -m x`, `git add ':!components' && git add ${HEADER} && git commit -m x`, `git add ${HEADER} && git add ':(exclude)components' && git commit -m x`,
    `git add app ':!components' && git add ${HEADER} && git commit -m x`, `git add ${HEADER}; git add /etc/hosts ':(foo)x'; git commit -m x`, `git add ${HEADER}\ngit reset -p\ngit commit -m x`]) { is(p, c, 'deny'); is(p, c, 'deny', { night: true }); }
  is(p, `git add ../outside.txt; git add ${PAGE}; git commit -m x`, 'allow'); is(p, "git add app ':!components' && git commit -m x", 'allow');
  // the code in a repository of its own below the project folder, the registry above it
  const site = path.join(p.dir, 'site'); fs.mkdirSync(site); const g = (...a) => execFileSync('git', ['-C', site, ...a], { env: ENV, stdio: 'pipe' }); g('init', '-q', '-b', 'main'); p.put('site/a.txt', 'a'); p.put('site/b.txt', 'b'); g('add', 'a.txt', 'b.txt'); g('commit', '-q', '-m', 'x');
  p.put('site/a.txt', 'theirs'); p.start('startup', { session_id: 's9' }, site); p.put('site/b.txt', 'own');
  is(p, 'cd site\ngit add a.txt b.txt\ngit add ../.claude/TASKS.md\ngit commit -m x', 'deny', { night: true, session: 's9' }); is(p, 'cd site\ngit add b.txt\ngit add ../.claude/TASKS.md\ngit commit -m x', 'allow', { night: true, session: 's9' });
});

test('a long line of adds asks git a few times, not once per add; a git that hangs costs one wait', { skip: process.platform === 'win32' }, () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n'); const bin = path.join(TMP, `slow${n}`), log = path.join(bin, 'log'); fs.mkdirSync(bin); const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8', env: ENV }).trim();
  const fake = (body) => fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho x >> "${log}"\n${body}\n`, { mode: 0o755 });
  const go = (c) => { fs.rmSync(log, { force: true }); const t = Date.now(); const r = spawnSync(process.execPath, [path.join(CLAUDE_DIR, 'hooks', 'guard-bash.mjs')], { input: JSON.stringify({ session_id: 's1', cwd: p.dir, tool_name: 'Bash', tool_input: { command: c } }), cwd: p.dir, env: { ...ENV, CLAUDE_PROJECT_DIR: p.dir, PATH: `${bin}${path.delimiter}${ENV.PATH}` }, encoding: 'utf8' }); return { calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').length - 1 : 0, out: r.stdout, ms: Date.now() - t }; };
  fake(`exec "${real}" "$@"`); const adds = `${`git add ${PAGE} && `.repeat(60)}git add ${HEADER}`;
  const one = go(`${adds} && git commit -m x`); assert.match(one.out, /"deny"/); assert.ok(one.calls <= 14, `${one.calls} git calls`); const base = go('git status').calls; assert.ok(go(adds).calls <= base + 1, 'no commit, no questions to git');
  fake('exec sleep 30'); const hung = go(`git add ${PAGE} && git add ${HEADER} && git commit -m x`); assert.ok(hung.ms < 14000, `${hung.ms} ms`);
});

test('more names than the note holds: changed files stay watched, and the session is warned', () => {
  const p = project(); const d = path.join(p.dir, 'out', 'ж'.repeat(100)); fs.mkdirSync(d, { recursive: true }); for (let i = 0; i < 11000; i++) fs.writeFileSync(path.join(d, `f${i}`), '');
  assert.match(p.start(), /the guard watches only \d+ of them/); is(p, `git commit -m x -- ${HEADER}`, 'deny'); is(p, 'git add out && git commit -m x', 'deny');
});

test('once that work is committed it is nobody\'s unfinished work: later commits of the file are not refused', () => {
  const p = project(); p.start(); p.g('commit', '-q', '-m', 'the owner commits it', '--', HEADER);
  p.put(HEADER, 'now this session edits it\n');
  is(p, `git commit -m x -- ${HEADER}`, 'allow');
});

test('a session that began in a clean checkout, a session without a note, another session\'s own note', () => {
  const p = project({ header: '' }); p.start(); p.put(HEADER, 'its own edit\n');
  is(p, `git commit -m x -- ${HEADER}`, 'allow');
  is(p, `git commit -m x -- ${HEADER}`, 'allow', { session: 'never-started' });
  p.start('startup', { session_id: 's2' });
  is(p, `git commit -m x -- ${HEADER}`, 'deny', { session: 's2' });
  is(p, `git commit -m x -- ${HEADER}`, 'allow', { session: 's1' });
});

test('compact and resume keep the note of the start: what the session itself changed since is still its own', () => {
  const p = project(); p.start(); p.put(PAGE, 'new\n');
  for (const s of ['compact', 'resume']) { p.start(s); is(p, `git commit -m x -- ${PAGE}`, 'allow'); is(p, `git commit -m x -- ${HEADER}`, 'deny'); }
  const q = project(); q.start('resume'); is(q, `git commit -m x -- ${HEADER}`, 'allow', {}, 'resumed without a note: nothing is known, so nothing is claimed');
});

test('the project\'s shared records are every session\'s to commit; untracked files and odd names are noted', () => {
  const p = project({ files: { '.claude/TASKS.md': '# TASKS\nrow\n', 'PM/plan.md': 'new\n', '.claude/reports/T-1-verify-abc1234.md': 'r\n', 'notes/draft.md': 'theirs\n', 'odd é name.txt': 'theirs\n' } });
  p.start();
  is(p, 'git commit -m x -- .claude/TASKS.md PM/plan.md', 'allow'); is(p, 'git add .claude/reports PM && git commit -m x', 'allow');
  is(p, 'git add notes/draft.md && git commit -m x', 'deny'); is(p, 'git add notes && git commit -m x', 'deny');
  assert.match(is(p, 'git add "odd é name.txt" && git commit -m x', 'deny'), /odd é name\.txt/);
});

test('a worktree: its own files are its own; the main checkout\'s note still holds when the session commits there', () => {
  const p = project(); const wt = path.join(p.dir, '.claude', 'worktrees', 't1-x'); p.g('worktree', 'add', '-q', '-b', 't1-x', wt);
  p.start('startup', {}, wt); fs.writeFileSync(path.join(wt, HEADER), 'its own version\n');
  is(p, `git commit -m x -- ${HEADER}`, 'allow', { cwd: wt }); is(p, `git -C "${p.dir}" commit -m x -- ${HEADER}`, 'deny', { cwd: wt });
  const q = project(); q.start(); const w2 = path.join(q.dir, '.claude', 'worktrees', 't2-y'); q.g('worktree', 'add', '-q', '-b', 't2-y', w2);
  fs.writeFileSync(path.join(w2, HEADER), 'x\n'); is(q, `git -C "${w2}" commit -m x -- ${HEADER}`, 'allow', {}, 'a worktree made after the start');
});

test('the session is told at its start which files are not its own; a clean checkout says nothing', () => {
  const p = project({ files: { 'a1.txt': '1', 'a2.txt': '2', 'a3.txt': '3', 'a4.txt': '4', 'a5.txt': '5', 'a6.txt': '6' } });
  const line = p.start().split('\n').find((l) => /already had uncommitted changes/.test(l));
  assert.match(line, /^7 files already had uncommitted changes when this session started/); assert.match(line, /and 2 more/); assert.match(line, /even when asked to "commit everything"/);
  assert.doesNotMatch(project({ header: '' }).start(), /already had uncommitted changes/);
});

test('a broken or missing note never blocks a commit by day', () => {
  const p = project(); p.start(); const dir = path.join(p.dir, '.claude', '.state'); const f = fs.readdirSync(dir).find((x) => /^unsaved-/.test(x));
  for (const t of ['{', '[]', '{"v":1}', '{"v":1,"trees":{"x":3}}', '']) { fs.writeFileSync(path.join(dir, f), t); is(p, `git commit -m x -- ${HEADER}`, 'allow', {}, `note ${t}`); }
});
