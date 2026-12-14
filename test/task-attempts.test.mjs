import './home.mjs';
// The record the tool keeps per task (src/registry/attempts.mjs, start.mjs): `start`, who may hand in, the takeover
// of a stopped builder's task, parking, `reopen`, the upgrade, and a change that crashes between its two files.
// Real git repositories and real worktrees in os.tmpdir(); offline. "Time passing" is a test back-dating files: the
// shipped code fakes no clock. The decision tables are written out here first and then run over every combination.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ENV, HOST, KIT, MIN, NAMED, OTHER, TOOL, attempt, cleanup, common, craft, iso, markOf, nextNumber, project, record, reg, setTime, sh, silent, touch } from './task-kit.mjs';

after(cleanup);


// ---------------------------------------------------------------- one task's life
test('start, build, hand in: the attempt is recorded with its place, and BUILT records the worktree\'s own HEAD and fingerprint', () => {
  const p = project(), a = p.wt('t1-a');
  const s = reg(a, ['start', 'T-1']);
  assert.equal(s.code, 0, s.out); assert.match(s.result, /^T-1 attempt 1 started \(.*t1-a, branch t1-a\)$/); assert.match(s.j.next, /status T-1 "🔧 BUILT"/);
  const one = p.rec('T-1').attempts[0];
  assert.deepEqual({ ...one, started: '' }, attempt({ started: '', worktree: a, branch: 't1-a', commonDir: common(p), base: p.base }));
  assert.equal(reg(a, ['start', 'T-1']).result, 'T-1 attempt 1 is already yours (t1-a, branch t1-a)');
  assert.equal(p.rec('T-1').attempts.length, 1, 'a second start from the same place changes nothing');
  const head = p.commit(a, 'app.txt', 'built\n');
  const b = reg(a, ['status', 'T-1', '🔧 BUILT sha 0000000 is what the builder typed']);
  assert.equal(b.code, 0, b.out);
  const built = p.rec('T-1').attempts[0];
  assert.equal(built.sha, head, 'from git, never from the row text'); assert.equal(built.patches.length, 1); assert.match(built.print, /^[0-9a-f]{12}$/); assert.equal(p.rec('T-1').pending, null);
  // BUILT again with no new commit: the same fingerprint. After a rebase onto a moved main: a new sha, the old patch still in the list.
  reg(a, ['status', 'T-1', '🔧 BUILT again']);
  assert.deepEqual(p.rec('T-1').attempts[0].patches, built.patches);
  p.commit(p.root, 'other.txt', 'main moved\n');
  sh(a, 'git', ['rebase', '-q', 'main']);
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT rebased']).code, 0);
  const rebased = p.rec('T-1').attempts[0];
  assert.notEqual(rebased.sha, head); assert.ok(rebased.patches.includes(built.patches[0]), 'the patch-id survives the rebase');
  // show: the record under the row, and the same as data
  // times are the machine's local time, and say so (the night's stop time and the retry time are local too)
  const show = reg(p.root, ['show', 'T-1'], { env: { TZ: 'Asia/Tokyo' } });
  const tokyo = new Date(Date.parse(rebased.started) + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  assert.match(show.lines.at(-2), /^state: attempt 1 · .*t1-a, branch t1-a · started by day \d{4}-\d\d-\d\d \d\d:\d\d local time · handed in [0-9a-f]{7}$/);
  assert.ok(show.lines.at(-2).includes(`started by day ${tokyo} local time`), show.lines.at(-2));
  assert.equal(show.lines.at(-1), 'built: checks: none set up');
  assert.doesNotMatch(show.out.split('\n').slice(0, -2).join('\n'), /UTC/);
  assert.deepEqual({ ...show.j.task, holder: show.j.task.holder.branch }, { id: 'T-1', status: 'BUILT', attempt: 1, holder: 't1-a', sha: rebased.sha, failedChecks: 0, failLimit: 2, notMeasured: 0, partialLimit: 2, parked: false, question: null, retryFrom: null, legacy: false });
});

test('a row sent back to OPEN ends a handed-in attempt: the next builder starts a new attempt at once, not a takeover', () => {
  const p = project(), a = p.wt('t1-a'), b = p.wt('t1-b');
  p.night();
  assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0);
  p.commit(a, 'app.txt', 'wrong\n');
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '1 built', 'a built task is verified, not started again');
  const back = reg(p.root, ['status', 'T-1', '⬜ OPEN verifier BLOCK sha abc1234'], { night: true });
  assert.equal(back.code, 0, back.out); assert.match(back.j.next, /start T-1/);
  assert.equal(p.rec('T-1').attempts[0].end, 'returned');
  const again = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(again.code, 0, again.out);
  const [, two] = p.rec('T-1').attempts;
  assert.deepEqual([two.n, two.takeover, two.worktree], [2, false, b]);
  assert.equal(reg(a, ['append', 'T-1', '--text', 'a note from the first builder'], { night: true }).code, 0, 'an attempt that was sent back is not fenced');
});

// ---------------------------------------------------------------- the table of `start`
// Every row of the table at cmdStart, by day and overnight. Expected: "<exit>[ <reason>]".
const START = {
  //                                      by day            overnight
  'parked':                             ['3 parked',       '3 parked'],
  'after the stop time':                ['0',              '3 night-over'],
  'main checkout, no attempt':          ['0',              '1 main-checkout'],
  'worktree, no attempt':               ['0',              '0'],
  'the open attempt is mine':           ['0',              '0'],
  'row BUILT, another\'s':              ['1 built',        '1 built'],
  'row VERIFIED':                       ['1 not-open',     '1 not-open'],
  'row VOID':                           ['1 not-open',     '1 not-open'],
  'another\'s open attempt':            ['1 held',         '1 quiet-wait'],
  'another\'s open attempt, --reason':  ['0',              '1 quiet-wait'],
  'my attempt was replaced':            ['3 replaced',     '3 replaced'],
  'outside the project\'s checkouts':   ['1 no-place',     '1 no-place'],
};
test('start by table: every situation, by day and overnight', () => {
  const got = {};
  for (const [name] of Object.entries(START)) {
    got[name] = [false, true].map((night) => {
      const status = name.includes('BUILT') ? '🔧 BUILT sha abc1234' : name.includes('VERIFIED') ? '✅ VERIFIED verifier PASS' : name.includes('VOID') ? '✖ VOID dropped' : '⬜ OPEN';
      const p = project([status]), a = p.wt('t1-a'), b = p.wt('t1-b'), other = attempt({ worktree: a, branch: 't1-a', commonDir: common(p), base: p.base, night: night ? 1 : null });
      if (night) p.night({ stopIn: name === 'after the stop time' ? -60 : 8 * 3600 });
      const st = record('T-1', name.includes('another') ? [{ ...other, night: night ? p.night() : null }] : name.includes('mine') ? [{ ...other, worktree: b, branch: 't1-b' }]
        : name.includes('replaced') ? [{ ...other, worktree: b, branch: 't1-b', end: 'superseded', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 31 min' } }, { ...other, n: 2, takeover: true }] : []);
      if (name === 'parked') st.needsUser = { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' };
      craft(p, st);
      const outside = path.join(p.dir, 'elsewhere'); fs.mkdirSync(outside);
      const from = name.startsWith('main') ? p.root : name.startsWith('outside') ? outside : b;
      const r = reg(from, ['start', 'T-1', ...(name.includes('--reason') ? ['--reason', 'the first session was closed'] : [])], { night, env: name.startsWith('outside') ? { CLOCKWORK_ROOT: p.root } : {} });
      if (r.code !== 0 && !name.includes('replaced')) assert.deepEqual(p.rec('T-1').attempts.length, st.attempts.length, `${name}: a refused start records no attempt`);
      return r.tag;
    });
  }
  assert.deepEqual(got, START);
});

// ---------------------------------------------------------------- the takeover table (overnight)
// Another worktree holds the open attempt. Rows: whose machine × how the attempt started × its worktree now.
// Columns: the task's takeover for this night is free | used. Expected: `start` from a fresh worktree.
const RETRY = {
  //                              takeover free       takeover used
  'same night fresh':           ['1 quiet-wait',     '1 quiet-wait'],
  'same night quiet':           ['0',                '3 parked'],
  'same night gone':            ['0',                '3 parked'],
  'same day fresh':             ['3 day-started',    '3 day-started'],
  'same day quiet':             ['3 day-started',    '3 day-started'],
  'same day gone':              ['3 day-started',    '3 day-started'],
  'same listed fresh':          ['1 quiet-wait',     '1 quiet-wait'],
  'same listed quiet':          ['0',                '3 parked'],
  'same listed gone':           ['0',                '3 parked'],
  'other night fresh':          ['3 other-host',     '3 other-host'],
  'other night quiet':          ['3 other-host',     '3 other-host'],
  'other night gone':           ['3 other-host',     '3 other-host'],
  'other day fresh':            ['3 other-host',     '3 other-host'],
  'other day quiet':            ['3 other-host',     '3 other-host'],
  'other day gone':             ['3 other-host',     '3 other-host'],
  'other listed fresh':         ['3 other-host',     '3 other-host'],
  'other listed quiet':         ['3 other-host',     '3 other-host'],
  'other listed gone':          ['3 other-host',     '3 other-host'],
  // a record from before the machine id, holding a host name: this machine's while its folders are on this disk
  'named night fresh':          ['1 quiet-wait',     '1 quiet-wait'],
  'named night quiet':          ['0',                '3 parked'],
  'named night gone':           ['3 other-host',     '3 other-host'],
  'named day quiet':            ['3 day-started',    '3 day-started'],
  'named listed quiet':         ['0',                '3 parked'],
};
// What `show` prints as its retry line before that start, from the main checkout.
const RETRY_LINE = {
  '1 quiet-wait': /^retry: from \d\d:\d\d local time \(builder 2 may still be working\)$/, '0': /^retry: may start now \((quiet 4\d min|folder gone)\)$/,
  '3 day-started': /^retry: no, started by day and not listed under "Continue overnight" in the plan$/, '3 other-host': /^retry: no, the attempt is another machine's$/,
  '3 parked': /^retry: used up \(1 of 1 this night\); builder 2 stopped \((quiet 4\d min|folder gone)\): the next start parks the task$/,
};
test('the takeover by table: machine × started by night, by day, by day and listed in the plan × worktree fresh, quiet, gone × takeover free or used', () => {
  const cells = Object.keys(RETRY).flatMap((k) => [0, 1].map((used) => ({ k, used, id: '' })));
  const p = project(cells.map(() => '⬜ OPEN')), fresh = p.wt('t-fresh'), quiet = p.wt('t-quiet'), fresh2 = p.wt('t-new'), gone = path.join(p.dir, 't-gone');
  cells.forEach((c, i) => { c.id = `T-${i + 1}`; });
  const night = p.night({ plan: `Continue overnight (tasks started by day): ${cells.filter((c) => c.k.includes('listed')).map((c) => c.id).join(', ')}\n` });
  touch(markOf(p, fresh)); touch(markOf(p, quiet)); touch(path.join(p.state, 'night', 'tick'));
  for (const c of cells) {
    const [host, started, wt] = c.k.split(' ');
    const open = attempt({ n: 2, host: { same: HOST, other: OTHER, named: NAMED }[host], night: started === 'night' ? night : null, worktree: { fresh, quiet, gone }[wt], branch: `t-${wt}`, commonDir: common(p), base: p.base,
      started: iso(Date.now() - (wt === 'fresh' ? 0 : 45 * MIN)) });
    craft(p, record(c.id, [attempt({ n: 1, worktree: path.join(p.dir, 'long-gone'), commonDir: common(p), base: p.base, night, takeover: !!c.used, end: 'returned' }), open]));
  }
  silent(p, quiet, 45);
  const got = {}, wrongLine = [];
  for (const c of cells) {
    const before = fs.readFileSync(p.file(c.id), 'utf8'), want = RETRY[c.k][c.used];
    const line = reg(p.root, ['show', c.id], { night: true }).lines.at(-1);
    const wantLine = c.used && want !== '3 parked' ? /^retry: used up \(1 of 1 this night\)$/ : RETRY_LINE[want];
    if (!wantLine.test(line)) wrongLine.push(`${c.k} ${c.used ? 'used' : 'free'}: ${line}`);
    assert.equal(fs.readFileSync(p.file(c.id), 'utf8'), before, 'show writes nothing');
    const r = reg(fresh2, ['start', c.id], { night: true });
    (got[c.k] ||= [])[c.used] = r.tag;
    const st = p.rec(c.id);
    if (r.tag === '0') { assert.deepEqual([st.attempts.length, st.attempts[2].takeover, st.attempts[2].night, st.attempts[1].end], [3, true, night, 'superseded'], c.k); assert.match(p.row(c.id), /⬜ OPEN · attempt 3 started · attempt 2 \(branch t-\w+\) replaced: (quiet 4\d min|folder gone) \|$/); }
    else if (r.tag === '3 parked') { assert.equal(st.needsUser.why, 'builders-stopped', c.k); assert.equal(st.attempts[1].end, 'stopped'); assert.match(p.row(c.id), /\| ⏸ PARKED needs the user: 1 builder stopped halfway \(branch t-(quiet|gone) is left for you\)\. Reopen, or split the task\? \|$/); }
    else { assert.equal(fs.readFileSync(p.file(c.id), 'utf8'), before, `${c.k}: a refused start writes nothing`); assert.match(p.row(c.id), /\| ⬜ OPEN \|$/); }
  }
  assert.deepEqual(got, RETRY);
  assert.deepEqual(wrongLine, []);
  assert.equal(reg(p.root, ['check']).code, 0);
});

// ---------------------------------------------------------------- who may write
// A `status` or `append` on a task with an open attempt held by worktree A. Columns: by day, by day with --reason,
// overnight. Expected: "<exit>[:<reason>]".
const WHO = ['the holder', 'another worktree', 'the main checkout', 'a replaced worktree'];
const NOHAND = '1:no-hand-in 1:no-hand-in 1:no-hand-in';
const HOLDER = {
  //                    the holder    another worktree                    the main checkout                   a replaced worktree
  'OPEN→BUILT':       ['0 0 0',      '1:not-holder 0 3:not-holder',      '1:not-holder 0 3:not-holder',      '3:replaced 3:replaced 3:replaced'],
  'BUILT→BUILT':      ['0 0 0',      '1:not-holder 0 3:not-holder',      '0 0 0'                      ,      '3:replaced 3:replaced 3:replaced'],
  'PARKED→BUILT':     ['0 0 0',      '1:not-holder 0 3:not-holder',      '1:not-holder 0 3:not-holder',      '3:replaced 3:replaced 3:replaced'], // parked by hand: the holder rule still decides
  'VERIFYING→BUILT':  ['0 0 0',      '1:not-holder 0 3:not-holder',      '0 0 0'                      ,      '3:replaced 3:replaced 3:replaced'], // handed in already: a plain write from the main checkout (the verifier's PARTIAL) or by day with --reason, the commit on record kept; another builder's worktree is refused
  'LIVE-UNVERIFIED→BUILT': ['0 0 0', '1:not-holder 0 3:not-holder',      '0 0 0'                      ,      '3:replaced 3:replaced 3:replaced'],
  'BUILT→OPEN':       ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'OPEN→VERIFYING':   [NOHAND,       NOHAND,                             NOHAND,                             '3:replaced 3:replaced 3:replaced'], // nothing was handed in: nothing to verify
  'PARKED→LIVE-UNVERIFIED': [NOHAND, NOHAND,                             NOHAND,                             '3:replaced 3:replaced 3:replaced'],
  'OPEN→LIVE-UNVERIFIED': [NOHAND,   NOHAND,                             NOHAND,                             '3:replaced 3:replaced 3:replaced'],
  'BUILT→VERIFYING':  ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'OPEN→PARKED':      ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'append':           ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
};
test('who may write, by table: move × who × by day, with --reason, overnight', () => {
  const cells = Object.keys(HOLDER).flatMap((move) => WHO.flatMap((who, w) => ['day', 'reason', 'night'].map((when) => ({ move, who, w, when, id: '' }))));
  const p = project(cells.map((c) => ({ BUILT: '🔧 BUILT sha abc1234', PARKED: '⏸ PARKED waits for the client', VERIFYING: '🔎 VERIFYING', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED the user said ship' })[c.move.split('→')[0]] || '⬜ OPEN'));
  const a = p.wt('t-a'), b = p.wt('t-b'), old = p.wt('t-old'), head = p.commit(a, 'app.txt', 'built\n');
  const TEXT = { BUILT: '🔧 BUILT handed in', OPEN: '⬜ OPEN sent back', VERIFYING: '🔎 VERIFYING', PARKED: '⏸ PARKED waits for the client', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED the user said ship' };
  const got = {};
  for (const [i, c] of cells.entries()) {
    c.id = `T-${i + 1}`;
    const handedIn = ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED'].includes(c.move.split('→')[0]);
    craft(p, record(c.id, [attempt({ worktree: old, branch: 't-old', commonDir: common(p), base: p.base, end: 'superseded', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 31 min' } }),
      attempt({ n: 2, takeover: true, worktree: a, branch: 't-a', commonDir: common(p), base: p.base, sha: handedIn ? p.base : null })]));
    const before = [p.row(c.id), fs.readFileSync(p.file(c.id), 'utf8')];
    const args = c.move === 'append' ? ['append', c.id, '--text', 'a note'] : ['status', c.id, TEXT[c.move.split('→')[1]]];
    const r = reg([a, b, p.root, old][c.w], [...args, ...(c.when === 'reason' ? ['--reason', 'the user said so'] : [])], { night: c.when === 'night' });
    ((got[c.move] ||= [])[c.w] ||= []).push(r.tag.replace(' ', ':'));
    const st = p.rec(c.id), open = st.attempts[1], to = c.move.split('→')[1];
    if (r.code !== 0) assert.deepEqual([p.row(c.id), fs.readFileSync(p.file(c.id), 'utf8')], before, `${c.move} by ${c.who} (${c.when}): a refusal changes neither file`);
    else if (to === 'BUILT') assert.deepEqual([open.sha, st.pending], [c.w === 0 || !handedIn ? head : p.base, null], `${c.move} by ${c.who} (${c.when}): a hand-in records the holder's worktree HEAD, whoever wrote; a plain write by someone else keeps the commit on record`);
    else if (c.move === 'BUILT→OPEN') assert.equal(open.end, 'returned', `${c.move} by ${c.who} (${c.when})`);
    else assert.equal(fs.readFileSync(p.file(c.id), 'utf8'), before[1], `${c.move} by ${c.who} (${c.when}): the record is untouched`);
    if (r.code === 0 && c.when === 'reason' && c.move !== 'append') assert.match(p.row(c.id), /· the user said so(?: · checks: none set up)? \|$/);
  }
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.map((x) => x.join(' '))])), HOLDER);
});

// Every route into 🔧, 🔎 and 🚀, walked from every starting record: task-routes.test.mjs.
test('the verifier\'s PARTIAL: 🔎 → 🔧 from any folder is a plain write that keeps the commit on record; the holder\'s 🔧 after a fix records the new one', () => {
  const p = project(), w1 = p.wt('w1');
  p.night();
  assert.equal(reg(w1, ['start', 'T-1'], { night: true }).code, 0);
  const first = p.commit(w1, 'app.txt', 'work\n');
  assert.equal(reg(w1, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  for (const night of [true, false]) {
    assert.equal(reg(p.root, ['status', 'T-1', '🔎 VERIFYING'], { night }).code, 0);
    const r = reg(p.root, ['status', 'T-1', '🔧 BUILT'], { night });
    assert.equal(r.code, 0, r.out); assert.equal(p.rec('T-1').attempts[0].sha, first);
  }
  const fix = p.commit(w1, 'app.txt', 'work, fixed\n');
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT a note from the main session'], { night: true }).code, 0); assert.equal(p.rec('T-1').attempts[0].sha, first, 'someone else\'s note hands nothing in');
  assert.equal(reg(p.root, ['status', 'T-1', '🔎 VERIFYING'], { night: true }).code, 0);
  assert.equal(reg(w1, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0); assert.equal(p.rec('T-1').attempts[0].sha, fix);
});

test('with no attempt open: OPEN → BUILT is refused with the start command, by day, with --reason and overnight; a legacy BUILT row takes a note from anyone', () => {
  const p = project(['⬜ OPEN', '🔧 BUILT sha abc1234', '⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a');
  for (const [from, opts, extra] of [[a, {}, []], [p.root, {}, ['--reason', 'no time for start']], [a, { night: true }, []]]) {
    const r = reg(from, ['status', 'T-1', '🔧 BUILT', ...extra], opts);
    assert.equal(r.tag, '1 no-attempt', r.out); assert.match(r.j.next, /^registry\.mjs start T-1/); assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/);
  }
  assert.equal(p.rec('T-2').legacy, true, 'the upgrade pass marked the row that was already BUILT');
  assert.equal(reg(p.root, ['status', 'T-2', '🔧 BUILT a note'], { night: true }).code, 0);
  assert.equal(reg(a, ['status', 'T-2', '🔎 VERIFYING']).code, 0);
  // nor is there a way round `start` through 🔎 or 🚀: a task nobody handed in takes neither, and its record stays empty
  for (const s of ['🔎 VERIFYING', '🚀 LIVE-UNVERIFIED shipped anyway']) for (const opts of [{}, { night: true }]) assert.equal(reg(a, ['status', 'T-1', s], opts).tag, '1 no-hand-in');
  assert.deepEqual([p.rec('T-1').attempts, p.row('T-1').endsWith('| ⬜ OPEN |')], [[], true]);
  assert.equal(reg(p.root, ['status', 'T-2', '🔧 BUILT back from the verifier'], { night: true }).code, 0, 'a legacy row goes 🔎 → 🔧 as before');
  // a task parked by hand is no way round it: PARKED → BUILT with no attempt is refused too, and names the way back
  assert.equal(reg(p.root, ['status', 'T-4', '⏸ PARKED waits for the client']).code, 0); assert.equal(p.rec('T-4').needsUser, null);
  for (const [from, opts, extra] of [[a, {}, []], [p.root, {}, ['--reason', 'no time for start']], [a, { night: true }, []]]) {
    const r = reg(from, ['status', 'T-4', '🔧 BUILT', ...extra], opts);
    assert.equal(r.tag, '1 no-attempt', r.out); assert.match(r.j.next, /^registry\.mjs status T-4 "⬜ OPEN/); assert.match(p.row('T-4'), /\| ⏸ PARKED waits for the client \|$/);
  }
  assert.equal(reg(p.root, ['status', 'T-4', '⬜ OPEN the client answered']).code, 0); assert.equal(reg(a, ['start', 'T-4']).code, 0);
  assert.equal(reg(a, ['status', 'T-4', '🔧 BUILT']).code, 0);
  // the plain-text answer carries the same NEXT line
  const plain = spawnSync(process.execPath, [TOOL, 'status', 'T-3', '🔧 BUILT'], { cwd: a, env: ENV, encoding: 'utf8' });
  assert.match(plain.stdout, /\nNEXT: registry\.mjs start T-3 .*\nERR T-3: no attempt is open/);
});

// ---------------------------------------------------------------- a builder that stops halfway
test('a builder stops after its first commit: wait with a time, then one takeover in a fresh worktree; the old worktree can no longer write', () => {
  const p = project(), a = p.wt('t1-a'), b = p.wt('t1-b');
  const night = p.night();
  assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0);
  const own = p.commit(a, 'app.txt', 'first piece\n');
  touch(markOf(p, a)); touch(path.join(p.state, 'night', 'tick'));
  const wait = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(wait.tag, '1 quiet-wait'); const at = /A retry may start at (\d\d:\d\d)/.exec(wait.j.error.message)?.[1]; assert.ok(at, wait.j.error.message);
  const show = reg(p.root, ['show', 'T-1'], { night: true });
  assert.equal(show.lines.at(-1), `retry: from ${at} local time (builder 1 may still be working)`, 'show prints the same time, from the main session');
  assert.ok(Math.abs(Date.parse(show.j.task.retryFrom) - (Date.now() + 30 * MIN)) < 2 * MIN);
  // git's own files are a clock too: the mark is old, but the builder committed a minute ago
  { const st = p.rec('T-1'); st.attempts[0].started = iso(Date.now() - 45 * MIN); fs.writeFileSync(p.file('T-1'), JSON.stringify(st)); }
  setTime(markOf(p, a), Date.now() - 45 * MIN);
  assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait', 'started 45 minutes ago, its mark 45 minutes old, but it committed a minute ago: a builder whose calls set no mark is still seen through its commits');
  silent(p, a, 34, ['T-1']);
  assert.equal(reg(p.root, ['show', 'T-1'], { night: true }).lines.at(-1), 'retry: may start now (quiet 34 min)');
  const take = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(take.code, 0, take.out); assert.equal(take.result, 'T-1 attempt 2 started: took over from attempt 1 (quiet 34 min); its branch t1-a is left for the user');
  const [one, two] = p.rec('T-1').attempts;
  assert.deepEqual([one.end, one.left.head, one.left.own, one.left.why], ['superseded', own, [own], 'quiet 34 min']);
  assert.deepEqual([two.n, two.takeover, two.night, two.worktree, two.base], [2, true, night, b, p.base]);
  assert.match(p.row('T-1'), /\| ⬜ OPEN · attempt 2 started · attempt 1 \(branch t1-a\) replaced: quiet 34 min \|$/);
  // the fence: every write from the old worktree, by day and overnight
  for (const night2 of [true, false]) for (const args of [['status', 'T-1', '🔧 BUILT late report'], ['append', 'T-1', '--text', 'late note'], ['start', 'T-1'], ['start', 'T-1', '--reason', 'it is mine'], ['status', 'T-1', '⏸ PARKED']]) {
    const r = reg(a, args, { night: night2 });
    assert.equal(r.tag, '3 replaced', `${args.join(' ')}: ${r.out}`); assert.match(r.j.error.message, /your attempt was replaced by a new builder; stop and report/);
  }
  assert.doesNotMatch(p.row('T-1'), /late/);
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'a note from the main session'], { night: true }).code, 0, 'the main checkout is never fenced');
  p.commit(b, 'app.txt', 'done\n');
  assert.equal(reg(b, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.deepEqual(reg(p.root, ['show', 'T-1'], { night: true }).lines.slice(1).map((l) => l.replace(/started overnight .* local time/, 'started overnight').replace(/[0-9a-f]{7}$/, 'SHA')),
    ['state: attempt 1 (branch t1-a) replaced: quiet 34 min; 1 commit(s) of its own, left for the user', 'state: attempt 2 (took over) · t1-b, branch t1-b · started overnight · handed in SHA', 'built: checks: none set up']);
});

// left.own: what a replaced attempt made itself. Rows: what the old branch held; expected: its own commits.
test('what a replaced attempt leaves, by case: no commit, one commit, the main branch pulled in, the worktree removed, the branch gone too', () => {
  const cases = {
    'stopped before its first commit': { make: () => [], own: 0, head: 'base' },
    'one commit of its own': { make: (p, a) => [p.commit(a, 'app.txt', 'one\n')], own: 1, head: 'tip' },
    'pulled in the main branch': { make: (p, a) => { const c1 = p.commit(a, 'app.txt', 'one\n'); p.commit(p.root, 'main.txt', 'main moved\n'); sh(a, 'git', ['merge', '-q', '--no-edit', 'main']); return [sh(a, 'git', ['rev-parse', 'HEAD']), c1]; }, own: 2, head: 'tip' },
    'the worktree removed, the branch kept': { make: (p, a) => { const c = p.commit(a, 'app.txt', 'one\n'); p.g('worktree', 'remove', '--force', a); return [c]; }, own: 1, head: 'tip', why: 'folder gone' },
    'the folder deleted by hand': { make: (p, a) => { const c = p.commit(a, 'app.txt', 'one\n'); fs.rmSync(a, { recursive: true, force: true }); return [c]; }, own: 1, head: 'tip', why: 'folder gone' },
    'worktree and branch both gone': { make: (p, a) => { p.commit(a, 'app.txt', 'one\n'); p.g('worktree', 'remove', '--force', a); p.g('branch', '-q', '-D', 't1-a'); return []; }, own: 0, head: 'base', why: 'folder gone' },
  };
  for (const [name, c] of Object.entries(cases)) {
    const p = project(), a = p.wt('t1-a');
    p.night();
    assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0, name);
    const own = c.make(p, a), tip = own[0];
    if (fs.existsSync(a)) silent(p, a, 40, ['T-1']);
    const b = p.wt('t1-b'); // made after main moved: a fresh worktree from the new base
    const r = reg(b, ['start', 'T-1'], { night: true });
    assert.equal(r.code, 0, `${name}: ${r.out}`);
    const left = p.rec('T-1').attempts[0].left;
    assert.deepEqual([left.own.length, left.head, left.why], [c.own, c.head === 'base' ? p.base : tip, c.why || 'quiet 40 min'], name);
    assert.deepEqual([...left.own].sort(), [...own].sort(), `${name}: only its own commits (the main branch's commits it pulled in are not listed)`);
  }
});

test('the hand-in after a takeover is fingerprinted from the new attempt\'s own base: the main branch\'s commits since the first attempt are not part of it', () => {
  const p = project(), a = p.wt('t1-a');
  p.night(); reg(a, ['start', 'T-1'], { night: true });
  p.commit(p.root, 'main-1.txt', 'main moved\n'); p.commit(p.root, 'main-2.txt', 'and again\n');
  const b = p.wt('t1-b'); silent(p, a, 40, ['T-1']);
  assert.equal(reg(b, ['start', 'T-1'], { night: true }).code, 0);
  const own = p.commit(b, 'app.txt', 'done\n');
  assert.equal(reg(b, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  const two = p.rec('T-1').attempts[1];
  assert.deepEqual([two.sha, two.patches.length], [own, 1], 'one commit of its own, one patch');
});

test('a takeover needs a fresh worktree: one that holds the old attempt\'s commits is refused; with no commits there is nothing to hold', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN']), a = p.wt('t1-a'), c = p.wt('t2-a');
  p.night();
  reg(a, ['start', 'T-1'], { night: true }); reg(c, ['start', 'T-2'], { night: true });
  p.commit(a, 'app.txt', 'one\n');
  const onTop = p.wt('t1-b', 't1-a'), same = p.wt('t2-b');
  silent(p, a, 40, ['T-1']); silent(p, c, 40, ['T-2']);
  const r = reg(onTop, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '1 not-fresh', r.out); assert.equal(p.rec('T-1').attempts.length, 1);
  assert.equal(reg(onTop, ['start', 'T-1', '--reason', 'continue from its work']).tag, '1 not-fresh', 'by day too');
  assert.equal(reg(same, ['start', 'T-2'], { night: true }).code, 0, 'the old builder made no commit: every worktree holds its base, and that is fine');
  assert.deepEqual(p.rec('T-2').attempts[0].left.own, []);
});

test('a worktree path that is used again is not fenced: the fence holds only while the folder still holds the replaced attempt (its branch, or its commits)', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b');
  for (const id of ['T-1', 'T-2']) { assert.equal(reg(a, ['start', id]).code, 0); }
  p.commit(a, 'app.txt', 'half\n');
  for (const id of ['T-1', 'T-2']) assert.equal(reg(b, ['start', id, '--reason', 'the first builder is gone']).code, 0);
  p.commit(b, 'b.txt', 'done\n');
  assert.equal(reg(b, ['status', 'T-1', '🔧 BUILT']).code, 0); assert.equal(reg(p.root, ['status', 'T-1', '⬜ OPEN the check failed']).code, 0);
  assert.equal(reg(a, ['start', 'T-1']).tag, '3 replaced', 'the replaced worktree itself stays fenced');
  // the old builder changes its branch's name: its folder still holds the replaced attempt's commits
  sh(a, 'git', ['checkout', '-q', '-b', 't-a-renamed']);
  assert.equal(reg(a, ['append', 'T-2', '--text', 'still here']).tag, '3 replaced');
  // the user removes that worktree and its branches, and a new worktree is made at the same path
  p.g('worktree', 'remove', '--force', a); p.g('branch', '-D', 't-a', 't-a-renamed');
  p.g('worktree', 'add', '-q', '-b', 't-a2', a, 'HEAD');
  for (const opts of [{}, { night: true }]) assert.equal(reg(a, ['append', 'T-2', '--text', 'a new builder here'], opts).code, 0, 'the new worktree is nobody\'s old attempt');
  const again = reg(a, ['start', 'T-1']);
  assert.equal(again.code, 0, again.out); assert.equal(p.rec('T-1').attempts.at(-1).branch, 't-a2');
  // a worktree with no branch (a detached HEAD): "HEAD" is not a branch two worktrees share
  const q = project(), d = path.join(q.dir, 'detached'), qb = q.wt('t-b');
  q.g('worktree', 'add', '-q', '--detach', d, 'HEAD');
  assert.equal(reg(d, ['start', 'T-1']).code, 0); q.commit(d, 'app.txt', 'half\n');
  assert.equal(reg(qb, ['start', 'T-1', '--reason', 'gone']).code, 0); assert.equal(reg(d, ['append', 'T-1', '--text', 'x']).tag, '3 replaced', 'its commits still fence it');
  q.g('worktree', 'remove', '--force', d); q.g('worktree', 'add', '-q', '--detach', d, 'HEAD');
  assert.equal(reg(d, ['append', 'T-1', '--text', 'a new builder here']).code, 0);
});

test('overnight, work that was merged before it was handed in is the user\'s to settle: start answers exit 3 with a reason, not "not fresh" for ever', () => {
  const p = project(), a = p.wt('t-a');
  p.night();
  assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0);
  p.commit(a, 'app.txt', 'done\n'); p.g('merge', '-q', '--ff-only', 't-a'); p.g('worktree', 'remove', '--force', a);
  const b = p.wt('t-b'), before = fs.readFileSync(p.file('T-1'), 'utf8');
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT'], { night: true }).tag, '3 holder-gone');
  const r = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '3 merged', r.out); assert.match(r.j.error.message, /already in the main branch/);
  assert.deepEqual([fs.readFileSync(p.file('T-1'), 'utf8'), p.row('T-1').endsWith('| ⬜ OPEN |')], [before, true], 'nothing is changed, and the task is not parked');
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT', '--reason', 'merged before the hand-in']).code, 0, 'by day the user hands it in from the main checkout');
});

test('the per-night cap: a second stopped builder parks the task with the question; a relaunch in the same night gets no new retry; limits come from clockwork.json', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN'], { config: { tasks: { takeoverLimit: 2, quietMinutes: 10 } } }), wts = ['a', 'b', 'c', 'd'].map((n) => p.wt(`t1-${n}`));
  const night = p.night();
  const next = (i, quietMin) => { silent(p, wts[i - 1], quietMin, ['T-1']); return reg(wts[i], ['start', 'T-1'], { night: true }); };
  assert.equal(reg(wts[0], ['start', 'T-1'], { night: true }).code, 0);
  assert.equal(next(1, 9).tag, '1 quiet-wait', 'quietMinutes 10: 9 minutes is not enough');
  assert.equal(next(1, 11).code, 0, 'quietMinutes 10');
  assert.equal(next(2, 11).code, 0, 'takeoverLimit 2: a second takeover');
  assert.equal(reg(p.root, ['show', 'T-1'], { night: true }).lines.at(-1), 'retry: used up (2 of 2 this night)');
  const waits = next(3, 5);
  assert.equal(waits.tag, '1 quiet-wait'); assert.match(waits.j.error.message, /has used its 2 takeover\(s\) this night: if it is still quiet at \d\d:\d\d, start parks it/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN /, 'not parked while its builder may still be working');
  // a relaunch in the same night (a new launch record, the same stop time) hands out nothing new
  fs.writeFileSync(path.join(p.state, 'overnight-limits.json'), JSON.stringify({ launchCap: 20, stopEpoch: night, startEpoch: Math.floor(Date.now() / 1000) }) + '\n');
  const parked = next(3, 12);
  assert.equal(parked.tag, '3 parked', parked.out);
  const st = p.rec('T-1');
  assert.equal(st.needsUser.question, '3 builders stopped halfway (branches t1-a, t1-b, t1-c are left for you). Reopen, or split the task?');
  assert.deepEqual(st.attempts.map((x) => x.end), ['superseded', 'superseded', 'stopped']);
  assert.match(p.row('T-1'), /\| ⏸ PARKED needs the user: 3 builders stopped halfway \(branches t1-a, t1-b, t1-c are left for you\)\. Reopen, or split the task\? · attempt 2 started · /);
  assert.equal(reg(wts[3], ['start', 'T-1'], { night: true }).tag, '3 parked'); assert.equal(reg(wts[3], ['start', 'T-1', '--reason', 'try again']).tag, '3 parked', 'by day too, until the user reopens');
  assert.equal(reg(p.root, ['show', 'T-1']).lines[1], `state: parked, needs the user: ${st.needsUser.question}`);
  // limits outside their range fall back to the defaults: 1 takeover, 30 quiet minutes
  for (const tasks of [{ takeoverLimit: 0, quietMinutes: 5 }, { takeoverLimit: 11, quietMinutes: 121 }, { takeoverLimit: '2', quietMinutes: 12.5 }, 'x']) {
    const q = project(['⬜ OPEN'], { config: { tasks } }), [x, y, z] = ['x', 'y', 'z'].map((n) => q.wt(`t1-${n}`));
    q.night(); reg(x, ['start', 'T-1'], { night: true });
    silent(q, x, 29, ['T-1']); assert.equal(reg(y, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait', JSON.stringify(tasks));
    silent(q, x, 31, ['T-1']); assert.equal(reg(y, ['start', 'T-1'], { night: true }).code, 0, JSON.stringify(tasks));
    silent(q, y, 31, ['T-1']); assert.equal(reg(z, ['start', 'T-1'], { night: true }).tag, '3 parked', JSON.stringify(tasks));
    assert.equal(q.rec('T-1').needsUser.question, 'Two builders stopped halfway (branches t1-x, t1-y are left for you). Reopen, or split the task?');
  }
});

test('a night that slept: the wake-up time is stored, and no builder is replaced in the quiet time after it', async () => {
  const p = project(), a = p.wt('t1-a'), b = p.wt('t1-b');
  p.night();
  reg(a, ['start', 'T-1'], { night: true });
  silent(p, a, 180, ['T-1']);
  const tick = path.join(p.state, 'night', 'tick'), wake = path.join(p.state, 'night', 'wake');
  touch(tick, Date.now() - 180 * MIN); // the whole night was silent for 3 hours: the usage limit
  const r = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '1 quiet-wait', r.out);
  assert.ok(Date.now() - fs.statSync(wake).mtimeMs < 5000, 'the wake-up time is stored'); assert.ok(Date.now() - fs.statSync(tick).mtimeMs < 5000);
  assert.ok(Math.abs(Date.parse(reg(p.root, ['show', 'T-1'], { night: true }).j.task.retryFrom) - (Date.now() + 30 * MIN)) < 2 * MIN, 'a full 30 minutes from the wake-up');
  setTime(wake, Date.now() - 29 * MIN); assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait');
  setTime(wake, Date.now() - 31 * MIN);
  const take = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(take.code, 0, take.out); assert.equal(p.rec('T-1').attempts[0].left.why, 'quiet 31 min', 'counted from the wake-up, not from the 3 hours');
  // the guards' mark sets the wake-up time the same way, and leaves it alone while the night is awake
  const { nightMark } = await import(pathToFileURL(TOOL).href);
  fs.rmSync(wake); touch(tick, Date.now() - 31 * MIN);
  assert.equal(nightMark(p.root, a), true); assert.ok(fs.existsSync(wake), 'a guard call after 31 silent minutes stores the wake-up');
  const was = fs.statSync(wake).mtimeMs; setTime(wake, was - 5000); touch(tick, Date.now() - 20 * MIN);
  nightMark(p.root, a); assert.ok(Math.abs(fs.statSync(wake).mtimeMs - (was - 5000)) < 10, '20 quiet minutes are not a sleep');
});

test('day work is opt-in: the night leaves a task started by day exactly as it was, unless the plan lists it', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), mine = p.wt('day-work'), b = p.wt('t-b');
  for (const id of ['T-1', 'T-2', 'T-3']) assert.equal(reg(mine, ['start', id]).code, 0);
  silent(p, mine, 600, ['T-1', 'T-2', 'T-3']);
  const before = ['T-1', 'T-2'].map((id) => [p.row(id), fs.readFileSync(p.file(id), 'utf8')]);
  p.night({ plan: 'Continue overnight (tasks started by day): none\n' });
  const r = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '3 day-started'); assert.match(r.j.error.message, /started by day, not yours to continue/);
  p.night({ plan: '' }); // no line at all counts as none
  assert.equal(reg(b, ['start', 'T-2'], { night: true }).tag, '3 day-started');
  fs.rmSync(path.join(p.root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md')); // no plan file at all
  assert.equal(reg(b, ['start', 'T-2'], { night: true }).tag, '3 day-started');
  assert.deepEqual(['T-1', 'T-2'].map((id) => [p.row(id), fs.readFileSync(p.file(id), 'utf8')]), before, 'not parked, not counted, not touched');
  const night = p.night({ plan: '- Continue overnight (tasks started by day): T-3 (the user: carry on with it tonight)\n' });
  const take = reg(b, ['start', 'T-3'], { night: true });
  assert.equal(take.code, 0, take.out);
  assert.deepEqual([p.rec('T-3').attempts[1].takeover, p.rec('T-3').attempts[1].night, p.rec('T-3').attempts[0].left.why], [true, night, 'quiet 600 min']);
  // the second builder stops too: both are named in the question, the day attempt included (it was replaced tonight)
  silent(p, b, 31, ['T-3']);
  assert.equal(reg(p.wt('t-c'), ['start', 'T-3'], { night: true }).tag, '3 parked');
  assert.equal(p.rec('T-3').needsUser.question, 'Two builders stopped halfway (branches day-work, t-b are left for you). Reopen, or split the task?');
  // opted in, but the user worked on it 5 minutes ago: the quiet time counts from the attempt's own clocks
  const q = project(), day = q.wt('day-work'), nb = q.wt('t-b');
  reg(day, ['start', 'T-1']); q.night({ plan: 'Continue overnight (tasks started by day): T-1\n' });
  assert.equal(reg(nb, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait');
});

// ---------------------------------------------------------------- concurrency and crashes
const regAsync = (cwd, args, env = {}) => new Promise((done) => {
  const c = spawn(process.execPath, [TOOL, ...args, '--json'], { cwd, env: { ...ENV, ...env } }); let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.on('close', (code) => { let j = {}; try { j = JSON.parse(out.trim().split('\n').at(-1)); } catch { /* crash */ } done({ code, j, out }); });
});
test('four builders at once: one start wins a task, the others are told who holds it; four tasks started and handed in at once lose no write', async () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), wts = [1, 2, 3, 4].map((n) => p.wt(`t-${n}`));
  const race = await Promise.all(wts.map((w) => regAsync(w, ['start', 'T-5'])));
  assert.deepEqual(race.map((r) => r.code).sort(), [0, 1, 1, 1], JSON.stringify(race.map((r) => r.out)));
  assert.deepEqual(race.filter((r) => r.code === 1).map((r) => r.j.error.reason), ['held', 'held', 'held']);
  assert.equal(p.rec('T-5').attempts.length, 1); assert.equal(p.rec('T-5').attempts[0].worktree, wts[race.findIndex((r) => r.code === 0)]);
  const starts = await Promise.all(wts.map((w, i) => regAsync(w, ['start', `T-${i + 1}`])));
  assert.deepEqual(starts.map((r) => r.code), [0, 0, 0, 0], 'no exit 4: every start waited for the lock');
  const heads = wts.map((w, i) => p.commit(w, `f${i}.txt`, 'done\n'));
  const built = await Promise.all(wts.flatMap((w, i) => [regAsync(w, ['status', `T-${i + 1}`, `🔧 BUILT by builder ${i + 1}`]), regAsync(p.root, ['append', `T-${i + 1}`, '--text', `note ${i + 1} from the main session`])]));
  assert.deepEqual(built.map((r) => r.code), Array(8).fill(0), JSON.stringify(built.filter((r) => r.code).map((r) => r.out)));
  for (const [i, head] of heads.entries()) {
    assert.equal(p.rec(`T-${i + 1}`).attempts[0].sha, head); assert.equal(p.rec(`T-${i + 1}`).pending, null);
    assert.match(p.row(`T-${i + 1}`), new RegExp(`BUILT by builder ${i + 1}`)); assert.match(p.row(`T-${i + 1}`), new RegExp(`note ${i + 1} from the main session`));
  }
  assert.equal(reg(p.root, ['check']).code, 0);
  assert.deepEqual(fs.readdirSync(path.join(p.state, 'tasks')).filter((f) => f.includes('.tmp-')), [], 'no temp file is left');
});

test('a crash between the two writes is finished by the next command on that task; a row someone changed in between is left alone', () => {
  // hand-in: the record is written, the row is not
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b');
  for (const id of ['T-1', 'T-2', 'T-3']) reg(a, ['start', id]);
  const head = p.commit(a, 'app.txt', 'done\n');
  const crash = reg(a, ['status', 'T-1', '🔧 BUILT handed in'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } });
  assert.equal(crash.code, 2, crash.out);
  assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/); assert.deepEqual([p.rec('T-1').attempts[0].sha, p.rec('T-1').pending], [head, { from: '⬜ OPEN', to: '🔧 BUILT handed in · checks: none set up' }]);
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0, 'a read finishes nothing');
  assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/);
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'the next command']).code, 0);
  assert.match(p.row('T-1'), /\| 🔧 BUILT handed in · checks: none set up · the next command \|$/); assert.equal(p.rec('T-1').pending, null);
  // the row is written, the record not settled: nothing is written twice
  assert.equal(reg(a, ['status', 'T-2', '🔧 BUILT handed in'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-row' } }).code, 2);
  assert.match(p.row('T-2'), /\| 🔧 BUILT handed in · checks: none set up \|$/); assert.notEqual(p.rec('T-2').pending, null);
  assert.equal(reg(a, ['status', 'T-2', '🔧 BUILT once more']).code, 0);
  assert.match(p.row('T-2'), /\| 🔧 BUILT once more handed in · checks: none set up \|$/); assert.equal(p.rec('T-2').pending, null);
  // a takeover that crashed: the row gets its segment from the next command, and the new builder holds the task
  silent(p, a, 40, ['T-3']); p.night({ plan: 'Continue overnight (tasks started by day): T-3\n' });
  assert.equal(reg(b, ['start', 'T-3'], { night: true, env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } }).code, 2);
  assert.match(p.row('T-3'), /\| ⬜ OPEN \|$/); assert.equal(p.rec('T-3').attempts.length, 2);
  const again = reg(b, ['start', 'T-3'], { night: true });
  assert.equal(again.result, 'T-3 attempt 2 is already yours (t-b, branch t-b)');
  assert.match(p.row('T-3'), /\| ⬜ OPEN · attempt 2 started · attempt 1 \(branch t-a\) replaced: quiet 40 min \|$/);
  // someone wrote the row between the crash and the next command: their text stays, the half-done change is dropped
  const q = project(), qa = q.wt('t-a');
  reg(qa, ['start', 'T-1']); q.commit(qa, 'app.txt', 'done\n');
  reg(qa, ['status', 'T-1', '🔧 BUILT handed in'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } });
  const tasks = path.join(q.root, '.claude', 'TASKS.md');
  fs.writeFileSync(tasks, fs.readFileSync(tasks, 'utf8').replace('| ⬜ OPEN |', '| ⬜ OPEN edited by hand |'));
  assert.equal(reg(q.root, ['append', 'T-1', '--text', 'a note']).code, 0);
  assert.match(q.row('T-1'), /\| ⬜ OPEN edited by hand · a note \|$/); assert.equal(q.rec('T-1').pending, null);
});

// ---------------------------------------------------------------- a worktree folder used again for another branch
test('start and 🔧 BUILT agree about a folder that was removed and made again for another branch: neither takes it for the attempt\'s worktree', { skip: process.platform === 'win32' ? 'removes a worktree while files may be held' : false }, () => {
  const again = (night) => {
    const p = project(); if (night) p.night();
    const a = p.wt('t1-a');
    assert.equal(reg(a, ['start', 'T-1'], { night }).code, 0);
    p.commit(a, 'app.txt', 'half built\n');
    p.g('worktree', 'remove', '--force', a); p.g('worktree', 'add', '-q', '-b', 'other', a, 'main');
    return { p, a };
  };
  const { p, a } = again(false);
  const b = reg(a, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(b.tag, '1 not-holder', b.out);
  const s = reg(a, ['start', 'T-1']);
  assert.equal(s.tag, '1 held', `start said: ${s.out}`);
  assert.match(s.j.error.message, /this folder is on branch other now/);
  const t = reg(a, ['start', 'T-1', '--reason', 'the first worktree was removed']);
  assert.equal(t.code, 0, t.out); assert.match(t.result, /^T-1 attempt 2 started: took over from attempt 1 .*its branch t1-a is left for the user$/);
  const [one, two] = p.rec('T-1').attempts;
  assert.equal(one.left.head, p.g('rev-parse', 't1-a'), 'what attempt 1 left is its own branch, not the HEAD of the folder\'s new branch');
  assert.equal(one.left.own.length, 1); assert.equal(two.branch, 'other');
  const head = p.commit(a, 'app.txt', 'built\n');
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT']).code, 0); assert.equal(p.rec('T-1').attempts[1].sha, head);
  // overnight the folder's own activity is the new session's: the old attempt counts as stopped, not as "may still be working"
  const n = again(true);
  const r = reg(n.a, ['start', 'T-1'], { night: true });
  assert.equal(r.code, 0, r.out); assert.match(r.result, /attempt 2 started/);
  assert.equal(n.p.rec('T-1').attempts[0].left.why, 'folder used again for another branch');
});

test('🔧 BUILT refused in a check\'s throwaway checkout (isolate.mjs) does not say to start the task from that folder', () => {
  const p = project(), a = p.wt('t1-a');
  reg(a, ['start', 'T-1']); const head = p.commit(a, 'app.txt', 'built\n');
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT']).code, 0);
  const iso = path.join(p.dir, `clockwork-iso-${head.slice(0, 7)}-Ab12Cd`), other = p.wt('t1-b');
  p.g('worktree', 'add', '-q', '--detach', iso, head);
  const r = reg(iso, ['status', 'T-1', '🔧 BUILT not measured']);
  assert.equal(r.tag, '1 not-holder', r.out);
  assert.equal(r.j.next ?? null, null, 'no next step that starts a builder in a folder isolate.mjs deletes');
  assert.match(r.j.error.message, /a check's throwaway checkout \(isolate\.mjs\).*registry\.mjs verdict T-1 <its report>/);
  assert.doesNotMatch(r.out, /start T-1 from|from here/);
  const b = reg(other, ['status', 'T-1', '🔧 BUILT again']);
  assert.equal(b.tag, '1 not-holder'); assert.match(b.j.next, /then registry\.mjs start T-1 from this worktree/, 'a builder\'s worktree keeps its next step');
});

test('start after the builder switched branch in its own folder: no takeover is spent on its own attempt; it is told the branch to return to', () => {
  for (const night of [false, true]) {
    for (const how of ['switch', 'rename']) {
      const p = project(); if (night) p.night();
      const a = p.wt('agent-1');
      assert.equal(reg(a, ['start', 'T-1'], { night }).code, 0);
      sh(a, 'git', how === 'switch' ? ['switch', '-q', '-c', 't1-slug'] : ['branch', '-m', 't1-slug']);
      p.commit(a, 'app.txt', 'built\n');
      const s = reg(a, ['start', 'T-1'], { night });
      assert.equal(s.tag, '1 wrong-branch', `${night} ${how}: ${s.out}`);
      assert.match(s.j.error.message, /attempt 1 is this folder's own, started on branch agent-1; the folder is on t1-slug now/);
      assert.equal(s.j.next, 'git switch -C agent-1   (this folder, back on the attempt\'s branch with the commits made here; then registry.mjs status T-1 "🔧 BUILT")');
      assert.deepEqual(p.rec('T-1').attempts.map((x) => [x.n, x.end, x.takeover]), [[1, null, false]], 'nothing taken over');
      sh(a, 'git', ['switch', '-q', '-C', 'agent-1']);
      assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT'], { night }).code, 0, 'the next step works');
    }
  }
});
