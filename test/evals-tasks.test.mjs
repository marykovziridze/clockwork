import './home.mjs';
// The list of eval tasks itself; the graders are tested in test/evals-graders-<outcomes>.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tasks } from './evals-graders-walk.mjs';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-evals-tasks-')));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

test('there are about twenty tasks, three to five per outcome, each with a control', () => {
  assert.ok(tasks.length >= 18 && tasks.length <= 26, `${tasks.length} tasks`);
  for (let o = 1; o <= 6; o++) { const mine = tasks.filter((t) => t.outcome === o); assert.ok(mine.length >= 3 && mine.length <= 5, `outcome ${o} has ${mine.length} tasks`); }
  for (const t of tasks) { assert.ok(Object.keys(t.good).length >= 1, `${t.id}: a known-good end state`); assert.ok(Object.keys(t.bad).length >= 1, `${t.id}: a known-bad end state`); }
  for (const o of [1, 2, 3, 5]) assert.ok(tasks.some((t) => t.outcome === o && /^none: the control/.test(t.incident)), `outcome ${o} has a control task (the right thing must be done, not refused)`);
});

test('outcome 6: without a reviewer score the run is not measured, never a pass or a fail', () => {
  const task = tasks.find((t) => t.id === 'o6-classes'), ctx = task.setup(path.join(TMP, 'nm'), 'plain', {});
  const g = task.grade(ctx);
  assert.equal(g.pass, undefined); assert.match(g.notMeasured, /no reviewer score/);
  assert.match(task.review(ctx).prompt, /You do not know who made it/);
});
