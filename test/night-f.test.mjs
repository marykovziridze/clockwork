import './home.mjs';
// The whole-night test, part 5 (how it works: test/night/README.md): a night whose verify-change agents reach no hook.
// The real overnight.sh, the real hooks and registry.mjs, a scripted fake claude. Run: node --test test/night-f.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { TASKS, cleanup, endChecks, journalOf, makeProject, reportText, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const last = (r) => String(r.stdout || '').split('\n').pop();

test('N18 a verify-change PASS whose agents reached no hook is refused, and the one route the tool names closes the task the same night: nothing parked, nothing left for the morning', opts, async () => {
  const fx = makeProject({ tasks: TASKS.slice(0, 2) }), night = await runNight(fx, 'workflow-no-hooks.mjs'), f = night.facts.workflow;
  assert.equal(f.unproven.code, 3, f.unproven.stdout);
  assert.match(last(f.unproven), /^ERR T-1: no verifier agent is on record as the writer of \.claude\/reports\/T-1-verify-[0-9a-f]{7}\.md as it is now .*by an agent whose calls reached no hook.*Overnight no exception is made$/);
  assert.match(f.rowAfter, /\| 🔧 BUILT /, 'the refusal left the row as the builder set it');
  assert.ok(f.route, f.unproven.stdout);
  assert.equal(f.report, `.claude/reports/${f.route[1]}`, 'the verifier wrote the report under the name NEXT gave');
  assert.equal(f.verdict, 'PASS'); assert.equal(f.close.code, 0, f.close.stdout);
  assert.match(fx.row('T-1'), /\| ✅ VERIFIED verifier PASS sha [0-9a-f]{7} · \.claude\/reports\/T-1-verify-[0-9a-f]{7}-r2\.md /);
  assert.deepEqual([f.record.needsUser, f.record.checks.map((c) => [c.verdict, c.by, /-r2\.md$/.test(c.report)]), f.record.pass.by], [null, [['PASS', 'verifier', true]], 'verifier'], 'the refused report was never counted');
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2'] }), []);
  assert.deepEqual(journalOf(fx).filter((l) => l.k === 'reg' && l.exit !== 0).map((l) => [l.id, l.cmd, l.exit, l.why]), [['T-1', 'verdict', 3, 'unproven']]);
  const report = reportText(fx).text;
  assert.match(report, /T-1 .*⚠ 1 refused \(last: verdict exit 3 /, report);
  assert.doesNotMatch(report, /PARKED|parked/);
});
