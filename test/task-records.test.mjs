import './home.mjs';
// The task records, part 2 (part 1: task-attempts.test.mjs): the upgrade, records that cannot be used, a slow git, a
// parked task, this machine's id, work that was merged, an ID that comes back, a refused row write, reopen, mint,
// dedupe, and what the morning report takes from the records. Real git repositories in os.tmpdir(); offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENV, HOST, KIT, MIN, NAMED, OTHER, TOOL, attempt, cleanup, common, craft, iso, markOf, nextNumber, project, record, reg, setTime, sh, silent, touch } from './task-kit.mjs';

after(cleanup);

// ---------------------------------------------------------------- the upgrade, and records that cannot be used
test('the upgrade: the first task command writes a record for every task row and the stamp; only then is a built row legacy; a parked row stays parked', () => {
  const p = project(['⬜ OPEN', '🔧 BUILT sha abc1234', '⏸ PARKED waits for the client', '✅ VERIFIED verifier PASS', '🔎 VERIFYING', '🚀 LIVE-UNVERIFIED shipped on the user\'s say-so', '✖ VOID dropped', 'in progress']), a = p.wt('t-a');
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0); assert.equal(reg(p.root, ['list', 'T']).code, 0);
  assert.equal(fs.existsSync(path.join(p.state, 'tasks')), false, 'reading writes nothing');
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'the first task command']).code, 0);
  const stamp = JSON.parse(fs.readFileSync(path.join(p.state, 'tasks', '.upgraded'), 'utf8'));
  assert.equal(stamp.format, 1); assert.ok(Date.parse(stamp.at) > 0);
  assert.deepEqual(Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, [p.rec(`T-${n}`).legacy, p.rec(`T-${n}`).needsUser?.why || null]])),
    { 1: [false, null], 2: [true, null], 3: [false, 'parked-before'], 4: [false, null], 5: [true, null], 6: [true, null], 7: [false, null], 8: [false, null] });
  assert.equal(fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8').split('\n').filter((l) => /^\| T-[2-8] /.test(l)).length, 7, 'no other row was touched');
  // parked before the upgrade: parked through start, by day and overnight
  for (const night of [false, true]) { const r = reg(a, ['start', 'T-3'], { night }); assert.equal(r.tag, '3 parked'); assert.match(r.j.error.message, /Parked before the tool kept state: see the row\. Reopen, or void it\?/); }
  // after the stamp nothing is legacy: a record that went missing starts from the row, and a parked row's is parked again
  fs.rmSync(p.file('T-2')); fs.rmSync(p.file('T-3'));
  assert.equal(reg(p.root, ['append', 'T-2', '--text', 'a note']).code, 0); assert.equal(reg(p.root, ['append', 'T-3', '--text', 'a note']).code, 0);
  assert.equal(p.rec('T-2').legacy, false, 'a BUILT row whose record was deleted is not legacy');
  assert.equal(p.rec('T-3').needsUser.why, 'parked-before', 'deleting a parked task\'s record does not un-park it');
  assert.equal(reg(a, ['start', 'T-3']).tag, '3 parked');
  assert.equal(reg(a, ['start', 'T-2']).tag, '1 built', 'no attempt and no hand-in: nothing to start on a BUILT row');
  // a row minted later gets its record with it
  const m = reg(p.root, ['mint', 'T', '--title', 'new']);
  assert.equal(m.result, 'T-9'); assert.deepEqual([p.rec('T-9').legacy, p.rec('T-9').attempts], [false, []]);
});

test('not a git project: no record is kept, start says so, and BUILT needs no start; a non-task row never gets a record', () => {
  const p = project(['⬜ OPEN'], { git: false });
  assert.equal(reg(p.root, ['start', 'T-1']).result, 'T-1 (not a git project: no attempt is recorded, any session may set 🔧 BUILT)');
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(fs.existsSync(path.join(p.state, 'tasks')), false);
  assert.match(reg(p.root, ['reopen', 'T-1', '--reason', 'x']).j.error.message, /nothing to reopen: this project is not a git checkout/);
  const q = project(['⬜ OPEN']);
  fs.writeFileSync(path.join(q.root, '.claude', 'OPEN-ASKS.md'), '# OPEN ASKS\n> **ID counter — next free: `A-2`**\n\n## Open\n| ID | Ask | Status |\n|---|---|---|\n| A-1 | an ask | ⬜ OPEN |\n');
  assert.equal(reg(q.root, ['status', 'A-1', '🔧 BUILT']).code, 0); assert.equal(reg(q.root, ['start', 'A-1']).code, 1);
  assert.equal(fs.existsSync(path.join(q.state, 'tasks')), false);
});

// A git that takes 2 seconds for one question, with the tool's own time limit set to 0.4 seconds for the test.
function slowGit(p, pattern) {
  const bin = path.join(p.dir, `bin${nextNumber()}`), real = sh(p.root, 'sh', ['-c', 'command -v git']);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in ${pattern}) sleep 2;; esac\nexec "${real}" "$@"\n`); fs.chmodSync(path.join(bin, 'git'), 0o755);
  return { PATH: `${bin}${path.delimiter}${ENV.PATH}`, CLOCKWORK_GIT_TIMEOUT_MS: '400' };
}
const posix = { skip: process.platform === 'win32' ? 'the slow git stand-in is a shell script' : false };
test('a git that does not answer in time is not "not a git project": the command stops with exit 4 and writes nothing', posix, () => {
  const p = project();
  const r = reg(p.root, ['status', 'T-1', '🔧 BUILT'], { env: slowGit(p, '*"--show-toplevel --git-common-dir"*') });
  assert.equal(r.code, 4, r.out); assert.equal(r.j.error.code, 'busy'); assert.match(r.j.error.message, /git did not answer in time/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/, 'no hand-in without a record');
});

test('a git that does not answer in time is not "the worktree is gone": a hand-in and a takeover stop with exit 4, and nothing is replaced', posix, () => {
  const p = project(['⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b');
  p.night();
  for (const id of ['T-1', 'T-2']) assert.equal(reg(a, ['start', id], { night: true }).code, 0);
  p.commit(a, 'app.txt', 'done\n');
  const slow = slowGit(p, '*"rev-parse --show-toplevel"'), before = fs.readFileSync(p.file('T-1'), 'utf8');
  // the holder hands in while git is slow in its worktree: not "holder gone", and the row is not written
  const built = reg(a, ['status', 'T-1', '🔧 BUILT'], { night: true, env: slow });
  assert.equal(built.tag, '4', built.out); assert.equal(built.j.error.code, 'busy');
  assert.deepEqual([p.row('T-1').endsWith('| ⬜ OPEN |'), fs.readFileSync(p.file('T-1'), 'utf8')], [true, before]);
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0, 'run again, it goes through');
  // a fresh builder asks while git is slow: the old builder's marks are old, but its commits cannot be read, so it is not replaced
  silent(p, a, 45, ['T-2']); p.commit(a, 'app.txt', 'more\n');
  const start = reg(b, ['start', 'T-2'], { night: true, env: slow });
  assert.equal(start.tag, '4', start.out); assert.equal(p.rec('T-2').attempts.length, 1);
  assert.equal(reg(b, ['start', 'T-2'], { night: true }).tag, '1 quiet-wait', 'with git answering, its fresh commit counts');
});

test('a record that cannot be used is never overwritten: exit 1 by day, exit 3 overnight, for that task only; check names it; reopen moves it aside', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a');
  reg(a, ['start', 'T-4']);
  const bad = { 'T-1': '{ not json', 'T-2': JSON.stringify({ ...record('T-2', []), v: 2 }), 'T-3': JSON.stringify(record('T-9', [])) };
  for (const [id, text] of Object.entries(bad)) fs.writeFileSync(p.file(id), text);
  for (const id of Object.keys(bad)) for (const [args, from] of [[['start', id], a], [['status', id, '🔎 VERIFYING'], p.root], [['append', id, '--text', 'x'], p.root]]) {
    assert.equal(reg(from, args).tag, '1 state-corrupt', `${args.join(' ')} by day`); assert.equal(reg(from, args, { night: true }).tag, '3 state-corrupt', `${args.join(' ')} overnight`);
  }
  for (const [id, text] of Object.entries(bad)) { assert.equal(fs.readFileSync(p.file(id), 'utf8'), text, `${id} is not overwritten`); assert.match(p.row(id), /\| ⬜ OPEN \|$/); }
  assert.equal(reg(p.root, ['show', 'T-1']).lines.at(-1).startsWith('state: T-1: its record .claude/.state/tasks/T-1.json cannot be used'), true);
  assert.equal(reg(a, ['status', 'T-4', '🔧 BUILT'], { night: true }).code, 0, 'the other tasks go on');
  const check = reg(p.root, ['check']);
  assert.equal(check.code, 1); assert.equal(check.lines.filter((l) => /^ERROR: T-[123]: its record \.claude\/\.state\/tasks\/T-[123]\.json cannot be used/.test(l)).length, 3);
  // offloaded: never read
  const off = reg(a, ['start', 'T-4'], { env: { CLOCKWORK_FAKE_OFFLOADED: p.file('T-4') } });
  assert.equal(off.tag, '1 state-offloaded'); assert.equal(reg(a, ['start', 'T-4'], { night: true, env: { CLOCKWORK_FAKE_OFFLOADED: p.file('T-4') } }).tag, '3 state-offloaded');
  // by day the user puts it right
  assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', 'the file was damaged'], { night: true }).tag, '3 overnight');
  const r = reg(p.root, ['reopen', 'T-1', '--reason', 'the file was damaged']);
  assert.equal(r.code, 0, r.out); assert.match(r.lines.join('\n'), /NOTICE: the unusable record was moved aside as \.claude\/\.state\/tasks\/T-1\.json\.corrupt-\d{4}-\d\d-\d\d-\d{4}/);
  assert.equal(fs.readdirSync(path.join(p.state, 'tasks')).filter((f) => f.startsWith('T-1.json.corrupt-')).length, 1);
  assert.deepEqual(p.rec('T-1').attempts, []); assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the file was damaged \|$/);
  assert.equal(reg(a, ['start', 'T-1']).code, 0);
});

test('check accepts a record whose row is archived or gone, and compact leaves the record alone', () => {
  const p = project([`⬜ OPEN · opened 2026-12-01 · ${'a long first note '.repeat(6)}· ${'a long second note '.repeat(6)}`]), a = p.wt('t-a');
  reg(a, ['start', 'T-1']);
  craft(p, record('T-77', [attempt({ worktree: a, commonDir: common(p), base: p.base, end: 'returned' })]));
  const before = fs.readFileSync(p.file('T-1'), 'utf8');
  const c = reg(p.root, ['compact', 'T-1']);
  assert.equal(c.code, 0, c.out); assert.match(p.row('T-1'), /· history reports\/T-1-history\.md/);
  assert.equal(fs.readFileSync(p.file('T-1'), 'utf8'), before);
  const check = reg(p.root, ['check']);
  assert.equal(check.code, 0, check.out);
});

// ---------------------------------------------------------------- a parked task
// The tool parked the task: its last builder was stopped with it (worktree S), and the record holds the question.
// Rows: a write. Columns: by day, by day with --reason, overnight. Expected: "<exit>[:<reason>]".
const FROZEN_WHO = ['the stopped worktree', 'another worktree', 'the main checkout'];
const FROZEN = {
  //                      the stopped worktree                  another worktree                 the main checkout
  '→ OPEN':             ['3:replaced 3:replaced 3:replaced',   '3:parked 3:parked 3:parked',   '3:parked 3:parked 3:parked'],
  '→ BUILT':            ['3:replaced 3:replaced 3:replaced',   '3:parked 3:parked 3:parked',   '3:parked 3:parked 3:parked'],
  '→ LIVE-UNVERIFIED':  ['3:replaced 3:replaced 3:replaced',   '3:parked 3:parked 3:parked',   '3:parked 3:parked 3:parked'],
  '→ PARKED (a note)':  ['3:replaced 3:replaced 3:replaced',   '3:parked 3:parked 3:parked',   '3:parked 3:parked 3:parked'],
  '→ VOID':             ['3:replaced 3:replaced 3:replaced',   '0 0 3:parked',                 '0 0 3:parked'], // the user may void it by day; the night never does
  'append':             ['3:replaced 3:replaced 3:replaced',   '0 0 0',                        '0 0 0'],
  'start':              ['3:replaced 3:replaced 3:replaced',   '3:parked 3:parked 3:parked',   '3:parked 3:parked 3:parked'],
};
test('a task the tool parked, by table: every status is refused until the user reopens it, and its stopped builder can write nothing', () => {
  const cells = Object.keys(FROZEN).flatMap((move) => FROZEN_WHO.flatMap((who, w) => ['day', 'reason', 'night'].map((when) => ({ move, w, when, id: '' }))));
  const p = project(cells.map(() => '⏸ PARKED needs the user: Two builders stopped halfway. Reopen, or split the task?')), stopped = p.wt('t-stopped'), other = p.wt('t-other'), first = p.wt('t-first');
  const TEXT = { OPEN: '⬜ OPEN back to work', BUILT: '🔧 BUILT late hand-in', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED shipped anyway', 'PARKED (a note)': '⏸ PARKED another note', VOID: '✖ VOID dropped by the user' };
  const got = {};
  for (const [i, c] of cells.entries()) {
    c.id = `T-${i + 1}`;
    craft(p, record(c.id, [attempt({ worktree: first, branch: 't-first', commonDir: common(p), base: p.base, end: 'superseded', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 31 min' } }),
      attempt({ n: 2, takeover: true, worktree: stopped, branch: 't-stopped', commonDir: common(p), base: p.base, end: 'stopped', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 32 min' } })],
    { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' } }));
    const before = [p.row(c.id), fs.readFileSync(p.file(c.id), 'utf8')];
    const args = c.move === 'append' ? ['append', c.id, '--text', 'a note'] : c.move === 'start' ? ['start', c.id] : ['status', c.id, TEXT[c.move.slice(2)]];
    const r = reg([stopped, other, p.root][c.w], [...args, ...(c.when === 'reason' ? ['--reason', 'the user said so'] : [])], { night: c.when === 'night' });
    ((got[c.move] ||= [])[c.w] ||= []).push(r.tag.replace(' ', ':'));
    if (r.code !== 0) assert.deepEqual([p.row(c.id), fs.readFileSync(p.file(c.id), 'utf8')], before, `${c.move} from ${FROZEN_WHO[c.w]} (${c.when}): a refusal changes neither file`);
    else assert.equal(p.rec(c.id).needsUser.why, 'builders-stopped', 'a note or a void does not clear the flag');
  }
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.map((x) => x.join(' '))])), FROZEN);
  // the user's reopen clears the fences with the flag: the task is open to every worktree again, the stopped one too
  assert.equal(reg(stopped, ['append', 'T-1', '--text', 'late']).tag, '3 replaced');
  assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', 'try again']).code, 0);
  assert.equal(reg(first, ['append', 'T-1', '--text', 'a note']).code, 0);
  assert.equal(reg(stopped, ['start', 'T-1']).code, 0); assert.equal(reg(other, ['start', 'T-1']).tag, '1 held');
});

// A command that answers "busy, run it again" (exit 4) must not have written first: the second run would do it twice.
test('mint: a git that does not answer in time stops the command before the row is written, so running it again mints one task, not two', posix, () => {
  const p = project(), a = p.wt('t-a'), tasks = path.join(p.root, '.claude', 'TASKS.md'), before = fs.readFileSync(tasks, 'utf8');
  const mint = ['mint', 'T', '--title', 'one more'];
  for (const [cwd, pattern] of [[p.root, '*"--show-toplevel --git-common-dir HEAD --abbrev-ref HEAD"'], [a, '*t-a*"--abbrev-ref HEAD"']]) {
    const r = reg(cwd, mint, { env: slowGit(p, pattern) });
    assert.equal(r.code, 4, r.out); assert.equal(r.j.error.code, 'busy');
    assert.deepEqual([fs.readFileSync(tasks, 'utf8'), fs.existsSync(p.file('T-2'))], [before, false], `slow git (${pattern}): exit 4 means nothing was written`);
  }
  const again = reg(a, mint);
  assert.deepEqual([again.code, again.result], [0, 'T-2'], again.out);
  assert.equal(fs.readFileSync(tasks, 'utf8').split('\n').filter((l) => /\| one more \|/.test(l)).length, 1, 'one row for one task');
  assert.match(fs.readFileSync(tasks, 'utf8'), /next free: `T-3`/);
});

test('reopen: a git that does not answer in time stops the command before the unusable record is moved aside, so running it again still reopens', posix, () => {
  const p = project(['⬜ OPEN']), a = p.wt('t-a');
  assert.equal(reg(a, ['start', 'T-1']).code, 0);
  fs.writeFileSync(p.file('T-1'), '{ not json');
  const files = () => fs.readdirSync(path.join(p.state, 'tasks')).filter((f) => f.startsWith('T-1')).sort();
  const r = reg(a, ['reopen', 'T-1', '--reason', 'start clean'], { env: slowGit(p, '*t-a*"--abbrev-ref HEAD"') });
  assert.equal(r.code, 4, r.out);
  assert.deepEqual([files(), fs.readFileSync(p.file('T-1'), 'utf8'), p.row('T-1').endsWith('| ⬜ OPEN |')], [['T-1.json'], '{ not json', true], 'exit 4 means nothing was moved or written');
  const again = reg(a, ['reopen', 'T-1', '--reason', 'start clean']);
  assert.equal(again.code, 0, again.out); assert.match(again.out, /NOTICE: the unusable record was moved aside/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: start clean/);
});

test('reopen of an unusable record goes through when the row write is tried a second time: the record moved aside is not forgotten', () => {
  const p = project(['⬜ OPEN']), a = p.wt('t-a');
  assert.equal(reg(a, ['start', 'T-1']).code, 0);
  fs.writeFileSync(p.file('T-1'), '{ not json');
  const r = reg(p.root, ['reopen', 'T-1', '--reason', 'start clean'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-row-conflict-once' } });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /NOTICE: the unusable record was moved aside/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: start clean/);
});

// ---------------------------------------------------------------- this machine
test('the machine id is never written anew while records carry one: an empty or garbled file stops the command (exit 3) instead of unfencing every worktree', () => {
  const p = project(['⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b'), file = path.join(p.state, 'machine-id');
  p.night();
  assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0); assert.equal(p.rec('T-1').attempts[0].host, HOST);
  for (const text of ['', 'garbled\n']) {
    fs.writeFileSync(file, text);
    const r = reg(b, ['status', 'T-1', '🔧 BUILT'], { night: true });
    assert.equal(r.tag, '3 machine-id', r.out); assert.match(r.j.error.message, new RegExp(HOST));
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is left as it was');
  }
  fs.rmSync(file);
  assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '3 machine-id', 'a missing file is not a licence for a new id either');
  fs.writeFileSync(file, `${HOST}\n`);
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0, 'with the id back, the holder is the holder');
  // with no record that carries an id, a file that holds none is written anew, once
  const q = project(['⬜ OPEN']), qa = q.wt('t-a'), qfile = path.join(q.state, 'machine-id');
  fs.writeFileSync(qfile, '');
  assert.equal(reg(qa, ['start', 'T-1']).code, 0); assert.match(fs.readFileSync(qfile, 'utf8'), /^m-[0-9a-f]{16}\n$/);
  assert.equal(q.rec('T-1').attempts[0].host, fs.readFileSync(qfile, 'utf8').trim());
  assert.deepEqual(fs.readdirSync(q.state).filter((f) => f.includes('tmp')), [], 'no temp file is left');
});
test('a builder is known by this copy\'s machine id, written once; a changed host name locks nobody out; a record that holds a host name is this machine\'s while its folders are here', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b'), file = path.join(p.state, 'machine-id');
  fs.rmSync(file);
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0); assert.equal(fs.existsSync(file), false, 'a read writes no id');
  assert.equal(reg(a, ['start', 'T-1']).code, 0);
  const id = fs.readFileSync(file, 'utf8').trim();
  assert.match(id, /^m-[0-9a-f]{16}$/); assert.equal(p.rec('T-1').attempts[0].host, id); assert.notEqual(id, os.hostname());
  assert.equal(reg(a, ['start', 'T-2']).code, 0); assert.equal(fs.readFileSync(file, 'utf8').trim(), id, 'written once');
  assert.equal(p.g('check-ignore', '.claude/.state/machine-id'), '.claude/.state/machine-id', 'git-ignored: every clone gets its own');
  // T-3: the record was written under another host name (the Mac woke on another network): the holder still hands in
  craft(p, record('T-3', [attempt({ host: NAMED, worktree: a, branch: 't-a', commonDir: common(p), base: p.base })]));
  p.commit(a, 'app.txt', 'done\n');
  const built = reg(a, ['status', 'T-3', '🔧 BUILT'], { night: true });
  assert.equal(built.code, 0, built.out); assert.equal(reg(a, ['start', 'T-3']).result, 'T-3 attempt 1 is already yours (t-a, branch t-a)');
  // T-4: another copy's id (a synced folder): never mine, though the paths are the same
  craft(p, record('T-4', [attempt({ host: OTHER, worktree: a, branch: 't-a', commonDir: common(p), base: p.base })]));
  assert.equal(reg(a, ['status', 'T-4', '🔧 BUILT'], { night: true }).tag, '3 not-holder');
  assert.equal(reg(b, ['start', 'T-4'], { night: true }).tag, '3 other-host');
  // a file that holds no id is not trusted, and with records that carry one it is not written anew either (the next test)
  fs.writeFileSync(file, 'not an id\n');
  assert.equal(reg(a, ['append', 'T-1', '--text', 'x']).tag, '3 machine-id'); assert.equal(fs.readFileSync(file, 'utf8'), 'not an id\n');
});

// ---------------------------------------------------------------- the work was merged and its worktree removed
test('by day, a task whose worktree was removed after its branch was merged can still be handed in, or started again, with --reason', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a');
  for (const id of ['T-1', 'T-2']) assert.equal(reg(a, ['start', id]).code, 0);
  p.commit(a, 'app.txt', 'done\n');
  p.g('merge', '-q', '--no-ff', '--no-edit', 't-a'); p.g('worktree', 'remove', '--force', a);
  const main = p.g('rev-parse', 'HEAD');
  // hand-in: refused without a reason and overnight; with the user's reason the HEAD of this checkout is recorded
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT']).tag, '1 holder-gone'); assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT', '--reason', 'merged'], { night: true }).tag, '3 holder-gone');
  const r = reg(p.root, ['status', 'T-1', '🔧 BUILT', '--reason', 'merged by hand, the worktree is gone']);
  assert.equal(r.code, 0, r.out);
  const att = p.rec('T-1').attempts[0];
  assert.deepEqual([att.sha, att.handedInBy.from, att.handedInBy.reason, att.end], [main, fs.realpathSync(p.root), 'merged by hand, the worktree is gone', null]);
  assert.match(p.row('T-1'), /\| 🔧 BUILT · merged by hand, the worktree is gone · checks: none set up \|$/);
  // start again: the main checkout holds the old commits, and that is fine by day because the default branch holds them
  const s2 = reg(p.root, ['start', 'T-2', '--reason', 'go on in the main checkout']);
  assert.equal(s2.code, 0, s2.out); assert.deepEqual([p.rec('T-2').attempts[1].takeover, p.rec('T-2').attempts[0].left.own], [true, []]);
  // not merged: a worktree on top of the old commits is still refused by day (the takeover-needs-a-fresh-worktree test); overnight, merged work is the user's to settle (exit 3)
  const q = project(), qa = q.wt('t-a'), qb = q.wt('t-b');
  q.night(); reg(qa, ['start', 'T-1'], { night: true }); q.commit(qa, 'app.txt', 'done\n');
  q.g('merge', '-q', '--no-ff', '--no-edit', 't-a'); sh(qb, 'git', ['merge', '-q', '--no-edit', 'main']); silent(q, qa, 40, ['T-1']);
  assert.equal(reg(qb, ['start', 'T-1'], { night: true }).tag, '3 merged');
});

// ---------------------------------------------------------------- an ID that comes back
test('mint: a record left by an earlier task of the same number is moved aside, never inherited', () => {
  const p = project(['⬜ OPEN']), a = p.wt('t-a');
  // the ID counter went back (a restored backup): T-2 is free again, but its old record is still there, parked and with a half-done change
  craft(p, record('T-2', [attempt({ worktree: a, commonDir: common(p), base: p.base, end: 'stopped' })], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'old question' }, pending: { from: '⬜ OPEN · opened ' + new Date().toLocaleDateString('sv'), to: '⏸ PARKED the old task' } }));
  const m = reg(p.root, ['mint', 'T', '--title', 'a new task']);
  assert.equal(m.result, 'T-2', m.out);
  assert.ok(m.lines.some((l) => /^NOTICE: T-2 had a record from an earlier task of that number; it was moved aside as \.claude\/\.state\/tasks\/T-2\.json\.stale-\d{4}-\d\d-\d\d-\d{4}$/.test(l)), m.out);
  assert.deepEqual([p.rec('T-2').attempts, p.rec('T-2').needsUser, p.rec('T-2').pending], [[], null, null]);
  assert.match(p.row('T-2'), /\| ⬜ OPEN · opened \d{4}-\d\d-\d\d \|$/, 'the old half-done change was not applied to the new row');
  assert.equal(fs.readdirSync(path.join(p.state, 'tasks')).filter((f) => f.startsWith('T-2.json.stale-')).length, 1);
  assert.equal(reg(a, ['start', 'T-2']).code, 0, 'not parked, not fenced'); assert.equal(reg(p.root, ['check']).code, 0);
});

// ---------------------------------------------------------------- a row write that is refused
test('a row write refused in the same command leaves no half-done change: the hand-in the builder was told failed does not go live later', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs a folder the user cannot write' : false }, () => {
  const p = project(['⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b'), dir = path.join(p.root, '.claude');
  for (const id of ['T-1', 'T-2']) reg(a, ['start', id]);
  p.commit(a, 'app.txt', 'done\n');
  const before = fs.readFileSync(p.file('T-1'), 'utf8');
  // the disk says no: the registry's folder cannot be written (the record's own folder can)
  fs.chmodSync(dir, 0o555);
  let r; try { r = reg(a, ['status', 'T-1', '🔧 BUILT handed in']); } finally { fs.chmodSync(dir, 0o755); }
  assert.equal(r.code, 1, r.out); assert.equal(r.j.error.code, 'denied');
  assert.equal(fs.readFileSync(p.file('T-1'), 'utf8'), before, 'the record is as it was: no hand-in, nothing pending');
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0); assert.equal(reg(p.root, ['append', 'T-1', '--text', 'the next command']).code, 0);
  assert.match(p.row('T-1'), /\| ⬜ OPEN · the next command \|$/, 'the refused hand-in was not applied by the next command');
  assert.equal(p.rec('T-1').attempts[0].sha, null);
  // the registry changed under the command (a writer without the lock): the same, for a takeover too
  const conflict = { CLOCKWORK_REGISTRY_FAULT: 'task-row-conflict' };
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT handed in'], { env: conflict }).code, 1);
  silent(p, a, 40, ['T-2']); p.night({ plan: 'Continue overnight (tasks started by day): T-2\n' });
  const t2 = fs.readFileSync(p.file('T-2'), 'utf8');
  assert.equal(reg(b, ['start', 'T-2'], { night: true, env: conflict }).code, 1);
  assert.deepEqual([fs.readFileSync(p.file('T-1'), 'utf8'), fs.readFileSync(p.file('T-2'), 'utf8')], [before, t2]);
  assert.equal(reg(p.root, ['append', 'T-2', '--text', 'a note']).code, 0); assert.match(p.row('T-2'), /\| ⬜ OPEN · a note \|$/); assert.equal(p.rec('T-2').attempts.length, 1);
});

// ---------------------------------------------------------------- reopen, mint, dedupe
test('reopen: the user un-parks a task by day; refused overnight, without a reason, and when nothing is parked', () => {
  const p = project(['⏸ PARKED needs the user: Two builders stopped halfway. Reopen, or split the task? · opened 2026-12-01', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b');
  craft(p, record('T-1', [attempt({ worktree: a, commonDir: common(p), base: p.base, end: 'stopped' })], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' } }));
  assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', 'go on'], { night: true }).tag, '3 overnight');
  assert.equal(reg(p.root, ['reopen', 'T-1']).code, 1); assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', '  ']).code, 1);
  assert.match(reg(p.root, ['reopen', 'T-2', '--reason', 'x']).j.error.message, /nothing to reopen: T-2 is not parked in its record/);
  assert.equal(reg(p.root, ['reopen', 'C-1', '--reason', 'x']).code, 1);
  assert.equal(p.rec('T-1').needsUser.why, 'builders-stopped', 'nothing changed so far');
  // a plain status does not un-park it: it is refused, and so is start
  assert.equal(reg(p.root, ['status', 'T-1', '⬜ OPEN']).tag, '3 parked'); assert.equal(reg(b, ['start', 'T-1']).tag, '3 parked');
  const r = reg(p.root, ['reopen', 'T-1', '--reason', 'the user: split off the footer, try again']);
  assert.equal(r.code, 0, r.out); assert.match(r.j.next, /start T-1/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the user: split off the footer, try again · needs the user: Two builders stopped halfway\. Reopen, or split the task\? · opened 2026-12-01 \|$/);
  assert.deepEqual([p.rec('T-1').needsUser, p.rec('T-1').floor, p.rec('T-1').pending], [null, 0, null]);
  const s = reg(b, ['start', 'T-1']);
  assert.equal(s.code, 0, s.out); assert.deepEqual([p.rec('T-1').attempts[1].n, p.rec('T-1').attempts[1].takeover], [2, false]);
});

test('mint: a task is never minted as built (it lands ⬜ OPEN with a WARN and its text kept); PARKED is minted parked; other files are untouched', () => {
  const p = project(['⬜ OPEN']), a = p.wt('t-a');
  fs.writeFileSync(path.join(p.root, '.claude', 'APPROVAL-QUEUE.md'), '# QUEUE\n> **ID counter — next free: `Q-1`**\n\n## Queue\n');
  const mint = (status, prefix = 'T') => reg(p.root, ['mint', prefix, '--title', 'x', '--status', status, '--opened', 'none']);
  for (const [status, word] of [['🔧 BUILT sha abc1234 from the old board', 'BUILT'], ['🔎 VERIFYING', 'VERIFYING'], ['🚀 LIVE-UNVERIFIED shipped on the user\'s say-so', 'LIVE-UNVERIFIED']]) {
    const r = mint(status);
    assert.equal(r.code, 0, r.out); assert.ok(r.lines.some((l) => l.startsWith(`WARN: a task is minted ⬜ OPEN, never ${word}:`)), r.out);
    assert.ok(p.row(r.result).endsWith(`| ⬜ OPEN (minted OPEN, not ${word})${status.replace(/^\S+ \S+/, '')} |`), p.row(r.result));
    assert.deepEqual([p.rec(r.result).legacy, p.rec(r.result).needsUser], [false, null]);
    assert.equal(reg(a, ['start', r.result]).code, 0, 'it is built through start');
  }
  const parked = mint('⏸ PARKED waits for the client');
  assert.match(p.row(parked.result), /\| ⏸ PARKED waits for the client \|$/); assert.equal(p.rec(parked.result).needsUser.why, 'minted-parked'); assert.equal(reg(a, ['start', parked.result]).tag, '3 parked');
  assert.match(p.row(mint('✖ VOID duplicate of another board\'s row').result), /\| ✖ VOID duplicate/);
  assert.equal(mint('✅ VERIFIED abc1234').code, 1, 'as before');
  const q = mint('🔎 VERIFYING', 'Q');
  assert.equal(q.code, 0, q.out); assert.ok(!q.lines.some((l) => l.startsWith('WARN: a task is minted')));
});

test('dedupe: a parked task\'s rows are not renumbered', () => {
  const p = project(['⏸ PARKED waits', '⏸ PARKED waits']);
  const tasks = path.join(p.root, '.claude', 'TASKS.md');
  fs.writeFileSync(tasks, fs.readFileSync(tasks, 'utf8').replace('| T-2 | task 2 | ⏸ PARKED waits |', '| T-1 | another task with the same ID | ⬜ OPEN |'));
  craft(p, record('T-1', [], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'q' } }));
  assert.equal(reg(p.root, ['dedupe', 'T-1', '--keep', '8']).tag, '3 parked');
  assert.match(fs.readFileSync(tasks, 'utf8'), /\| T-1 \| another task with the same ID \| ⬜ OPEN \|/);
});

// ---------------------------------------------------------------- the night's journal and the morning report
test('overnight a start leaves a journal line with its reason word; the morning report adds the record\'s facts to the task\'s line', async () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), wts = ['a', 'b', 'c'].map((n) => p.wt(`t1-${n}`)), day = p.wt('day-work'), other = p.wt('t5-a');
  reg(day, ['start', 'T-3']);
  p.night();
  fs.writeFileSync(path.join(p.root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), '# Overnight plan\n\n## Bucket 1: has a pass/fail\n- T-1\n- T-2\n- T-3\n- T-4\n- T-5\n');
  // T-1: replaced once, then parked. T-2: replaced once, handed in. T-3: started by day. T-4: its record is damaged. T-5: built in one go.
  reg(wts[0], ['start', 'T-1'], { night: true }); silent(p, wts[0], 31, ['T-1']);
  reg(wts[1], ['start', 'T-1'], { night: true }); silent(p, wts[1], 32, ['T-1']);
  assert.equal(reg(wts[2], ['start', 'T-1'], { night: true }).tag, '3 parked');
  reg(wts[0], ['start', 'T-2'], { night: true }); silent(p, wts[0], 33, ['T-2']);
  assert.equal(reg(wts[2], ['start', 'T-2'], { night: true }).code, 0);
  const head = p.commit(wts[2], 'app.txt', 'done\n');
  assert.equal(reg(wts[2], ['status', 'T-2', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(reg(wts[2], ['start', 'T-3'], { night: true }).tag, '3 day-started');
  reg(p.root, ['append', 'T-4', '--text', 'a note'], { night: true }); fs.writeFileSync(p.file('T-4'), 'damaged');
  reg(other, ['start', 'T-5'], { night: true });
  const journal = fs.readFileSync(path.join(p.state, 'night', fs.readdirSync(path.join(p.state, 'night')).find((f) => f.endsWith('.jsonl'))), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(journal.filter((l) => l.cmd === 'start').map((l) => [l.id, l.exit, l.why || '']), [['T-1', 0, ''], ['T-1', 0, ''], ['T-1', 3, 'parked'], ['T-2', 0, ''], ['T-2', 0, ''], ['T-3', 3, 'day-started'], ['T-5', 0, '']]);
  const { nightReport } = await import(pathToFileURL(TOOL).href);
  const r = nightReport(p.root), line = (id) => [...r.open, ...r.built, ...r.parked].find((x) => x.id === id).line;
  assert.match(line('T-1'), /^planned · touched tonight, last accepted: start · attempt 1 replaced tonight \(quiet 31 min\), branch t1-a left for you · retry used up \(1 of 1\) · parked by the tool: builders stopped · ⚠ 1 refused \(last: start exit 3 T-1 is parked: Two builders stopped halfway .*…\) — Two builders stopped halfway \(branches t1-a, t1-b are left for you\)\. Reopen, or split the task\?$/);
  assert.equal(line('T-2'), `planned · touched tonight, last accepted: status "🔧 BUILT" · attempt 1 replaced tonight (quiet 33 min), branch t1-a left for you · retry used up (1 of 1) · attempt 2: handed in ${head.slice(0, 7)}, checks: none set up`);
  assert.match(line('T-3'), /^planned · touched tonight, nothing accepted · started by day, not touched · ⚠ 1 refused \(last: start exit 3 T-3 was started by day, not yours to continue/);
  assert.equal(line('T-4'), 'planned · touched tonight, last accepted: append "a note" · its record could not be read');
  assert.equal(line('T-5'), 'planned · touched tonight, last accepted: start · attempt 1: no hand-in');
  assert.deepEqual(r.brief.filter((l) => l.startsWith('PARKED ')), ['PARKED T-1: Two builders stopped halfway (branches t1-a, t1-b are left for you). Reopen, or split the task?']);
  // an earlier night's attempts are not "tonight"
  fs.writeFileSync(path.join(p.state, 'overnight-limits.json'), JSON.stringify({ launchCap: 20, stopEpoch: Math.floor(Date.now() / 1000) + 9 * 3600, startEpoch: Math.floor(Date.now() / 1000) }) + '\n');
  const next = nightReport(p.root);
  assert.equal([...next.open, ...next.built, ...next.parked, ...next.never].find((x) => x.id === 'T-2').line, 'planned · row is BUILT');
});
