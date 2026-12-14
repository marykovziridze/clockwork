import './home.mjs';
// The task records, part 3b: every route, with the project's checks configured (proof at hand-in; the rule is at
// proofOf in src/registry/attempts.mjs, the walk and what it checks after every command in test/task-routes-walk.mjs,
// point 7). The rule goes by the status a write lands on and the record, so it is walked, not tested move by move:
// whatever the tool's own run says about the builders' commits (green, red, run on another commit, run with
// uncommitted changes), no route by day or overnight puts a commit on record without those facts, and none that is
// not green without the user's word by day. No check configured ("none"): every walk in task-routes.test.mjs. Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, craft, record } from './task-kit.mjs';
import { walk } from './task-routes-walk.mjs';

after(cleanup);
const fresh = (checks, musts, depth) => walk(`checks ${checks}`, '⬜ OPEN', (p) => craft(p, record('T-1', [])), musts, { share: false, depth, checks });

test('checks green: the task\'s whole life is reachable as with no checks, by day and overnight', async () => {
  const w = await fresh('green', ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w1 handed in', 'LIVE-UNVERIFIED · w2 handed in'], 4);
  assert.ok(w.handIns.day > 0 && w.handIns.night > 0, JSON.stringify(w.handIns));
});

for (const checks of ['red', 'other commit', 'dirty']) {
  test(`checks ${checks}: no route hands in overnight or by day without the user's word; with it the task goes on, on record as such`, async () => {
    const w = await fresh(checks, ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w2 handed in'], 3);
    assert.deepEqual([w.handIns.day, w.handIns.night, w.handIns.reason > 0], [0, 0, true], JSON.stringify(w.handIns));
  });
}
