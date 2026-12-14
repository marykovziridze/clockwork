import './home.mjs';
// A healthy start: what was already red on the commit the work starts from is not held against the task, and is never
// called green (the list of what must hold is at proofOf in src/registry/attempts.mjs). Each case once, with the runs'
// records crafted as `isolate.mjs check` writes them (test/isolate-check.test.mjs runs the real command, setup included;
// test/task-routes-base.test.mjs walks every route). Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CMDS, attempt, cleanup, common, craft, project, ran, ranMain, record, reg, silent } from './task-kit.mjs';

after(cleanup);
const OLD = 'not ok - the old one', NEW = 'not ok - a new one';
// A task started in worktree w1 with one commit there; `base`: the test's exit (and failing lines) in a run on the
// commit it started from, made in the main checkout with nothing uncommitted (the night's launch check); undefined: none.
function started(base, more = {}) {
  const p = project(['⬜ OPEN'], { config: { commands: CMDS } });
  p.w1 = p.wt('w1'); p.night();
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base })]));
  p.sha = p.commit(p.w1, 'one.txt', 'one\n'); p.s7 = p.sha.slice(0, 7); p.b7 = p.base.slice(0, 7);
  if (base !== undefined) ranMain(p, p.base, { build: 0, test: base }, more);
  p.files = () => [fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8'), fs.readFileSync(p.file('T-1'), 'utf8')];
  p.open = () => p.rec('T-1').attempts.at(-1);
  return p;
}
const built = (p, opts = {}, ...more) => reg(p.w1, ['status', 'T-1', '🔧 BUILT', ...more], opts);
const red = (...fails) => ({ exit: 1, fails });

test('red on the base and red now in the same lines: handed in by day and overnight, labelled in the row, the record and show, never green', () => {
  for (const night of [false, true]) {
    const p = started(red(OLD, 'not ok - another old one')); ran(p, p.w1, p.sha, { build: 0, test: red(OLD) });
    const r = built(p, { night });
    assert.equal(r.code, 0, r.out);
    const words = `checks: build ok, test failed (exit 1), was already failing before this task (base ${p.b7}), the same failing lines (tool ran them on ${p.s7}) · not green: the verifier judges whether this change made it worse`;
    assert.ok(p.row('T-1').endsWith(`| 🔧 BUILT · ${words} |`), p.row('T-1'));
    const proof = p.open().proof;
    assert.deepEqual([proof.state, proof.waived ?? null, proof.runs.map((x) => [x.name, x.state, x.was ?? null]), proof.before.sha, proof.before.runs], ['red-before', null, [['build', 'ok', null], ['test', 'failed', 'same']], p.base, [{ name: 'build', state: 'ok' }, { name: 'test', state: 'failed' }]]);
    assert.ok(reg(p.root, ['show', 'T-1']).lines.includes(`built: ${words}`));
  }
});

test('"cannot tell": neither output names a failing line and the exit code is the same: handed in with that label, by day and overnight', () => {
  for (const night of [false, true]) {
    const p = started(1); ran(p, p.w1, p.sha, { build: 0, test: 1 });
    assert.equal(built(p, { night }).code, 0);
    assert.match(p.row('T-1'), new RegExp(`test failed \\(exit 1\\), was already failing before this task \\(base ${p.b7}\\), cannot tell whether it is the same failure \\(tool ran them on ${p.s7}\\) · not green: the verifier judges`));
    assert.deepEqual([p.open().proof.state, p.open().proof.runs[1].was], ['red-before', 'cannot-tell']);
  }
});

test('refused as today, with the reason: green on the base, no run on the base, a failing line the base did not have, another exit code, no failing line where the base named some, a check that did not end', () => {
  const cases = {
    'green on the base': [0, red(OLD), `test failed \\(exit 1\\), was ok on the base B7 \\(`],
    'no run on the base': [undefined, red(OLD), `test failed \\(exit 1\\) \\(tool ran them on .*Whether it failed before this task is not on record: only a run of the checks in the main checkout, with nothing uncommitted but the kit's own records, says so .* none is on record for B7 or a commit before it`],
    'one failing line more': [red(OLD), red(OLD, NEW), `test failed \\(exit 1\\), fails differently than on the base B7 \\(new: not ok - a new one\\) \\(`],
    'another exit code': [red(OLD), { exit: 2, fails: [OLD] }, `test failed \\(exit 2\\), fails differently than on the base B7 \\(`],
    'the output names nothing now': [red(OLD), 1, `fails differently than on the base B7 \\(`],
    'the output named nothing on the base': [1, red(OLD), `fails differently than on the base B7 \\(new: not ok - the old one\\)`],
  };
  for (const [name, [base, now, words]] of Object.entries(cases)) for (const night of [false, true]) {
    const p = started(base); ran(p, p.w1, p.sha, { build: 0, test: now });
    const before = p.files(), r = built(p, { night });
    assert.equal(r.tag, '1 checks-failed', `${name}: ${r.out}`);
    assert.match(r.j.error.message, new RegExp(words.replace(/B7/g, p.b7)), name);
    assert.deepEqual(p.files(), before, name);
  }
  // by day the user's word still hands it in, on record as such, with what the base said
  const p = started(0); ran(p, p.w1, p.sha, { build: 0, test: red(OLD) });
  assert.equal(built(p, {}, '--reason', 'known').code, 0);
  assert.match(p.row('T-1'), new RegExp(`test failed \\(exit 1\\), was ok on the base ${p.b7} \\(tool ran them on ${p.s7}\\) · handed in on the user's word \\|$`));
  assert.deepEqual([p.open().proof.state, p.open().proof.runs[1].was, !!p.open().proof.waived], ['failed', 'ok', true]);
  // a check stopped on the base and now is no result twice
  const q = started(1); ran(q, q.w1, q.sha, { build: 0, test: 1 });
  for (const sha of [`base-${q.base}`, q.sha]) { const f = path.join(q.state, 'tasks', 'checks', `${sha}.json`), rec = JSON.parse(fs.readFileSync(f, 'utf8')); rec.runs[1].stopped = true; fs.writeFileSync(f, JSON.stringify(rec)); }
  assert.equal(built(q).tag, '1 checks-failed');
});

test('red on the base, green now (the change fixed it): green as usual, with no label', () => {
  for (const night of [false, true]) {
    const p = started(red(OLD)); ran(p, p.w1, p.sha);
    assert.equal(built(p, { night }).code, 0);
    assert.match(p.row('T-1'), new RegExp(`\\| 🔧 BUILT · checks: build ok, test ok \\(tool ran them on ${p.s7}\\) \\|$`));
    assert.equal(p.open().proof.state, 'green');
  }
});

test('only a run in the main checkout with nothing uncommitted says what was failing before: a builder\'s own run on the base, a run there with uncommitted changes, one with a program from an odd place, or of another command excuses nothing', () => {
  const bend = (p, how) => { const f = path.join(p.state, 'tasks', 'checks', `base-${p.base}.json`), rec = JSON.parse(fs.readFileSync(f, 'utf8')); how(rec); fs.writeFileSync(f, JSON.stringify(rec)); };
  const odd = (rec) => { rec.runs[1].prog = [{ name: 'node', path: '/tmp/x/node', odd: 'a temp folder' }]; };
  const cases = {
    'a builder\'s own run on the base': (p) => ran(p, p.w1, p.base, { build: 0, test: red(OLD) }),
    'another builder\'s': (p) => ran(p, path.join(p.dir, 'w9'), p.base, { build: 0, test: red(OLD) }),
    'the main checkout\'s, with uncommitted changes': (p) => ran(p, fs.realpathSync(p.root), p.base, { build: 0, test: red(OLD) }, { clean: false, dirty: [' M app.txt'] }),
    'kept as a base, but not the main checkout\'s': (p) => { ranMain(p, p.base, { build: 0, test: red(OLD) }); bend(p, (rec) => { rec.worktree = p.w1; }); },
    'an odd program': (p) => { ranMain(p, p.base, { build: 0, test: red(OLD) }); bend(p, odd); },
    'another command': (p) => { ranMain(p, p.base, { build: 0, test: red(OLD) }); bend(p, (rec) => { rec.runs[1].cmd = 'node other.mjs'; }); },
  };
  for (const [name, setup] of Object.entries(cases)) for (const night of [false, true]) {
    const p = started(); setup(p); ran(p, p.w1, p.sha, { build: 0, test: red(OLD) });
    const r = built(p, { night });
    assert.equal(r.tag, '1 checks-failed', `${name}: ${r.out}`);
    assert.match(r.j.error.message, /Whether it failed before this task is not on record: only a run of the checks in the main checkout/, name);
  }
  // red-before is not a way round the other rules: uncommitted changes, and overnight an odd program, still refuse
  const p = started(red(OLD)); ran(p, p.w1, p.sha, { build: 0, test: red(OLD) }, { clean: false, dirty: [' M one.txt'] });
  assert.equal(built(p, { night: true }).tag, '1 checks-not-run');
  const q = started(red(OLD)); ran(q, q.w1, q.sha, { build: 0, test: red(OLD) });
  const f = path.join(q.state, 'tasks', 'checks', `${q.sha}.json`), rec = JSON.parse(fs.readFileSync(f, 'utf8')); odd(rec); fs.writeFileSync(f, JSON.stringify(rec));
  assert.equal(built(q, { night: true }).tag, '1 checks-not-run');
});

test('no run on the base commit itself: the nearest commit before it with a main-checkout run counts, and the label names that commit and how far back it is', () => {
  const p = project(['⬜ OPEN'], { config: { commands: CMDS } });
  ranMain(p, p.base, { build: 0, test: red(OLD) }); // the launch check; the main branch moved on twice since
  p.commit(p.root, 'm1.txt', 'x\n'); const tip = p.commit(p.root, 'm2.txt', 'x\n');
  p.w1 = p.wt('w1'); p.night();
  const b7 = p.base.slice(0, 7), start = reg(p.w1, ['start', 'T-1'], { night: true });
  assert.equal(start.result, `T-1 attempt 1 started (w1, branch w1) · on ${b7}, 2 commits before this task's start, test was already failing: not held against this task, never called green`, start.out);
  const sha = p.commit(p.w1, 'one.txt', 'one\n'); ran(p, p.w1, sha, { build: 0, test: red(OLD) });
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.match(p.row('T-1'), new RegExp(`test failed \\(exit 1\\), was already failing before this task \\(base ${b7}, 2 commits before this task's start\\), the same failing lines`));
  assert.equal(p.rec('T-1').attempts[0].proof.before.sha, p.base);
  // a run on the start commit itself, once there is one, is the nearer and wins
  ranMain(p, tip, { build: 0, test: 0 });
  const next = p.commit(p.w1, 'two.txt', 'two\n'); ran(p, p.w1, next, { build: 0, test: red(OLD) });
  assert.match(reg(p.w1, ['status', 'T-1', '🔧 BUILT'], { night: true }).j.error.message, new RegExp(`was ok on the base ${tip.slice(0, 7)} `));
});

test('start reads the base\'s run and never runs or asks for one: red there is said at once; with no run on record, or no check configured, its answer is the one it was', () => {
  const fresh = (config, base) => { const p = project(['⬜ OPEN'], { config }); p.w1 = p.wt('w1'); p.night(); if (base !== undefined) ranMain(p, p.base, { build: 0, test: base }); return p; };
  for (const night of [false, true]) {
    const known = fresh({ commands: CMDS }, red(OLD)), r = reg(known.w1, ['start', 'T-1'], { night });
    assert.equal(r.result, `T-1 attempt 1 started (w1, branch w1) · on the base ${known.base.slice(0, 7)} test was already failing: not held against this task, never called green`, r.out);
    assert.ok(r.j.next.startsWith('build, commit by path'), r.j.next);
    const green = fresh({ commands: CMDS }, 0), g = reg(green.w1, ['start', 'T-1'], { night });
    assert.equal(g.result, 'T-1 attempt 1 started (w1, branch w1)'); assert.ok(g.j.next.startsWith('build, commit by path'));
    const none = fresh({ commands: CMDS }), n = reg(none.w1, ['start', 'T-1'], { night });
    assert.equal(n.result, 'T-1 attempt 1 started (w1, branch w1)');
    assert.equal(n.j.next, 'build, commit by path, then from this worktree: registry.mjs status T-1 "🔧 BUILT"');
    const plain = fresh({}), q = reg(plain.w1, ['start', 'T-1'], { night });
    assert.equal(q.result, 'T-1 attempt 1 started (w1, branch w1)'); assert.ok(q.j.next.startsWith('build, commit by path'), q.j.next);
  }
});

test('parked because the checks stayed red: the question names the checks, not "builders stopped halfway"', () => {
  // attempt 1 stopped, attempt 2 took over (the night's one takeover), went quiet too; `red`: the tool ran its commit's checks, red
  const twice = (red) => {
    const p = project(['⬜ OPEN'], { config: { commands: CMDS } });
    for (const w of ['w1', 'w2', 'w3']) p[w] = p.wt(w);
    const N = p.night();
    craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base, night: N })]));
    silent(p, p.w1, 40, ['T-1']);
    assert.equal(reg(p.w2, ['start', 'T-1'], { night: true }).code, 0);
    p.sha = p.commit(p.w2, 'two.txt', 'two\n');
    if (red) ran(p, p.w2, p.sha, { build: 0, test: 1 });
    silent(p, p.w2, 40, ['T-1']);
    assert.equal(reg(p.w3, ['start', 'T-1'], { night: true }).tag, '3 parked');
    return p;
  };
  const p = twice(true), q = `The checks stayed red (test failed (exit 1) on ${p.sha.slice(0, 7)}): 2 builders stopped without a hand-in (branches w1, w2 are left for you). Reopen, or split the task?`;
  assert.equal(p.rec('T-1').needsUser.question, q);
  assert.ok(p.row('T-1').includes(`⏸ PARKED needs the user: ${q}`), p.row('T-1'));
  assert.match(reg(p.root, ['night']).out, /The checks stayed red \(test failed \(exit 1\) on [0-9a-f]{7}\)/);
  // no run of the tool on its commit: the question is the one it was
  assert.equal(twice(false).rec('T-1').needsUser.question, 'Two builders stopped halfway (branches w1, w2 are left for you). Reopen, or split the task?');
});

test('the morning report says it as the row does: a hand-in on an old failure is not counted as green', () => {
  const p = started(red(OLD)); const N = p.night();
  const st = p.rec('T-1'); st.attempts[0].night = N; fs.writeFileSync(p.file('T-1'), JSON.stringify(st));
  ran(p, p.w1, p.sha, { build: 0, test: red(OLD) });
  assert.equal(built(p, { night: true }).code, 0);
  const out = reg(p.root, ['night']).out;
  assert.match(out, new RegExp(`T-1 .*attempt 1: handed in ${p.s7}, checks: build ok, test failed \\(exit 1\\), was already failing before this task \\(base ${p.b7}\\), the same failing lines \\(tool ran them on ${p.s7}\\) · not green: the verifier judges whether this change made it worse`), out);
});

test('the base is where the work left the main branch, never the builder\'s own commit: one that commits before start, or starts again after a rework, cannot make its own failure the old one; the main checkout\'s own HEAD has no base', () => {
  const p = project(['⬜ OPEN'], { config: { commands: CMDS } });
  p.w1 = p.wt('w1'); p.night();
  craft(p, record('T-1', []));
  const broke = p.commit(p.w1, 'one.txt', 'one\n'); ran(p, p.w1, broke, { build: 0, test: red(OLD) }); // red by its own commit, run and all
  assert.equal(reg(p.w1, ['start', 'T-1']).result, 'T-1 attempt 1 started (w1, branch w1)');
  assert.equal(p.rec('T-1').attempts[0].base, broke);
  const sha = p.commit(p.w1, 'two.txt', 'two\n'); ran(p, p.w1, sha, { build: 0, test: red(OLD) });
  for (const night of [false, true]) assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT'], { night }).tag, '1 checks-failed');
  ranMain(p, p.base, { build: 0, test: 0 });
  assert.match(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).j.error.message, new RegExp(`was ok on the base ${p.base.slice(0, 7)}`));
  // built in the main checkout, by day: its HEAD is the main branch itself
  const q = project(['⬜ OPEN'], { config: { commands: CMDS } });
  ranMain(q, q.base, { build: 0, test: red(OLD) }); ran(q, fs.realpathSync(q.root), q.base, { build: 0, test: red(OLD) });
  assert.equal(reg(q.root, ['start', 'T-1']).code, 0);
  assert.equal(reg(q.root, ['status', 'T-1', '🔧 BUILT']).tag, '1 checks-failed');
});

// ---- after review
test('not the same failure, so refused: a failing line more often than on the base, a printed total that rose, a check that did not end both times', () => {
  const cases = {
    'the same line twice': [red(OLD, 'not ok - renders'), red(OLD, 'not ok - renders', 'not ok - renders'), 'fails differently than on the base B7 \\(new: not ok - renders\\)'],
    'the total rose': [{ exit: 1, fails: [OLD], total: 3 }, { exit: 1, fails: [OLD], total: 4 }, 'fails differently than on the base B7 \\(4 failed, 3 on the base\\)'],
    'the total rose, no line named': [{ exit: 1, total: 2 }, { exit: 1, total: 5 }, 'fails differently than on the base B7 \\(5 failed, 2 on the base\\)'],
    'did not end, twice': [{ exit: 124, timedOut: true }, { exit: 124, timedOut: true }, 'test did not end, fails differently than on the base B7'],
  };
  for (const [name, [base, now, words]] of Object.entries(cases)) for (const night of [false, true]) {
    const p = started(base); ran(p, p.w1, p.sha, { build: 0, test: now });
    const r = built(p, { night });
    assert.equal(r.tag, '1 checks-failed', `${name}: ${r.out}`);
    assert.match(r.j.error.message, new RegExp(words.replace(/B7/g, p.b7)), name);
  }
  // the same total, the same lines as often: still the old failure
  const p = started({ exit: 1, fails: [OLD, OLD], total: 2 }); ran(p, p.w1, p.sha, { build: 0, test: { exit: 1, fails: [OLD, OLD], total: 2 } });
  assert.equal(built(p, { night: true }).code, 0);
});

test('the last two runs in the main checkout on the base disagree (ok once, failed once): that excuses nothing, the refusal names the way out, and start does not call it "already failing"', () => {
  for (const night of [false, true]) {
    const p = started(red(OLD), { disagree: ['test'] }); ran(p, p.w1, p.sha, { build: 0, test: red(OLD) });
    const r = built(p, { night });
    assert.equal(r.tag, '1 checks-failed', r.out);
    assert.match(r.j.error.message, new RegExp(`test failed \\(exit 1\\), the last two runs in the main checkout on ${p.b7} disagree \\(.*Two runs there that agree settle it: by day, node \\.claude/tools/isolate\\.mjs check in the main checkout`));
    const q = project(['⬜ OPEN'], { config: { commands: CMDS } }); q.w1 = q.wt('w1'); ranMain(q, q.base, { build: 0, test: red(OLD) }, { disagree: ['test'] });
    assert.equal(reg(q.w1, ['start', 'T-1']).result, 'T-1 attempt 1 started (w1, branch w1)');
  }
});

test('a setup that failed or did not end is named in the refusal, show and the morning report, not only "not run"', () => {
  const p = started(); const N = p.night();
  const st = p.rec('T-1'); st.attempts[0].night = N; fs.writeFileSync(p.file('T-1'), JSON.stringify(st));
  const f = path.join(p.state, 'tasks', 'checks', `${p.sha}.json`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ v: 1, head: p.sha, worktree: p.w1, clean: true, dirty: [], at: new Date().toISOString(), runs: [{ name: 'setup', cmd: 'npm ci', exit: 1, secs: 3 }] }));
  const words = `checks: setup failed (exit 1), build not run, test not run (tool ran them on ${p.s7})`;
  const r = built(p, { night: true });
  assert.equal(r.tag, '1 checks-not-run'); assert.ok(r.j.error.message.startsWith(`T-1: ${words}`), r.j.error.message);
  assert.ok(reg(p.root, ['show', 'T-1']).lines.includes(`not handed in: ${words}`));
  assert.ok(reg(p.root, ['night']).out.includes(`attempt 1: no hand-in, ${words}`));
  const rec = JSON.parse(fs.readFileSync(f, 'utf8')); Object.assign(rec.runs[0], { exit: 124, timedOut: true }); fs.writeFileSync(f, JSON.stringify(rec));
  assert.match(built(p).j.error.message, /^T-1: checks: setup did not end, build not run/);
});
