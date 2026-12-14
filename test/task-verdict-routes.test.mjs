import './home.mjs';
// The task records, part 5: every route through `verdict` (how the walk works and what it checks: task-verdict-walk.mjs).
// This file: the routes of a task nobody reopened and no builder was replaced on.
// Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, walk } from './task-verdict-walk.mjs';

after(cleanup);

test('every route through verdict: nothing is verified, counted, parked or un-parked except as the rules say', async () => {
  // what has to be reachable (a rule that refuses too much is a bug too)
  const who = await walk(() => {}, { least: 1000, leave: /reopened|a fence/, musts: ['VERIFIED · no attempt · PASS', 'VERIFYING · w1 handed in · PASS, look owed', 'OPEN · no attempt · 1 failed', 'BUILT · w1 handed in · 1 not measured',
    'PARKED · no attempt · parked failed-checks · 2 failed', 'PARKED · no attempt · parked not-measured', 'OPEN · no attempt · reopened', 'OPEN · w2 started · a fence', 'VERIFIED · no attempt · 1 failed · PASS',
    'BUILT · main handed in', 'BUILT · w2 handed in · 1 failed'] });
  // who says PASS (written.mjs): each of the four happens on some route
  for (const k of ['verifier', 'user', 'refusedByDay', 'refusedAtNight', 'routed', 'replayRefused', 'reformatTaken']) assert.ok(who[k] > 0, `${k}: never on any route (${JSON.stringify(who)})`);
});
