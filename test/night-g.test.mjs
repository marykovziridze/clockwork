import './home.mjs';
// The whole-night test, part 6 (how it works: test/night/README.md): a night in a project with one old red test.
// The real overnight.sh, the real hooks, registry.mjs and isolate.mjs, a scripted fake claude. Run: node --test test/night-g.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { TASKS, cleanup, endChecks, makeProject, reportText, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const last = (r) => String(r.stdout || '').split('\n').pop();
// one test that fails until pages/legacy.txt is there, and one per page that does not hold "done"
const SUITE = `import fs from 'node:fs';
const bad = fs.existsSync('pages/legacy.txt') ? [] : ['the legacy page'];
for (const f of fs.existsSync('pages') ? fs.readdirSync('pages').sort() : []) if (!/done/.test(fs.readFileSync('pages/' + f, 'utf8'))) bad.push('page ' + f);
bad.forEach((b, i) => console.log('not ok ' + (i + 1) + ' - ' + b));
process.exit(bad.length ? 1 : 0);
`;

test('N20 one old red test: the night still gets work done. An unrelated task is handed in labelled "already failing before this task", never green, and verified; a task that fails a test of its own on top is refused and flagged; the task that fixes the old test is green; the morning report says each as it is', opts, async () => {
  const fx = makeProject({ tasks: TASKS, files: { 'scripts/suite.mjs': SUITE }, planLines: 'Red checks at launch: allowed (the legacy page test is red on main, known)\n', config: { commands: { build: '', lint: '', test: 'node scripts/suite.mjs' } } });
  const night = await runNight(fx, 'old-red.mjs'), f = night.facts, [old, worse, fix] = ['T-1', 'T-2', 'T-3'].map((id) => f[`${id}.builder`]);
  assert.match(night.launch.out, /^WARN {2}the project's checks are RED before the night starts \(test failed \(exit 1\)(?:, with uncommitted changes)? \(tool ran them on [0-9a-f]{7}\)\); the plan allows it: a task that fails nothing else is handed in, labelled, never green$/m);
  // the base's run is made once: by the launch when the main checkout was clean, else by the first builder, before its first change
  const baseRuns = [old, worse, fix].filter((b) => b.base);
  assert.ok(baseRuns.length <= 1 && !worse.base && !fix.base, 'a run on the base is reused by every later builder');
  for (const b of baseRuns) assert.match(last(b.base), /^ERR checks: test failed \(exit 1\) \(tool ran them on [0-9a-f]{7}\)$/);
  assert.match(last(worse.start), /^OK T-2 attempt 1 started \(.*\) · on the base [0-9a-f]{7} test was already failing: not held against this task, never called green$/);
  // T-1: the check itself still says failed; the hand-in is taken, labelled; a verifier's PASS closes it and the label stays in the row
  assert.equal(old.check.code, 1); assert.match(last(old.check), /^ERR checks: test failed \(exit 1\) /);
  assert.equal(old.built.code, 0, old.built.stdout);
  const LABEL = 'checks: test failed \\(exit 1\\), was already failing before this task \\(base [0-9a-f]{7}\\), the same failing lines \\(tool ran them on [0-9a-f]{7}\\) · not green: the verifier judges whether this change made it worse';
  assert.match(f.show, new RegExp(`^built: ${LABEL}$`, 'm'));
  assert.match(fx.row('T-1'), new RegExp(`\\| ✅ VERIFIED verifier PASS sha [0-9a-f]{7} · .* · ${LABEL} \\|$`));
  assert.doesNotMatch(fx.row('T-1'), /test ok/);
  // T-2: its own page fails on top of the old one: refused, row untouched, flagged
  assert.equal(worse.built.code, 1, worse.built.stdout);
  assert.match(last(worse.built), /^ERR T-2: checks: test failed \(exit 1\), fails differently than on the base [0-9a-f]{7} \(new: not ok - page two\.txt\) \(tool ran them on [0-9a-f]{7}\)\. It is not handed in as built/);
  assert.match(fx.row('T-2'), /\| ⬜ OPEN /);
  // T-3: the fix is green as on any night
  assert.equal(fix.check.code, 0, fix.check.stdout); assert.equal(fix.built.code, 0, fix.built.stdout);
  assert.match(fx.row('T-3'), /\| ✅ VERIFIED .* · checks: test ok \(tool ran them on [0-9a-f]{7}\) \|$/);
  const [r1, r2, r3] = f.records;
  assert.deepEqual([r1.attempts[0].proof.state, r1.attempts[0].proof.runs[0].was, r1.attempts[0].proof.waived ?? null, r2.attempts[0].sha, r2.needsUser, r3.attempts[0].proof.state], ['red-before', 'same', null, null, null, 'green']);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-3'] }), []);
  const report = reportText(fx).text;
  assert.match(report, /by status now: 2 verified, 1 open\n/);
  assert.match(report, /T-1 .*PASS tonight for SHA \(attempt 1\) · checks: test failed \(exit 1\), was already failing before this task \(base SHA\), the same failing lines \(tool ran them on SHA\) · not green: the verifier judges whether this change made it worse/, report);
  assert.match(report, /OPEN \(1\)\n {2}T-2 .*attempt 1: no hand-in, checks: test failed \(exit 1\), fails differently than on the base SHA \(new: not ok - page two\.txt\) \(tool ran them on SHA\)/, report);
  assert.match(report, /FLAGGED BY THE NIGHT, in its own words \(1\)\n {2}T-2 {2}HH:MM FLAGGED: blocked: ERR T-2: checks: test failed/, report);
  assert.doesNotMatch(report.split('\n').filter((l) => /T-3/.test(l)).join('\n'), /not green|already failing/);
  assert.doesNotMatch(report, /PARKED|parked/);
});
