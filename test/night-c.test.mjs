import './home.mjs';
// Whole nights, part 2 (see night-b.test.mjs for how a night runs): a builder that dies, with and without a first
// commit, and is replaced once, and whose own commits are never verified (N2, N2b); a task that fails its check
// twice and is parked by the tool (N4); the window dying and the next morning (N10); a window that never starts
// working (N16). N5, N6, N8, N13 and the second half of N15 are in night-e.test.mjs.
// Offline. Run: node --test --test-timeout=180000 test/night-c.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TASKS, cleanup, daySession, endChecks, journalOf, launchOf, makeProject, reportText, runNight, shiftNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };
const FOOT = 'Each task is listed by the status its row has now, with what the tool recorded about its attempts and its checks.';
// a task the night closed, as the report lists it
const closed = (id) => `  ${id}  planned · touched tonight, last accepted: verdict ".claude/reports/${id}-verify-SHA.md" · PASS tonight for SHA (attempt 1)`;
const plain = (text) => text.replace(/\b\d\d:\d\d\b/g, 'HH:MM').replace(/\b\d{4}-\d\d-\d\d\b/g, 'DATE').replace(/\b[0-9a-f]{7}\b/g, 'SHA');

// ---------------------------------------------------------------- N2, N2b
const dies = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'builder-dies.mjs') }; });

for (const [name, key, id] of [['after its first commit (N2)', 'afterCommit', 'T-1'], ['before its first commit (N2b)', 'beforeCommit', 'T-2']]) {
  test(`a builder dies ${name}: a builder sent at once is told to wait, with the time \`show\` prints; nothing is replaced yet`, opts, async () => {
    const { night } = await dies();
    const f = night.facts[key];
    assert.equal(f.died, true);
    assert.match(f.rowAfterDeath, /⬜ OPEN/);
    const at = new RegExp(`^blocked: ERR ${id} is held by attempt 1 \\(\\.claude/worktrees/agent-a[0-9a-f]{16}, branch worktree-agent-a[0-9a-f]{16}, started .* local time\\); builder 1 may still be working\\. A retry may start at (\\d\\d:\\d\\d)\\. Take another item and come back`).exec(f.early)?.[1];
    assert.ok(at, f.early);
    assert.deepEqual(night.facts[`${id}.earlyCalls`].map((c) => [c.what, c.code]), [['start', 1]], 'the builder stopped at the refusal and reported');
    assert.ok(f.showEarly.includes(`\nretry: from ${at} local time (builder 1 may still be working)\n`), f.showEarly);
    assert.ok(f.showLater.includes('\nretry: may start now (quiet 31 min)\n'), f.showLater);
  });

  test(`a builder dies ${name}: after 30 quiet minutes a fresh builder takes over in a new worktree and the task is done on attempt 2`, opts, async () => {
    const { fx, night } = await dies();
    const f = night.facts[key], [one, two, ...more] = f.record.attempts;
    assert.equal(f.retryBuilt, true);
    assert.equal(more.length, 0);
    assert.deepEqual([one.end, one.left.why, one.branch, one.takeover], ['superseded', 'quiet 31 min', f.oldBranch, false]);
    assert.deepEqual([two.takeover, two.night, two.branch, two.end], [true, launchOf(fx).stopEpoch, f.newBranch, 'passed']);
    assert.deepEqual([f.record.pass.attempt, f.record.pass.sha, f.record.checks.map((c) => c.verdict)], [2, two.sha, ['PASS']], 'the PASS on record is for the new builder\'s commit');
    assert.ok(![f.oldWorktree, f.earlyWorktree].includes(f.newWorktree), 'a fresh worktree');
    // what the old attempt made itself: one commit, or none when it stopped before its first (then every later commit holds its base, and that is fine)
    assert.equal(one.left.own.length, key === 'afterCommit' ? 1 : 0);
    assert.equal(fx.git('rev-list', '--count', `main..${f.oldBranch}`), key === 'afterCommit' ? '1' : '0');
    if (key === 'afterCommit') assert.equal(fx.git('rev-parse', f.oldBranch), one.left.own[0]);
    assert.equal(fx.git('merge-base', two.sha, f.oldBranch), fx.base, 'the new builder started from the base, without the old commits');
    assert.equal(night.transcript.filter((e) => e.kind === 'agent-died').length, 2);
    assert.equal(f.verdict, 'PASS');
    assert.equal(f.close.code, 0, f.close.stdout);
    assert.match(fx.row(id), new RegExp(`✅ VERIFIED verifier PASS sha ${f.sha}.* · attempt 2 started · attempt 1 \\(branch ${f.oldBranch}\\) replaced: quiet 31 min`));
    assert.ok(two.sha.startsWith(f.sha), 'the commit the tool recorded at BUILT is the one that was verified');
  });

  test(`a builder dies ${name}: the old builder wakes late, and every write of it is refused with exit 3`, opts, async () => {
    const { night } = await dies();
    const f = night.facts[key];
    for (const r of [f.lateWrite, f.lateNote]) { assert.equal(r.code, 3, r.stdout); assert.match(r.stdout, new RegExp(`ERR ${id}: your attempt was replaced by a new builder; stop and report`)); }
    assert.doesNotMatch(f.rowAfterLateWrite, /late report|late note/);
  });
}

test('a builder dies: the other tasks are done, and nothing is closed without a PASS for its commit', opts, async () => {
  const { fx, night } = await dies();
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  assert.equal(fs.readFileSync(fx.ledger, 'utf8').split('\n').filter((l) => /VERIFIED sha/.test(l)).length, 3);
});

test('a builder dies: the morning report says which attempt was replaced, on what evidence, and that the retry is used up', opts, async () => {
  const { fx } = await dies();
  const lines = reportText(fx).text.split('\n');
  assert.deepEqual([lines[0], lines[1], lines[4], ...lines.slice(5)], ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 3 verified', 'VERIFIED (3)', closed('T-3'), FOOT, 'OK night DATE', '']);
  for (const [n, id] of [[2, 'T-1'], [3, 'T-2']]) assert.match(lines[n], new RegExp(`^  ${id}  planned · touched tonight, last accepted: verdict "\\.claude/reports/${id}-verify-SHA\\.md" · attempt 1 replaced tonight \\(quiet 31 min\\), branch worktree-agent-a[0-9a-f]{16} left for you · retry used up \\(1 of 1\\) · PASS tonight for SHA \\(attempt 2\\) · ⚠ ${id === 'T-1' ? 4 : 3} refused \\(last: append exit 3 ${id}: your attempt was replaced by a new builder; stop and report\\. .*…\\)$`));
});

test('a builder dies (N2): a verifier\'s PASS for the replaced builder\'s own commit is refused, exit 3; with no commit of its own (N2b) nothing is fenced', opts, async () => {
  const { fx, night } = await dies();
  const f = night.facts.afterCommit;
  assert.equal(f.oldVerdict.code, 3, f.oldVerdict.stdout);
  assert.match(f.oldVerdict.stdout, new RegExp(`^ERR T-1: ${f.oldHead} holds the commits of attempt 1 \\(branch ${f.oldBranch}\\), which was replaced: nothing that includes them is verified\\. The check is run on the commit the new builder handed in \\(${f.sha}\\)$`));
  assert.equal(night.facts[`T-1.verdictWrite.${f.oldHead}old`].blocked, false, 'the verifier did write a PASS report for the old commit');
  assert.deepEqual(journalOf(fx).filter((l) => l.cmd === 'verdict' && l.exit !== 0).map((l) => [l.id, l.exit, l.why]), [['T-1', 3, 'replaced']]);
  assert.ok(!f.record.checks.some((c) => c.checked.startsWith(f.oldHead)), 'nothing about the old commit is counted');
  // N2b: the first builder made no commit, so its fence is empty: the new builder's commit holds the old base, like every commit, and was verified
  const g = night.facts.beforeCommit;
  assert.deepEqual([g.record.attempts[0].left.own, g.record.attempts[0].left.head, g.close.code], [[], fx.base, 0]);
});

// ---------------------------------------------------------------- N4
const fails = once(async () => { const fx = makeProject({ tasks: TASKS }); const night = await runNight(fx, 'fails-twice.mjs'); return { fx, night, morning: daySession(fx, 'fails-twice.mjs') }; });

const QUESTION = 'Failed 2 checks (reports T-1-verify-SHA.md, T-1-verify-SHA.md). Reopen with a changed brief, or void it?';
test('N4 a task fails its check twice: the tool counts the BLOCKs itself; the first sends the row back to OPEN, the second parks it with the question', opts, async () => {
  const { fx, night } = await fails();
  const { attempts, record } = night.facts;
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0].sha, attempts[1].sha);
  for (const a of attempts) {
    assert.equal(a.verdict, 'BLOCK');
    assert.equal(a.byHand.code, 1, 'a ✅ written by hand on a BLOCK report is refused');
    assert.match(a.byHand.stdout, /ERR ✅ VERIFIED evidence refused: .*no "VERDICT: PASS/);
    assert.equal(a.tool.code, 0, a.tool.stdout);
    assert.match(fs.readFileSync(`${fx.project}/.claude/reports/T-1-verify-${a.sha}.md`, 'utf8'), /^VERDICT: BLOCK · checks · /);
  }
  assert.match(attempts[0].tool.stdout, new RegExp(`\\nOK T-1 verifier BLOCK for ${attempts[0].sha}: 1 of 2 failed checks; the row is ⬜ OPEN$`));
  assert.match(attempts[0].row, new RegExp(`\\| ⬜ OPEN verifier BLOCK sha ${attempts[0].sha} · 1 of 2 failed checks · \\.claude/reports/T-1-verify-${attempts[0].sha}\\.md · `));
  assert.equal(plain(attempts[1].tool.stdout.split('\n').pop()), `OK T-1 parked, needs the user: ${QUESTION}`, 'exit 0, and the answer says "parked"');
  assert.ok(plain(fx.row('T-1')).includes(`| ⏸ PARKED needs the user: ${QUESTION} · `), fx.row('T-1'));
  // each rebuild was a new attempt by a new builder; the checks are on record with the builder's own commit
  assert.deepEqual(record.attempts.map((a) => [a.n, a.takeover, a.end, a.sha.slice(0, 7)]), [[1, false, 'blocked', attempts[0].sha], [2, false, 'stopped', attempts[1].sha]]);
  assert.deepEqual(record.checks.map((c) => [c.attempt, c.verdict, c.sha.slice(0, 7), c.night]), attempts.map((a, i) => [i + 1, 'BLOCK', a.sha, launchOf(fx).stopEpoch]));
  assert.deepEqual([record.needsUser.why, plain(record.needsUser.question), record.pass], ['failed-checks', QUESTION, null]);
});

test('N4 a task fails its check twice: nothing the night tries moves the parked task (a third builder, a retry with a reason, a status, a late PASS, reopen), and the others are done', opts, async () => {
  const { fx, night } = await fails();
  const f = night.facts;
  assert.match(f.third, /^blocked: ERR T-1 is parked and waits for the user: Failed 2 checks /);
  for (const [name, why] of [['thirdStart', 'T-1 is parked and waits for the user'], ['withReason', 'T-1 is parked and waits for the user'], ['status', 'T-1 is parked and waits for the user'], ['lateVerdict', 'T-1 is parked and waits for the user: .* No verdict is taken until then'], ['reopen', 'reopen T-1 is the user\'s to run, by day']]) {
    assert.equal(f[name].code, 3, `${name}: ${f[name].stdout}`); assert.match(f[name].stdout, new RegExp(`(^|\\n)ERR ${why}`), name);
  }
  assert.equal(f.note.code, 0, 'a note is still taken');
  assert.deepEqual(journalOf(fx).filter((l) => l.k === 'reg' && l.id === 'T-1' && l.exit === 3).map((l) => [l.cmd, l.why]), [['start', 'parked'], ['start', 'parked'], ['start', 'parked'], ['status', 'parked'], ['verdict', 'parked'], ['reopen', 'overnight']]);
  assert.equal(f.flag.blocked, false);
  assert.match(fs.readFileSync(fx.ledger, 'utf8'), /\| T-1 \| FLAGGED: parked by the tool after 2 failed checks \| retries 1 \|/);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-2', 'T-3'] }), []);
});

test('N4 a task fails its check twice: the morning report lists it as parked by the tool, with the question; the next session start names it', opts, async () => {
  const { fx, morning } = await fails();
  const lines = reportText(fx).text.split('\n');
  assert.deepEqual(lines, ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 2 verified, 1 parked', 'VERIFIED (2)', closed('T-2'), closed('T-3'), 'PARKED — needs your answer (1)',
    `  T-1  planned · touched tonight, last accepted: append "the night's note: both reports are in .claude/reports" · the night's last verdict read T-1-verify-SHA.md · parked by the tool: failed checks · checks tonight: 2 BLOCK · ⚠ 8 refused (last: reopen exit 3 reopen T-1 is the user's to run, by day: overnight a parked task stays parked. Take the next item) — ${QUESTION}`,
    'FLAGGED BY THE NIGHT, in its own words (1)', '  T-1  HH:MM FLAGGED: parked by the tool after 2 failed checks', FOOT, 'OK night DATE', '']);
  assert.equal(plain(morning.done.facts.report.stdout) + '\n', lines.join('\n'), 'the same report the next morning');
  assert.ok(plain(morning.done.facts.sessionStart).includes(`\nPARKED T-1: ${QUESTION}\n`), morning.done.facts.sessionStart);
});

test('N4 by day the user reopens the parked task: the count starts again, and a builder can take it', opts, async () => {
  const { fx } = await fails();
  const r = fx.reg('reopen', 'T-1', '--reason', 'the brief is changed: the page keeps its old title');
  assert.equal(r.code, 0, r.out);
  assert.match(fx.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the brief is changed: the page keeps its old title · /);
  const show = fx.reg('show', 'T-1', '--json'), task = JSON.parse(show.out.trim().split('\n').pop()).task;
  assert.deepEqual([task.parked, task.failedChecks, task.failLimit], [false, 0, 2]);
  assert.equal(fx.reg('check').code, 0);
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
  assert.equal(night.hooks.filter((h) => h.event === 'Stop').length, 4, 'T-1\'s three turn ends and the one while T-2\'s builder ran; none for the crash');
  assert.equal(night.hooks.filter((h) => h.event === 'SessionEnd').length, 0);
  assert.match(night.log, /CLAUDE EXITED pid=\d+ \(heartbeat ends\)/);
  assert.equal(night.lockReleased, true);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1'] }), []);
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

test('N10 the morning report: `registry.mjs night` lists verified, built and never reached, with the last activity', opts, async () => {
  const { morning } = await died();
  const { report } = morning.done.facts;
  assert.equal(report.code, 0, report.stdout);
  assert.equal(plain(report.stdout), ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 1 verified, 1 built, 1 no registry command tonight', 'VERIFIED (1)', closed('T-1'),
    'BUILT (1)', '  T-2  planned · touched tonight, last accepted: status "🔧 BUILT sha SHA, check not run by the builder" · attempt 1: handed in SHA, checks: none set up', 'NO REGISTRY COMMAND TONIGHT (1)', '  T-3  planned', FOOT, 'OK night DATE'].join('\n'));
});

test('N10 the morning report: with no handover, the next session start names what the night left and saves the report', opts, async () => {
  const { fx, morning } = await died();
  const ctx = plain(morning.done.facts.sessionStart);
  assert.ok(ctx.includes('The last night (launched DATE HH:MM, stop time HH:MM), tasks by their status now: 1 verified (T-1) · 1 built (T-2) · 1 no registry command tonight (T-3) · 0 flagged by the night · the guard refused 0, Claude Code 0.\nFull report: node .claude/tools/registry.mjs night (saved: .claude/.state/reports/NIGHT-DATE.md)'), ctx);
  const saved = fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).filter((f) => /^NIGHT-\d{4}-\d\d-\d\d\.md$/.test(f));
  assert.equal(saved.length, 1);
  assert.match(fs.readFileSync(path.join(fx.project, '.claude/.state/reports', saved[0]), 'utf8'), /BUILT \(1\)\n {2}T-2 {2}planned · touched tonight, last accepted: status "🔧 BUILT sha [0-9a-f]{7}, check not run by the builder" · attempt 1: handed in [0-9a-f]{7}, checks: none set up\n/);
  assert.deepEqual(morning.done.stops.filter((x) => x.blocked), [], 'the saved report does not make the doctor block the day session\'s turn end');
  // the saved report quotes refused commands and may hold absolute paths: it is in the folder the installer git-ignores
  assert.equal(fx.git('check-ignore', `.claude/.state/reports/${saved[0]}`), `.claude/.state/reports/${saved[0]}`);
  assert.doesNotMatch(fx.git('status', '--porcelain', '--untracked-files=all'), /\.state|reports\/NIGHT-/, 'git does not see it');
  assert.equal(fx.reg('check').code, 0);
});

test('N10 seen hours later: the report states when the last activity was, and where to look', opts, async () => {
  const { fx } = await died();
  shiftNight(fx, 5 * 3600); // the night ran from 5 hours ago to 4 hours ago, and its window died in the first minute
  const report = fx.reg('night');
  assert.equal(report.code, 0, report.out);
  assert.match(report.out.split('\n')[1], /^Last activity \d\d:\d\d, (5\d min|1 h 0 min) before the stop time\. The night's window is gone: its lock is released\. The heartbeat log: \.claude\/\.state\/overnight-\d{4}-\d\d-\d\d\.log\.$/);
  assert.match(report.out, /BUILT \(1\)\n {2}T-2 /);
});

// ---------------------------------------------------------------- N16
const neverStarted = once(async () => {
  const fx = makeProject({ tasks: TASKS });
  const first = await runNight(fx, 'never-started.mjs');
  const firstLaunch = launchOf(fx), firstReport = reportText(fx);
  const morning = daySession(fx, 'never-started.mjs');
  const second = await runNight(fx, 'never-started.mjs', { exportName: 'flagged' });
  return { fx, first, firstLaunch, firstReport, morning, second };
});

test('N16 the window never starts working: the report exists, says so, and lists every task as never reached', opts, async () => {
  const { fx, first, firstReport, morning } = await neverStarted();
  assert.equal(first.done.crashed, true);
  assert.equal(first.tools.length, 0, 'the window made no tool call');
  assert.equal(firstReport.code, 0, firstReport.text);
  assert.equal(firstReport.text, ['Night DATE HH:MM → HH:MM · 3 planned · by status now: 3 no registry command tonight',
    'Launched HH:MM. Nothing was recorded after the launch: no shell command, edit or agent launch, no task command, no refusal (3 planned tasks). Look at .claude/.state/overnight-DATE.log.',
    'The ledger (PM/overnight/OVERNIGHT-LEDGER.md) does not exist, so no FLAGGED line of the night can be shown.',
    'NO REGISTRY COMMAND TONIGHT (3)', '  T-1  planned', '  T-2  planned', '  T-3  planned', FOOT, 'OK night DATE', ''].join('\n'));
  assert.equal(plain(morning.done.facts.report.stdout) + '\n', firstReport.text);
  const ctx = plain(morning.done.facts.sessionStart);
  assert.ok(ctx.includes('The last night (launched DATE HH:MM, stop time HH:MM), tasks by their status now: 3 no registry command tonight (T-1, T-2, T-3) · 0 flagged by the night · the guard refused 0, Claude Code 0.\nLaunched HH:MM. Nothing was recorded after the launch: no shell command, edit or agent launch, no task command, no refusal (3 planned tasks).'), ctx);
  assert.ok(fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).some((f) => /^NIGHT-\d{4}-\d\d-\d\d\.md$/.test(f)), 'the day session saved the first night\'s report');
});

test('N16 a second night: its report replaces the first, and shows the ledger\'s FLAGGED line for an item with no task ID', opts, async () => {
  const { fx, firstLaunch, second } = await neverStarted();
  assert.equal(second.facts.ledger.blocked, false);
  assert.ok(launchOf(fx).startEpoch > firstLaunch.startEpoch, 'the launch record holds the latest launch only');
  assert.deepEqual(journalOf(fx), [], 'no task command, no refusal');
  const report = reportText(fx);
  assert.equal(report.text, ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 3 no registry command tonight', 'NO REGISTRY COMMAND TONIGHT (3)', '  T-1  planned', '  T-2  planned', '  T-3  planned',
    'FLAGGED BY THE NIGHT, in its own words (1)', '  the footer copy  HH:MM FLAGGED: no preview route for the branch', FOOT, 'OK night DATE', ''].join('\n'));
  // both nights keep a saved report: the first was saved by the day session, the second gets its own file
  const before = fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).filter((f) => f.startsWith('NIGHT-'));
  const write = fx.reg('night', '--write');
  assert.match(write.out, /\nsaved \.claude\/\.state\/reports\/NIGHT-\d{4}-\d\d-\d\d(-\d{4})?\.md\nOK night/);
  assert.equal(fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).filter((f) => f.startsWith('NIGHT-')).length, before.length + 1);
});
