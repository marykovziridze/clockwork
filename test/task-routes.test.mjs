import './home.mjs';
// The task records, part 3: every route. The holder rule is stated by where a write lands, so this file does not test
// moves one by one: it walks them. From each starting record (a new task, a legacy row, a task the tool parked, a built
// row whose record is gone, a handed-in task whose worktree folder was used again for another branch) it runs every
// command that can change a task (each status, start, reopen; `verdict` has its own walk, task-verdict-routes.test.mjs) from the two builders' worktrees and the main checkout,
// by day, with --reason and overnight, and goes on from every state that reaches. After each command it checks what
// must hold on any route (the walk itself: test/task-routes-walk.mjs; with the project's checks configured:
// test/task-routes-checks.test.mjs). Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { attempt, cleanup, common, craft, iso, record } from './task-kit.mjs';
import { walk } from './task-routes-walk.mjs';

after(cleanup);

const stoppedIn = (p, w) => attempt({ worktree: w, branch: path.basename(w), commonDir: common(p), base: p.base, end: 'stopped', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 32 min' } });

test('a new task: its whole life is reachable, and no route gives a status or a commit that nobody handed in', async () => {
  await walk('new', '⬜ OPEN', (p) => craft(p, record('T-1', [])),
    ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w1 handed in', 'LIVE-UNVERIFIED · w2 handed in', 'OPEN · main started'], { share: false });
});

test('a row built before the tool kept records (legacy) is checked and closed as before, until it goes back to ⬜ OPEN', async () => {
  await walk('legacy', '🔧 BUILT sha abc1234', (p) => craft(p, record('T-1', [], { legacy: true })), ['VERIFYING · no attempt · legacy', 'VERIFIED · no attempt · legacy', 'OPEN · no attempt']);
});

test('a built row whose record is gone (deleted, pulled in, renumbered) can still be verified, and is rebuilt through ⬜ OPEN and start', async () => {
  await walk('record gone', '🔧 BUILT sha abc1234', (p) => craft(p, record('T-1', [])), ['VERIFYING · no attempt', 'VERIFIED · no attempt', 'LIVE-UNVERIFIED · no attempt', 'OPEN · no attempt']);
});

test('a task the tool parked: only the user moves it, by day', async () => {
  await walk('parked', '⏸ PARKED needs the user: Two builders stopped halfway. Reopen, or split the task?',
    (p) => craft(p, record('T-1', [stoppedIn(p, p.w1)], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' } })),
    ['VOID · no attempt · parked', 'OPEN · no attempt']);
});

test('a worktree folder used again for another branch does not inherit the task: its 🔧 hands nothing in', { skip: process.platform === 'win32' ? 'removes a worktree while files may be held' : false }, async () => {
  await walk('path used again', '🔧 BUILT', (p) => {
    craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base, sha: p.head[p.w1] })]));
    p.g('worktree', 'remove', '--force', p.w1); p.g('worktree', 'add', '-q', '-b', 'other', p.w1, 'main');
    p.head[p.w1] = p.commit(p.w1, 'other.txt', 'other\n');
  }, ['VERIFYING · w1 handed in', 'OPEN · no attempt', 'OPEN · w1 started'], { share: false, depth: 2 });
});
