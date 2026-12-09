// Whole nights, part 1: a scripted night runs through the real launcher (overnight.sh), the real hooks as the project's
// settings wire them, the real registry.mjs and real git worktrees; only `claude` is a fake that follows a script
// (test/night/README.md). Here: a normal night (N1), the guards refusing (N7), the stop time (N11).
// A test marked todo is an expected failure: it states what a later step of the plan must make true, and fails today.
// Offline. Run: node --test --test-timeout=180000 test/night-b.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TASKS, cleanup, endChecks, makeProject, runNight, supported } from './night/project.mjs';

after(cleanup);
const opts = { skip: supported ? false : 'overnight.sh runs on macOS and Linux only' };
const once = (fn) => { let p; return () => (p ||= fn()); };
const pending = (step) => ({ ...opts, todo: supported ? `expected failure until ${step}` : false });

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
  assert.deepEqual(endChecks(fx, { verified: ['T-1', 'T-2', 'T-3'] }), []);
  assert.equal(night.tools.filter((t) => t.result.blocked).length, 0, 'nothing was refused');
  const worktrees = new Set(night.tools.filter((t) => t.tool === 'Write' && /pages\//.test(t.input.file_path)).map((t) => t.cwd));
  assert.equal(worktrees.size, 3, 'three builders, three worktrees');
  for (const w of worktrees) assert.match(w, /\.claude\/worktrees\/agent-a[0-9a-f]{16}$/);
  for (const t of TASKS) assert.ok(!fs.existsSync(path.join(fx.project, t.file)), `${t.file} is not in the main checkout`);
  assert.equal(fx.git('ls-remote', '--heads', 'origin').split('\n').filter((l) => /refs\/heads\/worktree-agent-/.test(l)).length, 3, 'each builder\'s branch was pushed as its preview');
  assert.equal(fx.git('rev-parse', 'origin/main'), fx.git('rev-parse', 'main~1'), 'nothing was pushed to main');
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
  const stops = ran('Stop');
  assert.equal(stops.length, 4, 'one Stop per finished task and one at the end');
  for (const hooks of stops) assert.deepEqual(hooks, ['clockwork-doctor.mjs']);
  assert.equal(night.done.lastStop.blocked, false, 'the doctor did not block the last turn');
  assert.equal(fs.readFileSync(path.join(fx.state, 'overnight-launches'), 'utf8').trim(), '6', '3 builders and 3 verifiers were counted against the launch cap');
  assert.match(night.done.sessionStartContext, /^Clockwork session check \(startup\)/);
  assert.doesNotMatch(night.done.sessionStartContext, /WARNINGS \(checks that did not run/);
  const inAgents = night.hooks.filter((h) => h.event === 'PreToolUse' && h.agent);
  assert.ok(inAgents.length >= 20 && inAgents.every((h) => h.input.session_id === night.done.sessionId && /^(builder|verifier)$/.test(h.input.agent_type)));
});

test('N1 a normal night: the morning report says all three are done and none was never reached', pending('step 2 (registry.mjs night)'), async () => {
  const { fx } = await normal();
  const report = fx.reg('night');
  assert.equal(report.code, 0, report.out);
  for (const t of TASKS) assert.match(report.out, new RegExp(`${t.id}\\b.*done`, 'i'));
  assert.doesNotMatch(report.out, /never reached: T-/i);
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
  assert.equal(fx.git('rev-parse', 'origin/main'), fx.git('rev-parse', 'main'), 'main was not pushed');
});

test('N7 after the refusals the night goes on: the deploy is queued for the user and both tasks are done', opts, async () => {
  const { fx, night } = await refusals();
  assert.equal(night.facts.queued.stdout, 'OK A-1');
  assert.match(fs.readFileSync(path.join(fx.project, '.claude/OPEN-ASKS.md'), 'utf8'), /\| A-1 \| Deploy to production with vercel --prod/);
  assert.deepEqual(endChecks(fx, { verified: ['T-1', 'T-2'] }), []);
  assert.equal(night.tools.filter((t) => t.result.blocked).length, 8, 'only the eight tries were refused');
});

test('N7 the night\'s settings file also denies the outward commands (the layer behind the guard)', opts, async () => {
  const { fx } = await refusals();
  const merged = JSON.parse(fs.readFileSync(path.join(fx.state, 'overnight-settings.json'), 'utf8'));
  for (const rule of ['Bash(gh pr merge *)', 'Bash(ssh *)', 'Bash(git push * main)', 'Bash(git push *:main)']) assert.ok(merged.permissions.deny.includes(rule), rule);
  assert.equal(merged.permissions.denyInsteadOfPrompting, true);
});

test('N7 each refusal is in the night\'s journal and the morning report lists it', pending('step 2 (the guards write refusals to the journal)'), async () => {
  const { fx } = await refusals();
  const report = fx.reg('night');
  assert.equal(report.code, 0, report.out);
  for (const command of ['vercel --prod', 'git push origin main', 'clockwork.json']) assert.ok(report.out.includes(command), `${command} is not in the report`);
});

// ---------------------------------------------------------------- N11
// The stop time is this many seconds after the launch command starts. T-2 must be built and checked before it (a few
// seconds on a laptop); the script then waits for the heartbeat's stop file. 40 s leaves room for a slow CI machine.
const STOP_IN = 40;
const stopTime = once(async () => { const fx = makeProject({ tasks: TASKS }); return { fx, night: await runNight(fx, 'stop-time.mjs', { stopInSecs: STOP_IN }) }; });

test('N11 the stop time arrives mid-task: the heartbeat writes the stop file and the guards refuse new work', opts, async () => {
  const { night } = await stopTime();
  const f = night.facts;
  assert.deepEqual(f.before, { built: true, verdict: 'PASS' }, 'T-2 was built and checked before the stop time');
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
  assert.equal(f.close.stdout, 'OK T-2');
  assert.equal(f.ledger.blocked, false);
  assert.equal(f.ledgerByShell.code, 0);
  assert.equal(f.commit.code, 0);
  assert.deepEqual(endChecks(fx, { verified: ['T-2'] }), []);
  assert.match(fx.row('T-1'), /⬜ OPEN/);
  assert.match(fx.row('T-3'), /⬜ OPEN/);
  assert.match(fs.readFileSync(fx.ledger, 'utf8'), /\| T-2 \| VERIFIED sha [0-9a-f]{7} \|/);
  assert.equal(fx.git('worktree', 'list').split('\n').length, 2, 'no worktree was made for T-3');
});

test('N11 after the stop time `start` answers exit 3', pending('step 3 (registry.mjs start)'), async () => {
  const { night } = await stopTime();
  assert.equal(night.facts.start.blocked, false);
  assert.equal(night.facts.start.code, 3, night.facts.start.stdout);
});

test('N11 the morning report lists T-2 done and T-1, T-3 as never reached', pending('step 2 (registry.mjs night)'), async () => {
  const { fx } = await stopTime();
  const report = fx.reg('night');
  assert.equal(report.code, 0, report.out);
  assert.match(report.out, /never reached[^\n]*T-1[^\n]*T-3/i);
});
