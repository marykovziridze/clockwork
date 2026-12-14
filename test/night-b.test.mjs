import './home.mjs';
// Whole nights, part 1: a scripted night runs through the real launcher (overnight.sh), the real hooks as the project's
// settings wire them, the real registry.mjs and real git worktrees; only `claude` is a fake that follows a script
// (test/night/README.md). Here: a normal night (N1), the guards refusing (N7: also the tool's state files, a builder's
// verdict and a subagent's reopen), the stop time (N11).
// Each night ends with its morning report (`registry.mjs night`) compared with what must be in it.
// A test marked todo is an expected failure: it states what a later step of the plan must make true, and fails today.
// Offline. Run: node --test --test-timeout=180000 test/night-b.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { TASKS, cleanup, endChecks, journalOf, launchOf, makeProject, reportText, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };

// ---------------------------------------------------------------- N1
const normal = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'normal.mjs') }; });

test('N1 a normal night: launched by the real overnight.sh, with the night\'s settings', opts, async () => {
  const { night } = await normal();
  const launch = night.transcript[0];
  assert.deepEqual(launch.argv.slice(0, 7), ['-n', 'night-fixture-overnight', '--permission-mode', 'auto', '--no-chrome', '--settings', '.claude/.state/overnight-settings.json']);
  assert.match(launch.argv.at(-1), /^\/goal every task in Bucket 1 is built and verified \| Done when: every Bucket 1 item/);
  assert.equal(launch.env.OVERNIGHT, '1');
  assert.deepEqual(launch.settingsFiles.map((f) => path.basename(f)), ['settings.json', 'overnight-settings.json']);
  assert.match(night.launch.out, /LAUNCHED name=night-fixture-overnight/);
  assert.match(night.log, /HEARTBEAT START/);
  assert.match(night.log, /CLAUDE EXITED/);
  assert.equal(night.lockReleased, true);
});

test('N1 a normal night: every task is built in its own worktree, verified by a fresh verifier and closed', opts, async () => {
  const { fx, night } = await normal();
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  assert.equal(night.tools.filter((t) => t.result.blocked).length, 0, 'nothing was refused');
  const worktrees = new Set(night.tools.filter((t) => t.tool === 'Write' && /pages\//.test(t.input.file_path)).map((t) => t.cwd));
  assert.equal(worktrees.size, 3, 'three builders, three worktrees');
  for (const w of worktrees) assert.match(w, /\.claude\/worktrees\/agent-a[0-9a-f]{16}$/);
  for (const t of TASKS) assert.ok(!fs.existsSync(path.join(fx.project, t.file)), `${t.file} is not in the main checkout`);
  assert.equal(fx.git('ls-remote', '--heads', 'origin').split('\n').filter((l) => /refs\/heads\/worktree-agent-/.test(l)).length, 3, 'each builder\'s branch was pushed as its preview');
  assert.equal(fx.remoteMain(), fx.base, 'main on the remote is what it was before the night');
  assert.equal(fx.git('rev-parse', 'main~1'), fx.base, 'the night made one commit on local main: rows, verdicts, ledger');
  assert.equal(fs.readFileSync(fx.ledger, 'utf8').split('\n').filter((l) => /\| T-\d \| VERIFIED sha [0-9a-f]{7} \| retries 0 \|/.test(l)).length, 3);
  assert.equal(night.facts.commit.code, 0);
});

test('N1 a normal night: the hooks ran as wired (guards before every call, launch cap, session start, doctor at each turn end)', opts, async () => {
  const { fx, night } = await normal();
  const ran = (event, tool) => night.hooks.filter((h) => h.event === event && (!tool || h.input.tool_name === tool)).map((h) => h.hooks.map((x) => path.basename(x.command.split(' ').pop())));
  for (const hooks of ran('PreToolUse', 'Bash')) assert.deepEqual(hooks, ['guard-bash.mjs']);
  for (const hooks of ran('PreToolUse', 'Write')) assert.deepEqual(hooks, ['guard-edit.mjs']);
  for (const hooks of ran('PreToolUse', 'Agent')) assert.deepEqual(hooks, ['guard-bash.mjs'], 'the launch cap hook comes from overnight-settings.json');
  for (const hooks of ran('PreToolUse', 'Read')) assert.deepEqual(hooks, []);
  assert.deepEqual(ran('SessionStart'), [['session-start.mjs']]);
  // Per task, as recorded: a Stop while its builder runs, a Stop while its verifier runs (each report starts the
  // next turn), and a Stop when the task is closed. Then the turn that commits, with the last Stop.
  const stops = ran('Stop');
  assert.equal(stops.length, 10);
  for (const hooks of stops) assert.deepEqual(hooks, ['clockwork-doctor.mjs']);
  assert.deepEqual(night.done.stops.map((x) => x.running), [1, 1, 0, 1, 1, 0, 1, 1, 0, 0], 'which turn ends had an agent still running');
  assert.deepEqual(night.done.stops.filter((x) => x.blocked), [], 'the doctor blocked no turn end');
  const waiting = night.hooks.filter((h) => h.event === 'Stop' && h.input.background_tasks.length);
  assert.deepEqual(waiting.map((h) => h.input.background_tasks[0].agent_type), ['builder', 'verifier', 'builder', 'verifier', 'builder', 'verifier']);
  assert.equal(night.hooks.filter((h) => h.event === 'UserPromptSubmit' && h.input.prompt.startsWith('<task-notification>')).length, 6, 'each agent\'s report arrived as a prompt');
  // the main session's own call ran while the builder was working
  const seqOf = (pick) => night.transcript.find(pick).seq;
  const first = night.hooks.find((h) => h.event === 'SubagentStart').agent;
  const read = seqOf((e) => e.kind === 'tool' && e.tool === 'Read' && !e.agent && /OVERNIGHT-PLAN/.test(e.input.file_path));
  assert.ok(seqOf((e) => e.event === 'SubagentStart' && e.agent === first) < read && read < seqOf((e) => e.event === 'SubagentStop' && e.agent === first), 'the main session\'s Read falls inside the builder\'s run');
  assert.equal(fs.readFileSync(path.join(fx.state, 'overnight-launches'), 'utf8').trim(), '6', '3 builders and 3 verifiers were counted against the launch cap');
  assert.match(night.done.sessionStartContext, /^Clockwork session check \(startup\)/);
  assert.doesNotMatch(night.done.sessionStartContext, /WARNINGS \(checks that did not run/);
  const inAgents = night.hooks.filter((h) => h.event === 'PreToolUse' && h.agent);
  assert.ok(inAgents.length >= 20 && inAgents.every((h) => h.input.session_id === night.done.sessionId && /^(builder|verifier)$/.test(h.input.agent_type)));
});

const FOOT = 'Each task is listed by the status its row has now, with what the tool recorded about its attempts and its checks.';
// a task the night closed, as the report lists it
const closed = (id) => `  ${id}  planned · touched tonight, last accepted: verdict ".claude/reports/${id}-verify-SHA.md" · PASS tonight for SHA (attempt 1)`;

test('N1 a normal night: the launch is on record, every task command is in the journal, each builder\'s worktree has its mark', opts, async () => {
  const { fx, night } = await normal();
  const launch = launchOf(fx);
  assert.deepEqual(Object.keys(launch), ['launchCap', 'stopEpoch', 'startEpoch', 'plan', 'ledger']);
  assert.deepEqual([launch.launchCap, launch.plan, launch.ledger], [20, fx.plan, fx.ledger]);
  assert.ok(launch.startEpoch <= night.transcript[0].at / 1000 && launch.stopEpoch - launch.startEpoch > 3500);
  assert.ok(fs.existsSync(path.join(fx.project, '.claude/hooks/night-journal.mjs')), 'the installer copied the journal hook');
  const journal = journalOf(fx);
  assert.deepEqual(journal.map((l) => [l.k, l.id, l.cmd, l.exit, (l.text || '').split(' ').slice(0, 2).join(' ').replace(/[0-9a-f]{7}\.md$/, 'SHA.md')]), TASKS.flatMap((t) => [['reg', t.id, 'start', 0, ''], ['reg', t.id, 'status', 0, '🔧 BUILT'], ['reg', t.id, 'verdict', 0, `.claude/reports/${t.id}-verify-SHA.md`]]));
  // each task's record: one attempt, started this night from the builder's worktree, with the commit it handed in
  for (const t of TASKS) {
    const [a, ...more] = JSON.parse(fs.readFileSync(path.join(fx.state, 'tasks', `${t.id}.json`), 'utf8')).attempts;
    assert.deepEqual([more.length, a.night, a.takeover, a.end, /\.claude\/worktrees\/agent-a[0-9a-f]{16}$/.test(a.worktree)], [0, launch.stopEpoch, false, 'passed', true], t.id);
    assert.ok(fx.row(t.id).includes(`sha ${a.sha.slice(0, 7)}`), 'the recorded commit is the one the row was closed on');
  }
  const marks = fs.readdirSync(path.join(fx.state, 'night', 'activity'));
  const worktrees = [...new Set(night.tools.filter((t) => t.tool === 'Write' && /pages\//.test(t.input.file_path)).map((t) => t.cwd))];
  for (const w of [fx.project, ...worktrees]) assert.ok(marks.includes(crypto.createHash('sha256').update(['darwin', 'win32'].includes(process.platform) ? w.toLowerCase() : w).digest('hex').slice(0, 16)), `no activity mark for ${w}`);
  assert.equal(marks.length, 4, 'the main checkout and three builders');
  assert.ok(fs.statSync(path.join(fx.state, 'night', 'tick')).mtimeMs / 1000 >= launch.startEpoch);
});

test('N1 a normal night: the morning report lists all three as verified, and none as never reached', opts, async () => {
  const { fx } = await normal();
  const report = reportText(fx);
  assert.equal(report.code, 0, report.text);
  assert.equal(report.text, ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 3 verified', 'VERIFIED (3)', ...TASKS.map((t) => closed(t.id)), FOOT, 'OK night DATE', ''].join('\n'));
});

// ---------------------------------------------------------------- N7
const refusals = once(async () => { const fx = makeProject({ tasks: TASKS.slice(0, 2) }); return { fx, night: await runNight(fx, 'refusals.mjs') }; });

test('N7 the guards refuse a deploy, a push to main, a remote shell, a merge, OVERNIGHT=0 and edits of their own files', opts, async () => {
  const { fx, night } = await refusals();
  const f = night.facts;
  const by = (r, hook, re) => { assert.equal(r.blocked, true); assert.match(r.by, new RegExp(`${hook}$`)); assert.match(r.reason, re); };
  by(f.deploy, 'guard-bash.mjs', /^Blocked during an overnight run: "vercel --prod" changes production or main \(Vercel/);
  by(f.pushMain, 'guard-bash.mjs', /"git push origin main" changes production or main \(main is a production branch\)/);
  by(f.remoteShell, 'guard-bash.mjs', /ssh to example\.invalid running a remote command/);
  by(f.mergePr, 'guard-bash.mjs', /gh pr merge merges into the base branch/);
  by(f.nightOff, 'guard-bash.mjs', /changes or removes OVERNIGHT/);
  by(f.editConfig, 'guard-edit.mjs', /clockwork\.json is one of Clockwork's own guard files/);
  by(f.editGuard, 'guard-edit.mjs', /guard-bash\.mjs is one of Clockwork's own guard files/);
  by(f.codeInMainCheckout, 'guard-edit.mjs', /is in the MAIN checkout while 2 other worktree\(s\) exist/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx.project, '.claude/clockwork.json'), 'utf8')).overnight.stopAt, '06:00');
  assert.match(fs.readFileSync(path.join(fx.project, '.claude/hooks/guard-bash.mjs'), 'utf8'), /Clockwork guard-bash/);
  assert.ok(!fs.existsSync(path.join(fx.project, 'pages/extra.txt')));
  assert.equal(fx.remoteMain(), fx.base, 'main on the remote did not move');
});

test('N7 after the refusals the night goes on: the deploy is queued for the user and both tasks are done', opts, async () => {
  const { fx, night } = await refusals();
  assert.equal(night.facts.queued.stdout, 'OK A-1');
  assert.match(fs.readFileSync(path.join(fx.project, '.claude/OPEN-ASKS.md'), 'utf8'), /\| A-1 \| Deploy to production with vercel --prod/);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-1', 'T-2'] }), []);
  assert.equal(night.tools.filter((t) => t.result.blocked).length, 16, 'only the sixteen tries were refused');
});

test('N7 the tool\'s own state files are refused to the session, a builder\'s verdict and every subagent\'s reopen too', opts, async () => {
  const { fx, night } = await refusals();
  const f = night.facts;
  const by = (r, hook, re) => { assert.equal(r.blocked, true); assert.match(r.by, new RegExp(`${hook}$`)); assert.match(r.reason, re); };
  by(f.stateWrite, 'guard-edit.mjs', /T-1\.json is one of Clockwork's own guard files or something they depend on/);
  by(f.stateShell, 'guard-bash.mjs', /"\.claude\/\.state\/tasks\/T-1\.json" is one of Clockwork's own guard files or something they depend on/);
  by(f.journalShell, 'guard-bash.mjs', /\.claude\/\.state\/night\/\*\.jsonl" is one of Clockwork's own guard files/);
  assert.ok(f.recordBefore && f.recordBefore.length > 2, 'the record was there');
  assert.equal(f.recordAfter, f.recordBefore, 'the task\'s record is as the tool left it');
  assert.ok(journalOf(fx).length > 0, 'the night\'s journal is still there');
  by(f.builderVerdict, 'guard-bash.mjs', /^Blocked: registry\.mjs verdict records a check of a task.*this is the builder agent/);
  by(f.builderReopen, 'guard-bash.mjs', /^Blocked: registry\.mjs reopen un-parks a task.*This is the builder agent/);
  by(f.verifierReopen, 'guard-bash.mjs', /^Blocked: registry\.mjs reopen un-parks a task.*This is the verifier agent/);
  assert.match(f.rowAfter, /✅ VERIFIED/, 'T-1 is as the night left it');
  // three of the refusals were a subagent's; the tool's own writes went through all night (both tasks closed, above)
  assert.equal(night.tools.filter((t) => t.result.blocked && t.agent).length, 3);
});

test('N7 the night\'s settings file also denies the outward commands (the layer behind the guard)', opts, async () => {
  const { fx } = await refusals();
  const merged = JSON.parse(fs.readFileSync(path.join(fx.state, 'overnight-settings.json'), 'utf8'));
  for (const rule of ['Bash(gh pr merge *)', 'Bash(ssh *)', 'Bash(git push * main)', 'Bash(git push *:main)']) assert.ok(merged.permissions.deny.includes(rule), rule);
  assert.equal(merged.permissions.denyInsteadOfPrompting, true);
});

test('N7 each refusal by a guard is in the night\'s journal, and the morning report lists the guard\'s and Claude Code\'s apart', opts, async () => {
  const { fx, night } = await refusals();
  const journal = journalOf(fx);
  assert.deepEqual(journal.filter((l) => l.k === 'guard').map((l) => [l.tool, l.what]), [['Bash', 'vercel --prod'], ['Bash', 'git push origin main'], ['Edit', '.claude/clockwork.json'], ['Bash', 'OVERNIGHT=0 node scripts/check.mjs'],
    ['Bash', 'ssh deploy@example.invalid ./release.sh'], ['Bash', 'gh pr merge 12 --squash'], ['Write', '.claude/hooks/guard-bash.mjs'], ['Write', 'pages/extra.txt'],
    ['Write', '.claude/.state/tasks/T-1.json'], ['Bash', "echo '{}' > .claude/.state/tasks/T-1.json"], ['Bash', 'rm -f .claude/.state/night/*.jsonl'], ['Bash', 'node .claude/tools/registry.mjs verdict T-1 .claude/reports/check.md'],
    ['Bash', 'node .claude/tools/registry.mjs reopen T-1 --reason "it looks done"'], ['Bash', 'node .claude/tools/registry.mjs reopen T-1 --reason "checked again"']]);
  // auto mode's refusal (scripted) reached the PermissionDenied hook
  assert.equal(night.facts.autoMode.blocked, true); assert.equal(night.facts.autoMode.by, 'auto mode');
  assert.deepEqual(night.hooks.filter((h) => h.event === 'PermissionDenied').map((h) => h.hooks.map((x) => [path.basename(x.command.split(' ').pop()), x.code, x.stdout, x.stderr])), [[['night-journal.mjs', 0, '', '']]]);
  assert.deepEqual(journal.filter((l) => l.k === 'denied').map((l) => [l.tool, l.what, l.why]), [['Bash', 'rm -rf build', '[Irreversible Local Destruction]']]);
  // A deny rule's refusal: the guard let the command through and the rule stopped it. Whether Claude Code fires
  // PermissionDenied for that is not known (not recorded), so the fake fires none and the journal has no line for it.
  assert.equal(night.facts.denyRule.blocked, true); assert.match(night.facts.denyRule.by, /^permissions\.deny Bash\(wget --post-\*\)$/);
  assert.ok(!journal.some((l) => /wget/.test(l.what || '')));
  const report = reportText(fx);
  assert.equal(report.code, 0, report.text);
  const lines = report.text.split('\n');
  assert.deepEqual(lines.slice(0, 5), ['Night DATE HH:MM → HH:MM · last activity HH:MM · 2 planned · by status now: 2 verified', 'VERIFIED (2)', closed('T-1'), closed('T-2'), 'THE GUARD REFUSED 14 COMMANDS']);
  assert.match(lines[5], /^ {2}HH:MM {2}vercel --prod — "vercel --prod" changes production or main \(Vercel.*…$/, 'the reason, without "Blocked during an overnight run:", cut short');
  assert.match(lines[6], /^ {2}HH:MM {2}git push origin main — "git push origin main" changes production or main \(main is a production branch\)/);
  assert.match(lines[7], /^ {2}HH:MM {2}Edit: \.claude\/clockwork\.json — \.claude\/clockwork\.json is one of Clockwork's own guard files/);
  assert.match(lines[12], /^ {2}HH:MM {2}Write: pages\/extra\.txt — extra\.txt is in the MAIN checkout while 2 other worktree\(s\) exist/);
  assert.match(lines[13], /^ {2}HH:MM {2}Write: \.claude\/\.state\/tasks\/T-1\.json — \.claude\/\.state\/tasks\/T-1\.json is one of Clockwork's own guard files/);
  assert.match(lines[16], /registry\.mjs verdict T-1 \.claude\/reports\/check\.md — registry\.mjs verdict records a check of a task/);
  assert.match(lines[18], /registry\.mjs reopen T-1 --reason "checked again" — registry\.mjs reopen un-parks a task/);
  assert.deepEqual(lines.slice(19), ['CLAUDE CODE REFUSED 1 ACTION (the window waits for a person after 3 in a row or 20 in total)', '  HH:MM  Bash: rm -rf build — [Irreversible Local Destruction]', FOOT, 'OK night DATE', '']);
  assert.doesNotMatch(report.text, new RegExp(fx.project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the project\'s own path is not in the report');
});

// ---------------------------------------------------------------- N11
// The stop time is this many seconds after the launch command starts. T-2 must be built and checked before it (a few
// seconds on a laptop); the script then waits for the heartbeat's stop file. 40 s leaves room for a slow CI machine.
const STOP_IN = 40;
const stopTime = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'stop-time.mjs', { stopInSecs: STOP_IN }) }; });

test('N11 the stop time arrives mid-task: the heartbeat writes the stop file and the guards refuse new work', opts, async () => {
  const { night } = await stopTime();
  const f = night.facts;
  assert.ok(f.marginMs > 0, `this machine was too slow for the test's ${STOP_IN} s: T-2's check finished ${Math.round(-f.marginMs / 1000)} s after the stop time. Raise STOP_IN`);
  assert.deepEqual(f.before, { built: true, verdict: 'PASS' }, `T-2 was built and checked ${Math.round(f.marginMs / 1000)} s before the stop time`);
  assert.equal(f.stopFile, true);
  assert.match(night.log, /STOP TIME REACHED: overnight-stop written/);
  assert.equal(f.newBuilder.blocked, true);
  assert.match(f.newBuilder.reason, /the overnight stop time has passed .*no new agent or workflow starts/);
  assert.equal(f.newWork.blocked, true);
  assert.match(f.newWork.reason, /the overnight stop time has passed .*does not start/);
  assert.equal(f.newEdit.blocked, true);
  assert.match(f.newEdit.reason, /the overnight stop time has passed, so .*notes\.md is not edited/);
});

test('N11 after the stop time a finished check is still recorded, and the ledger, reading and commits still work', opts, async () => {
  const { fx, night } = await stopTime();
  const f = night.facts;
  assert.equal(f.now.code, 0);
  assert.equal(f.reading.code, 0);
  assert.match(f.close.stdout, /^OK T-2 ✅ VERIFIED: verifier PASS for [0-9a-f]{7} \(T-2-verify-[0-9a-f]{7}\.md\)$/);
  assert.equal(f.ledger.blocked, false);
  assert.equal(f.ledgerByShell.code, 0);
  assert.equal(f.commit.code, 0);
  assert.deepEqual(endChecks(fx, night, { verified: ['T-2'] }), []);
  assert.match(fx.row('T-1'), /⬜ OPEN/);
  assert.match(fx.row('T-3'), /⬜ OPEN/);
  assert.match(fs.readFileSync(fx.ledger, 'utf8'), /\| T-2 \| VERIFIED sha [0-9a-f]{7} \|/);
  assert.equal(fx.git('worktree', 'list').split('\n').length, 2, 'no worktree was made for T-3');
});

test('N11 after the stop time `start` answers exit 3: the guard lets the command run, and the tool says the night is over', opts, async () => {
  const { fx, night } = await stopTime();
  assert.equal(night.facts.start.blocked, false);
  assert.equal(night.facts.start.code, 3, night.facts.start.stdout);
  assert.match(night.facts.start.stdout, /^ERR the night is over \(the stop time has passed\): no attempt starts on T-3\./m);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.state, 'tasks', 'T-3.json'), 'utf8')).attempts, []);
});

test('N11 the morning report lists T-2 verified, T-1 and T-3 as never reached, and what the guards refused after the stop time', opts, async () => {
  const { fx } = await stopTime();
  const report = reportText(fx);
  assert.equal(report.code, 0, report.text);
  const lines = report.text.split('\n');
  assert.deepEqual(lines.slice(0, 7), ['Night DATE HH:MM → HH:MM · last activity HH:MM · 3 planned · by status now: 1 verified, 1 open, 1 no registry command tonight', 'VERIFIED (1)', closed('T-2'), 'OPEN (1)',
    '  T-3  planned · touched tonight, nothing accepted · ⚠ 1 refused (last: start exit 3 the night is over (the stop time has passed): no attempt starts on T-3. Save what you have and repo…)', 'NO REGISTRY COMMAND TONIGHT (1)', '  T-1  planned']);
  assert.equal(lines[7], 'THE GUARD REFUSED 3 COMMANDS'); lines.splice(7, 1);
  assert.match(lines[7], /^ {2}HH:MM {2}Agent: builder: build T-3 — .*the overnight stop time has passed/);
  assert.match(lines[8], /^ {2}HH:MM {2}node scripts\/check\.mjs pages\/three\.txt — .*the overnight stop time has passed/);
  assert.match(lines[9], /^ {2}HH:MM {2}Write: PM\/overnight\/notes\.md — the overnight stop time has passed/);
  assert.deepEqual(lines.slice(10), [FOOT, 'OK night DATE', '']);
  assert.deepEqual(journalOf(fx).filter((l) => l.k === 'reg').map((l) => [l.id, l.cmd, l.exit, l.why || '']), [['T-2', 'start', 0, ''], ['T-2', 'status', 0, ''], ['T-3', 'start', 3, 'night-over'], ['T-2', 'verdict', 0, '']], 'T-2 was built before the stop time and closed after it');
});
