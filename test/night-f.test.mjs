import './home.mjs';
// The whole-night test, part 5 (how it works: test/night/README.md): a night whose verify-change agents reach no hook,
// and a night in a project whose tests fail for one task (proof at hand-in).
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

test('N19 a project whose tests fail for one task: its 🔧 BUILT is refused without the tool\'s own green run, the task ends ⬜ OPEN with the run on record and a second builder waits; the other task is handed in with its checks and verified', opts, async () => {
  const fx = makeProject({ tasks: TASKS.slice(0, 2), config: { commands: { build: '', lint: '', test: 'test ! -d pages || node scripts/check.mjs pages/*.txt' } } });
  const night = await runNight(fx, 'red-tests.mjs'), f = night.facts, red = f['T-1.builder'], green = f['T-2.builder'];
  assert.match(night.launch.out, /^PASS {2}the project's checks before the night starts: test ok(?:, with uncommitted changes)? \(tool ran them on [0-9a-f]{7}\)$/m, 'green before the night: what goes red is the night\'s own work');
  // a builder's own word is not taken: no run of the tool on that commit
  for (const b of [red, green]) { assert.equal(b.typed.code, 1, b.typed.stdout); assert.match(last(b.typed), /^ERR T-\d: checks: test not run \(no run on [0-9a-f]{7}\)\. .*Overnight no exception is made/); assert.match(b.typed.stdout, /^NEXT: node \.claude\/tools\/isolate\.mjs check /m); }
  // T-1: the tool ran the test, short on screen, the details in the log; red is refused, and overnight --reason changes nothing
  assert.equal(red.check.code, 1, red.check.stdout);
  assert.match(red.check.stdout, /^test FAILED \(exit 1\) · \d+ s\n {2}FAIL\nERROR test: exit 1 · full output: .+\/\.claude\/\.state\/tasks\/checks\/[0-9a-f]{12}-test\.log\nERR checks: test failed \(exit 1\) \(tool ran them on [0-9a-f]{7}\)$/);
  assert.equal(red.log.stdout, 'FAIL', 'the builder reads the log the ERROR line names');
  for (const r of [red.built, red.withReason]) { assert.equal(r.code, 1, r.stdout); assert.match(last(r), /^ERR T-1: checks: test failed \(exit 1\), was ok on the base [0-9a-f]{7} \(tool ran them on [0-9a-f]{7}\)\. It is not handed in as built/); }
  assert.match(f.report, /^blocked: ERR T-1: checks: test failed/);
  assert.match(fx.row('T-1'), /\| ⬜ OPEN /, 'never built, never parked by a red test alone');
  assert.match(f.show, /^not handed in: checks: test failed \(exit 1\), was ok on the base [0-9a-f]{7} \(tool ran them on [0-9a-f]{7}\)$/m);
  assert.deepEqual([f.record.attempts.length, f.record.attempts[0].sha, f.record.attempts[0].proof ?? null, f.record.needsUser], [1, null, null, null]);
  // the limits that were there keep the night from looping: a second builder sent at once is told to wait
  assert.match(f.second, /^blocked: ERR T-1 is held by attempt 1 .*builder 1 may still be working\. A retry may start at \d\d:\d\d/);
  // T-2: green, handed in with the facts, verified by a fresh verifier as on any night
  assert.equal(green.check.code, 0, green.check.stdout);
  assert.match(green.check.stdout, /^test ok · \d+ s\nOK checks: test ok \(tool ran them on [0-9a-f]{7}\) · hand in from here: /);
  assert.equal(green.built.code, 0, green.built.stdout);
  assert.deepEqual([f.record2.attempts[0].proof.state, f.record2.attempts[0].proof.sha], ['green', f.record2.attempts[0].sha]);
  assert.match(fx.row('T-2'), /\| ✅ VERIFIED verifier PASS sha [0-9a-f]{7} · \.claude\/reports\/T-2-verify-[0-9a-f]{7}\.md · opened \S+ · checks: test ok \(tool ran them on [0-9a-f]{7}\) \|$/);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-2'] }), []);
  const report = reportText(fx).text;
  assert.match(report, /by status now: 1 verified, 1 open\n/);
  assert.match(report, /OPEN \(1\)\n {2}T-1 {2}planned · touched tonight, last accepted: start · attempt 1: no hand-in, checks: test failed \(exit 1\), was ok on the base SHA \(tool ran them on SHA\) · ⚠ 4 refused \(last: start exit 1 T-1 is held by attempt 1 /, report);
  assert.match(report, /FLAGGED BY THE NIGHT, in its own words \(1\)\n {2}T-1 {2}HH:MM FLAGGED: blocked: ERR T-1: checks: test failed/, report);
  assert.doesNotMatch(report, /PARKED|parked/);
});
