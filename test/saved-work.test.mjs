import './home.mjs';
// Work lost when a worktree name is used again (registry.mjs saveWork; session-start, cleanup.mjs and guard-bash call
// it). `claude -w <name>` works on branch worktree-<name>, and after `git worktree remove` the same name again
// overwrites that branch without checking for unmerged commits (code.claude.com/docs/en/worktrees, "Reuse a worktree
// name", read 2026-12-14). How Claude Code overwrites it is not documented, so both ways git offers are played here
// with plain git: a reset (`git worktree add -B`), which leaves the old tip in the branch's reflog, and a delete
// followed by a new branch, which leaves it nowhere but among git's unreachable objects. No `claude` runs.
// Offline. Fixtures under os.tmpdir(), removed at the end.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const CLAUDE_DIR = path.join(KIT, 'templates', 'claude');
const REGISTRY = path.join(CLAUDE_DIR, 'tools', 'registry.mjs');
const CLEANUP = path.join(CLAUDE_DIR, 'tools', 'cleanup.mjs');
const GUARD = path.join(CLAUDE_DIR, 'hooks', 'guard-bash.mjs');
const START = path.join(CLAUDE_DIR, 'hooks', 'session-start.mjs');
const { saveWork } = await import(pathToFileURL(REGISTRY).href);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-saved-work-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let n = 0;
function repo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `repo-${++n}-`)));
  g(d, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(d, 'a.txt'), 'a');
  g(d, 'add', 'a.txt'); g(d, 'commit', '-qm', 'init');
  return d;
}
const folder = (main, name) => path.join(main, '.claude', 'worktrees', name);
const commit = (dir, file) => { fs.writeFileSync(path.join(dir, file), file); g(dir, 'add', file); g(dir, 'commit', '-qm', file); return g(dir, 'rev-parse', 'HEAD'); };
// What `claude -w <name>` makes: .claude/worktrees/<name> on a new branch worktree-<name>, here with one commit of work.
function session(main, name, file = 'work.txt') {
  g(main, 'worktree', 'add', '-q', '-b', `worktree-${name}`, folder(main, name), 'main');
  return commit(folder(main, name), file);
}
const reuseByReset = (main, name) => g(main, 'worktree', 'add', '-q', '-B', `worktree-${name}`, folder(main, name), 'main');
const reuseByDelete = (main, name) => { g(main, 'branch', '-q', '-D', `worktree-${name}`); g(main, 'worktree', 'add', '-q', '-b', `worktree-${name}`, folder(main, name), 'main'); };
const saved = (main) => g(main, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/clockwork/saved').split('\n').filter(Boolean);
const state = (main) => [g(main, 'for-each-ref', 'refs/heads'), g(main, 'status', '--porcelain'), g(main, 'worktree', 'list', '--porcelain')].join('\n');
const restoreCommand = (line) => /git branch (\S+) (refs\/clockwork\/saved\/\S+?)[ .]/.exec(line);

describe('saveWork: a copy of work a reused worktree name would lose', () => {
  test('a worktree-* branch with no folder and unmerged commits gets one copy; a second call adds none; no branch or file changes', () => {
    const main = repo();
    const tip = session(main, 'fix');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    const before = state(main);
    const r = saveWork(main);
    assert.deepEqual(r.saved.map((s) => [s.ref, s.sha, s.n, s.why]), [[`refs/clockwork/saved/worktree-fix-${tip.slice(0, 7)}`, tip, 1, 'no-folder']]);
    assert.deepEqual(saved(main), [`refs/clockwork/saved/worktree-fix-${tip.slice(0, 7)} ${tip}`]);
    assert.equal(r.lines.length, 1);
    assert.match(r.lines[0], /^Safety copy: worktree-fix \(1 commit\(s\) not on main, checked out in no worktree\) kept as refs\/clockwork\/saved\/worktree-fix-/);
    assert.equal(r.lost.length, 0, 'the branch still holds the work: nothing is lost yet');
    const again = saveWork(main);
    assert.deepEqual([again.saved, again.lines], [[], []], 'said once, saved once');
    assert.equal(state(main), before);
  });

  test('not saved: a branch whose folder is still there, a merged branch, and a branch that is not worktree-*', () => {
    const main = repo();
    session(main, 'live');
    session(main, 'done', 'done.txt');
    g(main, 'merge', '-q', '--ff-only', 'worktree-done');
    g(main, 'worktree', 'remove', folder(main, 'done'));
    g(main, 'branch', '-q', 'feature', 'worktree-live');
    assert.deepEqual(saveWork(main).saved, []);
    assert.deepEqual(saved(main), []);
  });

  test('a session between the removal and the reuse: the copy survives either kind of overwrite, the line names one command, and it stops once merged', () => {
    for (const reuse of [reuseByReset, reuseByDelete]) {
      const main = repo();
      const tip = session(main, 'fix');
      g(main, 'worktree', 'remove', folder(main, 'fix'));
      saveWork(main); // any session start, or cleanup.mjs, in the project
      reuse(main, 'fix');
      assert.notEqual(g(main, 'rev-parse', 'worktree-fix'), tip, 'the branch was overwritten');
      for (let k = 0; k < 2; k++) { // told at every start while the work is on no branch
        const r = saveWork(folder(main, 'fix'));
        assert.equal(r.lines.length, 1);
        assert.match(r.lines[0], /^Saved work: 1 commit\(s\) of worktree-fix are on no branch any more \(the worktree name was used again/);
        assert.match(r.lines[0], /Use a worktree name once: claude -w t<n>-<word>\.$/);
      }
      const cmd = restoreCommand(saveWork(main).lines[0]);
      assert.ok(cmd, 'the line holds git branch <new> <ref>');
      g(main, 'branch', cmd[1], cmd[2]);
      assert.equal(g(main, 'rev-parse', cmd[1]), tip, 'the one command brings the commit back');
      assert.deepEqual(saveWork(main).lines, [], 'on a branch again: not repeated');
      g(main, 'merge', '-q', '--ff-only', cmd[1]); g(main, 'branch', '-q', '-d', cmd[1]);
      assert.deepEqual(saveWork(main).lines, [], 'merged: not repeated');
      assert.equal(saved(main).length, 1, 'the kit never deletes a copy');
    }
  });

  test('no session in between, overwritten by a reset: the branch reflog still holds the old tip, and the new session saves it', () => {
    const main = repo();
    const tip = session(main, 'fix');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    reuseByReset(main, 'fix');
    assert.match(g(main, 'reflog', 'show', '--format=%H %gs', 'worktree-fix'), new RegExp(`branch: Reset to main\\n${tip} `));
    const r = saveWork(folder(main, 'fix')); // the new session's own start, after the overwrite
    assert.deepEqual(r.saved.map((s) => [s.sha, s.why]), [[tip, 'reused']]);
    assert.match(r.lines[0], /^Saved work: 1 commit\(s\) of worktree-fix .*used again/);
    const cmd = restoreCommand(r.lines[0]);
    g(main, 'branch', cmd[1], cmd[2]);
    assert.equal(g(main, 'rev-parse', cmd[1]), tip);
  });

  test('NOT covered: no session in between, branch deleted and made anew: no reflog, no copy; only git fsck still finds the commit', () => {
    const main = repo();
    const tip = session(main, 'fix');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    reuseByDelete(main, 'fix');
    assert.doesNotMatch(g(main, 'reflog', 'show', '--format=%H', 'worktree-fix'), new RegExp(tip));
    const r = saveWork(folder(main, 'fix'));
    assert.deepEqual([r.saved, r.lost, r.lines], [[], [], []], 'nothing the kit can see');
    assert.match(g(main, 'fsck', '--no-reflogs', '--unreachable'), new RegExp(`unreachable commit ${tip}`), 'what the docs name: git fsck --no-reflogs, until git prunes it');
  });

  test('an amend, a rebase and a reset --hard in a live worktree are not taken for a reused name', () => {
    const main = repo();
    session(main, 'live');
    const wt = folder(main, 'live');
    g(wt, 'commit', '-q', '--amend', '-m', 'reworded');
    commit(wt, 'second.txt');
    commit(main, 'main-moves.txt');
    g(wt, 'rebase', '-q', 'main');
    g(wt, 'reset', '-q', '--hard', 'HEAD~1');
    const r = saveWork(wt);
    assert.deepEqual([r.saved, r.lines], [[], []]);
  });

  test('no origin/HEAD, no main, no master: the main checkout\'s branch is the default branch; with none at all it says "not checked"', () => {
    const main = repo();
    g(main, 'branch', '-q', '-m', 'trunk');
    g(main, 'worktree', 'add', '-q', '-b', 'worktree-x', folder(main, 'x'), 'trunk');
    const tip = commit(folder(main, 'x'), 'x.txt');
    g(main, 'worktree', 'remove', folder(main, 'x'));
    const r = saveWork(main);
    assert.deepEqual(r.saved.map((x) => x.sha), [tip]);
    assert.match(r.lines[0], /1 commit\(s\) not on trunk/);
    g(main, 'checkout', '-q', '--detach');
    g(main, 'branch', '-q', 'worktree-y', tip);
    const none = saveWork(main);
    assert.deepEqual(none.saved, []);
    assert.match(none.lines[0], /^Saved work: not checked\. No default branch was found/);
    assert.deepEqual(saveWork(path.join(TMP, 'not-a-repo-at-all')), { saved: [], lost: [], lines: [] });
  });

  // git through a wrapper that writes one line per call
  const counted = (fn) => {
    const bin = fs.mkdtempSync(path.join(TMP, 'count-')), log = path.join(bin, 'calls'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), was = process.env.PATH;
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho x >> "${log}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${was}`;
    try { const r = fn(); return { r, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').length / 2 : 0 }; } finally { process.env.PATH = was; }
  };
  const many = (main, count, from = 0) => { // branches worktree-n<i>, each one commit past main, checked out nowhere
    const tree = g(main, 'rev-parse', 'main^{tree}');
    const lines = []; for (let i = from; i < from + count; i++) lines.push(`create refs/heads/worktree-n${i} ${execFileSync('git', ['commit-tree', '-p', 'main', '-m', `w${i}`, tree], { cwd: main, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: `${1800000000 + i} +0000` } }).trim()}`);
    execFileSync('git', ['update-ref', '--stdin'], { cwd: main, input: lines.join('\n') + '\n' });
  };

  test('the cost does not grow with the branches: 70 of them are all copied, and a later pass is a handful of git calls', { skip: process.platform === 'win32' }, () => {
    const main = repo();
    many(main, 70);
    const first = saveWork(main);
    assert.equal(first.saved.length, 70, 'no silent cut at 60');
    assert.match(first.lines[0], /^Safety copy: worktree-n69 .*; worktree-n68 .*; worktree-n67 .* and 67 more\./, 'the newest are the ones named');
    const again = counted(() => saveWork(main));
    assert.deepEqual([again.r.saved, again.r.lines], [[], []]);
    assert.ok(again.calls <= 8, `${again.calls} git calls for a pass with nothing to do`);
    for (let i = 0; i < 20; i++) g(main, 'branch', '-q', '-D', `worktree-n${i}`); // 20 copies on no branch
    const told = counted(() => saveWork(main));
    assert.match(told.r.lines[0], /^Saved work: 1 commit\(s\) of worktree-n19 .*\(19 more: git for-each-ref refs\/clockwork\/saved\/\)/);
    assert.ok(told.calls <= 35, `${told.calls} git calls the first time 20 copies are on no branch`);
    const next = counted(() => saveWork(main));
    assert.equal(next.r.lines[0], told.r.lines[0]); assert.ok(next.calls <= 10, `${next.calls} git calls after that`);
  });

  test('more branches than it reads reflogs for: it says how many it left out, the oldest', { skip: process.platform === 'win32' }, () => {
    const main = repo();
    many(main, 205);
    const r = saveWork(main);
    assert.equal(r.saved.length, 205, 'every one is copied');
    assert.equal(r.lines.at(-1), 'Saved work: 5 worktree-* branch(es), the oldest, were not checked for a name used again (the newest 200 were).');
  });

  test('a git that does not answer: the pass ends at its deadline with what it has', { skip: process.platform === 'win32' }, () => {
    const main = repo();
    const bin = fs.mkdtempSync(path.join(TMP, 'hang-')), was = process.env.PATH;
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec sleep 20\n', { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${was}`;
    const t = Date.now();
    try { assert.deepEqual(saveWork(main, { deadline: 500 }), { saved: [], lost: [], lines: [] }); } finally { process.env.PATH = was; }
    assert.ok(Date.now() - t < 2500, `${Date.now() - t} ms`);
  });

  test('work that reached the default branch as a squash, a cherry-pick or a rebase is not named as lost', () => {
    const land = { squash: (m) => { g(m, 'merge', '-q', '--squash', 'worktree-w'); g(m, 'commit', '-qm', 'squashed'); }, pick: (m) => { g(m, 'cherry-pick', 'main..worktree-w'); },
      none: () => {} };
    for (const how of Object.keys(land)) {
      const main = repo();
      session(main, 'w'); commit(folder(main, 'w'), 'second.txt');
      commit(main, 'main-moved.txt');
      land[how](main);
      g(main, 'worktree', 'remove', folder(main, 'w'));
      saveWork(main);
      g(main, 'branch', '-q', '-D', 'worktree-w');
      const r = saveWork(main, { tell: true });
      if (how === 'none') assert.match(r.lines[0], /^Saved work: 2 commit\(s\) of worktree-w/, how);
      else { assert.deepEqual([r.lost, r.lines], [[], []], how); assert.equal(counted(() => saveWork(main, { tell: true })).calls <= 8, true, 'the answer is remembered'); }
    }
  });

  test('told at three session starts, then no more; the line gives the exact command that drops the copy', () => {
    const main = repo();
    const tip = session(main, 'pay$roll'), ref = `refs/clockwork/saved/worktree-pay$roll-${tip.slice(0, 7)}`;
    g(main, 'worktree', 'remove', folder(main, 'pay$roll'));
    saveWork(main);
    g(main, 'branch', '-q', '-D', 'worktree-pay$roll');
    const lines = [0, 1, 2, 3].map(() => saveWork(main, { tell: true }).lines[0] || '');
    assert.ok(lines[0].includes(`Bring it back: git branch 'restored-pay$roll-${tip.slice(0, 7)}' '${ref}'   Not needed: git update-ref -d '${ref}'`), lines[0]);
    assert.match(lines[0], /Named at 2 more session start\(s\), then no longer\./); assert.match(lines[2], /Named here for the last time; the copy stays\./);
    assert.equal(lines[3], '', 'the fourth start is silent');
    assert.match(saveWork(main).lines[0], /^Saved work: 1 commit/, 'cleanup.mjs still lists it');
    execFileSync('sh', ['-c', /Not needed: (git update-ref -d '[^']+')/.exec(lines[0])[1]], { cwd: main });
    assert.deepEqual([saved(main), saveWork(main).lines], [[], []], 'dropped: gone, and not made again');
  });

  test('a branch whose folder is on a detached HEAD is not said to have "no worktree folder"', () => {
    const main = repo();
    session(main, 'dh');
    g(folder(main, 'dh'), 'checkout', '-q', '--detach');
    const r = saveWork(main);
    assert.match(r.lines[0], /worktree-dh \(1 commit\(s\) not on main, checked out in no worktree\)/);
  });
});

describe('where it runs', () => {
  const hook = (file, input, cwd) => {
    const bin = fs.mkdtempSync(path.join(TMP, 'bin-'));
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 }); // never the real claude
    const r = spawnSync(process.execPath, [file], { cwd, input: JSON.stringify(input), encoding: 'utf8', timeout: 60000, env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, OVERNIGHT: '', PATH: [bin, '/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin'].join(path.delimiter) } });
    return r;
  };

  test('guard-bash: a `git worktree remove` it lets through first copies that folder\'s branch, and answers as before', () => {
    const main = repo();
    const tip = session(main, 'fix');
    session(main, 'other', 'other.txt');
    const ask = (command) => hook(GUARD, { tool_name: 'Bash', tool_input: { command }, cwd: main }, main);
    const quiet = ask('git worktree list');
    assert.deepEqual(saved(main), [], 'only a removal makes a copy of a branch that still has its folder');
    const r = ask(`git worktree remove ${folder(main, 'fix')}`);
    assert.deepEqual([r.status, r.stdout, r.stderr], [quiet.status, quiet.stdout, quiet.stderr], 'the answer is the plain allow, with nothing printed');
    assert.deepEqual(saved(main), [`refs/clockwork/saved/worktree-fix-${tip.slice(0, 7)} ${tip}`], 'the named folder\'s branch, not the other worktree\'s');
    const inside = hook(GUARD, { tool_name: 'Bash', tool_input: { command: 'git worktree remove .' }, cwd: folder(main, 'other') }, folder(main, 'other'));
    assert.equal(inside.status, 0); assert.equal(saved(main).length, 2, 'named as "." from inside it');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    reuseByDelete(main, 'fix'); // the case nothing else covers, now with a copy
    assert.equal(saveWork(main).lost[0].sha, tip);
  });

  test('guard-bash: with a git that does not answer, the removal is answered as before and about 2 s later at most', { skip: process.platform === 'win32' }, () => {
    const main = repo();
    session(main, 'fix');
    const bin = fs.mkdtempSync(path.join(TMP, 'hang-'));
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec sleep 20\n', { mode: 0o755 });
    const run = (command) => { const t = Date.now(); const r = spawnSync(process.execPath, [GUARD], { cwd: main, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: main }), encoding: 'utf8', timeout: 60000, env: { ...process.env, CLAUDE_PROJECT_DIR: main, OVERNIGHT: '', PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter) } }); return { ms: Date.now() - t, out: [r.status, r.stdout, r.stderr] }; };
    const plain = run('git worktree list'), remove = run(`git worktree remove ${folder(main, 'fix')}`);
    assert.deepEqual(remove.out, plain.out);
    assert.ok(remove.ms - plain.ms < 3000, `the save added ${remove.ms - plain.ms} ms`);
  });

  test('session-start: the safety copy is named once; overwritten work is named with its command at three starts', () => {
    const main = repo();
    for (const d of ['hooks', 'tools']) fs.mkdirSync(path.join(main, '.claude', d), { recursive: true });
    fs.writeFileSync(path.join(main, '.claude', 'clockwork.json'), JSON.stringify({ project: 'Acme', siteDir: '.' }));
    fs.copyFileSync(START, path.join(main, '.claude', 'hooks', 'session-start.mjs'));
    fs.copyFileSync(REGISTRY, path.join(main, '.claude', 'tools', 'registry.mjs'));
    fs.writeFileSync(path.join(main, '.gitignore'), '.claude/\n'); g(main, 'add', '.gitignore'); g(main, 'commit', '-qm', 'ignore');
    const tip = session(main, 'fix');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    const start = () => JSON.parse(hook(path.join(main, '.claude', 'hooks', 'session-start.mjs'), { session_id: 's1', cwd: main, hook_event_name: 'SessionStart', source: 'startup' }, main).stdout).hookSpecificOutput.additionalContext;
    assert.match(start(), /\nSafety copy: worktree-fix \(1 commit\(s\) not on main, checked out in no worktree\) kept as refs\/clockwork\/saved\/worktree-fix-/);
    assert.doesNotMatch(start(), /Safety copy|Saved work/);
    reuseByDelete(main, 'fix');
    for (let k = 0; k < 3; k++) assert.match(start(), new RegExp(`\\nSaved work: 1 commit\\(s\\) of worktree-fix are on no branch any more .*git branch restored-fix-${tip.slice(0, 7)} refs/clockwork/saved/worktree-fix-${tip.slice(0, 7)}`));
    assert.doesNotMatch(start(), /Saved work/, 'named at three starts, then no more');
  });

  const cleanup = (cwd, ...args) => spawnSync(process.execPath, [CLEANUP, '--unused-hours', '0', '--idle-minutes', '0', ...args], { cwd, encoding: 'utf8', timeout: 120000 });
  test('cleanup.mjs: its report makes the copy and says so', { skip: process.platform === 'win32' }, () => {
    const main = repo();
    session(main, 'fix');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    const r = cleanup(main);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\nSafety copy: worktree-fix \(1 commit/);
    assert.equal(saved(main).length, 1);
  });

  // Already so before this file; kept as a check, since a removed folder is where the loss starts.
  test('cleanup.mjs keeps a worktree with commits not on the default branch, on a branch or on a detached HEAD', { skip: process.platform === 'win32' }, () => {
    const main = repo();
    session(main, 'branch');
    session(main, 'loose', 'loose.txt');
    g(folder(main, 'loose'), 'checkout', '-q', '--detach');
    commit(folder(main, 'loose'), 'more.txt');
    const r = cleanup(main, '--apply');
    for (const name of ['branch', 'loose']) {
      assert.match(r.stdout.split('\n').find((l) => l.includes(` ${folder(main, name)} `)) || '', /^KEEP .* commit\(s\) not on main/);
      assert.ok(fs.existsSync(folder(main, name)));
    }
  });
});

describe('the advice: a worktree name per task, used once', () => {
  test('both CLAUDE.md templates name the form, and it is the form the registry\'s branch check reads as that task\'s', () => {
    for (const f of ['CLAUDE.md', path.join('solo', 'CLAUDE.md')]) {
      const text = fs.readFileSync(path.join(KIT, 'templates', f), 'utf8');
      assert.match(text, /`claude -w t<n>-<word>`/, f);
      assert.doesNotMatch(text, /claude -w <role>/, f);
    }
    // src/registry/shared.mjs branchCheck: ^(?:worktree-)?<prefix>0*<num>- , letter case ignored
    const src = fs.readFileSync(path.resolve(KIT, '..', 'src', 'registry', 'shared.mjs'), 'utf8');
    assert.ok(src.includes('new RegExp(`^(?:worktree-)?${prefix.toLowerCase()}0*${num}-`, \'i\')'));
    assert.match('worktree-t12-menu', /^(?:worktree-)?t0*12-/i);
  });
});
