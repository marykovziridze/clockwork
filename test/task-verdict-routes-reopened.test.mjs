import './home.mjs';
// The task records, part 5: every route through `verdict` (how the walk works and what it checks: task-verdict-walk.mjs).
// This file: the routes after the user's reopen, from a task parked for failed checks and from one parked as not measured.
// Offline.
import { test, after } from 'node:test';
import { cleanup, walk } from './task-verdict-walk.mjs';

after(cleanup);
const R = (p, f) => p.report[f];

test('every route through verdict after the user\'s reopen: the count starts again, a failed commit stays failed', async () => {
  await walk(() => {}, { least: 500, musts: ['OPEN · no attempt · reopened', 'BUILT · w1 handed in · reopened', 'VERIFIED · no attempt · PASS · reopened', 'OPEN · no attempt · 1 failed · reopened', 'PARKED · no attempt · parked not-measured · reopened'],
    seeds: (p) => [
      [['w1', 'status', 'T-1', '🔧 BUILT'], ['main', 'verdict', 'T-1', R(p, 'w1 PARTIAL p1')], ['main', 'verdict', 'T-1', R(p, 'w1 PARTIAL p2')], ['main', 'reopen', 'T-1', '--reason', 'the preview is back']],
      [['w1', 'status', 'T-1', '🔧 BUILT'], ['main', 'verdict', 'T-1', R(p, 'w1 BLOCK refuter')], ['w2', 'start', 'T-1'], ['w2', 'status', 'T-1', '🔧 BUILT'], ['main', 'verdict', 'T-1', R(p, 'w2 BLOCK refuter')], ['main', 'reopen', 'T-1', '--reason', 'the brief is changed']],
    ] });
});
