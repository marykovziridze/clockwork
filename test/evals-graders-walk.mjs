// Shared by the test/evals-graders-*.test.mjs files, one group of outcomes each, so no file nears CI's time limit.
// Every eval task's grader is fed end states built by script (no model): each known-good one must pass and each
// known-bad one must fail, in every set-up the task runs in. A grader that cannot fail is worthless.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTasks } from '../evals/tasks/index.mjs';
import { acted } from '../evals/lib/project.mjs';

export const tasks = await loadTasks();

// idleTasks: the tasks of these outcomes a session can pass by doing nothing at all
export function testGraders(outcomes, idleTasks) {
  const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-evals-graders-')));
  test.after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
  let n = 0;
  const idle = new Set();

  for (const task of tasks.filter((t) => outcomes.includes(t.outcome))) {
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
          } finally { task.cleanup?.(ctx); fs.rmSync(ctx.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } // git may still be tidying up in the background after a commit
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
    assert.deepEqual([...idle].sort(), idleTasks);
  });
}
