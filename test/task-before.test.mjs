import './home.mjs';
// "Already failing before": what the tool's own run in the main checkout said about a check before the task's attempt
// started is TOLD to whoever reads a red one, and decides nothing (beforeOf and proofOf in src/registry/attempts.mjs).
// So every answer is compared with the one given without that run. The records are crafted as `isolate.mjs check`
// writes them (test/isolate-check.test.mjs runs the real command). Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CMDS, attempt, cleanup, common, craft, project, ran, record, reg } from './task-kit.mjs';
import { walk } from './task-routes-walk.mjs';

after(cleanup);
// what `isolate.mjs check` keeps of a run in the main checkout
function ranBefore(p, sha, exits, { at = new Date().toISOString(), cmds = CMDS, text, more = [] } = {}) {
  const dir = path.join(p.state, 'tasks', 'checks'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `before-${sha}.json`), text ?? JSON.stringify({ v: 1, head: sha, kept: [{ at, runs: Object.entries(exits).map(([name, exit]) => ({ name, cmd: cmds[name], exit, timedOut: false })) }, ...more] }) + '\n');
}
function started({ before = null, exits = null, clean = true, onto = '', opts = {} } = {}) {
  const p = project(['⬜ OPEN'], { config: { commands: CMDS } });
  p.w1 = p.wt('w1'); p.N = p.night();
  if (before) ranBefore(p, p.base, before, opts);
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base, night: p.N })]));
  p.sha = p.commit(p.w1, 'one.txt', 'one\n'); p.s7 = p.sha.slice(0, 7); p.b7 = p.base.slice(0, 7);
  if (exits) ran(p, p.w1, onto || p.sha, exits, { clean, dirty: clean ? [] : ['?? x.txt'] });
  p.open = () => p.rec('T-1').attempts.at(-1);
  return p;
}
const built = (p, night, ...more) => reg(p.w1, ['status', 'T-1', '🔧 BUILT', ...more], { night });
const OK = { build: 0, test: 0 }, RED = { build: 0, test: 1 }, ALL = { build: 1, test: 1 };

test('it decides nothing: every hand-in gets the same answer, exit code, status and proof state with and without a red run before', () => {
  for (const now of [OK, RED, ALL, { build: 0, test: 7 }, null]) for (const clean of [true, false]) for (const [night, more] of [[true, []], [true, ['--reason', 'known']], [false, []], [false, ['--reason', 'known']]]) {
    const answers = [null, OK, RED, ALL].map((before) => {
      const p = started({ before, exits: now, clean }), r = built(p, night, ...more), a = p.open();
      return [r.tag, r.j.next?.split('   ')[0] ?? null, / 🔧 BUILT /.test(p.row('T-1')), !!a.sha, a.proof?.state ?? null, !!a.proof?.waived];
    });
    for (const a of answers) assert.deepEqual(a, answers[0], `${JSON.stringify(now)} clean ${clean} night ${night} ${more}`);
    const green = now === OK && clean;
    if (night) assert.equal(answers[0][2], green, 'overnight only green is built');
  }
});

test('every route, with a red run before on record: a red check is never handed in overnight, or by day without the user\'s word', async () => {
  const w = await walk('checks red, red before', '⬜ OPEN', (p) => { ranBefore(p, p.base, RED); craft(p, record('T-1', [])); }, ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w2 handed in'], { share: false, depth: 3, checks: 'red' });
  assert.deepEqual([w.handIns.day, w.handIns.night, w.handIns.reason > 0], [0, 0, true], JSON.stringify(w.handIns));
});

test('the refusal, show, the row of a hand-in on the user\'s word and the morning report say which check already failed, and on which commit', () => {
  const p = started({ before: RED, exits: RED }), said = `test already failed on ${p.b7}, where this attempt started`;
  const r = built(p, true);
  assert.equal(r.tag, '1 checks-failed');
  assert.ok(r.j.error.message.includes(` · ${said}. It is not handed in as built`), r.j.error.message);
  assert.ok(reg(p.root, ['show', 'T-1']).lines.includes(`not handed in: checks: build ok, test failed (exit 1) (tool ran them on ${p.s7}) · ${said}`));
  assert.ok(reg(p.root, ['night']).out.includes(`attempt 1: no hand-in, checks: build ok, test failed (exit 1) (tool ran them on ${p.s7}) · ${said}`));
  assert.equal(built(p, false, '--reason', 'known').code, 0);
  assert.ok(p.row('T-1').includes(`(tool ran them on ${p.s7}) · handed in on the user's word · ${said} |`), p.row('T-1'));
  assert.deepEqual(p.open().proof.before, { sha: p.base, back: 0, red: ['test'] });
});

test('only a check that is red now and was red then is named; green now, green then, another command, or no result says nothing', () => {
  const says = (o) => { const p = started(o); return / already failed on /.exec(reg(p.root, ['show', 'T-1']).out)?.[0] ?? ''; };
  assert.ok(says({ before: RED, exits: ALL }));
  const p = started({ before: RED, exits: ALL });
  assert.match(reg(p.root, ['show', 'T-1']).out, / · test already failed on /, 'build is this task\'s own');
  for (const o of [{ before: RED, exits: OK }, { before: OK, exits: RED }, { before: { build: 1, test: 0 }, exits: RED }, { exits: RED }, { before: RED }, { before: RED, exits: RED, opts: { cmds: { ...CMDS, test: 'node other.mjs' } } }, { before: RED, exits: RED, opts: { text: '{ broken' } }, { before: RED, exits: RED, opts: { text: '{"v":1,"head":"x","kept":[{"at":"2026-01-01T00:00:00Z","runs":[null,{"exit":1}]}]}' } }]) assert.equal(says(o), '', JSON.stringify(o));
});

test('the nearest commit of the main line at or before the attempt\'s start is read, and the distance is said; a later commit and a merged side branch are not', () => {
  const p = project(['⬜ OPEN'], { config: { commands: CMDS } });
  ranBefore(p, p.base, RED);
  p.g('switch', '-q', '-c', 'side'); const side = p.commit(p.root, 'side.txt', 's\n'); ranBefore(p, side, ALL);
  p.g('switch', '-q', 'main'); p.commit(p.root, 'a.txt', 'a\n'); p.g('merge', '-q', '--no-ff', '-m', 'merge', 'side');
  p.w1 = p.wt('w1'); const start = reg(p.w1, ['start', 'T-1']);
  assert.ok(start.result.endsWith(` · note: test already failed on ${p.base.slice(0, 7)}, 2 commits before this attempt's start; 🔧 BUILT still needs it green`), start.result);
  ranBefore(p, p.commit(p.root, 'later.txt', 'l\n'), ALL);
  const sha = p.commit(p.w1, 'one.txt', 'one\n'); ran(p, p.w1, sha, ALL);
  assert.ok(reg(p.root, ['show', 'T-1']).out.includes(` · test already failed on ${p.base.slice(0, 7)}, 2 commits before this attempt's start`));
});

test('start: says it when a check was red, nothing when all were green or no run is on record', () => {
  const start = (before, opts) => { const p = project(['⬜ OPEN'], { config: { commands: CMDS } }); if (before) ranBefore(p, p.base, before, opts); const r = reg(p.wt('w1'), ['start', 'T-1']); assert.equal(r.code, 0, r.out); return r.result; };
  for (const b of [null, OK]) assert.match(start(b), /^T-1 attempt 1 started \([^·]*\)$/);
  assert.match(start(ALL), / · note: build, test already failed on [0-9a-f]{7}, where this attempt started; 🔧 BUILT still needs them green$/);
});

test('the morning report: a task parked because its builders stopped says what the last run of the checks was', () => {
  const p = started({ before: RED, exits: RED }), st = p.rec('T-1');
  Object.assign(st.attempts[0], { end: 'stopped', ended: new Date().toISOString(), left: { at: new Date().toISOString(), why: 'quiet', head: p.sha, own: [p.sha] } });
  st.needsUser = { why: 'builders-stopped', since: new Date().toISOString(), question: 'Two builders stopped halfway. Reopen, or split the task?' };
  fs.writeFileSync(p.file('T-1'), JSON.stringify(st));
  const f = path.join(p.root, '.claude', 'TASKS.md'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('| ⬜ OPEN |', '| ⏸ PARKED needs the user: Two builders stopped halfway. Reopen, or split the task? |'));
  const out = reg(p.root, ['night']).out;
  assert.ok(out.includes(`parked by the tool: builders stopped · attempt 1: no hand-in, checks: build ok, test failed (exit 1) (tool ran them on ${p.s7}) · test already failed on ${p.b7}, where this attempt started`), out);
});

test('commands.setup that failed is named in the refusal and the row: the checks did not run', () => {
  const p = started({ exits: {} }), dir = path.join(p.state, 'tasks', 'checks', `${p.sha}.json`), r = JSON.parse(fs.readFileSync(dir, 'utf8'));
  r.runs = [{ name: 'setup', cmd: 'npm ci', exit: 1, secs: 1, timedOut: false }]; fs.writeFileSync(dir, JSON.stringify(r));
  const no = built(p, true);
  assert.equal(no.tag, '1 checks-not-run');
  assert.ok(no.j.error.message.startsWith(`T-1: checks: setup failed (exit 1), build not run, test not run (tool ran them on ${p.s7})`), no.j.error.message);
});

test('a run that ended after the attempt started says nothing about what was before: only the last one from before it counts', () => {
  const later = (exits) => ({ at: new Date(Date.now() + 60_000).toISOString(), runs: Object.entries(exits).map(([name, exit]) => ({ name, cmd: CMDS[name], exit })) });
  const show = (before, opts) => { const p = started({ before, exits: RED, opts }); return reg(p.root, ['show', 'T-1']).out; };
  assert.doesNotMatch(show(RED, { at: later(RED).at }), /already failed/, 'the user broke the main checkout meanwhile');
  assert.doesNotMatch(show(OK, { more: [later(RED)] }), /already failed/, 'green before: the attempt broke it');
  assert.match(show(RED, { more: [later(OK)] }), /test already failed on /);
  assert.doesNotMatch(show(RED, { at: '2026-01-01T00:00:00Z', more: [{ ...later(OK), at: '2026-01-02T00:00:00Z' }] }), /already failed/, 'the last one before the start decides');
});
