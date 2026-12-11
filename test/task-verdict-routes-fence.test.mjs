import './home.mjs';
// The task records, part 5: every route through `verdict` (how the walk works and what it checks: task-verdict-walk.mjs).
// This file: the routes after a builder was replaced (its own commit is fenced), up to the user's reopen.
// Offline.
import { test, after } from 'node:test';
import { cleanup, walk } from './task-verdict-walk.mjs';

after(cleanup);

test('every route through verdict after a takeover: nothing that holds the replaced builder\'s commit, or a copy of it, is verified or counted', async () => {
  await walk(() => {}, { least: 500, leave: /reopened/, seeds: [[['w2', 'start', 'T-1', '--reason', 'the first builder stopped']]],
    musts: ['BUILT · w2 handed in · a fence', 'VERIFIED · no attempt · PASS · a fence', 'OPEN · no attempt · 1 failed · a fence', 'PARKED · no attempt · parked not-measured · a fence'] });
});
