import './home.mjs';
// Whole nights, part 2 (see night-b.test.mjs for how a night runs): a builder that dies, with and without a first
// commit, and is replaced once (N2, N2b); a task that fails its check twice (N4); the window dying and the next
// morning (N10); a window that never starts working (N16). Checks are not counted yet: N4 proves what the night
// does today, and states the rest as an expected failure (todo) naming the step that must make it pass.
// Offline. Run: node --test --test-timeout=180000 test/night-c.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TASKS, cleanup, daySession, endChecks, journalOf, launchOf, makeProject, reportText, runNight, shiftNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };
const pending = (step) => ({ ...opts, todo: supported ? `expected failure until ${step}` : false });
const FOOT = 'Each task is listed by the status its row has now, with what the tool recorded about its attempts. Which checks passed or failed in the night is not worked out yet.';
// a task the night closed, as the report lists it
const closed = (id) => `  ${id}  planned · touched tonight, last accepted: status "✅ VERIFIED verifier PASS sha SHA · .claude/reports/${id}-…" · attempt 1: handed in SHA`;
const plain = (text) => text.replace(/\b\d\d:\d\d\b/g, 'HH:MM').replace(/\b\d{4}-\d\d-\d\d\b/g, 'DATE').replace(/\b[0-9a-f]{7}\b/g, 'SHA');

// ---------------------------------------------------------------- N2, N2b
const dies = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'builder-dies.mjs') }; });

for (const [name, key, id] of [['after its first commit (N2)', 'afterCommit', 'T-1'], ['before its first commit (N2b)', 'beforeCommit', 'T-2']]) {
  test(`a builder dies ${name}: a builder sent at once is told to wait, with the time \`show\` prints; nothing is replaced yet`, opts, async () => {
    const { night } = await dies();
    const f = night.facts[key];
    assert.equal(f.died, true);
    assert.match(f.rowAfterDeath, /⬜ OPEN/);
    const at = new RegExp(`^blocked: ERR ${id} is held by attempt 1 \\(\\.claude/worktrees/agent-a[0-9a-f]{16}, branch worktree-agent-a[0-9a-f]{16}, started .* UTC\\); builder 1 may still be working\\. A retry may start at (\\d\\d:\\d\\d)\\. Take another item and come back`).exec(f.early)?.[1];
    assert.ok(at, f.early);
    assert.deepEqual(night.facts[`${id}.earlyCalls`].map((c) => [c.what, c.code]), [['start', 1]], 'the builder stopped at the refusal and reported');
    assert.ok(f.showEarly.includes(`\nretry: from ${at} (builder 1 may still be working)\n`), f.showEarly);
    assert.ok(f.showLater.includes('\nretry: may start now (quiet 31 min)\n'), f.showLater);
  });

  test(`a builder dies ${name}: after 30 quiet minutes a fresh builder takes over in a new worktree and the task is done on attempt 2`, opts, async () => {
    const { fx, night } = await dies();
    const f = night.facts[key], [one, two, ...more] = f.record.attempts;
    assert.equal(f.retryBuilt, true);
    assert.equal(more.length, 0);
    assert.deepEqual([one.end, one.left.why, one.branch, one.takeover], ['superseded', 'quiet 31 min', f.oldBranch, false]);
    assert.deepEqual([two.takeover, two.night, two.branch, two.end], [true, launchOf(fx).stopEpoch, f.newBranch, null]);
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
  for (const [n, id] of [[2, 'T-1'], [3, 'T-2']]) assert.match(lines[n], new RegExp(`^  ${id}  planned · touched tonight, last accepted: status "✅ VERIFIED verifier PASS sha SHA · \\.claude/reports/${id}-…" · attempt 1 replaced tonight \\(quiet 31 min\\), branch worktree-agent-a[0-9a-f]{16} left for you · retry used up \\(1 of 1\\) · attempt 2: handed in SHA · ⚠ 3 refused \\(last: append exit 3 ${id}: your attempt was replaced by a new builder; stop and report\\. .*…\\)$`));
});

test('a builder dies: a verdict on a commit that holds the replaced attempt\'s own commits is refused', { skip: 'pending: step 4 (the commit fence in verdict)' }, () => {});

// ---------------------------------------------------------------- N4
const fails = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'fails-twice.mjs') }; });

test('N4 a task fails its check twice: a BLOCK verdict never closes it, and it goes back to OPEN each time', opts, async () => {
  const { fx, night } = await fails();
  const { attempts } = night.facts;
  // each rebuild is a new attempt, not a takeover: the row going back to OPEN ended the attempt that had handed in
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.state, 'tasks', 'T-1.json'), 'utf8')).attempts.map((a) => [a.n, a.takeover, a.end, !!a.sha]), [[1, false, 'returned', true], [2, false, 'returned', true]]);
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
  assert.deepEqual(endChecks(fx, night, { verified: ['T-2', 'T-3'] }), []);
});

test('N4 a task fails its check twice: the morning report lists it as open, with the night\'s last status, and shows the FLAGGED line', opts, async () => {
  const { fx } = await fails();
  const report = reportText(fx);
  const lines = report.text.split('\n');
  // T-1: the two tries to close it on a BLOCK verdict and the main session's own `start` were refused, and the line counts them
  assert.match(lines[5], /^ {2}T-1 {2}planned · touched tonight, last accepted: status "⬜ OPEN verifier BLOCK sha SHA \(failed check 2\)" · ⚠ 3 refused \(last: start exit 1 run it from the builder's worktree: overnight no task is built in the main checkout\)$/);
  assert.deepEqual([...lines.slice(0, 5), ...lines.slice(6)], ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 2 verified, 1 open', 'VERIFIED (2)', closed('T-2'), closed('T-3'),
    'OPEN (1)', 'FLAGGED BY THE NIGHT, in its own words (1)', '  T-1  HH:MM FLAGGED after 2 failed attempts', FOOT, 'OK night DATE', '']);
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
  assert.equal(plain(report.stdout), ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 1 verified, 1 built, 1 never reached', 'VERIFIED (1)', closed('T-1'),
    'BUILT (1)', '  T-2  planned · touched tonight, last accepted: status "🔧 BUILT sha SHA, check not run by the builder" · attempt 1: handed in SHA', 'NEVER REACHED (1)', '  T-3  planned', FOOT, 'OK night DATE'].join('\n'));
});

test('N10 the morning report: with no handover, the next session start names what the night left and saves the report', opts, async () => {
  const { fx, morning } = await died();
  const ctx = plain(morning.done.facts.sessionStart);
  assert.ok(ctx.includes('The last night (launched DATE HH:MM, stop time HH:MM), tasks by their status now: 1 verified (T-1) · 1 built (T-2) · 1 never reached (T-3) · 0 flagged by the night · the guard refused 0, Claude Code 0.\nFull report: node .claude/tools/registry.mjs night (saved: .claude/.state/reports/NIGHT-DATE.md)'), ctx);
  const saved = fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).filter((f) => /^NIGHT-\d{4}-\d\d-\d\d\.md$/.test(f));
  assert.equal(saved.length, 1);
  assert.match(fs.readFileSync(path.join(fx.project, '.claude/.state/reports', saved[0]), 'utf8'), /BUILT \(1\)\n {2}T-2 {2}planned · touched tonight, last accepted: status "🔧 BUILT sha [0-9a-f]{7}, check not run by the builder" · attempt 1: handed in [0-9a-f]{7}\n/);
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
  assert.equal(firstReport.text, ['Night DATE HH:MM → HH:MM · 3 planned · by status now: 3 never reached',
    'Launched HH:MM. Nothing was recorded after the launch: no shell command, edit or agent launch, no task command, no refusal (3 planned tasks). Look at .claude/.state/overnight-DATE.log.',
    'The ledger (PM/overnight/OVERNIGHT-LEDGER.md) does not exist, so no FLAGGED line of the night can be shown.',
    'NEVER REACHED (3)', '  T-1  planned', '  T-2  planned', '  T-3  planned', FOOT, 'OK night DATE', ''].join('\n'));
  assert.equal(plain(morning.done.facts.report.stdout) + '\n', firstReport.text);
  const ctx = plain(morning.done.facts.sessionStart);
  assert.ok(ctx.includes('The last night (launched DATE HH:MM, stop time HH:MM), tasks by their status now: 3 never reached (T-1, T-2, T-3) · 0 flagged by the night · the guard refused 0, Claude Code 0.\nLaunched HH:MM. Nothing was recorded after the launch: no shell command, edit or agent launch, no task command, no refusal (3 planned tasks).'), ctx);
  assert.ok(fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).some((f) => /^NIGHT-\d{4}-\d\d-\d\d\.md$/.test(f)), 'the day session saved the first night\'s report');
});

test('N16 a second night: its report replaces the first, and shows the ledger\'s FLAGGED line for an item with no task ID', opts, async () => {
  const { fx, firstLaunch, second } = await neverStarted();
  assert.equal(second.facts.ledger.blocked, false);
  assert.ok(launchOf(fx).startEpoch > firstLaunch.startEpoch, 'the launch record holds the latest launch only');
  assert.deepEqual(journalOf(fx), [], 'no task command, no refusal');
  const report = reportText(fx);
  assert.equal(report.text, ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 3 never reached', 'NEVER REACHED (3)', '  T-1  planned', '  T-2  planned', '  T-3  planned',
    'FLAGGED BY THE NIGHT, in its own words (1)', '  the footer copy  HH:MM FLAGGED: no preview route for the branch', FOOT, 'OK night DATE', ''].join('\n'));
  // both nights keep a saved report: the first was saved by the day session, the second gets its own file
  const before = fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).filter((f) => f.startsWith('NIGHT-'));
  const write = fx.reg('night', '--write');
  assert.match(write.out, /\nsaved \.claude\/\.state\/reports\/NIGHT-\d{4}-\d\d-\d\d(-\d{4})?\.md\nOK night/);
  assert.equal(fs.readdirSync(path.join(fx.project, '.claude/.state/reports')).filter((f) => f.startsWith('NIGHT-')).length, before.length + 1);
});

// ---------------------------------------------------------------- nights that need behaviour not built yet
// Each has no part today's code can run. The step names the work that adds the scenario together with the behaviour.
// N3, N9, N14, N15 (first half) and N17 (the parked part) are in night-d.test.mjs.
for (const [night, step] of [
  ['N5 verifier PASS and refuter BLOCK on one commit: one failed check', 'step 4 (verdict)'],
  ['N6 two identical PARTIAL reports, a stub, a report without a verdict line: parked "could not be checked"', 'step 4 (counting)'],
  ['N8 slices rebased cleanly and with a conflict', 'step 4 (rebase recognition); also needs the Workflow tool in the fake, whose hook input could not be recorded in `claude -p`'],
  ['N13 one task\'s record is corrupt, another\'s is offloaded, a parked task\'s is deleted: listed failed with the reason', 'step 4 (verdict; the record\'s own refusals are in task-records.test.mjs)'],
]) test(night, { skip: `pending: ${step}` }, () => {});
