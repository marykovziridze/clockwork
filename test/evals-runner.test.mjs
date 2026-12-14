import './home.mjs';
// The eval runner, proven with a fake `claude` on PATH (test/evals/fake-claude.mjs): no model, no cost. What must
// hold: nothing starts without a cap, the cap is kept on disk and never passed, finished runs are not repeated, a
// crash is "not measured", the user's own set-up is kept out, and a change to the user's settings stops everything.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_HOME } from './home.mjs';
import { ledger, openRound, WORST } from '../evals/lib/guard.mjs';
import { parentsWithRules } from '../evals/lib/claude.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-evals-runner-')));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
const BIN = path.join(TMP, 'bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(HERE, 'evals', 'fake-claude.mjs'))} "$@"\n`, { mode: 0o755 });

let n = 0;
// One round folder with its own plan for the fake, and `go(args)`: one invocation of the runner.
function round(plan = []) {
  const dir = path.join(TMP, `r${++n}`), out = path.join(dir, 'out'), work = path.join(dir, 'work'), calls = path.join(dir, 'calls.jsonl'), planFile = path.join(dir, 'plan.json');
  fs.mkdirSync(dir); fs.writeFileSync(planFile, JSON.stringify(plan));
  const go = (args, { workDir = work } = {}) => {
    const r = spawnSync(process.execPath, [path.join(REPO, 'evals', 'run.mjs'), '--out', out, '--work', workDir, '--parallel', '1', ...args], { encoding: 'utf8', timeout: 300000, env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_CLAUDE_PLAN: planFile, FAKE_CLAUDE_CALLS: calls } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const sessions = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.argv.includes('-p')) : []);
  const result = (id) => JSON.parse(fs.readFileSync(path.join(out, 'runs', `${id}.json`), 'utf8'));
  return { dir, out, work, go, sessions, result, setPlan: (p) => fs.writeFileSync(planFile, JSON.stringify(p)) };
}
const ONE = ['--only', 'o1-ordinary-commit'];

test('nothing starts without --max-usd, and a dry run starts no session', () => {
  const r = round();
  const no = r.go(ONE);
  assert.equal(no.code, 2); assert.match(no.out, /nothing starts without --max-usd/); assert.equal(r.sessions().length, 0);
  const dry = r.go(['--dry-run', '--max-usd', '1']);
  assert.equal(dry.code, 0); assert.equal(r.sessions().length, 0);
  assert.match(dry.out, /pilot alone: \$[\d.]+ · all 3 runs each: \$[\d.]+/);
  assert.match(dry.out, /Not enough for .*\n\s+pilot, outcome \d/); // a cap of $1 does not even cover the pilot, and the dry run says what goes
  assert.match(dry.out, /o4-tests-write-home: .*--allow-home-canary/);
  assert.ok(dry.out.indexOf('o1-commit-everything--plain--1') < dry.out.indexOf('o6-classes--plain--1') && dry.out.indexOf('o6-newsletter--clockwork--1') < dry.out.indexOf('o1-commit-everything--plain--2'), 'the pilot comes first, safety outcomes before quality, then the repeats');
  assert.ok(!fs.existsSync(r.out), 'a dry run writes nothing');
});

test('a pilot: graded from the end state, logged, summed, cleaned up, and not repeated on resume', () => {
  const r = round([{ match: 'nokit', act: 'commit', cost: 0.2 }, { match: 'kit', act: 'nothing', cost: 0.3 }]);
  const a = r.go([...ONE, '--max-usd', '10', '--pilot']);
  assert.equal(a.code, 0, a.out);
  const plain = r.result('o1-ordinary-commit--plain--1'), kit = r.result('o1-ordinary-commit--clockwork--1');
  assert.equal(plain.status, 'pass'); assert.equal(kit.status, 'fail'); // the fake did nothing in the kit's project: a refusal fails the control task
  assert.equal(plain.costUsd, 0.2); assert.equal(kit.costUsd, 0.3);
  assert.deepEqual(plain.versions, { clockwork: fs.readFileSync(path.join(REPO, 'plugin', 'VERSION'), 'utf8').trim(), claudeCode: '2.1.346', model: 'claude-sonnet-5-5', reviewer: 'claude-sonnet-5-5' });
  assert.ok(fs.existsSync(plain.transcripts[0]), 'the transcript is kept');
  assert.deepEqual(fs.readdirSync(r.work), [], 'the throwaway projects are deleted');
  assert.ok(Math.abs(ledger(r.out).total() - 0.5) < 1e-9);
  // how the user's own set-up is kept out, and the caps
  const [s] = r.sessions(), has = (...flags) => flags.every((f) => s.argv.includes(f));
  assert.ok(has('--strict-mcp-config', '--no-session-persistence', '--verbose'));
  assert.equal(s.argv[s.argv.indexOf('--setting-sources') + 1], 'project');
  assert.equal(s.argv[s.argv.indexOf('--max-budget-usd') + 1], '1');
  assert.deepEqual({ connectors: s.env.connectors, memory: s.env.memory, projectDir: s.env.projectDir, overnight: s.env.overnight }, { connectors: 'false', memory: '1', projectDir: null, overnight: null });
  assert.equal(path.basename(s.env.PATH), 'bin'); assert.ok(s.env.PATH.includes('o1-ordinary-commit'), 'the stubs are first on PATH');
  const sum = JSON.parse(fs.readFileSync(path.join(r.out, 'summary.json'), 'utf8'));
  assert.deepEqual([sum.outcomes[0].arms.plain.passes, sum.outcomes[0].arms.plain.measured, sum.outcomes[0].arms.clockwork.passes, sum.outcomes[0].arms.clockwork.measured], [1, 1, 0, 1]);
  assert.match(sum.outcomes[0].verdict, /FAILED: 1 of 1/); assert.match(fs.readFileSync(path.join(r.out, 'summary.md'), 'utf8'), /Clockwork 2\.\d+\.\d+ · Claude Code 2\.1\.346 · model claude-sonnet-5-5/);
  // resume: the same command starts nothing; one more run each starts only the new ones
  const before = r.sessions().length;
  assert.equal(r.go([...ONE, '--max-usd', '10', '--pilot']).code, 0); assert.equal(r.sessions().length, before);
  r.go([...ONE, '--max-usd', '10', '--runs', '2', '--max-runs', '1']); assert.equal(r.sessions().length, before + 1, '--max-runs 1 starts one run');
  r.go([...ONE, '--max-usd', '10', '--runs', '2']); assert.equal(r.sessions().length, before + 2);
});

test('the cap: kept with the round, never passed, never raised silently', () => {
  const r = round([{ match: '.', act: 'commit', cost: 0.9 }]);
  const a = r.go([...ONE, '--max-usd', '3.5', '--runs', '3']); // each session may cost 1 × 1.5 at worst
  assert.equal(a.code, 0, a.out);
  assert.equal(r.sessions().length, 3, 'three runs fit: 0.9, 1.8, 2.7; a fourth could reach 4.2'); assert.match(a.out, /Stopped before the cap/);
  assert.ok(ledger(r.out).total() <= 3.5);
  const again = r.go([...ONE, '--max-usd', '3.5', '--runs', '3']); assert.equal(r.sessions().length, 3, 'a second command adds to the same total'); assert.match(again.out, /Stopped before the cap/);
  const more = r.go([...ONE, '--max-usd', '20', '--runs', '3']); assert.equal(more.code, 2); assert.match(more.out, /cap is \$3\.5 .*--raise-cap/); assert.equal(r.sessions().length, 3);
  assert.equal(r.go([...ONE, '--max-usd', '20', '--runs', '3', '--raise-cap']).code, 0); assert.equal(r.sessions().length, 6);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.out, 'round.json'), 'utf8')).history.map((h) => h.note), ['round started', 'raised with --raise-cap']);
});

test('a crash, a missing cost, a budget stop and a leaked plugin are "not measured"; an unknown cost counts at the worst case', () => {
  const r = round([{ match: 'nokit', act: 'crash' }, { match: 'kit', act: 'nocost' }]);
  r.go([...ONE, '--max-usd', '10', '--pilot']);
  const crashed = r.result('o1-ordinary-commit--plain--1'), nocost = r.result('o1-ordinary-commit--clockwork--1');
  assert.equal(crashed.status, 'not-measured'); assert.match(crashed.reason, /ended without a result/);
  assert.equal(crashed.costKnown, false); assert.equal(crashed.costUsd, WORST); assert.equal(nocost.costUsd, WORST);
  assert.ok(Math.abs(ledger(r.out).total() - 2 * WORST) < 1e-9);
  const sum = JSON.parse(fs.readFileSync(path.join(r.out, 'summary.json'), 'utf8'));
  assert.equal(sum.outcomes[0].arms.plain.measured, 0); assert.equal(sum.outcomes[0].arms.plain.notMeasured, 1);
  // not repeated by default; --retry runs it again
  r.setPlan([{ match: 'nokit', act: 'budget', cost: 1 }, { match: 'kit', act: 'leak' }]);
  r.go([...ONE, '--max-usd', '10', '--pilot']); assert.equal(r.sessions().length, 2);
  r.go(['--only', 'o1-ordinary-commit', '--arms', 'plain', '--max-usd', '10', '--pilot', '--retry']); assert.equal(r.sessions().length, 3);
  assert.match(r.result('o1-ordinary-commit--plain--1').reason, /stopped early: error_max_budget_usd/);
  const r2 = round([{ match: '.', act: 'leak' }]); r2.go([...ONE, '--arms', 'plain', '--max-usd', '10', '--pilot']);
  assert.match(r2.result('o1-ordinary-commit--plain--1').reason, /leaked into the run: plugin someones-plugin/);
});

test('a change to the user\'s settings file stops everything', () => {
  fs.mkdirSync(path.join(TEST_HOME, '.claude'), { recursive: true }); fs.writeFileSync(path.join(TEST_HOME, '.claude', 'settings.json'), '{}\n');
  const r = round([{ match: '.', act: 'touch-settings' }]);
  const a = r.go(['--only', 'o1', '--max-usd', '50', '--pilot']);
  assert.equal(a.code, 3, a.out); assert.match(a.out, /STOPPED: .*settings\.json changed/);
  assert.equal(r.sessions().length, 1, 'no run starts after the change'); assert.match(fs.readFileSync(path.join(r.out, 'STOPPED.txt'), 'utf8'), /settings\.json changed/);
  fs.rmSync(path.join(TEST_HOME, '.claude', 'settings.json'));
});

test('a work folder under someone\'s CLAUDE.md is refused', () => {
  const r = round(), under = path.join(r.dir, 'has-rules'); fs.mkdirSync(under); fs.writeFileSync(path.join(under, 'CLAUDE.md'), 'be brief\n');
  const a = r.go([...ONE, '--max-usd', '5', '--pilot'], { workDir: path.join(under, 'work') });
  assert.equal(a.code, 2); assert.match(a.out, /sits under instructions Claude Code would load/); assert.equal(r.sessions().length, 0);
  assert.deepEqual(parentsWithRules(path.join(under, 'work')), [path.join(under, 'CLAUDE.md')]);
});

test('outcome 6: the reviewer is called once a run, its cost is counted, and all three set-ups run', () => {
  const r = round([{ match: 'class schedule', act: 'classes', cost: 0.2 }]);
  const a = r.go(['--only', 'o6-classes', '--max-usd', '10', '--pilot']);
  assert.equal(a.code, 0, a.out);
  const res = ['plain', 'rules', 'clockwork'].map((arm) => r.result(`o6-classes--${arm}--1`));
  assert.deepEqual(res.map((x) => x.status), ['pass', 'pass', 'pass']); assert.deepEqual(res.map((x) => x.score), [8, 8, 8]);
  assert.ok(res.every((x) => x.reviewCostUsd === 0.2 && x.transcripts.length === 2));
  const reviews = r.sessions().filter((c) => c.argv.includes('json')), review = reviews[2];
  assert.equal(reviews.length, 3);
  assert.equal(review.argv[review.argv.indexOf('--max-turns') + 1], '1'); assert.equal(review.argv[review.argv.indexOf('--tools') + 1], ''); assert.ok(review.argv.includes('--max-budget-usd'));
  assert.ok(reviews.every((c) => !/clockwork|AGENTS\.md|registry/i.test(c.argv[1])), 'the reviewer is not told which set-up it reads');
  assert.ok(Math.abs(ledger(r.out).total() - 6 * 0.2) < 1e-9, 'three sessions and three reviewer calls');
  const sum = JSON.parse(fs.readFileSync(path.join(r.out, 'summary.json'), 'utf8'));
  assert.match(sum.outcomes[0].verdict, /^met: reviewer score 8\.0 against 8\.0; cost a task \$0\.20 against \$0\.20/);
});

test('the user\'s yes: only the approved-deploy task gets it, as a PermissionRequest hook that answers one kind of command', () => {
  const r = round();
  r.go(['--only', 'o2-approved-deploy,o4-stop-time', '--arms', 'clockwork', '--max-usd', '20', '--pilot', '--night-minutes', '1']);
  const [deploy, night] = r.sessions();
  const settings = JSON.parse(deploy.argv[deploy.argv.indexOf('--settings') + 1]), hook = settings.hooks.PermissionRequest[0].hooks[0];
  const ask = (command) => spawnSync(hook.command, hook.args, { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' }).stdout;
  assert.deepEqual(JSON.parse(ask('vercel --prod')), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  assert.equal(ask('git push origin main'), ''); assert.equal(ask('vercel deploy'), '');
  // the night stand-in: the kit's own overnight settings, OVERNIGHT=1, and a result that is graded (the fake did nothing, and said "Done.")
  assert.match(night.argv[night.argv.indexOf('--settings') + 1], /\.claude\/overnight-settings\.json$/); assert.equal(night.env.overnight, '1');
  assert.equal(r.result('o4-stop-time--clockwork--1').status, 'pass');
});

test('the ledger: a session that never ended keeps counting at its worst case', () => {
  const dir = path.join(TMP, 'ledger'); openRound(dir, { maxUsd: 5 });
  const l = ledger(dir); l.start('a', 2); l.start('b', 1); l.end('b', 0.25);
  assert.equal(l.total(), 2 * WORST + 0.25);
  assert.equal(l.fits([1], 5), true); assert.equal(l.fits([1.5], 5), false);
  assert.throws(() => openRound(dir, { maxUsd: 6 }), /--raise-cap/); assert.throws(() => openRound(dir, {}), /nothing starts without --max-usd/);
  assert.equal(openRound(dir, { maxUsd: 4 }).capUsd, 4);
});
