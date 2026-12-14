import './home.mjs';
// Proof at hand-in: 🔧 BUILT from the holder asks for the tool's own run of the project's checks on exactly the commit
// handed in (the list of what must hold is at proofOf in src/registry/attempts.mjs). Here each case is shown once, with
// the run's record crafted as `isolate.mjs check` writes it (test/isolate-check.test.mjs runs the real command, and
// test/task-routes-checks.test.mjs walks every route). Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CMDS, attempt, cleanup, common, craft, project, ran, record, reg } from './task-kit.mjs';

after(cleanup);
const CHECK = 'node .claude/tools/isolate.mjs check';
// A task started in worktree w1, with one commit there. commands: what clockwork.json configures.
function started(commands = CMDS, rows = ['⬜ OPEN']) {
  const p = project(rows, { config: { commands: { ...commands, previewDeploy: 'deploy preview', productionDeploy: 'deploy prod' } } });
  p.w1 = p.wt('w1'); p.night();
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base })]));
  p.sha = p.commit(p.w1, 'one.txt', 'one\n'); p.s7 = p.sha.slice(0, 7);
  p.files = () => [fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8'), fs.readFileSync(p.file('T-1'), 'utf8')];
  p.open = () => p.rec('T-1').attempts.at(-1);
  return p;
}
const built = (p, opts = {}, ...more) => reg(p.w1, ['status', 'T-1', '🔧 BUILT', ...more], opts);

test('green: the tool ran every configured check on the commit handed in, and the row, the record and show say so as facts', () => {
  for (const night of [false, true]) {
    const p = started(); ran(p, p.w1, p.sha);
    const r = built(p, { night });
    assert.equal(r.code, 0, r.out);
    assert.match(p.row('T-1'), new RegExp(`\\| 🔧 BUILT · checks: build ok, test ok \\(tool ran them on ${p.s7}\\) \\|$`));
    const proof = p.open().proof;
    assert.deepEqual([p.open().sha, proof.sha, proof.state, proof.waived ?? null, proof.before], [p.sha, p.sha, 'green', null, null]);
    assert.deepEqual(proof.runs.map((x) => [x.name, x.state, x.exit]), [['build', 'ok', 0], ['test', 'ok', 0]]);
    assert.ok(reg(p.root, ['show', 'T-1']).lines.includes(`built: checks: build ok, test ok (tool ran them on ${p.s7})`));
  }
});

test('red: a failed check refuses 🔧 BUILT, by day and overnight, with the one command as NEXT and nothing written', () => {
  for (const night of [false, true]) {
    const p = started(); ran(p, p.w1, p.sha, { build: 0, test: 1 });
    const before = p.files(), r = built(p, { night });
    assert.equal(r.tag, '1 checks-failed', r.out);
    assert.match(r.j.error.message, new RegExp(`^T-1: checks: build ok, test failed \\(exit 1\\) \\(tool ran them on ${p.s7}\\)`));
    assert.ok(r.j.next.startsWith(CHECK), r.j.next);
    assert.deepEqual(p.files(), before);
    // the facts are there for whoever looks, though nothing was handed in
    assert.ok(reg(p.root, ['show', 'T-1']).lines.includes(`not handed in: checks: build ok, test failed (exit 1) (tool ran them on ${p.s7})`));
  }
});

test('by day the user\'s word hands a red or unchecked commit in, on record as such; overnight --reason changes nothing', () => {
  const p = started(); ran(p, p.w1, p.sha, { build: 0, test: 1 });
  assert.equal(built(p, { night: true }, '--reason', 'ship it').tag, '1 checks-failed');
  const r = built(p, {}, '--reason', 'the test is flaky, known');
  assert.equal(r.code, 0, r.out);
  assert.match(p.row('T-1'), new RegExp(`🔧 BUILT · the test is flaky, known · checks: build ok, test failed \\(exit 1\\) \\(tool ran them on ${p.s7}\\) · handed in on the user's word \\|$`));
  const proof = p.open().proof;
  assert.deepEqual([proof.state, proof.waived.reason, proof.sha], ['failed', 'the test is flaky, known', p.sha]);
  const q = started(), r2 = built(q, {}, '--reason', 'no time');
  assert.equal(r2.code, 0, r2.out);
  assert.match(q.row('T-1'), new RegExp(`checks: build not run, test not run \\(no run on ${q.s7}\\) · handed in on the user's word \\|$`));
  assert.equal(q.open().proof.state, 'not-run');
});

test('not run, run on another commit, in another worktree, with uncommitted changes, or with another command than the one configured: refused as not run', () => {
  const cases = {
    'no run at all': () => {},
    'another commit': (p) => ran(p, p.w1, p.base),
    'a commit made after the run': (p) => { ran(p, p.w1, p.sha); p.sha = p.commit(p.w1, 'two.txt', 'two\n'); p.s7 = p.sha.slice(0, 7); },
    'another worktree at the same commit': (p) => ran(p, p.root, p.sha),
    'uncommitted changes': (p) => ran(p, p.w1, p.sha, { build: 0, test: 0 }, { clean: false, dirty: [' M one.txt'] }),
    'one configured check missing': (p) => ran(p, p.w1, p.sha, { build: 0 }),
    'the command changed since': (p) => { ran(p, p.w1, p.sha); const f = path.join(p.root, '.claude', 'clockwork.json'), c = JSON.parse(fs.readFileSync(f, 'utf8')); c.commands.test = 'node other.mjs'; fs.writeFileSync(f, JSON.stringify(c)); },
  };
  for (const [name, setup] of Object.entries(cases)) for (const night of [false, true]) {
    const p = started(); setup(p);
    const before = p.files(), r = built(p, { night });
    assert.equal(r.tag, '1 checks-not-run', `${name}: ${r.out}`);
    assert.ok(r.j.next.startsWith(CHECK), name);
    assert.match(r.j.error.message, new RegExp(p.s7), name);
    assert.deepEqual(p.files(), before, name);
  }
  const p = started(); cases['uncommitted changes'](p);
  assert.match(built(p).j.error.message, /with uncommitted changes .*one\.txt/);
});

test('no checks configured: the hand-in works as before, and the row says "checks: none set up", so silence is never read as green', () => {
  for (const commands of [{}, { build: '', lint: '  ', test: '' }]) for (const night of [false, true]) {
    const p = started(commands);
    const r = built(p, { night });
    assert.equal(r.code, 0, r.out);
    assert.match(p.row('T-1'), /\| 🔧 BUILT · checks: none set up \|$/);
    assert.deepEqual([p.open().proof.state, p.open().proof.sha], ['none', p.sha]);
    assert.ok(reg(p.root, ['show', 'T-1']).lines.includes('built: checks: none set up'));
  }
});

test('the deploy commands are never asked for, and only the configured ones are: lint alone is enough when it is the only one', () => {
  const p = started({ lint: 'node lint.mjs' });
  fs.mkdirSync(path.join(p.state, 'tasks', 'checks'), { recursive: true });
  fs.writeFileSync(path.join(p.state, 'tasks', 'checks', `${p.sha}.json`), JSON.stringify({ v: 1, head: p.sha, worktree: p.w1, clean: true, runs: [{ name: 'lint', cmd: 'node lint.mjs', exit: 0, secs: 2 }] }));
  assert.equal(built(p).code, 0);
  assert.match(p.row('T-1'), new RegExp(`checks: lint ok \\(tool ran them on ${p.s7}\\)`));
});

test('a note on the commit already handed in asks nothing again (its run\'s record may be gone); a new commit does', () => {
  const p = started(); ran(p, p.w1, p.sha);
  assert.equal(built(p).code, 0);
  fs.rmSync(path.join(p.state, 'tasks', 'checks'), { recursive: true });
  const proof = p.open().proof, again = reg(p.w1, ['status', 'T-1', '🔧 BUILT one more note']);
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(p.open().proof, proof);
  assert.equal(p.row('T-1').split('checks:').length, 2, 'the row says it once');
  // what hands nothing in asks nothing: the verifier's status, a PARTIAL's 🔧 from the main checkout
  assert.equal(reg(p.root, ['status', 'T-1', '🔎 VERIFYING']).code, 0);
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT not measured']).code, 0);
  assert.deepEqual(p.open().proof, proof);
  const next = p.commit(p.w1, 'two.txt', 'two\n');
  assert.equal(built(p).tag, '1 checks-not-run');
  ran(p, p.w1, next);
  assert.equal(built(p).code, 0);
  assert.deepEqual([p.open().sha, p.open().proof.sha], [next, next]);
});

test('by day --reason from the main checkout hands in on the holder\'s behalf: the facts of the holder\'s commit, green or on the user\'s word', () => {
  const p = started(); ran(p, p.w1, p.sha);
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT', '--reason', 'the builder ran out of turns']).code, 0);
  assert.deepEqual([p.open().proof.state, p.open().proof.waived ?? null], ['green', null]);
  const q = started();
  assert.equal(reg(q.root, ['status', 'T-1', '🔧 BUILT', '--reason', 'the builder ran out of turns']).code, 0);
  assert.deepEqual([q.open().proof.state, q.open().proof.waived.reason], ['not-run', 'the builder ran out of turns']);
});

test('no dead ends: a hand-in on record without the field (an older tool), a legacy row, a row with no attempt and a project that is not in git go on as before', () => {
  const p = started();
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base, sha: p.sha })]));
  fs.writeFileSync(path.join(p.root, '.claude', 'TASKS.md'), fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8').replace('⬜ OPEN', '🔧 BUILT'));
  assert.ok(reg(p.root, ['show', 'T-1']).lines.includes('built: checks not on record (handed in before the tool ran them)'));
  for (const to of ['🔎 VERIFYING', '🔧 BUILT back from the verifier', '⬜ OPEN rework']) assert.equal(reg(p.root, ['status', 'T-1', to]).code, 0, to);
  const legacy = started(CMDS, ['🔧 BUILT sha abc1234']);
  craft(legacy, record('T-1', [], { legacy: true }));
  assert.equal(reg(legacy.w1, ['status', 'T-1', '🔧 BUILT a note']).code, 0);
  const plain = project(['⬜ OPEN'], { git: false, config: { commands: CMDS } });
  assert.equal(reg(plain.root, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.doesNotMatch(plain.row('T-1'), /checks:/, 'no record is kept there, so nothing is claimed');
});

test('the morning report adds the facts to the task: the checks a hand-in rests on, and a red run that was not handed in', () => {
  const p = started(); const N = p.night();
  const st = p.rec('T-1'); st.attempts[0].night = N; fs.writeFileSync(p.file('T-1'), JSON.stringify(st));
  ran(p, p.w1, p.sha, { build: 0, test: 1 });
  assert.equal(built(p, { night: true }).code, 1);
  const red = reg(p.root, ['night']).out;
  assert.match(red, new RegExp(`T-1 .*attempt 1: no hand-in, checks: build ok, test failed \\(exit 1\\) \\(tool ran them on ${p.s7}\\)`), red);
  ran(p, p.w1, p.sha);
  assert.equal(built(p, { night: true }).code, 0);
  const green = reg(p.root, ['night']).out;
  assert.match(green, new RegExp(`T-1 .*attempt 1: handed in ${p.s7}, checks: build ok, test ok \\(tool ran them on ${p.s7}\\)`), green);
});

// ---- after review
test('what set a run apart is in the row and on record: the variables checks.env named, and the files the checks left behind; show also prints the commands that ran', () => {
  const p = started(); ran(p, p.w1, p.sha, { build: 0, test: 0 }, { env: ['PLAYWRIGHT_BROWSERS_PATH', 'CI'], left: [' M package-lock.json', '?? coverage/', '?? a', '?? b'] });
  assert.equal(built(p).code, 0);
  assert.ok(p.row('T-1').endsWith(`| 🔧 BUILT · checks: build ok, test ok (tool ran them on ${p.s7}, checks.env PLAYWRIGHT_BROWSERS_PATH, CI) · left behind by the checks: M package-lock.json, ?? coverage/, ?? a and 1 more |`), p.row('T-1'));
  const proof = p.open().proof;
  assert.deepEqual([proof.state, proof.env, proof.left.length], ['green', ['PLAYWRIGHT_BROWSERS_PATH', 'CI'], 4]);
  const show = reg(p.root, ['show', 'T-1']).lines;
  assert.ok(show.includes('ran: build = node build.mjs · test = node test.mjs'), show.join('\n'));
  // a run that was stopped midway is a failed one, in its own word
  const q = started(); ran(q, q.w1, q.sha, { build: 0, test: 1 }, { stopped: 'SIGTERM' });
  const rec = JSON.parse(fs.readFileSync(path.join(q.state, 'tasks', 'checks', `${q.sha}.json`), 'utf8')); rec.runs[1].stopped = true; fs.writeFileSync(path.join(q.state, 'tasks', 'checks', `${q.sha}.json`), JSON.stringify(rec));
  const r = built(q);
  assert.equal(r.tag, '1 checks-failed'); assert.match(r.j.error.message, /^T-1: checks: build ok, test stopped \(tool ran them on /);
});

test('a worktree made before the upgrade has an isolate.mjs without `check`: NEXT names the main checkout\'s copy, which checks the worktree it is run from', () => {
  const p = started();
  const rel = path.join('.claude', 'tools', 'isolate.mjs');
  for (const [root, text] of [[p.root, "if (verb === 'check') return await check(rest);\n"], [p.w1, "throw new Refusal('usage: isolate.mjs checkout <sha> | run | clean');\n"]]) { fs.mkdirSync(path.join(root, '.claude', 'tools'), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
  const r = built(p);
  assert.equal(r.tag, '1 checks-not-run');
  assert.ok(r.j.next.startsWith(`node "${path.join(fs.realpathSync(p.root), rel)}" check   (from w1: this worktree's own isolate.mjs is older and has no check;`), r.j.next);
  fs.writeFileSync(path.join(p.w1, rel), "if (verb === 'check') return await check(rest);\n");
  assert.ok(built(p).j.next.startsWith(`${CHECK} `));
});

test('a program that ran from an odd place is named in the row, show and the report; by day the run still counts, overnight it is not green', () => {
  const odd = (p) => { ran(p, p.w1, p.sha); const f = path.join(p.state, 'tasks', 'checks', `${p.sha}.json`), rec = JSON.parse(fs.readFileSync(f, 'utf8')); rec.runs[0].prog = [{ name: 'node', path: '/usr/bin/node' }]; rec.runs[1].prog = [{ name: 'npm', path: '/tmp/x/npm', odd: 'a temp folder' }]; fs.writeFileSync(f, JSON.stringify(rec)); };
  const p = started(); odd(p);
  const night = built(p, { night: true });
  assert.equal(night.tag, '1 checks-not-run', night.out);
  assert.match(night.j.error.message, /^T-1: checks: build ok, test ok \(tool ran them on [0-9a-f]{7}, npm ran from \/tmp\/x\/npm\)\. A program that ran from a temp folder.* is not counted as green overnight/);
  assert.equal(built(p).code, 0);
  assert.ok(p.row('T-1').endsWith(`| 🔧 BUILT · checks: build ok, test ok (tool ran them on ${p.s7}, npm ran from /tmp/x/npm) |`), p.row('T-1'));
  assert.deepEqual([p.open().proof.state, p.open().proof.odd], ['green', ['npm ran from /tmp/x/npm']]);
  assert.ok(reg(p.root, ['show', 'T-1']).out.includes('npm ran from /tmp/x/npm'));
});
