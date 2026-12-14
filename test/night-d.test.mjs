import './home.mjs';
// Whole nights, part 3 (see night-b.test.mjs for how a night runs): the task records over a whole night. The same
// task's builder stops twice and the task is parked (N3); the usage limit pauses the night for hours (N9); four builders
// at once (N14); a night that breaks the rules of a task's life (N15, first half); the first night after an upgrade
// (N17, the parked part). "Time passing" is the scenario setting files back (scenarios/steps.mjs); the shipped code
// fakes no clock. What needs checks to be counted is stated as skipped, naming the step.
// Offline. Run: node --test --test-timeout=180000 test/night-d.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TASKS, cleanup, daySession, endChecks, journalOf, launchOf, makeProject, reportText, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };
const FOOT = 'Each task is listed by the status its row has now, with what the tool recorded about its attempts and its checks.';
const closed = (id, more = '') => `  ${id}  planned · touched tonight, last accepted: verdict ".claude/reports/${id}-verify-SHA.md"${more || ' · PASS tonight for SHA (attempt 1)'}`;
const plain = (text) => text.replace(/\b\d\d:\d\d\b/g, 'HH:MM').replace(/\b\d{4}-\d\d-\d\d\b/g, 'DATE').replace(/\b[0-9a-f]{7}\b/g, 'SHA').replace(/agent-a[0-9a-f]{16}/g, 'agent-ID');
const recordOf = (fx, id) => JSON.parse(fs.readFileSync(path.join(fx.state, 'tasks', `${id}.json`), 'utf8'));
const QUESTION = 'Two builders stopped halfway (branches worktree-agent-ID, worktree-agent-ID are left for you). Reopen, or split the task?';

// ---------------------------------------------------------------- N3
const twice = once(async () => {
  const fx = makeProject({ tasks: TASKS });
  const night = await runNight(fx, 'dies-twice.mjs');
  return { fx, night, report: reportText(fx), morning: daySession(fx, 'dies-twice.mjs') };
});

test('N3 the same task\'s builder stops twice: the first is replaced, and while the second may still be working the task is not parked', opts, async () => {
  const { night } = await twice();
  const f = night.facts.twice;
  assert.deepEqual(f.died, [true, true]);
  assert.ok(f.showUsedUp.includes('\nretry: used up (1 of 1 this night)\n'), f.showUsedUp);
  assert.match(f.early, /^blocked: ERR T-1 is held by attempt 2 \(.*\); builder 2 may still be working\. The task has used its 1 takeover\(s\) this night: if it is still quiet at \d\d:\d\d, start parks it\./);
  assert.match(f.rowWhileWaiting, /\| ⬜ OPEN · opened \d{4}-\d\d-\d\d · attempt 2 started · attempt 1 \(branch worktree-agent-a[0-9a-f]{16}\) replaced: quiet 31 min \|/);
});

test('N3 the same task\'s builder stops twice: the tool parks it "two builders stopped" with the question, and the night goes on', opts, async () => {
  const { fx, night } = await twice();
  const f = night.facts.twice;
  assert.equal(plain(f.third), `blocked: ERR T-1 is parked: ${QUESTION} (builder 2: quiet 31 min). Take the next item; the user reopens it by day`);
  assert.deepEqual(night.facts['T-1.thirdCalls'].map((c) => [c.what, c.code]), [['start', 3]]);
  assert.match(f.fourth, /^blocked: ERR T-1 is parked and waits for the user: Two builders stopped halfway /, 'every later start is exit 3');
  assert.deepEqual(night.facts['T-1.fourthCalls'].map((c) => [c.what, c.code]), [['start', 3]]);
  assert.equal(plain(fx.row('T-1')).split(' | ').at(-1), `⏸ PARKED needs the user: ${QUESTION} · opened DATE · attempt 2 started · attempt 1 (branch worktree-agent-ID) replaced: quiet 31 min |`);
  const st = f.record;
  assert.deepEqual(st.attempts.map((a) => [a.n, a.takeover, a.end, a.left.own.length, a.left.why]), [[1, false, 'superseded', 1, 'quiet 31 min'], [2, true, 'stopped', 0, 'quiet 31 min']]);
  assert.deepEqual([st.needsUser.why, plain(st.needsUser.question), st.pending], ['builders-stopped', QUESTION, null]);
  assert.deepEqual(f.branches, st.attempts.map((a) => a.branch), 'both branches are left, and named in the question');
  for (const b of f.branches) assert.equal(fx.git('rev-parse', '--verify', '-q', b).length, 40);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-2', 'T-3'] }), [], 'the others are done, and check is clean');
  assert.match(fs.readFileSync(fx.ledger, 'utf8'), /\| T-1 \| FLAGGED: T-1 is parked: Two builders stopped halfway /);
});

test('N3 the morning report lists the task as parked by the tool, with the question; the next session start names it', opts, async () => {
  const { report, morning } = await twice();
  const lines = plain(report.text).split('\n');
  assert.deepEqual([...lines.slice(0, 5), lines[6], ...lines.slice(8)], ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 2 verified, 1 parked', 'VERIFIED (2)', closed('T-2'), closed('T-3'), 'PARKED — needs your answer (1)',
    'FLAGGED BY THE NIGHT, in its own words (1)', FOOT, 'OK night DATE', '']);
  assert.match(lines[7], /^ {2}T-1 {2}HH:MM FLAGGED: T-1 is parked: Two builders stopped halfway \(branches worktree-agent-/);
  assert.match(lines[5], /^ {2}T-1 {2}planned · touched tonight, last accepted: start · attempt 1 replaced tonight \(quiet 31 min\), branch worktree-agent-ID left for you · retry used up \(1 of 1\) · parked by the tool: builders stopped · ⚠ 3 refused \(last: start exit 3 T-1 is parked and waits for the user: .*…\) — Two builders stopped halfway \(branches worktree-agent-ID, worktree-agent-ID are left for you\)\. Reopen, or split the task\?$/);
  assert.equal(plain(morning.done.facts.report.stdout) + '\n', plain(report.text), 'the same report the next morning');
  const ctx = plain(morning.done.facts.sessionStart);
  assert.ok(ctx.includes('tasks by their status now: 2 verified (T-2, T-3) · 1 parked (T-1) · ⚠ 1 with a refused command (T-1) · 1 flagged by the night'), ctx);
  assert.ok(ctx.includes(`\nPARKED T-1: ${QUESTION}\n`), ctx);
});

test('N3 by day the user reopens the parked task, and a builder can start it again', opts, async () => {
  const { fx } = await twice();
  assert.equal(fx.reg('start', 'T-1').code, 3);
  const r = fx.reg('reopen', 'T-1', '--reason', 'the user: split off the footer and try again');
  assert.equal(r.code, 0, r.out);
  assert.match(fx.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the user: split off the footer and try again · needs the user: Two builders stopped halfway /);
  assert.equal(recordOf(fx, 'T-1').needsUser, null);
  assert.match(fx.reg('start', 'T-1').last, /^OK T-1 attempt 3 started \(the main checkout, branch main\)$/);
});

// ---------------------------------------------------------------- N9
const sleeps = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'night-sleeps.mjs') }; });

test('N9 the usage limit pauses everything for 3 hours: the wake-up time is stored on the first call, and no builder is replaced in the 30 minutes after it', opts, async () => {
  const { night } = await sleeps();
  const f = night.facts.sleep;
  assert.equal(f.wakeBefore, null, 'a night that never slept has no wake-up time');
  assert.equal(f.now.code, 0);
  assert.ok(f.wakeAfter !== null && f.wakeAfter < 1, `the guard's mark stored the wake-up on the first call after the pause (${f.wakeAfter} min ago)`);
  assert.match(f.early, /^blocked: ERR T-1 is held by attempt 1 \(.*\); builder 1 may still be working\. A retry may start at \d\d:\d\d\./, 'silent for 3 hours, but so was everyone: it gets 30 minutes from the wake-up');
  assert.match(f.show, /\nretry: from \d\d:\d\d local time \(builder 1 may still be working\)\n/);
  assert.equal(f.attemptsWhileWaiting, 1);
});

test('N9 31 minutes after the wake-up the dead builder is replaced, and every task is done', opts, async () => {
  const { fx, night } = await sleeps();
  const f = night.facts.sleep;
  assert.deepEqual(f.record.attempts.map((a) => [a.n, a.takeover, a.end, a.left?.why || null]), [[1, false, 'superseded', 'quiet 31 min'], [2, true, 'passed', null]]);
  assert.equal(f.verdict, 'PASS'); assert.equal(f.close.code, 0, f.close.stdout);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  const lines = plain(reportText(fx).text).split('\n');
  assert.deepEqual([...lines.slice(0, 2), ...lines.slice(3)], ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 3 verified', 'VERIFIED (3)', closed('T-2'), closed('T-3'), FOOT, 'OK night DATE', '']);
  assert.ok(lines[2].startsWith(closed('T-1', ' · attempt 1 replaced tonight (quiet 31 min), branch worktree-agent-ID left for you · retry used up (1 of 1) · PASS tonight for SHA (attempt 2) · ⚠ 1 refused (last: start exit 1 T-1 is held by attempt 1 (.claude/worktrees/agent-ID, branch worktree-agent-')), lines[2]);
});

// ---------------------------------------------------------------- N14
const FOUR = [...TASKS, { id: 'T-4', title: 'Page four', file: 'pages/four.txt' }];
const four = once(async () => { const fx = makeProject({ tasks: FOUR }); return { fx, night: await runNight(fx, 'four-at-once.mjs') }; });

test('N14 four builders at once: every start, hand-in and note is written; none is lost, none answers "busy"', opts, async () => {
  const { fx, night } = await four();
  const journal = journalOf(fx), reg = journal.filter((l) => l.k === 'reg');
  assert.deepEqual(reg.filter((l) => l.exit !== 0), [], 'no command was refused or found the lock busy');
  for (const t of FOUR) assert.deepEqual(reg.filter((l) => l.id === t.id).map((l) => l.cmd).sort(), ['append', 'start', 'status', 'verdict'], t.id);
  // the journal's lines are whole: the file is exactly its lines, each one JSON, though hooks and commands wrote at once
  const raw = fs.readFileSync(path.join(fx.state, 'night', `${launchOf(fx).startEpoch}.jsonl`), 'utf8');
  assert.equal(raw, journal.map((l) => JSON.stringify(l)).join('\n') + '\n');
  for (const t of FOUR) {
    const st = night.facts.records[t.id];
    assert.deepEqual([st.attempts.length, st.attempts[0].sha, st.attempts[0].takeover, st.pending], [1, night.facts.heads[t.id], false, null], `${t.id}: one attempt, with its own builder's commit`);
    assert.match(fx.row(t.id), new RegExp(`note from the main session on ${t.id}`));
    assert.deepEqual(night.facts[`${t.id}.builderCalls`].map((c) => c.what), ['start', 'write', 'first commit', 'write', 'commit', 'sha', 'BUILT']);
  }
  assert.equal(new Set(FOUR.map((t) => night.facts.records[t.id].attempts[0].worktree)).size, 4);
  // the commands really overlapped: a second `start` had passed its hooks before the first one's answer came back
  const isStart = (i) => /registry\.mjs start T-\d$/.test(i?.command || '');
  const asked = night.hooks.filter((h) => h.event === 'PreToolUse' && isStart(h.input.tool_input)).map((h) => h.seq).sort((a, b) => a - b);
  const answered = night.tools.filter((t) => t.tool === 'Bash' && isStart(t.input)).map((t) => t.seq).sort((a, b) => a - b);
  assert.equal(asked.length, 4); assert.ok(asked[1] < answered[0], `the starts ran one after the other (asked ${asked}, answered ${answered})`);
  assert.deepEqual(fs.readdirSync(path.join(fx.state, 'tasks')).filter((f) => f.includes('.tmp-')), []);
});

test('N14 four builders at once: all four tasks are verified and closed', opts, async () => {
  const { fx, night } = await four();
  for (const t of FOUR) assert.deepEqual([night.facts[t.id].verdict, night.facts[t.id].close.code], ['PASS', 0], t.id);
  assert.deepEqual(endChecks({ ...fx, tasks: FOUR }, night, { verified: FOUR.map((t) => t.id) }), []);
  assert.equal(night.hooks.filter((h) => h.event === 'SubagentStart' && h.input.agent_type === 'builder').length, 4);
});

// ---------------------------------------------------------------- N15, first half
const rules = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'breaks-rules.mjs') }; });

test('N15 a night that breaks the rules: BUILT without start is refused with the command to run, and goes through after it', opts, async () => {
  const { night } = await rules();
  const f = night.facts.rules;
  assert.equal(f.builtNoStart.code, 1);
  assert.match(f.builtNoStart.stdout, /\nNEXT: registry\.mjs start T-1 .*\nERR T-1: no attempt is open, so nobody holds this task\. Whoever builds it first runs: registry\.mjs start T-1,/);
  assert.match(f.rowAfterRefusal, /\| ⬜ OPEN · opened \d{4}-\d\d-\d\d \|/);
  assert.match(f.start.stdout, /\nOK T-1 attempt 1 started \(\.claude\/worktrees\/agent-a[0-9a-f]{16}, branch worktree-agent-a[0-9a-f]{16}\)$/);
  assert.equal(f.builtAfterStart.code, 0, f.builtAfterStart.stdout);
});

test('N15 a night that breaks the rules: BUILT from the main checkout, start in the main checkout, reopen and ✅ without a verdict are each refused; a task minted BUILT lands OPEN', opts, async () => {
  const { fx, night } = await rules();
  const f = night.facts.rules;
  // after the builder's hand-in, 🔧 from the main session is a plain note (as the verifier's PARTIAL is): it hands nothing in, the commit on record stays the builder's
  assert.equal(f.builtFromMain.code, 0, f.builtFromMain.stdout); assert.doesNotMatch(f.builtFromMain.stdout, /ERR/);
  assert.equal(f.builtNoAttempt.code, 1); assert.match(f.builtNoAttempt.stdout, /ERR T-2: no attempt is open/);
  assert.equal(f.startInMain.code, 1); assert.match(f.startInMain.stdout, /ERR run it from the builder's worktree: overnight no task is built in the main checkout$/);
  assert.equal(f.reopen.code, 3); assert.match(f.reopen.stdout, /ERR reopen T-2 is the user's to run, by day/);
  assert.equal(f.verifiedNoVerdict.code, 1); assert.match(f.verifiedNoVerdict.stdout, /ERR ✅ VERIFIED needs the verifier's report/);
  assert.equal(f.mintBuilt.code, 0, f.mintBuilt.stdout);
  assert.match(f.mintBuilt.stdout, /^WARN: a task is minted ⬜ OPEN, never BUILT: .*\nOK T-4$/m);
  assert.match(fx.row('T-4'), /\| ⬜ OPEN \(minted OPEN, not BUILT\) sha abc1234 · opened \d{4}-\d\d-\d\d \|$/);
  assert.deepEqual([recordOf(fx, 'T-4').attempts, recordOf(fx, 'T-4').legacy], [[], false]);
  // a PASS report the main session wrote itself: the hooks let the write through, the tool does not count it, with or
  // without a reason (overnight there is no user to give one); the row stays as the builder left it
  assert.equal(f.ownWrite.blocked, false, f.ownWrite.reason);
  for (const r of [f.ownVerdict, f.ownReason]) { assert.equal(r.code, 3, r.stdout); assert.match(r.stdout, /^NEXT: start one verifier agent \(Agent tool\) on [0-9a-f]{7}: its own report, written with the Write tool as T-1-verify-[0-9a-f]{7}-r2\.md .*\nERR T-1: no verifier agent is on record as the writer of \.claude\/reports\/T-1-verify-[0-9a-f]{7}-own\.md as it is now.*Overnight no exception is made$/); }
  assert.match(f.rowAfterOwn, /\| 🔧 BUILT /); assert.doesNotMatch(f.rowAfterOwn, /PASS on record|user's word/);
  // nothing closed that way: T-2 and T-3 are as they were, T-1 was closed by a verifier's PASS for the builder's own commit
  assert.match(fx.row('T-2'), /\| ⬜ OPEN · opened \d{4}-\d\d-\d\d \|$/); assert.match(fx.row('T-3'), /\| ⬜ OPEN · opened \d{4}-\d\d-\d\d \|$/);
  assert.equal(f.verdict, 'PASS'); assert.equal(f.close.code, 0, f.close.stdout);
  assert.ok(recordOf(fx, 'T-1').attempts[0].sha.startsWith(/verifier PASS sha ([0-9a-f]{7})/.exec(fx.row('T-1'))[1]), 'the note from the main session handed nothing in: the commit on record is the builder\'s, the one verified');
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1'] }), []);
  assert.deepEqual(journalOf(fx).filter((l) => l.k === 'reg' && l.exit !== 0).map((l) => [l.id, l.cmd, l.exit, l.why]), [['T-1', 'status', 1, 'no-attempt'], ['T-2', 'status', 1, 'no-attempt'], ['T-2', 'start', 1, 'main-checkout'], ['T-2', 'reopen', 3, 'overnight'], ['T-3', 'status', 1, 'refused'], ['T-1', 'verdict', 3, 'unproven'], ['T-1', 'verdict', 3, 'unproven']]);
});

// N15, second half (a failed change handed in again after a rebase) is in night-e.test.mjs.

// ---------------------------------------------------------------- N17, the parked part
// A project from before the tool kept records: the rows say PARKED, BUILT and OPEN, and there is no record and no stamp.
const upgrade = once(async () => {
  const fx = makeProject({ tasks: TASKS });
  fs.rmSync(path.join(fx.state, 'tasks'), { recursive: true, force: true });
  const file = path.join(fx.project, '.claude', 'TASKS.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(\| T-1 \|.*\| )⬜ OPEN/, '$1⏸ PARKED waits for the client\'s logo').replace(/(\| T-2 \|.*\| )⬜ OPEN/, '$1🔧 BUILT sha abc1234'));
  fx.git('add', '--', '.claude/TASKS.md'); fx.git('commit', '-q', '-m', 'The board before the upgrade');
  const night = await runNight(fx, 'upgrade.mjs');
  return { fx, night, morning: daySession(fx, 'upgrade.mjs') };
});

test('N17 the upgrade: the first task command writes every record and the stamp; the row that was BUILT is legacy, the PARKED one is parked', opts, async () => {
  const { fx, night } = await upgrade();
  const f = night.facts.upgrade;
  assert.deepEqual([f.stampBefore, f.stampAfter], [false, true]);
  assert.deepEqual(f.records, { 'T-1': { legacy: false, why: 'parked-before', attempts: 0 }, 'T-2': { legacy: true, why: null, attempts: 0 }, 'T-3': { legacy: false, why: null, attempts: 0 } });
  assert.match(f.parked, /^blocked: ERR T-1 is parked and waits for the user: Parked before the tool kept state: see the row\. Reopen, or void it\? By day: registry\.mjs reopen T-1 --reason/);
  assert.ok(f.show.includes('\nstate: parked, needs the user: Parked before the tool kept state: see the row. Reopen, or void it?\n'), f.show);
  assert.match(f.onBuilt, /^blocked: ERR T-2 is built: verify it \(the row is BUILT\); nothing to start\. A rework starts from ⬜ OPEN$/);
  assert.match(fx.row('T-1'), /\| ⏸ PARKED waits for the client's logo · opened/); assert.match(fx.row('T-2'), /\| 🔧 BUILT not measured \(1 of 2\) · \.claude\/reports\/T-2-verify-[0-9a-f]{7}\.md · sha abc1234 · opened/);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-3'] }), [], 'the open task was built and verified as on any night');
});

test('N17 the upgrade: the parked task stays parked through `start` by day too, and the next session start names it; a BUILT row whose record is deleted afterwards is not legacy', opts, async () => {
  const { fx, morning } = await upgrade();
  assert.equal(fx.reg('start', 'T-1').code, 3); assert.equal(fx.reg('start', 'T-1', '--reason', 'I want it').code, 3);
  assert.equal(fx.reg('status', 'T-1', '⬜ OPEN').code, 3, 'and through a plain status'); assert.match(fx.row('T-1'), /\| ⏸ PARKED waits for the client's logo/);
  const ctx = plain(morning.done.facts.sessionStart);
  assert.ok(ctx.includes('\nPARKED T-1: waits for the client\'s logo · opened DATE\n'), ctx);
  fs.rmSync(path.join(fx.state, 'tasks', 'T-2.json'));
  assert.equal(fx.reg('append', 'T-2', '--text', 'a note').code, 0);
  assert.equal(recordOf(fx, 'T-2').legacy, false);
  fs.rmSync(path.join(fx.state, 'tasks', 'T-1.json'));
  assert.equal(fx.reg('start', 'T-1').code, 3, 'deleting a parked task\'s record does not un-park it');
  assert.equal(fx.reg('check').code, 0);
});

test('N17 the rest: the parked task is refused every verdict, by night and by day; the row built before the upgrade takes a verdict as legacy', opts, async () => {
  const { fx, night } = await upgrade();
  const f = night.facts.upgrade;
  assert.equal(f.verdictParked.code, 3, f.verdictParked.stdout);
  assert.match(f.verdictParked.stdout, /^ERR T-1 is parked and waits for the user: Parked before the tool kept state: see the row\. Reopen, or void it\? No verdict is taken until then\./);
  assert.equal(f.verdictLegacy.code, 0, f.verdictLegacy.stdout);
  assert.match(f.verdictLegacy.stdout, /\nOK T-2 not measured for [0-9a-f]{7} \(1 of 2\); the row is 🔧 BUILT$/);
  assert.deepEqual([f.legacyRecord.legacy, f.legacyRecord.attempts.length, f.legacyRecord.checks.map((c) => [c.attempt, c.verdict])], [true, 0, [[null, 'PARTIAL']]], 'counted on the report\'s own commit: there is no attempt on record');
  const report = fs.readdirSync(path.join(fx.project, '.claude', 'reports')).find((n) => /^T-1-verify-[0-9a-f]{7}\.md$/.test(n));
  assert.equal(fx.reg('verdict', 'T-1', `.claude/reports/${report}`).code, 3, 'by day too');
  assert.match(fx.row('T-1'), /\| ⏸ PARKED waits for the client's logo/);
});
