// Task status moves, attempts, the failed-attempt stop and the --json / exit-code contract of registry.mjs
// (decision 2026-12-09). Offline; fixtures in os.tmpdir(). Every test here fails on 2.6.0, where any move was free.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOOL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude', 'tools', 'registry.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cw task moves '));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const ENV = { ...process.env };
for (const k of ['CLOCKWORK_ROOT', 'OVERNIGHT', 'CLOCKWORK_LOCK_TIMEOUT_MS', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete ENV[k];
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
let n = 0;

function project(rows, config = {}) {
  const root = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ clockworkVersion: '2.7.0', project: 'Test', registryDir: '.claude', siteDir: '.', ...config }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'),
    `# TASKS\n> **ID counter — next free: \`T-9\`**\n\n## Open\n\n| ID | Task | Status |\n|---|---|---|\n${rows.join('\n')}\n`);
  fs.writeFileSync(path.join(root, '.claude', 'OPEN-ASKS.md'), '# OPEN-ASKS\n> **ID counter — next free: `A-3`**\n\n## Open\n\n| ID | Ask | Status |\n|---|---|---|\n| A-1 | an ask | ✖ VOID |\n');
  return root;
}
const tasks = (root) => path.join(root, '.claude', 'TASKS.md');
const rowOf = (root, id) => fs.readFileSync(tasks(root), 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`));
function run(root, args, { night = false } = {}) {
  const env = { ...ENV, ...(night ? { OVERNIGHT: '1' } : {}) };
  const r = spawnSync(process.execPath, [TOOL, ...args], { cwd: root, env, encoding: 'utf8' });
  const lines = r.stdout.trim().split('\n');
  return { code: r.status, out: r.stdout, last: lines.at(-1), next: lines.find((l) => l.startsWith('NEXT: ')) };
}

test('a move outside the table is refused by day without a reason, and written with one', () => {
  const root = project(['| T-1 | done | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | dropped | ✖ VOID duplicate |']);
  const before = sha(tasks(root));
  for (const [id, to] of [['T-1', '⬜ OPEN'], ['T-2', '⬜ OPEN']]) {
    const r = run(root, ['status', id, to]);
    assert.equal(r.code, 1, r.out); assert.match(r.last, /^ERR T-\d: (VERIFIED|VOID) → OPEN is not an allowed move .*--reason/);
  }
  assert.equal(sha(tasks(root)), before, 'nothing written');
  const ok = run(root, ['status', 'T-1', '⬜ OPEN', '--reason', 'client found a bug in the live page']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(rowOf(root, 'T-1'), /^\| T-1 \| done \| ⬜ OPEN .*off-table VERIFIED → OPEN: client found a bug in the live page/);
});

test('allowed moves pass with no reason, and a same-status note is never judged', () => {
  const root = project(['| T-1 | a | ⬜ OPEN |']);
  for (const s of ['🔧 BUILT', '🔎 VERIFYING', '⬜ OPEN rework: header wraps', '🔧 BUILT again', '🔧 BUILT note']) {
    const r = run(root, ['status', 'T-1', s]); assert.equal(r.code, 0, `${s}: ${r.out}`);
  }
  assert.equal(run(root, ['status', 'T-1', '🚀 LIVE-UNVERIFIED — the user: ship it before the call']).code, 0, 'shipped on the user\'s say-so');
});

test('rows of other registries and rows without a marker are not judged', () => {
  const root = project(['| T-1 | legacy | done, see PR |']);
  assert.equal(run(root, ['status', 'A-1', '⬜ OPEN']).code, 0, 'an ask is not a task');
  assert.equal(run(root, ['status', 'T-1', '🔧 BUILT']).code, 0, 'a status without a marker');
});

test('start begins attempt n from OPEN only, and prints the next step', () => {
  const root = project(['| T-1 | a | ⬜ OPEN |', '| T-2 | b | 🔧 BUILT |']);
  const r = run(root, ['start', 'T-1']);
  assert.equal(r.code, 0, r.out); assert.equal(r.last, 'OK T-1');
  assert.match(r.next, /--attempt 1/);
  assert.match(rowOf(root, 'T-1'), /\[attempt 1\]/);
  assert.equal(run(root, ['status', 'T-1', '🔧 BUILT', '--attempt', '1']).code, 0);
  assert.match(run(root, ['start', 'T-2']).last, /^ERR T-2 is BUILT: an attempt starts from ⬜ OPEN/);
});

test('a write that names an older attempt is refused and writes nothing', () => {
  const root = project(['| T-1 | a | ⬜ OPEN · [attempt 2] |']);
  const before = sha(tasks(root));
  for (const args of [['status', 'T-1', '🔧 BUILT', '--attempt', '1'], ['append', 'T-1', '--text', 'late note', '--attempt', '1']]) {
    const r = run(root, args);
    assert.equal(r.code, 1, r.out); assert.match(r.last, /is at attempt 2; this write names attempt 1/);
  }
  assert.equal(sha(tasks(root)), before);
  assert.equal(run(root, ['status', 'T-1', '🔧 BUILT', '--attempt', '2']).code, 0);
});

test('two failed checks (--failed) park the task for the user (exit 3); a plain reopen is not counted; the limit comes from clockwork.json', () => {
  const root = project(['| T-1 | a | 🔎 VERIFYING · [attempt 1] |']);
  const first = run(root, ['status', 'T-1', '⬜ OPEN verifier BLOCK: header wraps on mobile', '--failed']);
  assert.equal(first.code, 0, first.out); assert.match(rowOf(root, 'T-1'), /\[failed 1\]/);
  assert.match(first.next, /registry\.mjs start T-1/);
  assert.equal(run(root, ['start', 'T-1']).code, 0);
  assert.equal(run(root, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.equal(run(root, ['status', 'T-1', '⬜ OPEN the user widened the scope']).code, 0, 'a reopen for rework is not a failed check');
  assert.match(rowOf(root, 'T-1'), /\[failed 1\]/);
  assert.equal(run(root, ['start', 'T-1']).code, 0); assert.equal(run(root, ['status', 'T-1', '🔧 BUILT']).code, 0);
  assert.equal(run(root, ['status', 'T-1', '🔎 VERIFYING']).code, 0);
  const second = run(root, ['status', 'T-1', '🔧 BUILT verifier PARTIAL: mobile not measured', '--failed']);
  assert.equal(second.code, 3, second.out); assert.equal(second.last, 'OK T-1');
  assert.match(second.next, /ask the user about T-1: its verification failed 2 times/);
  assert.match(rowOf(root, 'T-1'), /\| ⏸ PARKED needs the user: 2 failed attempts · .*\[failed 2\]/);
  const three = project(['| T-1 | a | 🔎 VERIFYING · [failed 1] |'], { failedAttemptLimit: 3 });
  assert.equal(run(three, ['status', 'T-1', '⬜ OPEN again', '--failed']).code, 0, 'a limit of 3 parks on the third');
  assert.match(run(root, ['status', 'T-1', '⬜ OPEN x', '--failed']).last, /--failed records a verifier/, '--failed only from VERIFYING or BUILT');
});

test('a task parked for the user: running the same command again does not reopen it; their reason reopens it and the count starts again', () => {
  const root = project(['| T-1 | a | ⏸ PARKED needs the user: 2 failed attempts · [attempt 2] · [failed 2] |']);
  const again = run(root, ['status', 'T-1', '⬜ OPEN verifier BLOCK: 2 findings']);
  assert.equal(again.code, 1, again.out); assert.match(again.last, /reopening it is their decision, so it needs --reason/);
  assert.match(run(root, ['start', 'T-1']).last, /reopen it on their word first/);
  const ok = run(root, ['status', 'T-1', '⬜ OPEN try a grid', '--reason', 'the user: use a grid instead']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(rowOf(root, 'T-1'), /reopened by the user: the user: use a grid instead/); assert.match(rowOf(root, 'T-1'), /\[failed 0\]/);
});

test('overnight: no move outside the table; every write to a task names its attempt, which the refusal never prints; a parked task stays parked', () => {
  const root = project(['| T-1 | done | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | b | ⬜ OPEN · [attempt 4] |', '| T-3 | c | ⏸ PARKED needs the user: 2 failed attempts · [failed 2] |']);
  const off = run(root, ['status', 'T-1', '⬜ OPEN', '--reason', 'the agent thinks so'], { night: true });
  assert.equal(off.code, 3, off.out); assert.match(off.last, /overnight no exception is made/);
  for (const args of [['status', 'T-2', '🔧 BUILT'], ['status', 'T-2', '⬜ OPEN a note'], ['append', 'T-2', '--text', 'late']]) {
    const r = run(root, args, { night: true });
    assert.equal(r.code, 1, r.out); assert.match(r.last, /overnight, every write to task T-2 names the attempt from your brief/);
    assert.doesNotMatch(r.last, /4/, 'the current attempt is not printed');
  }
  assert.equal(run(root, ['start', 'T-2'], { night: true }).code, 0);
  assert.equal(run(root, ['status', 'T-2', '🔧 BUILT', '--attempt', '5'], { night: true }).code, 0);
  assert.equal(run(root, ['start', 'T-3'], { night: true }).code, 3);
  assert.equal(run(root, ['status', 'T-3', '⬜ OPEN', '--attempt', '0', '--reason', 'x'], { night: true }).code, 3);
});

test('a task shipped without a pass can still be verified; compact keeps the attempt and failure counts', () => {
  const root = project(['| T-1 | a | 🚀 LIVE-UNVERIFIED — the user: ship it |', '| T-2 | b | ⬜ OPEN · [attempt 3] · [failed 1] · note one · note two · note three |']);
  assert.equal(run(root, ['status', 'T-1', '🔎 VERIFYING']).code, 0);
  const c = run(root, ['compact', 'T-2', '--keep', '1']);
  assert.equal(c.code, 0, c.out);
  assert.match(rowOf(root, 'T-2'), /\[attempt 3\].*\[failed 1\]/);
  assert.match(run(root, ['start', 'T-2']).next, /--attempt 4/, 'numbers are never reused');
});

test('build-slices hands each builder its attempt', () => {
  const wf = fs.readFileSync(path.join(path.dirname(TOOL), '..', 'workflows', 'build-slices.js'), 'utf8');
  assert.match(wf, /--attempt \$\{s\.attempt\}/);
});

test('--json: one JSON object as the last line, for success, refusal and needs-human', () => {
  const root = project(['| T-1 | a | ⬜ OPEN |', '| T-2 | done | ✅ VERIFIED verifier PASS sha abc1234 |']);
  const ok = run(root, ['start', 'T-1', '--json']);
  assert.deepEqual({ ...JSON.parse(ok.last), next: null }, { ok: true, command: 'start', result: 'T-1', next: null, exit: 0 });
  assert.match(JSON.parse(ok.last).next, /--attempt 1/);
  assert.ok(!ok.out.includes('NEXT: '), 'the next step is in the JSON, not on its own line');
  const no = run(root, ['status', 'T-2', '⬜ OPEN', '--json']);
  assert.equal(no.code, 1); const j = JSON.parse(no.last);
  assert.equal(j.ok, false); assert.equal(j.error.code, 'refused'); assert.match(j.error.message, /not an allowed move/);
  const human = run(root, ['status', 'T-2', '⬜ OPEN', '--reason', 'x', '--json'], { night: true });
  assert.equal(human.code, 3); assert.equal(JSON.parse(human.last).error.code, 'needs-human');
});

test('moves prints the table the code enforces', () => {
  const r = run(TMP, ['moves']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^OPEN → BUILT, LIVE-UNVERIFIED, PARKED, VOID$/m);
  assert.match(r.out, /^VERIFIED → \(final\)$/m);
  assert.match(r.out, /refused overnight/);
});

test('a 2.6 task list with rows in all seven states still checks clean, and its rows move on', () => {
  const root = project(['| T-1 | a | ⬜ OPEN |', '| T-2 | b | 🔧 BUILT · sha abc1234 |', '| T-3 | c | 🔎 VERIFYING |', '| T-4 | d | ✅ VERIFIED verifier PASS sha abc1234 |',
    '| T-5 | e | 🚀 LIVE-UNVERIFIED — the user: ship it |', '| T-6 | f | ⏸ PARKED waiting on copy |', '| T-7 | g | ✖ VOID duplicate of T-6 |']);
  const c = run(root, ['check']);
  assert.equal(c.code, 0, c.out);
  for (const [id, to] of [['T-1', '🔧 BUILT'], ['T-2', '🔎 VERIFYING'], ['T-5', '⬜ OPEN rollback'], ['T-6', '⬜ OPEN copy arrived']]) {
    const r = run(root, ['status', id, to]); assert.equal(r.code, 0, `${id} → ${to}: ${r.out}`);
  }
  assert.doesNotMatch(fs.readFileSync(tasks(root), 'utf8'), /\[attempt|\[failed/, 'old rows gain no attempt or failure count by moving');
});
