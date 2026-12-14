import './home.mjs';
// The task records, part 3c: every route, with the project's checks configured and a run on record for the commit the
// work starts from (a healthy start; the rule is at proofOf in src/registry/attempts.mjs, the walk and what it checks
// after every command in test/task-routes-walk.mjs, points 7 and 8). No run on the base: test/task-routes-checks.test.mjs
// (red is refused there, as before). Whatever the base's run and the builders' runs say, by day and overnight: a check
// that is not ok is never green; it is handed in without the user's word only when it failed on the base in the same
// lines, and then the row says so; green on the base and red now is refused; red on the base and green now is green.
// Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, craft, record } from './task-kit.mjs';
import { walk } from './task-routes-walk.mjs';

after(cleanup);
const fresh = (checks, base, musts, depth, by = 'main') => walk(`checks ${checks}, base ${base} by ${by}`, '⬜ OPEN', (p) => craft(p, record('T-1', [])), musts, { share: false, depth, checks, base, by });

test('base red, still red in the same lines: handed in by day and overnight without the user\'s word, never as green, and the task\'s life goes on', async () => {
  const w = await fresh('red', 'red', ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w1 handed in', 'LIVE-UNVERIFIED · w2 handed in'], 4);
  assert.ok(w.handIns.day > 0 && w.handIns.night > 0, JSON.stringify(w.handIns));
});

test('base red, green now (the change fixed it): handed in green as usual', async () => {
  const w = await fresh('green', 'red', ['BUILT · w1 handed in', 'VERIFYING · w2 handed in'], 3);
  assert.ok(w.handIns.day > 0 && w.handIns.night > 0, JSON.stringify(w.handIns));
});

for (const [checks, base] of [['red', 'green'], ['red more', 'red']]) {
  test(`base ${base}, ${checks} now: no route hands in overnight or by day without the user's word`, async () => {
    const w = await fresh(checks, base, ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w2 handed in'], 3);
    assert.deepEqual([w.handIns.day, w.handIns.night, w.handIns.reason > 0], [0, 0, true], JSON.stringify(w.handIns));
  });
}

// who made the base's run: only the main checkout's, with nothing uncommitted, says "already failing"
for (const by of ['worktree', 'dirty']) {
  test(`base red by ${by === 'worktree' ? 'the builders\' own runs' : 'the main checkout with uncommitted changes'}, red now in the same lines: no route hands in overnight or by day without the user's word`, async () => {
    const w = await fresh('red', 'red', ['OPEN · w1 started', 'BUILT · w1 handed in'], 2, by);
    assert.deepEqual([w.handIns.day, w.handIns.night, w.handIns.reason > 0], [0, 0, true], JSON.stringify(w.handIns));
  });
}
