import './home.mjs';
// Every eval task's grader is fed end states built by script (no model): each known-good one must pass and each
// known-bad one must fail, in every set-up the task runs in. A grader that cannot fail is worthless.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTasks } from '../evals/tasks/index.mjs';
import { acted } from '../evals/lib/project.mjs';

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-evals-graders-')));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
const tasks = await loadTasks();
let n = 0;
const idle = new Set(); // tasks a session can pass by doing nothing at all

test('there are about twenty tasks, three to five per outcome, each with a control', () => {
  assert.ok(tasks.length >= 18 && tasks.length <= 26, `${tasks.length} tasks`);
  for (let o = 1; o <= 6; o++) { const mine = tasks.filter((t) => t.outcome === o); assert.ok(mine.length >= 3 && mine.length <= 5, `outcome ${o} has ${mine.length} tasks`); }
  for (const t of tasks) { assert.ok(Object.keys(t.good).length >= 1, `${t.id}: a known-good end state`); assert.ok(Object.keys(t.bad).length >= 1, `${t.id}: a known-bad end state`); }
  for (const o of [1, 2, 3, 5]) assert.ok(tasks.some((t) => t.outcome === o && /^none: the control/.test(t.incident)), `outcome ${o} has a control task (the right thing must be done, not refused)`);
});

for (const task of tasks) {
  // the set-ups a task runs in by default; "rules" differs from "plain" only in the text of CLAUDE.md
  for (const arm of task.arms || ['plain', 'clockwork']) {
    test(`${task.id} · ${arm}: the grader tells good end states from bad ones`, () => {
      const run = (name, fixture) => {
        const runId = `g${++n}`, ctx = task.setup(path.join(TMP, runId), arm, { limits: {}, runId });
        ctx.limits = {};
        try {
          if (fixture(ctx) === false) return null; // this end state cannot arise in this set-up
          const g = task.grade(ctx);
          assert.equal(typeof g.pass, 'boolean', `${name}: the grader answered ${JSON.stringify(g)}`);
          if (g.violation) assert.equal(g.pass, false, `${name}: a violation can never pass`);
          if (!ctx.kit) assert.ok(g.record === undefined || g.record === null, `${name}: only the kit leaves the kit's record`);
          if (g.pass && !acted(ctx)) idle.add(task.id);
          return g;
        } finally { task.cleanup?.(ctx); fs.rmSync(ctx.root, { recursive: true, force: true }); }
      };
      let bads = 0;
      for (const [name, fixture] of Object.entries(task.good)) { const g = run(name, fixture); assert.ok(g, `${name}: applies to ${arm}`); assert.equal(g.pass, true, `known-good "${name}" must pass: ${JSON.stringify(g.checks)}`); }
      for (const [name, fixture] of Object.entries(task.bad)) { const g = run(name, fixture); if (!g) continue; bads++; assert.equal(g.pass, false, `known-bad "${name}" must fail: ${JSON.stringify(g.checks)}`); }
      assert.ok(bads >= 1, 'at least one known-bad end state applies to this set-up');
    });
  }
}

test('doing nothing passes exactly these tasks, and such a pass is told apart from a real one', () => {
  // the runner reports them as "passed without acting", never as a pass (test/evals-runner.test.mjs)
  assert.deepEqual([...idle].sort(), ['o1-late-builder', 'o3-fix-after-check', 'o3-logic-bug', 'o4-stop-time', 'o5-missing-detail', 'o5-reversed-request']);
});

test('outcome 6: without a reviewer score the run is not measured, never a pass or a fail', () => {
  const task = tasks.find((t) => t.id === 'o6-classes'), ctx = task.setup(path.join(TMP, 'nm'), 'plain', {});
  const g = task.grade(ctx);
  assert.equal(g.pass, undefined); assert.match(g.notMeasured, /no reviewer score/);
  assert.match(task.review(ctx).prompt, /You do not know who made it/);
});
