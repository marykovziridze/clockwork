// Where the morning report lists a task (src/registry/night.mjs taskEntry), as a matrix: every combination of planned
// or not × the status its row has now × what the night did to it, with the section and the tags it must get.
// Also here: the save's last edge cases. Offline; fixtures in os.tmpdir().
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { nightReport } = await import(pathToFileURL(path.join(KIT, 'plugin', 'templates', 'claude', 'tools', 'registry.mjs')).href);
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-night-states-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const now = () => Math.floor(Date.now() / 1000);
const state = (root, ...f) => path.join(root, '.claude', '.state', ...f);

// A project whose night ended an hour ago. rows: { 'T-1': '<status text>' }; lines: journal lines without their time.
function project({ rows = {}, planned = [], lines = [] } = {}) {
  const root = fs.mkdtempSync(path.join(TMP, 'p-')), start = now() - 9 * 3600;
  fs.mkdirSync(state(root, 'night'), { recursive: true });
  fs.mkdirSync(path.join(root, 'PM', 'overnight'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\n> **ID counter — next free: \`T-900\`**\n\n## Open\n\n| ID | Task | Status |\n|---|---|---|\n${Object.entries(rows).map(([id, status]) => `| ${id} | a task | ${status} |`).join('\n')}\n`);
  const plan = path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), ledger = path.join(root, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md');
  fs.writeFileSync(plan, `# Overnight plan\n\n## Bucket 1: has a pass/fail\n${planned.map((id) => `- ${id}`).join('\n')}\n\n## Bucket 2\n- none\n`);
  fs.writeFileSync(ledger, '# Overnight ledger\n');
  fs.writeFileSync(state(root, 'overnight-limits.json'), JSON.stringify({ launchCap: 5, stopEpoch: start + 8 * 3600, startEpoch: start, plan, ledger }));
  fs.writeFileSync(state(root, 'night', `${start}.jsonl`), lines.map((l, i) => JSON.stringify({ t: start + 600 + i, k: 'reg', ...l })).join('\n') + (lines.length ? '\n' : ''));
  return { root, start };
}
const STATUS = { OPEN: '⬜ OPEN', BUILT: '🔧 BUILT sha abc1234', VERIFYING: "🔎 VERIFYING · verifier PASS sha 0000000 · the user's look owed", VERIFIED: '✅ VERIFIED verifier PASS sha abc1234',
  PARKED: '⏸ PARKED waits for the client', VOID: '✖ VOID dropped by the client', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED shipped on the user\'s say-so' };
const ok = (id, cmd, text) => ({ id, cmd, exit: 0, text, last: `OK ${id}` });
const no = (id, cmd, text) => ({ id, cmd, exit: 1, text, last: 'ERR refused: no report' });
// What the night did to a task, as journal lines.
const DID = {
  none: () => [],
  read: (id) => [ok(id, 'show')],
  write: (id) => [ok(id, 'append', 'a note')],
  refused: (id) => [ok(id, 'append', 'a note'), no(id, 'status', '✅ VERIFIED no report')],
  retried: (id) => [no(id, 'append', 'a note'), ok(id, 'append', 'a note')],
  mint: (id) => [ok(id, 'mint')],
};
// The section each combination lands in, by the row's status NOW, whatever the night did. Columns: none, read, write,
// refused, retried, mint. V verified · C verifying · B built · O open · P parked · X void or live-unverified ·
// ? row missing · N never reached · - not listed.
const EXPECTED = {
  'planned OPEN':              'N O O O O O',
  'planned BUILT':             'N B B B B B',
  'planned VERIFYING':         'N C C C C C',
  'planned VERIFIED':          'N V V V V V',
  'planned PARKED':            'N P P P P P',
  'planned VOID':              'N X X X X X',
  'planned LIVE-UNVERIFIED':   'N X X X X X',
  'planned missing':           'N ? ? ? ? ?',
  'unplanned OPEN':            '- - O O O O',
  'unplanned BUILT':           '- - B B B B',
  'unplanned VERIFYING':       '- - C C C C',
  'unplanned VERIFIED':        '- - V V V V',
  'unplanned PARKED':          '- - P P P P',
  'unplanned VOID':            '- - X X X X',
  'unplanned LIVE-UNVERIFIED': '- - X X X X',
  'unplanned missing':         '- - ? ? ? ?',
};
const SECTION = { V: 'verified', C: 'verifying', B: 'built', O: 'open', P: 'parked', X: 'out', '?': 'unknown', N: 'never' };
// The tags after "planned" or "not in the plan", per column (a missing row adds its own, a parked row its question).
const TAGS = {
  none: '', read: '', write: ' · touched tonight, last accepted: append "a note"',
  refused: ' · touched tonight, last accepted: append "a note" · ⚠ refused: exit 1 refused: no report',
  retried: ' · touched tonight, last accepted: append "a note"',
  mint: ' · minted tonight · touched tonight, last accepted: mint',
};

test('a task by matrix: planned × the row\'s status now × what the night did: its section and its tags', () => {
  const rows = {}, planned = [], lines = [], want = [];
  let n = 0;
  for (const [key, cells] of Object.entries(EXPECTED)) {
    const [plan, status] = key.split(' ');
    cells.split(' ').forEach((cell, col) => {
      const id = `T-${++n}`, did = Object.keys(DID)[col];
      if (status !== 'missing') rows[id] = STATUS[status];
      if (plan === 'planned') planned.push(id);
      lines.push(...DID[did](id));
      want.push({ id, cell, did, plan, status, what: `${key}, the night: ${did}` });
    });
  }
  assert.equal(want.length, 16 * 6);
  const r = nightReport(project({ rows, planned, lines }).root);
  const got = new Map();
  for (const s of Object.values(SECTION)) for (const x of r[s]) { assert.ok(!got.has(x.id), `${x.id} is listed twice`); got.set(x.id, { section: s, ...x }); }
  const wrong = want.filter((w) => (got.get(w.id)?.section || '-') !== (SECTION[w.cell] || '-')).map((w) => `${w.what}: expected ${SECTION[w.cell] || 'not listed'}, got ${got.get(w.id)?.section || 'not listed'}`);
  assert.deepEqual(wrong, []);
  for (const w of want.filter((x) => x.cell !== '-')) {
    const row = w.status === 'missing' ? ' · no row in the task registry' : w.cell === 'N' && w.status !== 'OPEN' ? ` · row is ${w.status}` : '';
    const refusedAt = TAGS[w.did].indexOf(' · ⚠'), facts = refusedAt < 0 ? TAGS[w.did] + row : TAGS[w.did].slice(0, refusedAt) + row + TAGS[w.did].slice(refusedAt);
    const question = w.cell === 'P' ? ' — waits for the client' : '';
    assert.equal(got.get(w.id).line, `${w.plan === 'planned' ? 'planned' : 'not in the plan'}${facts}${question}`, w.what);
    assert.deepEqual([got.get(w.id).refused, got.get(w.id).touched], [w.did === 'refused', !['none', 'read'].includes(w.did)], w.what);
  }
  // nothing is inferred from note text: a row that carries "verifier PASS … look owed" is listed as VERIFYING, no more
  assert.doesNotMatch(r.text, /\bdone\b|passed the check|before the night|look still owed/i);
  assert.match(r.text, /VERIFYING — being checked or waiting for your look \(9\)\n/);
});

test('the status the night last set, the last accepted command, and a refusal that a later accepted command of the same name clears', () => {
  const { root } = project({ rows: { 'T-1': STATUS.VERIFIED, 'T-2': STATUS.BUILT, 'T-3': STATUS.OPEN, 'T-4': STATUS.OPEN, 'T-5': STATUS.BUILT }, planned: ['T-1', 'T-2', 'T-3', 'T-4'], lines: [
    no('T-1', 'status', '✅ VERIFIED no report'), ok('T-1', 'status', ' ✅ VERIFIED verifier PASS sha abc1234'), ok('T-1', 'append', 'closed, see the report'),
    ok('T-2', 'status', '🔧 BUILT sha abc1234'), no('T-2', 'status', '✅ VERIFIED no report'), ok('T-2', 'append', 'a later note'),
    { id: 'T-3', cmd: 'append', exit: 4, text: 'a note', last: 'ERR registry lock busy' }, ok('T-3', 'append', 'a note'),
    no('T-4', 'append', 'too long'),
    ok('T-5', 'mint'), ok('T-5', 'status', '🔧 BUILT sha abc1234')] });
  const r = nightReport(root), line = (id) => [...r.verified, ...r.built, ...r.open].find((x) => x.id === id).line;
  assert.equal(line('T-1'), 'planned · touched tonight, last accepted: append "closed, see the report" · the night last set VERIFIED');
  assert.equal(line('T-2'), 'planned · touched tonight, last accepted: append "a later note" · the night last set BUILT · ⚠ refused: exit 1 refused: no report', 'a note after it does not clear a refused status');
  assert.equal(line('T-3'), 'planned · touched tonight, last accepted: append "a note"', 'busy, then accepted');
  assert.equal(line('T-4'), 'planned · touched tonight, nothing accepted · ⚠ refused: exit 1 refused: no report');
  assert.equal(line('T-5'), 'not in the plan · minted tonight · touched tonight, last accepted: status "🔧 BUILT sha abc1234"');
  assert.match(r.brief[0], /tasks by their status now: 1 verified \(T-1\) · 2 built \(T-2, T-5\) · 2 open \(T-3, T-4\) · ⚠ 2 with a refused command \(T-2, T-4\) · 0 flagged/);
});

test('the "window probably stopped" warning: not when nothing is left to do; yes for an open planned task, a touched task left open, or a refusal', () => {
  const closed = ok('T-1', 'status', '✅ VERIFIED verifier PASS sha abc1234');
  const waits = { 'T-1': STATUS.VERIFIED, 'T-2': STATUS.PARKED, 'T-3': STATUS.VOID, 'T-4': STATUS['LIVE-UNVERIFIED'], 'T-5': STATUS.VERIFIED };
  const quiet = (rows, planned, lines) => nightReport(project({ rows, planned, lines }).root).notes.filter((x) => /the window probably stopped/.test(x)).length;
  // every planned task is verified, parked, void or live-unverified now (one of them never touched, one only noted)
  assert.equal(quiet(waits, ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'], [closed, ok('T-2', 'append', 'a note')]), 0);
  // a note on a task outside the plan that is closed does not change that
  assert.equal(quiet({ ...waits, 'T-9': STATUS.VERIFIED }, ['T-1', 'T-2'], [closed, ok('T-9', 'append', 'a note')]), 0);
  // one planned task still open, built or being checked
  for (const s of ['OPEN', 'BUILT', 'VERIFYING']) assert.equal(quiet({ ...waits, 'T-6': STATUS[s] }, ['T-1', 'T-6'], [closed]), 1, s);
  // a task outside the plan that the night wrote to and left open, built or being checked
  for (const s of ['OPEN', 'BUILT', 'VERIFYING']) assert.equal(quiet({ ...waits, 'T-9': STATUS[s] }, ['T-1'], [closed, ok('T-9', 'append', 'a note')]), 1, s);
  // a refused command standing on a closed task
  assert.equal(quiet(waits, ['T-1'], [closed, no('T-5', 'status', '⬜ OPEN again')]), 1);
  // a planned task with no row
  assert.equal(quiet(waits, ['T-1', 'T-8'], [closed]), 1);
  // the brief lists IDs with an ellipsis past eight
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`T-${k + 10}`, STATUS.PARKED]));
  const r = nightReport(project({ rows: many, planned: Object.keys(many), lines: Object.keys(many).map((id) => ok(id, 'append', 'a note')) }).root);
  assert.match(r.brief[0], /tasks by their status now: 10 parked \(T-10, T-11, T-12, T-13, T-14, T-15, T-16, T-17, …\) · 0 flagged/);
  assert.equal(r.brief.filter((l) => l.startsWith('PARKED ')).length, 8); assert.equal(r.brief[1], 'PARKED T-10: waits for the client');
});

test('the registry cannot be read: every listed task says so, and never reached is still known from the journal', () => {
  const { root } = project({ planned: ['T-1', 'T-2'], lines: [ok('T-1', 'status', '✅ VERIFIED verifier PASS sha abc1234'), ok('T-9', 'mint')] });
  fs.rmSync(path.join(root, '.claude', 'TASKS.md')); fs.mkdirSync(path.join(root, '.claude', 'TASKS.md')); // there, and not a file
  const r = nightReport(root);
  assert.match(r.notes.join('\n'), /The task registry could not be read .*so no task's status is known\./);
  assert.deepEqual(r.unknown.map((x) => [x.id, x.line]), [['T-1', 'planned · touched tonight, last accepted: status "✅ VERIFIED verifier PASS sha abc1234" · the task registry could not be read'], ['T-9', 'not in the plan · minted tonight · touched tonight, last accepted: mint · the task registry could not be read']]);
  assert.deepEqual(r.never.map((x) => [x.id, x.line]), [['T-2', 'planned · the task registry could not be read']]);
});

// ---------------------------------------------------------------- the save
test('a name that is taken and gone three times stops the save; it is not written under the second name', () => {
  const { root } = project();
  const link = fs.linkSync; let calls = 0;
  fs.linkSync = () => { calls++; throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); };
  let r; try { r = nightReport(root, { save: true }); } finally { fs.linkSync = link; }
  assert.equal(calls, 3); assert.equal(r.saved, null);
  assert.match(r.saveError, /^\.claude\/\.state\/reports\/NIGHT-\d{4}-\d\d-\d\d\.md could not be written: the name was taken and gone again 3 times\. Run registry\.mjs night --write again$/);
  assert.deepEqual(fs.readdirSync(state(root, 'reports')), [], 'no second name, no temp copy');
});

test('a save clears temp copies older than 10 minutes that a killed save left, and leaves a fresh one', () => {
  const { root } = project();
  fs.mkdirSync(state(root, 'reports'));
  const old = state(root, 'reports', '.NIGHT-1700000000.tmp-4242'), fresh = state(root, 'reports', '.NIGHT-1700000000.tmp-4343'), other = state(root, 'reports', 'notes.tmp-1');
  for (const f of [old, fresh, other]) fs.writeFileSync(f, 'x');
  const t = new Date(Date.now() - 11 * 60 * 1000); fs.utimesSync(old, t, t); fs.utimesSync(other, t, t);
  assert.equal(nightReport(root, { save: true }).saved.wrote, true);
  assert.deepEqual(fs.readdirSync(state(root, 'reports')).filter((f) => !/^NIGHT-/.test(f)).sort(), ['.NIGHT-1700000000.tmp-4343', 'notes.tmp-1']);
});

// ---------------------------------------------------------------- the words around it
test('the handover line copies the report\'s lines and says the file is local; PRIVACY.md line 13 has no stray parenthesis', () => {
  const skill = fs.readFileSync(path.join(KIT, 'plugin', 'templates', 'claude', 'skills', 'handover', 'SKILL.md'), 'utf8');
  const line = skill.split('\n').find((l) => l.includes('night --write'));
  assert.match(line, /copy its first line and its PARKED lines under "Waiting on the user"\. The full report stays on the machine that ran the night/);
  assert.doesNotMatch(line, /resume table/);
  assert.ok(Buffer.byteLength(skill) < 10240);
  const privacy = fs.readFileSync(path.join(KIT, 'PRIVACY.md'), 'utf8').split('\n').find((l) => l.includes('.claude/.state/'));
  assert.equal(privacy.split('(').length, privacy.split(')').length, 'every ( has its )');
  assert.doesNotMatch(privacy, /readability only\)/);
});
