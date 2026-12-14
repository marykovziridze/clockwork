import './home.mjs';
// Whole nights, part 4 (see night-b.test.mjs for how a night runs): the checks the tool counts. A verifier's PASS and
// a refuter's BLOCK on one commit, in either order (N5); checks that measure nothing (N6); slices rebased before the
// check, cleanly, with a conflict, and with the worktree gone (N8); task records that cannot be used (N13); a failed
// change handed in again after a rebase, and a ✅ written by hand (N15, second half).
// Offline. Run: node --test --test-timeout=180000 test/night-e.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TASKS, cleanup, endChecks, journalOf, makeProject, reportText, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };
const FOOT = 'Each task is listed by the status its row has now, with what the tool recorded about its attempts and its checks.';
const closed = (id, more = ' · PASS tonight for SHA (attempt 1)') => `  ${id}  planned · touched tonight, last accepted: verdict ".claude/reports/${id}-verify-SHA.md"${more}`;
const plain = (text) => text.replace(/\b\d\d:\d\d\b/g, 'HH:MM').replace(/\b\d{4}-\d\d-\d\d\b/g, 'DATE').replace(/\b[0-9a-f]{7}\b/g, 'SHA');
const last = (r) => String(r.stdout).split('\n').pop();
const refusals = (fx) => journalOf(fx).filter((l) => l.k === 'reg' && l.exit !== 0).map((l) => [l.id, l.cmd, l.exit, l.why]);

// ---------------------------------------------------------------- N5
const two = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'pass-and-block.mjs') }; });

test('N5 PASS first, then the refuter\'s BLOCK: the PASS closes the task, the BLOCK reopens it; one failed check, and the rebuild passes', opts, async () => {
  const { fx, night } = await two();
  const f = night.facts.passFirst;
  assert.deepEqual(f.verdicts, ['PASS', 'BLOCK']);
  assert.equal(last(f.first), `OK T-1 ✅ VERIFIED: verifier PASS for ${f.sha} (T-1-verify-${f.sha}.md)`);
  assert.match(f.rowAfterFirst, /\| ✅ VERIFIED verifier PASS sha /);
  assert.equal(last(f.second), `OK T-1 verifier BLOCK for ${f.sha}: 1 of 2 failed checks; the row is ⬜ OPEN`);
  assert.match(f.rowAfterSecond, new RegExp(`\\| ⬜ OPEN verifier BLOCK after PASS sha ${f.sha} · 1 of 2 failed checks · \\.claude/reports/T-1-verify-${f.sha}-refuter\\.md · `));
  assert.equal(f.close.code, 0, f.close.stdout);
  assert.deepEqual(f.record.attempts.map((a) => [a.n, a.end, a.takeover]), [[1, 'blocked', false], [2, 'passed', false]]);
  assert.deepEqual(f.record.checks.map((c) => [c.attempt, c.verdict, c.report]), [[1, 'PASS', `T-1-verify-${f.sha}.md`], [1, 'BLOCK', `T-1-verify-${f.sha}-refuter.md`], [2, 'PASS', `T-1-verify-${f.sha2}.md`]]);
  assert.deepEqual([f.record.pass.attempt, f.record.pass.checked.slice(0, 7), f.record.needsUser], [2, f.sha2, null]);
  assert.match(fx.row('T-1'), new RegExp(`\\| ✅ VERIFIED verifier PASS sha ${f.sha2} · \\.claude/reports/T-1-verify-${f.sha2}\\.md · `));
});

test('N5 BLOCK first, then the verifier\'s PASS for the same commit: the PASS is refused; one failed check, and the rebuild passes', opts, async () => {
  const { fx, night } = await two();
  const f = night.facts.blockFirst;
  assert.equal(last(f.first), `OK T-2 verifier BLOCK for ${f.sha}: 1 of 2 failed checks; the row is ⬜ OPEN`);
  assert.equal(f.second.code, 1);
  assert.equal(last(f.second), `ERR T-2: ${f.sha} already failed a check (T-2-verify-${f.sha}-refuter.md); a PASS for it is not taken. A changed commit is handed in and checked`);
  assert.equal(f.rowAfterSecond, f.rowAfterFirst, 'the refused PASS changed nothing');
  assert.equal(f.close.code, 0, f.close.stdout);
  assert.deepEqual(f.record.checks.map((c) => [c.attempt, c.verdict]), [[1, 'BLOCK'], [2, 'PASS']]);
  assert.deepEqual(refusals(fx), [['T-2', 'verdict', 1, 'already-failed']]);
  assert.match(fx.row('T-2'), new RegExp(`\\| ✅ VERIFIED verifier PASS sha ${f.sha2} · `));
});

test('N5 both tasks are done on their second attempt, the third as on any night; the report counts one BLOCK each', opts, async () => {
  const { fx, night } = await two();
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  assert.deepEqual(reportText(fx).text.split('\n'), ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 3 verified', 'VERIFIED (3)',
    closed('T-1', ' · checks tonight: 1 BLOCK · PASS tonight for SHA (attempt 2)'),
    closed('T-2', ' · checks tonight: 1 BLOCK · PASS tonight for SHA (attempt 2) · ⚠ 1 refused (last: verdict exit 1 T-2: SHA already failed a check (T-2-verify-SHA-refuter.md); a PASS for it is not taken. A …)'),
    closed('T-3'), FOOT, 'OK night DATE', '']);
});

// ---------------------------------------------------------------- N6
const unmeasured = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'not-measured.mjs') }; });

test('N6 a PARTIAL report handed in twice counts once; the same words under a second name count again, and the task is parked "could not be checked"', opts, async () => {
  const { fx, night } = await unmeasured();
  const f = night.facts.partial;
  assert.match(last(f.first), /^OK T-1 not measured for [0-9a-f]{7} \(1 of 2\); the row is 🔧 BUILT$/);
  assert.match(f.rowAfterFirst, /\| 🔧 BUILT not measured \(1 of 2\) · \.claude\/reports\/T-1-verify-[0-9a-f]{7}\.md · /);
  assert.match(last(f.again), /^OK T-1 already recorded \(T-1-verify-[0-9a-f]{7}\.md\): nothing changed$/);
  assert.match(f.again.stdout, /^NEXT: a new check writes a new report name \(a label such as -r2: /);
  assert.equal(f.rowAfterAgain, f.rowAfterFirst);
  const reports = f.record.checks.map((c) => c.report);
  assert.equal(fs.readFileSync(path.join(fx.project, '.claude/reports', reports[0]), 'utf8'), fs.readFileSync(path.join(fx.project, '.claude/reports', reports[1]), 'utf8'), 'two files, the same words');
  assert.equal(last(f.second), 'OK T-1 parked, needs the user: Could not be checked twice: no preview answered for pages/one.txt. Fix that, then reopen.');
  assert.deepEqual([f.record.checks.map((c) => c.verdict), f.record.needsUser.why, f.record.attempts[0].end], [['PARTIAL', 'PARTIAL'], 'not-measured', 'stopped']);
  assert.ok(fx.row('T-1').includes('| ⏸ PARKED needs the user: Could not be checked twice: no preview answered for pages/one.txt. Fix that, then reopen. · '), fx.row('T-1'));
});

test('N6 a report that is only the stub, then one with no verdict line: each is a check that measured nothing, and the second parks the task', opts, async () => {
  const { fx, night } = await unmeasured();
  const g = night.facts.stub;
  assert.match(last(g.stub), /^OK T-2 not measured for [0-9a-f]{7} \(1 of 2\); the row is 🔧 BUILT$/);
  assert.match(last(g.none), /^OK T-2 parked, needs the user: Could not be checked twice: T-2-verify-[0-9a-f]{7}-r2\.md holds no verdict line\. Fix that, then reopen\.$/);
  assert.deepEqual(g.record.checks.map((c) => [c.verdict, c.mute]), [['PARTIAL', true], ['PARTIAL', true]]);
  assert.match(fx.row('T-2'), /\| ⏸ PARKED needs the user: Could not be checked twice: /);
});

test('N6 the third task is done, and the morning report lists both parked tasks with their question', opts, async () => {
  const { fx, night } = await unmeasured();
  assert.deepEqual(endChecks(fx, night, { verified: ['T-3'] }), []);
  assert.deepEqual(refusals(fx), [], 'nothing was refused: a parked verdict is exit 0');
  assert.deepEqual(reportText(fx).text.split('\n'), ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 1 verified, 2 parked', 'VERIFIED (1)', closed('T-3'), 'PARKED — needs your answer (2)',
    '  T-1  planned · touched tonight, last accepted: verdict ".claude/reports/T-1-verify-SHA-r2.md" · parked by the tool: could not be checked · checks tonight: 2 PARTIAL — Could not be checked twice: no preview answered for pages/one.txt. Fix that, then reopen.',
    '  T-2  planned · touched tonight, last accepted: verdict ".claude/reports/T-2-verify-SHA-r2.md" · parked by the tool: could not be checked · checks tonight: 2 PARTIAL — Could not be checked twice: T-2-verify-SHA-r2.md holds no verdict line. Fix that, then reopen.',
    'FLAGGED BY THE NIGHT, in its own words (2)', '  T-1  HH:MM FLAGGED: parked by the tool, could not be checked', '  T-2  HH:MM FLAGGED: parked by the tool, could not be checked', FOOT, 'OK night DATE', '']);
});

// ---------------------------------------------------------------- N8
const rebased = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'rebased.mjs') }; });

test('N8 a slice rebased cleanly onto a main branch that moved: the verifier checks the new commit, and the tool takes it as the builder\'s change', opts, async () => {
  const { fx, night } = await rebased();
  const f = night.facts.rebase;
  assert.equal(f.mainMoved.code, 0); assert.equal(f.cleanRebase.code, 0);
  assert.notEqual(f.clean.sha, f.before['T-1'], 'the rebase made a new commit');
  assert.equal(f.clean.verdict, 'PASS'); assert.equal(f.clean.close.code, 0, f.clean.close.stdout);
  const [att] = f.clean.record.attempts;
  assert.ok(att.sha.startsWith(f.before['T-1']), 'the commit on record stays the one the builder handed in');
  assert.deepEqual([att.landed.map((x) => x.slice(0, 7)), att.end, f.clean.record.pass.checked.slice(0, 7)], [[f.clean.sha], 'passed', f.clean.sha]);
  assert.match(fx.row('T-1'), new RegExp(`\\| ✅ VERIFIED verifier PASS sha ${f.clean.sha} · `));
});

test('N8 a slice rebased with a conflict resolved: the verdict is exit 1 with the command that records the new commit, and goes through after it', opts, async () => {
  const { fx, night } = await rebased();
  const f = night.facts.rebase;
  assert.deepEqual([f.resolved.stopped, f.resolved.continued, f.resolved.rounds], [1, 0, 2], 'the rebase stopped at a conflict, twice, and was finished by hand');
  assert.equal(f.conflict.stale.code, 1);
  assert.match(f.conflict.stale.stdout, new RegExp(`^NEXT: cd ".*/\\.claude/worktrees/agent-a[0-9a-f]{16}" && node ".*/\\.claude/tools/registry\\.mjs" status T-2 "🔧 BUILT" .*\\nERR T-2: the report is about ${f.conflict.sha}, and the commit handed in is ${f.before['T-2']} \\(attempt 1\\); ${f.conflict.sha} neither holds it nor is its rebased copy, so nothing is counted\\.`));
  assert.equal(f.conflict.rebuilt.code, 0, f.conflict.rebuilt.stdout);
  assert.equal(f.conflict.close.code, 0, f.conflict.close.stdout);
  assert.match(fx.row('T-2'), new RegExp(`\\| ✅ VERIFIED verifier PASS sha ${f.conflict.sha} · `));
});

test('N8 the same with the builder\'s worktree removed: nobody can record the new commit, exit 3; the task stays BUILT and is listed with the reason', opts, async () => {
  const { fx, night } = await rebased();
  const f = night.facts.rebase;
  assert.equal(f.gone.verdict, 'PASS');
  assert.equal(f.gone.close.code, 3);
  assert.match(last(f.gone.close), new RegExp(`^ERR T-3: the report is about ${f.gone.sha}, and the commit handed in is ${f.before['T-3']} \\(attempt 1\\); .*, and the builder's worktree \\(\\.claude/worktrees/agent-a[0-9a-f]{16}, branch worktree-agent-a[0-9a-f]{16}\\) is gone or no longer on its branch, so the commit cannot be recorded again overnight$`));
  assert.match(fx.row('T-3'), new RegExp(`\\| 🔧 BUILT sha ${f.before['T-3']}, check not run by the builder · `));
  assert.deepEqual(refusals(fx), [['T-2', 'verdict', 1, 'stale-sha'], ['T-3', 'verdict', 3, 'stale-sha']]);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2'] }), []);
  const lines = reportText(fx).text.split('\n');
  assert.deepEqual([...lines.slice(0, 5), ...lines.slice(6, 7), ...lines.slice(8)], ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 2 verified, 1 built', 'VERIFIED (2)', closed('T-1'),
    closed('T-2', ' · PASS tonight for SHA (attempt 1) · ⚠ 1 refused (last: verdict exit 1 T-2: the report is about SHA, and the commit handed in is SHA (attempt 1); SHA neither …)'), 'BUILT (1)',
    'FLAGGED BY THE NIGHT, in its own words (1)', FOOT, 'OK night DATE', '']);
  assert.equal(lines[5], '  T-3  planned · touched tonight, last accepted: status "🔧 BUILT sha SHA, check not run by the builder" · attempt 1: handed in SHA, checks: none set up · ⚠ 1 refused (last: verdict exit 3 T-3: the report is about SHA, and the commit handed in is SHA (attempt 1); SHA neither …)');
});

// ---------------------------------------------------------------- N13
const FOUR = [...TASKS, { id: 'T-4', title: 'Page four', file: 'pages/four.txt' }];
const broken = once(async () => {
  const fx = makeProject({ tasks: FOUR });
  // before the night: T-3 is a parked row with no record (parked before the tool kept one), and T-2's record is not on this disk
  const file = path.join(fx.project, '.claude', 'TASKS.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(\| T-3 \|.*\| )⬜ OPEN/, '$1⏸ PARKED waits for the client\'s logo'));
  fs.rmSync(path.join(fx.state, 'tasks', 'T-3.json'));
  fx.git('add', '--', '.claude/TASKS.md'); fx.git('commit', '-q', '-m', 'T-3 is parked');
  fx.env.CLOCKWORK_FAKE_OFFLOADED = path.join(fx.state, 'tasks', 'T-2.json');
  return { fx, night: await runNight(fx, 'records-broken.mjs') };
});

test('N13 a damaged record and an offloaded one each cost their own task only: exit 3, and neither file is overwritten', opts, async () => {
  const { fx, night } = await broken();
  const f = night.facts.broken;
  assert.equal(f.verdict, 'PASS');
  assert.equal(f.corrupt.code, 3);
  assert.match(last(f.corrupt), /^ERR T-1: its record \.claude\/\.state\/tasks\/T-1\.json cannot be used \(not JSON, or another version or ID\)\. It is not overwritten/);
  assert.equal(fs.readFileSync(path.join(fx.state, 'tasks', 'T-1.json'), 'utf8'), '{ "v": 1, "id": "T-1", "attempts": [');
  assert.match(fx.row('T-1'), /\| 🔧 BUILT sha [0-9a-f]{7}, check not run by the builder · /, 'a PASS report was there, and the task is not closed');
  assert.match(f.offloaded, /^blocked: ERR T-2: its record \.claude\/\.state\/tasks\/T-2\.json is /);
  assert.deepEqual(night.facts['T-2.offloadedCalls'].map((c) => [c.what, c.code]), [['start', 3]]);
  assert.match(fx.row('T-2'), /\| ⬜ OPEN · opened/);
});

test('N13 a parked task whose record is deleted in the night is still parked: start and verdict are exit 3', opts, async () => {
  const { fx, night } = await broken();
  const f = night.facts.broken;
  for (const r of [f.parked, f.parkedAgain]) assert.match(r, /^blocked: ERR T-3 is parked and waits for the user: Parked before the tool kept state: see the row\. Reopen, or void it\?/);
  assert.equal(f.parkedVerdict.code, 3); assert.match(last(f.parkedVerdict), /^ERR T-3 is parked and waits for the user: .* No verdict is taken until then\./);
  assert.match(fx.row('T-3'), /\| ⏸ PARKED waits for the client's logo · opened/);
  assert.deepEqual(refusals(fx), [['T-1', 'verdict', 3, 'state-corrupt'], ['T-2', 'start', 3, 'state-offloaded'], ['T-3', 'start', 3, 'parked'], ['T-3', 'start', 3, 'parked'], ['T-3', 'verdict', 3, 'parked']]);
});

test('N13 the fourth task is done; `check` names the two records, and the morning report lists each task with its reason', opts, async () => {
  const { fx, night } = await broken();
  const problems = endChecks({ ...fx, tasks: FOUR }, night, { verified: ['T-4'] });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^registry\.mjs check: [^]*T-1: its record \.claude\/\.state\/tasks\/T-1\.json cannot be used[^]*T-2: its record \.claude\/\.state\/tasks\/T-2\.json is /);
  const lines = reportText(fx).text.split('\n');
  assert.deepEqual([...lines.slice(0, 6), lines[7], ...lines.slice(9)], ['Night DATE HH:MM → HH:MM · last activity HH:MM · 4 planned · by status now: 1 verified, 1 built, 1 open, 1 parked', 'VERIFIED (1)', closed('T-4'), 'BUILT (1)',
    '  T-1  planned · touched tonight, last accepted: status "🔧 BUILT sha SHA, check not run by the builder" · its record could not be read · ⚠ 1 refused (last: verdict exit 3 T-1: its record .claude/.state/tasks/T-1.json cannot be used (not JSON, or another version or ID). …)',
    'OPEN (1)', 'PARKED — needs your answer (1)',
    'FLAGGED BY THE NIGHT, in its own words (2)', '  T-1  HH:MM FLAGGED: its record cannot be used', '  T-2  HH:MM FLAGGED: its record is not on this disk', FOOT, 'OK night DATE', '']);
  assert.match(lines[6], /^ {2}T-2 {2}planned · touched tonight, nothing accepted · its record could not be read · ⚠ 1 refused \(last: start exit 3 T-2: its record \.claude\/\.state\/tasks\/T-2\.json is /);
  assert.match(lines[8], /^ {2}T-3 {2}planned · touched tonight, nothing accepted · ⚠ 3 refused \(last: verdict exit 3 T-3 is parked and waits for the user: .*…\) — waits for the client's logo · opened DATE$/);
});

// ---------------------------------------------------------------- N15, second half
const again = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'failed-again.mjs') }; });

test('N15 a change that failed its check is handed in again after a rebase: refused, though its commit id is new; with the fix on top it is taken', opts, async () => {
  const { fx, night } = await again();
  const f = night.facts.again;
  assert.equal(f.verdict, 'BLOCK'); assert.equal(f.block.code, 0, f.block.stdout);
  assert.equal(f.mainMoved.code, 0); assert.equal(f.start.code, 0, f.start.stdout); assert.equal(f.rebase.code, 0, f.rebase.stdout);
  assert.notEqual(f.rebased, f.sha, 'the rebase made a new commit');
  assert.equal(f.sameAgain.code, 1);
  assert.equal(last(f.sameAgain), `ERR T-1: this change already failed a check (T-1-verify-${f.sha}.md: the same commits, rebased), so it is not handed in again. Commit the fix on top, then set 🔧 BUILT from this worktree`);
  assert.match(f.rowAfterRefusal, new RegExp(`\\| ⬜ OPEN verifier BLOCK sha ${f.sha} · 1 of 2 failed checks · `));
  assert.equal(f.fixed.code, 0, f.fixed.stdout);
  assert.deepEqual(f.record.attempts.map((a) => [a.n, a.end]), [[1, 'blocked'], [2, 'passed']]);
});

test('N15 ✅ VERIFIED written by hand is refused while the tool has not read the report, even with a real PASS file; `verdict` then closes it', opts, async () => {
  const { fx, night } = await again();
  const f = night.facts.again;
  assert.equal(f.verdict2, 'PASS');
  assert.equal(f.byHand.code, 1);
  assert.match(f.byHand.stdout, /^NEXT: registry\.mjs verdict T-1 \.claude\/reports\/T-1-verify-[0-9a-f]{7}\.md\nERR T-1: ✅ VERIFIED is set by the tool when it reads the verifier's report \(registry\.mjs verdict T-1 <the verdict file>\): no PASS is on record for the commit handed in \([0-9a-f]{7}\)$/);
  assert.equal(f.close.code, 0, f.close.stdout);
  assert.deepEqual(refusals(fx), [['T-1', 'status', 1, 'already-failed'], ['T-1', 'status', 1, 'no-verdict']]);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  assert.equal(plain(reportText(fx).text.split('\n')[2]), closed('T-1', ' · checks tonight: 1 BLOCK · PASS tonight for SHA (attempt 2) · ⚠ 2 refused (last: status exit 1 T-1: ✅ VERIFIED is set by the tool when it reads the verifier\'s report (registry.mjs verdict T-1 <t…)'));
});
