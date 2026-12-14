import './home.mjs';
// The task records, part 4: `verdict`. The tool reads the verifier's report itself and makes the move: PASS closes,
// BLOCK counts a failed check, PARTIAL counts "not measured"; at the limits the task is parked for the user. Covered
// here, on real git worktrees: which commit a report is about (the hand-in, merged forward, rebased, stale), the
// report reader, counting and its limits, parking and the freeze, reopen, the fence on a replaced attempt's commits,
// a failed change handed in again, the user's look, rows from before the records, and what a refusal leaves behind.
// Every route through these commands is walked in task-verdict-routes.test.mjs. Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ENV, attempt, cleanup, common, craft, iso, project, record, reg, sh, verifierWrote } from './task-kit.mjs';

after(cleanup);
const REPORTS = '.claude/reports';
const s7 = (sha) => sha.slice(0, 7);
// A verifier's report in <registryDir>/reports/. `verdict`: PASS, BLOCK, PARTIAL, or the whole body when it has a newline.
function report(p, sha, verdict, { id = 'T-1', label = '', detail = '' } = {}) {
  const rel = `${REPORTS}/${id}-verify-${s7(sha)}${label ? `-${label}` : ''}.md`;
  fs.mkdirSync(path.join(p.root, REPORTS), { recursive: true });
  fs.writeFileSync(path.join(p.root, rel), verdict.includes('\n') ? verdict : `VERDICT: ${verdict} · checks · ${s7(sha)} · 2026-12-11\n${detail || (verdict === 'PARTIAL' ? 'NOT MEASURED: no preview for the branch.' : 'findings')}\n`);
  verifierWrote(p.root, rel); // a verifier agent wrote it: the hook's record (the session's own reports: report-written.test.mjs)
  return rel;
}
// A task a builder took and handed in from its own worktree: T-1 is 🔧 BUILT with p.sha on record.
function built(opts = {}, rows = ['⬜ OPEN']) {
  const p = project(rows, opts);
  p.w1 = p.wt('w1');
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  p.sha = p.commit(p.w1, 'one.txt', 'one\n');
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).code, 0);
  return p;
}
const snap = (p) => fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8') + fs.readFileSync(p.file('T-1'), 'utf8');
// A command that must be refused with this exit and reason, leaving the row and the record as they were.
function refused(p, cwd, args, tag, opts) {
  const before = snap(p), r = reg(cwd, args, opts);
  assert.equal(r.tag, tag, r.out);
  assert.equal(snap(p), before, `a refusal changes nothing: ${args.join(' ')}`);
  return r;
}
const verdict = (p, files, opts) => reg(p.root, ['verdict', 'T-1', ...[].concat(files)], opts);
// The builder goes on after a BLOCK: a new attempt in the same worktree, one more commit, handed in.
function rebuild(p, text = 'fixed\n') {
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  p.sha = p.commit(p.w1, 'one.txt', text);
  const r = reg(p.w1, ['status', 'T-1', '🔧 BUILT']);
  assert.equal(r.code, 0, r.out);
  return p.sha;
}

// ---------------------------------------------------------------- PASS, and only for the commit on record
test('a PASS for the commit handed in closes the task: the row, the record and the attempt say so', () => {
  const p = built(), rel = report(p, p.sha, 'PASS');
  const r = verdict(p, rel);
  assert.equal(r.tag, '0', r.out);
  assert.equal(r.result, `T-1 ✅ VERIFIED: verifier PASS for ${s7(p.sha)} (T-1-verify-${s7(p.sha)}.md)`);
  assert.ok(p.row('T-1').includes(`| ✅ VERIFIED verifier PASS sha ${s7(p.sha)} · ${rel} · checks: none set up |`), p.row('T-1'));
  const st = p.rec('T-1');
  assert.deepEqual([st.pass.sha, st.pass.checked, st.pass.report, st.pass.lookOwed, st.attempts[0].end, st.pending], [p.sha, p.sha, `T-1-verify-${s7(p.sha)}.md`, false, 'passed', null]);
  assert.deepEqual(st.checks.map((c) => [c.attempt, c.sha, c.checked, c.verdict, c.report, c.night]), [[1, p.sha, p.sha, 'PASS', `T-1-verify-${s7(p.sha)}.md`, null]]);
  assert.deepEqual([r.j.task.status, r.j.task.failedChecks, r.j.task.failLimit, r.j.task.notMeasured, r.j.task.partialLimit, r.j.parked], ['VERIFIED', 0, 2, 0, 2, undefined]);
  assert.equal(reg(p.root, ['check']).code, 0);
});

test('✅ VERIFIED by a plain status is refused while no PASS is on record for the hand-in, also with a real verdict file for an earlier commit', () => {
  const p = built(), early = p.sha;
  const old = report(p, early, 'PASS');
  p.commit(p.w1, 'one.txt', 'more\n'); assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).code, 0); // the hand-in moved on
  for (const night of [false, true]) {
    const r = refused(p, p.root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${s7(early)} · ${old}`, ...(night ? [] : ['--reason', 'it is fine'])], '1 no-verdict', { night });
    assert.match(r.j.error.message, /✅ VERIFIED is set by the tool when it reads the verifier's report .* is not a report on that commit$/);
    assert.equal(r.j.next, undefined, 'no NEXT: a verdict on that report would be refused too');
  }
  // …and the verdict on that earlier commit counts nothing: it names the command that records the new one
  // …and the verdict on that earlier commit counts nothing. No NEXT: setting 🔧 BUILT again would record the same commit
  for (const night of [false, true]) assert.equal(refused(p, p.root, ['verdict', 'T-1', old], '1 stale-sha', { night }).j.next, undefined);
  assert.equal(p.rec('T-1').checks.length, 0);
});

test('a stale sha with the builder\'s worktree gone: exit 1 by day with the way back through ⬜ OPEN, exit 3 overnight', { skip: process.platform === 'win32' ? 'removes a worktree' : false }, () => {
  const p = built(), other = p.commit(p.wt('w2'), 'two.txt', 'two\n'), rel = report(p, other, 'PASS');
  p.g('worktree', 'remove', '--force', p.w1);
  const day = refused(p, p.root, ['verdict', 'T-1', rel], '1 stale-sha');
  assert.match(day.j.next, /^registry\.mjs status T-1 "⬜ OPEN /);
  assert.equal(refused(p, p.root, ['verdict', 'T-1', rel], '3 stale-sha', { night: true }).j.next, undefined);
});

test('which commit: a commit that holds the hand-in (merged forward) and a clean rebase of it are the same change; a rebase that changed the code is not', () => {
  const p = built();
  // merged forward: main gains a commit, the builder's branch is merged into a new branch on top
  p.commit(p.root, 'app.txt', 'base\nmain moved\n');
  const fwd = p.wt('fwd', 'main'); sh(fwd, 'git', ['merge', '-q', '--no-ff', '-m', 'merge w1', 'w1']);
  const merged = sh(fwd, 'git', ['rev-parse', 'HEAD']);
  assert.equal(verdict(p, report(p, merged, 'PARTIAL')).tag, '0');
  assert.deepEqual(p.rec('T-1').checks.map((c) => [c.sha, c.checked]), [[p.sha, merged]]);
  // a clean rebase: a new commit id, the same patch
  sh(p.w1, 'git', ['rebase', '-q', 'main']);
  const rebased = sh(p.w1, 'git', ['rev-parse', 'HEAD']);
  assert.notEqual(rebased, p.sha);
  const r = verdict(p, report(p, rebased, 'PASS'));
  assert.equal(r.tag, '0', r.out);
  assert.match(p.row('T-1'), new RegExp(`✅ VERIFIED verifier PASS sha ${s7(rebased)} `));
  const st = p.rec('T-1');
  assert.deepEqual([st.attempts[0].sha, st.attempts[0].landed, st.pass.sha, st.pass.checked], [p.sha, [rebased], p.sha, rebased], 'the commit on record stays the builder\'s own; the rebased one is noted as landed');
});

test('a rebase with a resolved conflict: the verdict names the re-BUILT command, and goes through after it (N8)', () => {
  const p = built();
  p.commit(p.root, 'one.txt', 'main wrote this\n'); // main now conflicts with the builder's one.txt
  const git = (...args) => spawnSync('git', args, { cwd: p.w1, env: { ...ENV, GIT_EDITOR: 'true' }, encoding: 'utf8' });
  assert.notEqual(git('rebase', 'main').status, 0, 'the rebase stops at the conflict');
  fs.writeFileSync(path.join(p.w1, 'one.txt'), 'one, next to what main wrote\n');
  git('add', '--', 'one.txt'); assert.equal(git('rebase', '--continue').status, 0);
  const resolved = sh(p.w1, 'git', ['rev-parse', 'HEAD']), rel = report(p, resolved, 'PASS');
  const stale = refused(p, p.root, ['verdict', 'T-1', rel], '1 stale-sha', { night: true });
  assert.match(stale.j.error.message, new RegExp(`the report is about ${s7(resolved)}, and the commit handed in is ${s7(p.sha)} \\(attempt 1\\); .* nothing is counted`));
  assert.match(stale.j.next, /^cd ".*" && node ".*registry\.mjs" status T-1 "🔧 BUILT"/);
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT'], { night: true }).tag, '0', 'the command it names');
  assert.equal(p.rec('T-1').attempts[0].sha, resolved);
  assert.equal(verdict(p, rel, { night: true }).tag, '0');
  assert.match(p.row('T-1'), new RegExp(`✅ VERIFIED verifier PASS sha ${s7(resolved)} `));
});

// ---------------------------------------------------------------- BLOCK, PASS and their order (N5)
test('a BLOCK sends the row back to ⬜ OPEN and counts one failed check; a second verifier\'s BLOCK on that commit counts once, a PASS for it is refused', () => {
  const p = built(), first = p.sha;
  const r = verdict(p, report(p, first, 'BLOCK'));
  assert.equal(r.tag, '0', r.out);
  assert.ok(p.row('T-1').includes(`| ⬜ OPEN verifier BLOCK sha ${s7(first)} · 1 of 2 failed checks · ${REPORTS}/T-1-verify-${s7(first)}.md · checks: none set up |`), p.row('T-1'));
  assert.deepEqual([p.rec('T-1').attempts[0].end, r.j.task.failedChecks, r.j.parked], ['blocked', 1, undefined]);
  assert.match(r.j.next, /registry\.mjs start T-1/);
  // the refuter's report on the same commit arrives late
  const row = p.row('T-1'), late = verdict(p, report(p, first, 'BLOCK', { label: 'refuter' }));
  assert.equal(late.tag, '0', late.out);
  assert.match(late.result, /recorded; the row stays OPEN \(that commit had failed already: it counts once, 1 of 2 failed checks\)/);
  assert.deepEqual([p.row('T-1'), p.rec('T-1').checks.length, late.j.task.failedChecks], [row, 2, 1]);
  const pass = refused(p, p.root, ['verdict', 'T-1', report(p, first, 'PASS', { label: 'r2' })], '1 already-failed');
  assert.match(pass.j.next, /^registry\.mjs start T-1 /);
  // the same commit handed in again is refused; a fix on top is a new change, and its PASS closes the task
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  refused(p, p.w1, ['status', 'T-1', '🔧 BUILT'], '1 already-failed');
  const fixed = p.commit(p.w1, 'one.txt', 'fixed\n');
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.equal(verdict(p, report(p, fixed, 'PASS')).tag, '0');
  assert.match(p.row('T-1'), new RegExp(`✅ VERIFIED verifier PASS sha ${s7(fixed)} `));
  assert.deepEqual(p.rec('T-1').attempts.map((x) => x.end), ['blocked', 'passed']);
});

test('PASS first, then the refuter\'s BLOCK: the closed task is reopened, the PASS is gone, one failed check', () => {
  const p = built();
  assert.equal(verdict(p, report(p, p.sha, 'PASS')).tag, '0');
  const more = verdict(p, report(p, p.sha, 'PARTIAL', { label: 'second' })); // a PARTIAL on a closed task is kept, and moves nothing
  assert.match(more.result, /PARTIAL for [0-9a-f]{7} recorded; the row stays VERIFIED/);
  const r = verdict(p, report(p, p.sha, 'BLOCK', { label: 'refuter' }));
  assert.equal(r.tag, '0', r.out);
  assert.match(p.row('T-1'), new RegExp(`⬜ OPEN verifier BLOCK after PASS sha ${s7(p.sha)} · 1 of 2 failed checks · `));
  const st = p.rec('T-1');
  assert.deepEqual([st.pass, st.attempts[0].end, r.j.task.failedChecks], [null, 'blocked', 1]);
  refused(p, p.root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${s7(p.sha)} · ${REPORTS}/T-1-verify-${s7(p.sha)}.md`, '--reason', 'it passed once'], '1');
});

test('several reports in one call, in either order: the worst wins, and each file is on record', () => {
  for (const order of [0, 1]) {
    const p = built(), files = [report(p, p.sha, 'PASS'), report(p, p.sha, 'BLOCK', { label: 'refuter' })];
    const r = verdict(p, order ? files.reverse() : files);
    assert.equal(r.tag, '0', r.out);
    assert.match(p.row('T-1'), /⬜ OPEN verifier BLOCK sha [0-9a-f]{7} · 1 of 2 failed checks · \.claude\/reports\/T-1-verify-[0-9a-f]{7}-refuter\.md/);
    assert.deepEqual(p.rec('T-1').checks.map((c) => c.verdict).sort(), ['BLOCK', 'PASS']);
  }
  const p = built(), other = p.commit(p.wt('w2'), 'two.txt', 'two\n');
  refused(p, p.root, ['verdict', 'T-1', report(p, p.sha, 'PASS'), report(p, other, 'PASS')], '1 bad-report');
});

// ---------------------------------------------------------------- counting, the limits, parking, the freeze, reopen (N4)
test('two failed commits park the task: exit 0 with "parked", the question in row and record; then every command but append is refused, by day and overnight', () => {
  const p = built(), one = p.sha, r1 = report(p, one, 'BLOCK');
  assert.equal(verdict(p, r1).tag, '0');
  const two = rebuild(p), r2 = report(p, two, 'BLOCK');
  p.night();
  const r = verdict(p, r2, { night: true });
  assert.equal(r.tag, '0', r.out);
  const question = `Failed 2 checks (reports T-1-verify-${s7(one)}.md, T-1-verify-${s7(two)}.md). Reopen with a changed brief, or void it?`;
  assert.deepEqual([r.j.parked, r.j.task.parked, r.j.task.question, r.j.task.failedChecks, r.result], [true, true, question, 2, `T-1 parked, needs the user: ${question}`]);
  assert.ok(p.row('T-1').includes(`| ⏸ PARKED needs the user: ${question} · `), p.row('T-1'));
  const st = p.rec('T-1');
  assert.deepEqual([st.needsUser.why, st.needsUser.question, st.attempts.map((x) => x.end), st.checks.at(-1).night > 0], ['failed-checks', question, ['blocked', 'stopped'], true]);
  const w2 = p.wt('w2');
  for (const night of [false, true]) {
    refused(p, w2, ['start', 'T-1'], '3 parked', { night });
    refused(p, w2, ['start', 'T-1', '--reason', 'one more try'], '3 parked', { night });
    refused(p, p.root, ['status', 'T-1', '⬜ OPEN again'], '3 parked', { night });
    refused(p, p.root, ['verdict', 'T-1', report(p, two, 'PASS', { label: 'late' })], '3 parked', { night });
    refused(p, p.root, ['verdict', 'T-1', r2], '3 parked', { night });
  }
  refused(p, p.root, ['compact', 'T-1'], '3 parked', { night: true });
  refused(p, p.root, ['reopen', 'T-1', '--reason', 'the night wants it'], '3 overnight', { night: true });
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'a note for the user'], { night: true }).code, 0);
  assert.ok(reg(p.root, ['show', 'T-1']).lines.includes('checks: 2 of 2 failed · 0 of 2 not measured'));
});

test('reopen (the user, by day) un-parks: the count starts again, and a commit that failed stays failed', () => {
  const p = built(), one = p.sha;
  verdict(p, report(p, one, 'BLOCK'));
  const two = rebuild(p);
  assert.equal(verdict(p, report(p, two, 'BLOCK')).j.parked, true);
  const r = reg(p.root, ['reopen', 'T-1', '--reason', 'the brief is changed: use the new copy']);
  assert.equal(r.tag, '0', r.out);
  assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the brief is changed: use the new copy · ⏸?/);
  let st = p.rec('T-1');
  assert.deepEqual([st.needsUser, st.floor, st.pass, st.checks.length], [null, 2, null, 2]);
  const show = reg(p.root, ['show', 'T-1']);
  assert.deepEqual([show.j.task.failedChecks, show.j.task.parked], [0, false]);
  // the worktree it was parked with may work again (the write fence is lifted), but not hand the failed commit in
  assert.equal(reg(p.w1, ['start', 'T-1']).tag, '0');
  refused(p, p.w1, ['status', 'T-1', '🔧 BUILT'], '1 already-failed');
  refused(p, p.root, ['verdict', 'T-1', report(p, two, 'PASS', { label: 'again' })], '1 already-failed');
  const three = p.commit(p.w1, 'one.txt', 'third\n');
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).tag, '0');
  const again = verdict(p, report(p, three, 'BLOCK'));
  assert.deepEqual([again.j.parked, again.j.task.failedChecks], [undefined, 1], 'one failed check since the reopen, not three');
  refused(p, p.root, ['reopen', 'T-1', '--reason', 'x'], '1');
  st = p.rec('T-1');
  assert.equal(st.attempts.filter((x) => x.fenceOff).length, 1);
});

test('the limits come from clockwork.json "tasks": failLimit 1 parks at the first BLOCK, partialLimit 3 at the third unmeasured run; a value out of range is the default', () => {
  const a = built({ config: { tasks: { failLimit: 1, partialLimit: 3 } } });
  const r = verdict(a, report(a, a.sha, 'BLOCK'));
  assert.deepEqual([r.j.parked, r.j.task.failLimit, r.j.task.question], [true, 1, `Failed 1 checks (reports T-1-verify-${s7(a.sha)}.md). Reopen with a changed brief, or void it?`]);
  const b = built({ config: { tasks: { failLimit: 0, partialLimit: 3 } } });
  for (const [label, n] of [['', 1], ['r2', 2]]) { const x = verdict(b, report(b, b.sha, 'PARTIAL', { label, detail: `NOT MEASURED: run ${n}` })); assert.deepEqual([x.j.parked, x.j.task.notMeasured, x.j.task.partialLimit, x.j.task.failLimit], [undefined, n, 3, 2]); }
  assert.match(b.row('T-1'), /\| 🔧 BUILT not measured \(2 of 3\) · \.claude\/reports\/T-1-verify-[0-9a-f]{7}-r2\.md · /);
  const third = verdict(b, report(b, b.sha, 'PARTIAL', { label: 'r3', detail: 'some text\n- NOT MEASURED: the preview answered 502.' }));
  assert.deepEqual([third.j.parked, third.j.task.question], [true, 'Could not be checked 3 times: the preview answered 502. Fix that, then reopen.']);
});

test('PARTIAL: a report counts once, by its path and content; two reports with the same words count twice and park "could not be checked" (N6)', () => {
  const p = built(), one = report(p, p.sha, 'PARTIAL');
  const r1 = verdict(p, one);
  assert.equal(r1.tag, '0', r1.out);
  assert.ok(p.row('T-1').includes(`| 🔧 BUILT not measured (1 of 2) · ${one} · checks: none set up |`), p.row('T-1'));
  assert.deepEqual([p.rec('T-1').attempts[0].end, p.rec('T-1').attempts[0].sha], [null, p.sha], 'the attempt stays open, its commit on record');
  const before = snap(p), again = verdict(p, one);
  assert.deepEqual([again.tag, again.result, snap(p)], ['0', `T-1 already recorded (T-1-verify-${s7(p.sha)}.md): nothing changed`, before]);
  assert.match(again.j.next, /a new check writes a new report name \(a label such as -r2/);
  const two = report(p, p.sha, 'PARTIAL', { label: 'r2' });
  assert.equal(fs.readFileSync(path.join(p.root, one), 'utf8'), fs.readFileSync(path.join(p.root, two), 'utf8'), 'the same words under another name');
  const r2 = verdict(p, two);
  assert.deepEqual([r2.tag, r2.j.parked, r2.j.task.question], ['0', true, 'Could not be checked twice: no preview for the branch. Fix that, then reopen.']);
  assert.deepEqual([p.rec('T-1').needsUser.why, p.rec('T-1').attempts[0].end], ['not-measured', 'stopped']);
});

test('a PARTIAL is counted on the commit on record only: after a new hand-in the count starts at 1', () => {
  const p = built();
  verdict(p, report(p, p.sha, 'PARTIAL'));
  const next = p.commit(p.w1, 'one.txt', 'more\n');
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).code, 0);
  const r = verdict(p, report(p, next, 'PARTIAL'));
  assert.deepEqual([r.j.parked, r.j.task.notMeasured], [undefined, 1]);
});

test('a stub and a report with no verdict line: refused by day; overnight each is a check that measured nothing, and two park the task (N6)', () => {
  const p = built(), stub = report(p, p.sha, '# Verify T-1\n\nVERDICT: PASS | BLOCK | PARTIAL · <url or checks> · <sha> · <date>\n'), none = report(p, p.sha, '# Verify T-1\n\nStill measuring.\n', { label: 'r2' });
  for (const f of [stub, none]) assert.match(refused(p, p.root, ['verdict', 'T-1', f], '1 bad-report').j.error.message, /holds no verdict line/);
  p.night();
  const r1 = verdict(p, stub, { night: true });
  assert.deepEqual([r1.tag, r1.j.task.notMeasured, r1.j.parked], ['0', 1, undefined]);
  const r2 = verdict(p, none, { night: true });
  assert.deepEqual([r2.tag, r2.j.parked, r2.j.task.question], ['0', true, `Could not be checked twice: T-1-verify-${s7(p.sha)}-r2.md holds no verdict line. Fix that, then reopen.`]);
  assert.deepEqual(p.rec('T-1').checks.map((c) => [c.verdict, c.mute]), [['PARTIAL', true], ['PARTIAL', true]]);
});

// ---------------------------------------------------------------- the report reader
test('the reader: markdown marks, the template line, several lines (the worst wins), a PASS that is not exact, a defused "verdict:", a scoped PASS', () => {
  const body = (lines) => `# Verify\n${lines.join('\n')}\n`;
  const cases = [
    [(s) => [`> **VERDICT: PASS · checks · ${s} · 2026-12-11**`], 'VERIFIED'],
    [(s) => ['VERDICT: PASS | BLOCK | PARTIAL · <url> · <sha> · <date>', `- \`VERDICT: PASS · https://x.example · ${s} · 2026-12-11\``], 'VERIFIED'],
    [(s) => [`VERDICT: PASS · checks · ${s} · 2026-12-11`, '## VERDICT: BLOCK · one finding'], 'OPEN'],
    [(s) => [`VERDICT: PASS · checks · ${s} · 2026-12-11`, 'VERDICT: PARTIAL'], 'BUILT'],
    [(s) => [`VERDICT: BLOCK · the PASS criteria were PARTIAL at best · ${s}`], 'OPEN'],
    [(s) => [`verdict: PASS · checks · ${s} · 2026-12-11`, 'VERDICT: PARTIAL · checks'], 'BUILT'],
    [(s) => [`VERDICT: PASS (scoped to SP; not measured in this run: TY, CO) · checks · ${s} · 2026-12-11`], 'VERIFIED'],
    [(s) => [`VERDICT: PASS · npm test, lint · ${s} · 2026-12-11`], 'VERIFIED'], // no web surface: the checks, in words, where the URL stands
  ];
  for (const [lines, want] of cases) {
    const p = built(), r = verdict(p, report(p, p.sha, body(lines(s7(p.sha)))));
    assert.deepEqual([r.tag, r.j.task.status], ['0', want], `${lines('SHA').join(' / ')}: ${r.out}`);
    if (/scoped/.test(lines('x')[0])) assert.match(p.row('T-1'), /✅ VERIFIED verifier PASS \(scoped to SP; not measured in this run: TY, CO\) sha [0-9a-f]{7} · /);
  }
  // not a PASS: no sha on the line, another commit's sha, "PASS not reached"; and a file that is not a verdict's
  const p = built(), other = p.commit(p.wt('w2'), 'two.txt', 'two\n');
  for (const line of ['VERDICT: PASS', `VERDICT: PASS · checks · ${s7(other)} · 2026-12-11`, `VERDICT: PASS not reached · checks · ${s7(p.sha)}`])
    assert.match(refused(p, p.root, ['verdict', 'T-1', report(p, p.sha, body([line]))], '1 bad-report').j.error.message, /holds (a PASS line that is not|no verdict line)/);
  fs.writeFileSync(path.join(p.root, 'elsewhere.md'), 'VERDICT: PASS\n');
  fs.writeFileSync(path.join(p.root, `T-1-verify-${s7(p.sha)}-x9.md`), `VERDICT: PASS · checks · ${s7(p.sha)} · 2026-12-11\n`);
  fs.writeFileSync(path.join(p.root, REPORTS, `T-2-verify-${s7(p.sha)}.md`), `VERDICT: PASS · checks · ${s7(p.sha)} · 2026-12-11\n`);
  fs.writeFileSync(path.join(p.root, REPORTS, 'T-1-verify-0000000.md'), 'VERDICT: BLOCK · checks · 0000000\n');
  for (const [arg, why] of [['elsewhere.md', /is not a verdict file/], [`T-1-verify-${s7(p.sha)}-x9.md`, /a verdict lives in \.claude\/reports\//], [`${REPORTS}/T-2-verify-${s7(p.sha)}.md`, /names T-2, not T-1/],
    [`${REPORTS}/T-1-verify-${s7(p.sha)}-nosuch.md`, /no such file/], [`${REPORTS}/T-1-verify-0000000.md`, /is not a commit in this repository/], [`${REPORTS}/T-1-verify-${s7(p.sha)}-toolonglabel99.md`, /is not a verdict file/]])
    assert.match(refused(p, p.root, ['verdict', 'T-1', arg], '1 bad-report').j.error.message, why);
  assert.match(refused(p, p.root, ['verdict', 'T-1'], '1').j.error.message, /^usage: verdict/);
});

test('a labelled report is a verdict file everywhere: the status gate reads it, guard-edit keeps a builder from writing it, guard-bash from handing it in', async () => {
  const { VERDICT_PATH_RE } = await import('../plugin/templates/claude/tools/registry.mjs');
  const { VERDICT_NAME_RE } = await import('../plugin/templates/claude/hooks/guard-edit.mjs');
  for (const name of ['T-12-verify-abc1234.md', 'T-12-verify-abc1234-refuter.md', 'T-12-verify-abc1234-r2.md']) {
    assert.ok(VERDICT_NAME_RE.test(name), name);
    VERDICT_PATH_RE.lastIndex = 0; assert.equal(VERDICT_PATH_RE.exec(`see reports/${name}`)?.[1], `reports/${name}`);
  }
  for (const name of ['T-12-verify-abc1234-.md', 'T-12-verify-abc1234-a-b.md', 'T-12-verify-abc1234-thirteenchars.md', 'T-12-history.md']) assert.ok(!VERDICT_NAME_RE.test(name), name);
  VERDICT_PATH_RE.lastIndex = 0;
  // guard-bash: inside a subagent other than the verifier, `verdict` and a shell write onto a labelled report are refused
  const { verdictCommand } = await import('../plugin/templates/claude/hooks/guard-bash.mjs');
  for (const cmd of ['node .claude/tools/registry.mjs verdict T-12 .claude/reports/T-12-verify-abc1234.md', 'node .claude/tools/registry.mjs verdict T-12 .claude/reports/T-12-verify-abc1234-r2.md --look-owed', 'echo "VERDICT: PASS" > .claude/reports/T-12-verify-abc1234-refuter.md']) {
    assert.match(verdictCommand(cmd, 'builder') || '', /^Blocked: this command names a verifier's verdict file/, cmd);
    assert.equal(verdictCommand(cmd, 'verifier'), null, cmd);
  }
});

// ---------------------------------------------------------------- the fence, and a failed change handed in again
// T-1's first builder is replaced by a second one in a fresh worktree (by day, with the user's reason).
function replaced({ commitFirst = true } = {}) {
  const p = project(['⬜ OPEN']);
  p.w1 = p.wt('w1'); p.w2 = p.wt('w2');
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  p.old = commitFirst ? p.commit(p.w1, 'one.txt', 'half done\n') : p.base;
  assert.equal(reg(p.w2, ['start', 'T-1', '--reason', 'the first builder stopped']).code, 0);
  p.sha = p.commit(p.w2, 'one.txt', 'done\n');
  assert.equal(reg(p.w2, ['status', 'T-1', '🔧 BUILT']).code, 0);
  return p;
}
test('the fence: a report on the replaced attempt\'s own commit, or on anything that holds it, is refused (exit 3); the new builder\'s commit is verified', () => {
  const p = replaced();
  assert.deepEqual(p.rec('T-1').attempts[0].left.own, [p.old]);
  const both = p.wt('both', 'w2'); sh(both, 'git', ['merge', '-q', '-X', 'ours', '--no-ff', '-m', 'the old branch too', 'w1']);
  const holds = sh(both, 'git', ['rev-parse', 'HEAD']);
  for (const [sha, night] of [[p.old, false], [holds, false], [holds, true]]) {
    const r = refused(p, p.root, ['verdict', 'T-1', report(p, sha, 'PASS')], '3 replaced', { night });
    assert.match(r.j.error.message, new RegExp(`holds the commits of attempt 1 \\(branch w1\\), which was replaced: nothing that includes them is verified\\. The check is run on the commit the new builder handed in \\(${s7(p.sha)}\\)`));
  }
  refused(p, p.root, ['verdict', 'T-1', report(p, holds, 'BLOCK', { label: 'b' })], '3 replaced'); // nothing about it is counted either
  assert.equal(verdict(p, report(p, p.sha, 'PASS')).tag, '0');
});

test('the fence is empty when the replaced builder made no commit: every later commit holds its base, and is verified (N2b)', () => {
  const p = replaced({ commitFirst: false });
  assert.deepEqual(p.rec('T-1').attempts[0].left.own, []);
  assert.equal(verdict(p, report(p, p.sha, 'PASS')).tag, '0');
});

test('a failed change handed in again after a rebase onto a main branch that moved is refused; with a fix on top it is a new change', () => {
  const p = built(), failed = p.sha;
  assert.equal(verdict(p, report(p, failed, 'BLOCK')).tag, '0');
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  p.commit(p.root, 'app.txt', 'base\nmain moved\n');
  sh(p.w1, 'git', ['rebase', '-q', 'main']);
  assert.notEqual(sh(p.w1, 'git', ['rev-parse', 'HEAD']), failed, 'a new commit id');
  const r = refused(p, p.w1, ['status', 'T-1', '🔧 BUILT'], '1 already-failed');
  assert.match(r.j.error.message, /this change already failed a check \(T-1-verify-[0-9a-f]{7}\.md: the same commits, rebased\)/);
  refused(p, p.w1, ['status', 'T-1', '🔧 BUILT'], '1 already-failed', { night: true });
  p.commit(p.w1, 'one.txt', 'fixed\n');
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).tag, '0');
});

// ---------------------------------------------------------------- the user's look
test('--look-owed: a PASS stays 🔎 VERIFYING with the PASS on record; the user\'s look then closes it by status, naming that report', () => {
  const p = built(), rel = report(p, p.sha, 'PASS');
  const r = reg(p.root, ['verdict', 'T-1', rel, '--look-owed']);
  assert.equal(r.tag, '0', r.out);
  assert.ok(p.row('T-1').includes(`| 🔎 VERIFYING verifier PASS sha ${s7(p.sha)} · ${rel} · the user's look owed · checks: none set up |`), p.row('T-1'));
  assert.deepEqual([p.rec('T-1').pass.lookOwed, p.rec('T-1').attempts[0].end, r.j.task.status], [true, null, 'VERIFYING']);
  assert.ok(reg(p.root, ['show', 'T-1']).lines.includes(`state: verifier PASS on record for ${s7(p.sha)} (T-1-verify-${s7(p.sha)}.md) · the user's look owed`));
  const otherFile = report(p, p.sha, 'PASS', { label: 'other' });
  const wrong = refused(p, p.root, ['status', 'T-1', `✅ VERIFIED the user's look 2026-12-11 · verifier PASS ${otherFile}`], '1 no-verdict');
  assert.ok(wrong.j.next.startsWith(`registry.mjs verdict T-1 ${otherFile}`), 'NEXT names the verdict command for a report on the commit handed in');
  const close = reg(p.root, ['status', 'T-1', `✅ VERIFIED the user's look 2026-12-11 · verifier PASS ${rel}`]);
  assert.equal(close.tag, '0', close.out);
  assert.deepEqual([p.rec('T-1').pass.lookOwed, p.rec('T-1').attempts[0].end], [false, 'passed']);
});

test('a PASS does not outlive its commit: a new hand-in, or the row going back to ⬜ OPEN, takes it off the record', () => {
  const p = built(), rel = report(p, p.sha, 'PASS');
  assert.equal(reg(p.root, ['verdict', 'T-1', rel, '--look-owed']).code, 0);
  p.commit(p.w1, 'one.txt', 'changed after the PASS\n');
  assert.equal(reg(p.w1, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.equal(p.rec('T-1').pass, null);
  refused(p, p.root, ['status', 'T-1', `✅ VERIFIED the user's look 2026-12-11 · verifier PASS ${rel}`], '1 no-verdict');
  const q = built(), rel2 = report(q, q.sha, 'PASS');
  assert.equal(verdict(q, rel2).code, 0);
  assert.equal(reg(q.root, ['status', 'T-1', '⬜ OPEN the client found a regression', '--reason', 'reopened by the user']).code, 0);
  assert.equal(q.rec('T-1').pass, null);
  assert.equal(reg(q.w1, ['start', 'T-1']).code, 0); assert.equal(reg(q.w1, ['status', 'T-1', '🔧 BUILT']).code, 0); // the same commit again
  refused(q, q.root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${s7(q.sha)} · ${rel2}`], '1 no-verdict');
});

// ---------------------------------------------------------------- rows from before the records, no hand-in, no git
test('a legacy row and a built row with no attempt take a verdict as before the tool kept records (N17); a BLOCK ends "legacy"', () => {
  for (const legacy of [true, false]) {
    const p = project(['🔧 BUILT sha abc1234', '🔎 VERIFYING']);
    craft(p, record('T-1', [], { legacy })); craft(p, record('T-2', [], { legacy }));
    const sha = p.commit(p.wt('w1'), 'one.txt', 'one\n');
    const r = verdict(p, report(p, sha, 'PASS'));
    assert.equal(r.tag, '0', r.out);
    assert.match(p.row('T-1'), new RegExp(`✅ VERIFIED verifier PASS sha ${s7(sha)} · .* · sha abc1234`));
    const b = reg(p.root, ['verdict', 'T-2', report(p, sha, 'BLOCK', { id: 'T-2' })]);
    assert.equal(b.tag, '0', b.out);
    assert.match(p.row('T-2'), /⬜ OPEN verifier BLOCK sha [0-9a-f]{7} · 1 of 2 failed checks/);
    assert.deepEqual([p.rec('T-2').legacy, p.rec('T-2').checks[0].attempt], [false, null]);
  }
});

test('no hand-in, no verdict: an open task (exit 1 by day, 3 overnight, with the step that is missing), a parked or void row', () => {
  const p = project(['⬜ OPEN', '✖ VOID not needed']);
  const w1 = p.wt('w1'), sha = p.commit(w1, 'one.txt', 'one\n'), rel = report(p, sha, 'PASS');
  craft(p, record('T-1', [])); craft(p, record('T-2', []));
  assert.match(refused(p, p.root, ['verdict', 'T-1', rel], '1 no-hand-in').j.next, /^registry\.mjs start T-1 /);
  assert.equal(reg(w1, ['start', 'T-1']).code, 0);
  assert.match(refused(p, p.root, ['verdict', 'T-1', rel], '1 no-hand-in').j.next, /^from w1, after its last commit: registry\.mjs status T-1 "🔧 BUILT"$/);
  p.night();
  refused(p, p.root, ['verdict', 'T-1', rel], '3 no-hand-in', { night: true });
  assert.equal(reg(p.root, ['verdict', 'T-2', report(p, sha, 'PASS', { id: 'T-2' })]).tag, '1 not-built');
});

test('not a git project: no record and no counting; the row moves by what the report says', () => {
  const p = project(['🔧 BUILT', '🔧 BUILT', '🔧 BUILT'], { git: false });
  for (const [id, v, want] of [['T-1', 'PASS', /\| ✅ VERIFIED verifier PASS sha abc1234 · \.claude\/reports\/T-1-verify-abc1234\.md \|/], ['T-2', 'BLOCK', /\| ⬜ OPEN verifier BLOCK sha abc1234 · /], ['T-3', 'PARTIAL', /\| 🔧 BUILT not measured · /]]) {
    const r = reg(p.root, ['verdict', id, report(p, 'abc1234', v, { id })]);
    assert.equal(r.tag, '0', r.out); assert.match(p.row(id), want);
  }
  assert.deepEqual(fs.readdirSync(path.join(p.state, 'tasks')), ['.written.jsonl'], 'no task record: only the line that says who wrote the report');
});

// ---------------------------------------------------------------- crashes, and the night's journal
test('a crash between the record and the row is finished by the next command; the row never says less than the record', () => {
  const p = built(), rel = report(p, p.sha, 'BLOCK');
  const r = reg(p.root, ['verdict', 'T-1', rel], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } });
  assert.equal(r.code, 2);
  assert.match(p.row('T-1'), /🔧 BUILT/);
  assert.equal(p.rec('T-1').checks.length, 1);
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0);
  assert.equal(verdict(p, rel).result, `T-1 already recorded (T-1-verify-${s7(p.sha)}.md): nothing changed`);
  assert.match(p.row('T-1'), /⬜ OPEN verifier BLOCK sha [0-9a-f]{7} · 1 of 2 failed checks/);
  assert.equal(p.rec('T-1').pending, null);
});

test('overnight, a verdict is in the night\'s journal with its report, and a check carries the night it was made in', () => {
  const p = built(), stop = p.night(), rel = report(p, p.sha, 'BLOCK');
  assert.equal(verdict(p, rel, { night: true }).tag, '0');
  assert.equal(p.rec('T-1').checks[0].night, stop);
  const lines = fs.readdirSync(path.join(p.state, 'night')).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(p.state, 'night', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  assert.deepEqual(lines.filter((l) => l.cmd === 'verdict').map((l) => [l.id, l.exit, l.text]), [['T-1', 0, rel]]);
});

test('a parked task from an attempt record written by hand: verdict is refused however the row reads', () => {
  const p = project(['🔧 BUILT']), w1 = p.wt('w1'), sha = p.commit(w1, 'one.txt', 'one\n');
  craft(p, record('T-1', [attempt({ worktree: w1, branch: 'w1', commonDir: common(p), base: p.base, sha })], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' } }));
  refused(p, p.root, ['verdict', 'T-1', report(p, sha, 'PASS')], '3 parked');
});

// ---------------------------------------------------------------- found in review
test('a hand-in with no commit of its own since `start` has no change id: two such hand-ins are not "the same change"', () => {
  const p = project(['⬜ OPEN']);
  const a = p.commit(p.root, 'app.txt', 'A\n'); // a solo session in the main checkout, by day: commit, then start and hand in
  assert.equal(reg(p.root, ['start', 'T-1']).code, 0); assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.deepEqual([p.rec('T-1').attempts[0].patches, p.rec('T-1').attempts[0].change], [[], null]);
  assert.equal(verdict(p, report(p, a, 'BLOCK')).tag, '0');
  const b = p.commit(p.root, 'app.txt', 'B, the fix\n');
  assert.equal(reg(p.root, ['start', 'T-1']).code, 0);
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT']).tag, '0', 'the fix is a new commit, not the failed change');
  assert.equal(verdict(p, report(p, b, 'PASS')).tag, '0');
});

test('✅ after --look-owed reads the report again: a report changed since the PASS was read closes nothing', () => {
  const p = built(), rel = report(p, p.sha, 'PASS');
  assert.equal(reg(p.root, ['verdict', 'T-1', rel, '--look-owed']).code, 0);
  fs.appendFileSync(path.join(p.root, rel), 'VERDICT: PARTIAL · on a second look, the footer was not measured\n');
  const r = refused(p, p.root, ['status', 'T-1', `✅ VERIFIED the user's look 2026-12-11 · verifier PASS ${rel}`], '1 no-verdict');
  assert.match(r.j.error.message, /has changed since the tool read its PASS/);
  assert.equal(r.j.next, undefined);
});

test('a task closed by the earlier version (✅ with its attempt still open): a late BLOCK is judged against that attempt, ends it, and the next builder can start', () => {
  const p = project(['✅ VERIFIED verifier PASS sha abc1234 · .claude/reports/T-1-verify-abc1234.md']);
  const w1 = p.wt('w1'), sha = p.commit(w1, 'one.txt', 'one\n');
  craft(p, record('T-1', [attempt({ worktree: w1, branch: 'w1', commonDir: common(p), base: p.base, sha })]));
  refused(p, p.root, ['verdict', 'T-1', report(p, p.base, 'BLOCK')], '1 stale-sha'); // not for any commit: the base is not what was handed in
  const r = verdict(p, report(p, sha, 'BLOCK'));
  assert.equal(r.tag, '0', r.out);
  assert.match(p.row('T-1'), /⬜ OPEN verifier BLOCK after PASS sha [0-9a-f]{7} · 1 of 2 failed checks/);
  assert.deepEqual(p.rec('T-1').attempts.map((x) => x.end), ['blocked']);
  p.night();
  assert.equal(reg(p.wt('w2'), ['start', 'T-1'], { night: true }).tag, '0', 'nobody holds it: a new builder starts, also overnight');
});

test('a hand-in recorded by the earlier version (no change id) that failed is still refused a second time, by its own fingerprint', () => {
  const p = built(), st = p.rec('T-1');
  delete st.attempts[0].change; fs.writeFileSync(p.file('T-1'), JSON.stringify(st, null, 1) + '\n');
  assert.equal(verdict(p, report(p, p.sha, 'BLOCK')).tag, '0');
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  sh(p.w1, 'git', ['commit', '-q', '--amend', '-m', 'the same change, a new message']);
  assert.notEqual(sh(p.w1, 'git', ['rev-parse', 'HEAD']), p.sha);
  refused(p, p.w1, ['status', 'T-1', '🔧 BUILT'], '1 already-failed');
});

test('the fence also holds for a rebased copy of the replaced builder\'s commits, on top of the new hand-in', () => {
  const p = project(['⬜ OPEN']), w1 = p.wt('w1'), w2 = p.wt('w2');
  assert.equal(reg(w1, ['start', 'T-1']).code, 0);
  p.commit(w1, 'old.txt', 'the first builder\'s half\n');
  assert.equal(reg(w2, ['start', 'T-1', '--reason', 'the first builder stopped']).code, 0);
  const n1 = p.commit(w2, 'one.txt', 'done\n');
  assert.equal(reg(w2, ['status', 'T-1', '🔧 BUILT']).code, 0);
  sh(w1, 'git', ['rebase', '-q', 'w2']);
  const copy = sh(w1, 'git', ['rev-parse', 'HEAD']);
  assert.notDeepEqual(p.rec('T-1').attempts[0].left.own, [copy], 'a new commit id: the old one is not its ancestor');
  const r = refused(p, p.root, ['verdict', 'T-1', report(p, copy, 'PASS')], '3 replaced');
  assert.match(r.j.error.message, /holds the commits of attempt 1 \(branch w1\), which was replaced/);
  assert.equal(verdict(p, report(p, n1, 'PASS')).tag, '0', 'the new builder\'s own commit is verified');
});

test('a report\'s commit is read as a commit id only: a branch named like it does not stand in', () => {
  const p = built(), other = p.commit(p.wt('w2'), 'two.txt', 'two\n');
  p.g('branch', s7(other), p.sha); // a branch whose name is the other commit's short id, pointing at the hand-in
  refused(p, p.root, ['verdict', 'T-1', report(p, other, 'PASS')], '1 stale-sha');
});

test('a verdict file is a real file: a link named for this task to another task\'s report is refused', { skip: process.platform === 'win32' ? 'symlinks need a privilege' : false }, () => {
  const p = built();
  report(p, p.sha, 'PASS', { id: 'T-2' });
  fs.symlinkSync(`T-2-verify-${s7(p.sha)}.md`, path.join(p.root, REPORTS, `T-1-verify-${s7(p.sha)}.md`));
  assert.match(refused(p, p.root, ['verdict', 'T-1', `${REPORTS}/T-1-verify-${s7(p.sha)}.md`], '1 bad-report').j.error.message, /is a link/);
});

test('a report counts once by its path: the same file with a line added is refused, not counted again', () => {
  const p = built(), rel = report(p, p.sha, 'PARTIAL');
  assert.equal(verdict(p, rel).j.task.notMeasured, 1);
  fs.appendFileSync(path.join(p.root, rel), 'one more line\n');
  for (let i = 0; i < 2; i++) assert.match(refused(p, p.root, ['verdict', 'T-1', rel], '1 report-changed').j.error.message, /is on record already \(PARTIAL\) and has changed since/);
  assert.deepEqual([p.rec('T-1').checks.length, p.rec('T-1').needsUser], [1, null]);
});

test('a late BLOCK on the earlier, failed commit while the rebuild is handed in: kept, counted once, and nothing sends the builder in a circle', () => {
  const p = built(), first = p.sha;
  assert.equal(verdict(p, report(p, first, 'BLOCK')).tag, '0');
  rebuild(p);
  const row = p.row('T-1'), late = verdict(p, report(p, first, 'BLOCK', { label: 'refuter' }));
  assert.equal(late.tag, '0', late.out);
  assert.match(late.result, /recorded; the row stays BUILT \(that commit had failed already: it counts once, 1 of 2 failed checks\)/);
  assert.deepEqual([p.row('T-1'), late.j.task.failedChecks, p.rec('T-1').attempts.at(-1).end], [row, 1, null]);
  assert.equal(refused(p, p.root, ['verdict', 'T-1', report(p, first, 'PASS', { label: 'r3' })], '1 already-failed').j.next, undefined);
});

test('a status set over a row the tool wrote keeps the tool\'s text apart: "… · verifier BLOCK …", not one run-on sentence', () => {
  const p = built();
  assert.equal(verdict(p, report(p, p.sha, 'BLOCK')).tag, '0');
  assert.equal(reg(p.w1, ['start', 'T-1']).code, 0);
  const fixed = p.commit(p.w1, 'one.txt', 'fixed\n');
  assert.equal(reg(p.w1, ['status', 'T-1', `🔧 BUILT sha ${s7(fixed)}, check not run by the builder`]).code, 0);
  assert.ok(p.row('T-1').includes(`| 🔧 BUILT sha ${s7(fixed)}, check not run by the builder · verifier BLOCK sha ${s7(p.sha)} · 1 of 2 failed checks · `), p.row('T-1'));
});

test('an ID is upper case, in the command and in the report\'s name alike', () => {
  const p = built();
  fs.copyFileSync(path.join(p.root, report(p, p.sha, 'PASS')), path.join(p.root, REPORTS, `t-1-verify-${s7(p.sha)}-lc.md`));
  assert.match(refused(p, p.root, ['verdict', 'T-1', `${REPORTS}/t-1-verify-${s7(p.sha)}-lc.md`], '1 bad-report').j.error.message, /is not a verdict file/);
  assert.equal(refused(p, p.root, ['verdict', 't-1', `${REPORTS}/T-1-verify-${s7(p.sha)}.md`], '1').j.error.message, 'not an ID: "t-1" (expected like T-12)');
});
