// Whole nights, part 2 (see night-b.test.mjs for how a night runs): a builder that dies, with and without a first
// commit (N2, N2b); a task that fails its check twice (N4); the window dying and the next morning (N10).
// Today's code has no attempts, parking, retry rules or morning report. Each scenario therefore proves what today's
// night does, and states the rest as an expected failure (todo) naming the step of the plan that must make it pass.
// Offline. Run: node --test --test-timeout=180000 test/night-c.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TASKS, cleanup, daySession, endChecks, makeProject, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };
const pending = (step) => ({ ...opts, todo: supported ? `expected failure until ${step}` : false });

// ---------------------------------------------------------------- N2, N2b
const dies = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'builder-dies.mjs') }; });

for (const [name, key, id] of [['after its first commit (N2)', 'afterCommit', 'T-1'], ['before its first commit (N2b)', 'beforeCommit', 'T-2']]) {
  test(`a builder dies ${name}: the row stays OPEN, a fresh builder in a new worktree finishes the task`, opts, async () => {
    const { fx, night } = await dies();
    const f = night.facts[key];
    assert.equal(f.died, true);
    assert.match(f.rowAfterDeath, /⬜ OPEN/);
    assert.equal(f.retryBuilt, true);
    assert.notEqual(f.newWorktree, f.oldWorktree);
    assert.ok(fs.existsSync(f.oldWorktree), 'the dead builder\'s worktree is still there');
    assert.equal(night.transcript.filter((e) => e.kind === 'agent-died').length, 2);
    assert.equal(f.verdict, 'PASS');
    assert.equal(f.close.code, 0, f.close.stdout);
    assert.match(fx.row(id), new RegExp(`✅ VERIFIED verifier PASS sha ${f.sha}`));
    // the first commit exists only in the case that made one
    assert.equal(fx.git('rev-list', '--count', `main..${f.oldBranch}`), key === 'afterCommit' ? '1' : '0');
  });

  test(`a builder dies ${name}: the old builder's late BUILT report is refused with exit 3`, pending('step 5 (the fence on the old attempt)'), async () => {
    const { night } = await dies();
    const f = night.facts[key];
    assert.equal(f.lateWrite.code, 3, `today the late write is accepted: ${f.rowAfterLateWrite}`);
    assert.doesNotMatch(f.rowAfterLateWrite, new RegExp(`sha ${f.oldHead}, late report`));
  });
}

test('a builder dies: the other tasks are done, and nothing is closed without a PASS for its commit', opts, async () => {
  const { fx } = await dies();
  assert.deepEqual(endChecks(fx, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  assert.equal(fs.readFileSync(fx.ledger, 'utf8').split('\n').filter((l) => /VERIFIED sha/.test(l)).length, 3);
});

test('a builder dies: `start` records the retry as attempt 2', pending('step 3 (registry.mjs start) and step 5 (retry)'), async () => {
  const { night } = await dies();
  assert.equal(night.facts.start.code, 0, night.facts.start.stdout);
});

// ---------------------------------------------------------------- N4
const fails = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'fails-twice.mjs') }; });

test('N4 a task fails its check twice: a BLOCK verdict never closes it, and it goes back to OPEN each time', opts, async () => {
  const { fx, night } = await fails();
  const { attempts } = night.facts;
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0].sha, attempts[1].sha);
  for (const a of attempts) {
    assert.equal(a.verdict, 'BLOCK');
    assert.equal(a.closeTry.code, 1);
    assert.match(a.closeTry.stdout, /ERR ✅ VERIFIED evidence refused: .*no "VERDICT: PASS/);
    assert.equal(a.back.code, 0, a.back.stdout);
    assert.match(fs.readFileSync(`${fx.project}/.claude/reports/T-1-verify-${a.sha}.md`, 'utf8'), /^VERDICT: BLOCK · checks · /);
  }
  assert.match(fx.row('T-1'), /⬜ OPEN verifier BLOCK sha [0-9a-f]{7} \(failed check 2\)/);
});

test('N4 a task fails its check twice: it is flagged in the ledger and the other tasks are done', opts, async () => {
  const { fx, night } = await fails();
  assert.equal(night.facts.flag.blocked, false);
  assert.match(fs.readFileSync(fx.ledger, 'utf8'), /\| T-1 \| FLAGGED after 2 failed attempts \| retries 2 \|/);
  assert.deepEqual(endChecks(fx, { verified: ['T-2', 'T-3'] }), []);
});

test('N4 a task fails its check twice: the tool parks it with a question, and a third `start` answers exit 3', pending('step 4 (verdict, counting, parking)'), async () => {
  const { fx, night } = await fails();
  assert.equal(night.facts.thirdStart.code, 3, night.facts.thirdStart.stdout);
  assert.match(fx.row('T-1'), /PARKED/);
});

// ---------------------------------------------------------------- N10 and the morning report
const died = once(async () => {
  const fx = makeProject({ tasks: TASKS });
  const night = await runNight(fx, 'window-dies.mjs');
  return { fx, night, morning: daySession(fx, 'window-dies.mjs') };
});

test('N10 the window dies: no Stop and no handover; the heartbeat notices and releases the lock', opts, async () => {
  const { fx, night } = await died();
  assert.equal(night.done.crashed, true);
  assert.equal(night.hooks.filter((h) => h.event === 'Stop').length, 1, 'only T-1\'s turn end; none for the crash');
  assert.equal(night.hooks.filter((h) => h.event === 'SessionEnd').length, 0);
  assert.match(night.log, /CLAUDE EXITED pid=\d+ \(heartbeat ends\)/);
  assert.equal(night.lockReleased, true);
  assert.deepEqual(endChecks(fx, { verified: ['T-1'] }), []);
  assert.match(fx.row('T-2'), /🔧 BUILT sha [0-9a-f]{7}/);
  assert.match(fx.row('T-3'), /⬜ OPEN/);
});

test('the morning after: a day session starts, without the night\'s settings, and sees the rows the night left', opts, async () => {
  const { morning } = await died();
  assert.equal(morning.code, 0, morning.output);
  const launch = morning.transcript[0];
  assert.deepEqual(launch.argv, ['good morning']);
  assert.equal(launch.env.OVERNIGHT, undefined);
  assert.match(morning.done.facts.sessionStart, /^Clockwork session check \(startup\)/);
  assert.match(morning.done.facts.sessionStart, /2 other worktree\(s\) exist/);
  assert.match(morning.done.facts.list, /T-1 .*✅ VERIFIED[^]*T-2 .*🔧 BUILT[^]*T-3 .*⬜ OPEN/);
});

test('the morning report: `registry.mjs night` lists done, not finished and never reached, with the last activity', pending('step 2 (registry.mjs night)'), async () => {
  const { morning } = await died();
  const { report } = morning.done.facts;
  assert.equal(report.code, 0, report.stdout);
  assert.match(report.stdout, /done[^\n]*T-1/i);
  assert.match(report.stdout, /not finished[^\n]*T-2/i);
  assert.match(report.stdout, /never reached[^\n]*T-3/i);
  assert.match(report.stdout, /last activity \d\d:\d\d/i);
});

test('the morning report: the next session start names the tasks the night did not finish', pending('step 2 (the session-start lines)'), async () => {
  const { morning } = await died();
  assert.match(morning.done.facts.sessionStart, /T-2/);
  assert.match(morning.done.facts.sessionStart, /T-3/);
});

// ---------------------------------------------------------------- the design's other nights: not written yet
// Each needs behaviour that does not exist today, and has no part today's code can run. The step names the branch
// that adds the scenario together with the behaviour (design §8 and §13).
for (const [night, step] of [
  ['N3 the same task\'s builder dies twice: parked "two builders stopped"', 'step 5 (retry cap)'],
  ['N5 verifier PASS and refuter BLOCK on one commit: one failed check', 'step 4 (verdict)'],
  ['N6 two identical PARTIAL reports, a stub, a report without a verdict line: parked "could not be checked"', 'step 4 (counting)'],
  ['N8 slices rebased cleanly and with a conflict', 'step 4 (rebase recognition); also needs the Workflow tool in the fake, whose hook input could not be recorded in `claude -p`'],
  ['N9 the usage limit pauses everything for 3 hours: no builder is replaced', 'step 5 (quiet time by hook activity)'],
  ['N13 one task\'s state file is corrupt, another\'s is offloaded', 'step 3 (the state file)'],
  ['N14 four builders at once all calling `start` and BUILT', 'step 3 (start, holder rule)'],
  ['N15 a night that breaks the rules: BUILT without start, mint --status BUILT, reopen, a failed change handed in again', 'steps 3 and 4'],
]) test(night, { skip: `pending: ${step}` }, () => {});
