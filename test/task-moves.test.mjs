// Task status moves and the --json / exit-code contract of registry.mjs (decision 2026-12-09). Offline; fixtures in
// os.tmpdir(). Most tests here fail on 2.6.0, where any move was free; the others guard what must not change.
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

test('--json: one JSON object as the last line, for success, refusal and needs-human', () => {
  const root = project(['| T-1 | a | ⬜ OPEN |', '| T-2 | done | ✅ VERIFIED verifier PASS sha abc1234 |']);
  const ok = run(root, ['status', 'T-1', '🔧 BUILT', '--json']);
  assert.deepEqual({ ...JSON.parse(ok.last), next: null }, { ok: true, command: 'status', result: 'T-1', next: null, exit: 0 });
  assert.match(JSON.parse(ok.last).next, /fresh verifier/);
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
  assert.match(r.out, /^OPEN → BUILT, VERIFYING, LIVE-UNVERIFIED, PARKED, VOID$/m);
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
});

test('overnight: a move outside the table is refused with exit 3, even with a reason; allowed moves pass', () => {
  const root = project(['| T-1 | done | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | b | ⬜ OPEN |']);
  const off = run(root, ['status', 'T-1', '⬜ OPEN', '--reason', 'the agent thinks so'], { night: true });
  assert.equal(off.code, 3, off.out); assert.match(off.last, /overnight no exception is made/);
  assert.equal(run(root, ['status', 'T-2', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(run(root, ['append', 'T-2', '--text', 'sha abc1234 build ok'], { night: true }).code, 0);
});

test('a task shipped without a pass can still go to a verifier', () => {
  const root = project(['| T-1 | a | 🚀 LIVE-UNVERIFIED — the user: ship it |']);
  const r = run(root, ['status', 'T-1', '🔎 VERIFYING']);
  assert.equal(r.code, 0, r.out); assert.match(r.next, /when the verifier passes/);
});

test('a live overnight run counts as overnight even when the command says OVERNIGHT=0', () => {
  const root = project(['| T-1 | done | ✅ VERIFIED verifier PASS sha abc1234 |']);
  fs.mkdirSync(path.join(root, '.claude', '.state'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', '.state', 'overnight.lock'), `pid=${process.pid}\nname=test\n`);
  const r = spawnSync(process.execPath, [TOOL, 'status', 'T-1', '⬜ OPEN', '--reason', 'bypass'], { cwd: root, env: { ...ENV, OVERNIGHT: '0' }, encoding: 'utf8' });
  assert.equal(r.status, 3, r.stdout); assert.match(r.stdout, /overnight no exception is made/);
  fs.writeFileSync(path.join(root, '.claude', '.state', 'overnight.lock'), 'pid=999999999\n');
  assert.equal(run(root, ['status', 'T-1', '⬜ OPEN', '--reason', 'the user reopened it']).code, 0, 'a lock whose process is gone does not count');
});

test('the moves real flows need are allowed, and a reason on an allowed move is kept', () => {
  const root = project(['| T-1 | a | ⏸ PARKED waiting on copy |', '| T-2 | b | ⬜ OPEN |', '| T-3 | c | 🚀 LIVE-UNVERIFIED — the user: ship |', '| T-4 | d | ⏸ PARKED x |']);
  for (const [id, to] of [['T-1', '🔧 BUILT'], ['T-2', '🔎 VERIFYING'], ['T-3', '✖ VOID dropped'], ['T-4', '⬜ OPEN']]) {
    const r = run(root, ['status', id, to, ...(id === 'T-4' ? ['--reason', 'copy came in'] : [])], { night: id !== 'T-4' });
    assert.equal(r.code, 0, `${id} → ${to}: ${r.out}`);
  }
  assert.match(rowOf(root, 'T-4'), /⬜ OPEN x · copy came in/);
});

test('--json names the command even when flags come first', () => {
  const r = run(TMP, ['--json', 'moves']);
  assert.equal(JSON.parse(r.last).command, 'moves');
});
