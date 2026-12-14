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
    assert.match(r.lines[0], /^Safety copy: worktree-fix \(1 commit\(s\) not on main, no worktree folder\) kept as refs\/clockwork\/saved\/worktree-fix-/);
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

  test('a repository with no main or master branch: nothing is judged, nothing is written', () => {
    const main = repo();
    g(main, 'branch', '-q', '-m', 'trunk');
    g(main, 'worktree', 'add', '-q', '-b', 'worktree-x', folder(main, 'x'), 'trunk');
    commit(folder(main, 'x'), 'x.txt');
    g(main, 'worktree', 'remove', folder(main, 'x'));
    assert.deepEqual(saveWork(main), { saved: [], lost: [], lines: [] });
    assert.deepEqual(saveWork(path.join(TMP, 'not-a-repo-at-all')), { saved: [], lost: [], lines: [] });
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
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    reuseByDelete(main, 'fix'); // the case nothing else covers, now with a copy
    assert.equal(saveWork(main).lost[0].sha, tip);
  });

  test('session-start: the safety copy is named once; overwritten work is named with its command at every start', () => {
    const main = repo();
    for (const d of ['hooks', 'tools']) fs.mkdirSync(path.join(main, '.claude', d), { recursive: true });
    fs.writeFileSync(path.join(main, '.claude', 'clockwork.json'), JSON.stringify({ project: 'Acme', siteDir: '.' }));
    fs.copyFileSync(START, path.join(main, '.claude', 'hooks', 'session-start.mjs'));
    fs.copyFileSync(REGISTRY, path.join(main, '.claude', 'tools', 'registry.mjs'));
    fs.writeFileSync(path.join(main, '.gitignore'), '.claude/\n'); g(main, 'add', '.gitignore'); g(main, 'commit', '-qm', 'ignore');
    const tip = session(main, 'fix');
    g(main, 'worktree', 'remove', folder(main, 'fix'));
    const start = () => JSON.parse(hook(path.join(main, '.claude', 'hooks', 'session-start.mjs'), { session_id: 's1', cwd: main, hook_event_name: 'SessionStart', source: 'startup' }, main).stdout).hookSpecificOutput.additionalContext;
    assert.match(start(), /\nSafety copy: worktree-fix \(1 commit\(s\) not on main, no worktree folder\) kept as refs\/clockwork\/saved\/worktree-fix-/);
    assert.doesNotMatch(start(), /Safety copy|Saved work/);
    reuseByDelete(main, 'fix');
    for (let k = 0; k < 2; k++) assert.match(start(), new RegExp(`\\nSaved work: 1 commit\\(s\\) of worktree-fix are on no branch any more .*git branch restored-fix-${tip.slice(0, 7)} refs/clockwork/saved/worktree-fix-${tip.slice(0, 7)}`));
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
