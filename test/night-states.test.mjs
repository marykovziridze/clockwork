// The morning report's state for one task (src/registry/night.mjs taskState), as a matrix: every combination of
// planned or not × the row before the night × what the night did to it, each with the section it must land in.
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
const STATUS = { OPEN: '⬜ OPEN', BUILT: '🔧 BUILT sha abc1234', PARKED: '⏸ PARKED waits for the client', VERIFIED: '✅ VERIFIED verifier PASS sha abc1234' };
const ok = (id, cmd, text) => ({ id, cmd, exit: 0, text, last: `OK ${id}` });
// What the night did, as journal lines, and the status the row has afterwards (null: as it was before).
const DID = {
  nothing: (id) => ({ lines: [ok(id, 'show')], to: null }),
  notes: (id) => ({ lines: [ok(id, 'append', 'a note'), ok(id, 'compact'), ok(id, 'dedupe')], to: null }),
  minted: (id) => ({ lines: [ok(id, 'mint'), ok(id, 'append', 'a note')], to: null }),
  built: (id) => ({ lines: [ok(id, 'status', '🔧 BUILT sha def5678')], to: '🔧 BUILT sha def5678' }),
  closed: (id) => ({ lines: [ok(id, 'status', '🔧 BUILT sha def5678'), ok(id, 'status', '✅ VERIFIED verifier PASS sha def5678')], to: '✅ VERIFIED verifier PASS sha def5678' }),
  parked: (id) => ({ lines: [ok(id, 'status', '⏸ PARKED Failed 2 checks. Reopen, or void it?')], to: '⏸ PARKED Failed 2 checks. Reopen, or void it?' }),
  refused: (id) => ({ lines: [ok(id, 'append', 'a note'), { id, cmd: 'status', exit: 1, text: '✅ VERIFIED no report', last: 'ERR refused' }, ok(id, 'append', 'a later note')], to: null }),
};
// The section each combination lands in. D done · A verified before the night · P parked by the night · U failed or
// not finished · N never reached · M added by the night · T only a note · - not listed.
// Columns: nothing, notes, minted, built, closed, parked, refused.
const EXPECTED = {
  'planned OPEN':       'N U M U D P U',
  'planned BUILT':      'N U M U D P U',
  'planned PARKED':     'N T M U D P U', // parked before the night and only annotated: a note, not PARKED
  'planned VERIFIED':   'A A M U D P U', // verified before: its own section, unless a command on it was refused
  'planned missing':    'N U M U U U U', // the journal says closed or parked, but there is no row to confirm it
  'unplanned OPEN':     '- T M U D P U',
  'unplanned BUILT':    '- T M U D P U',
  'unplanned PARKED':   '- T M U D P U',
  'unplanned VERIFIED': '- T M U D P U',
  'unplanned missing':  '- T M U U U U',
};
const SECTION = { D: 'done', A: 'already', P: 'parked', U: 'unfinished', N: 'never', M: 'minted', T: 'touched' };

test('the state of a task, by matrix: planned × the row before the night × what the night did', () => {
  const rows = {}, planned = [], lines = [], want = [];
  let n = 0;
  for (const [key, cells] of Object.entries(EXPECTED)) {
    const [plan, before] = key.split(' ');
    cells.split(' ').forEach((cell, col) => {
      const id = `T-${++n}`, did = Object.keys(DID)[col], d = DID[did](id);
      if (before !== 'missing') rows[id] = d.to || STATUS[before];
      if (plan === 'planned') planned.push(id);
      lines.push(...d.lines);
      want.push({ id, cell, what: `${key}, the night: ${did}` });
    });
  }
  assert.equal(want.length, 70);
  const r = nightReport(project({ rows, planned, lines }).root);
  const got = new Map();
  for (const s of Object.values(SECTION)) for (const x of r[s]) { assert.ok(!got.has(x.id), `${x.id} is listed twice`); got.set(x.id, s); }
  const wrong = want.filter((w) => (got.get(w.id) || '-') !== (SECTION[w.cell] || '-')).map((w) => `${w.what}: expected ${SECTION[w.cell] || 'not listed'}, got ${got.get(w.id) || 'not listed'}`);
  assert.deepEqual(wrong, []);
  // a refused command is never hidden: every "refused" task is unfinished and carries the refused line
  for (const w of want.filter((x) => x.what.endsWith('refused'))) assert.match(r.unfinished.find((x) => x.id === w.id).line, /its last command was refused \(exit 1\): ERR refused/, w.what);
  // what the lines say for the cases the reviews named
  const line = (key, did) => { const w = want.find((x) => x.what === `${key}, the night: ${did}`); return r[got.get(w.id)].find((x) => x.id === w.id).line; };
  assert.equal(line('planned PARKED', 'notes'), 'row was PARKED before the night');
  assert.equal(line('planned PARKED', 'parked'), 'Failed 2 checks. Reopen, or void it?');
  assert.equal(line('planned PARKED', 'nothing'), 'no record this night · row is PARKED');
  assert.match(line('planned VERIFIED', 'refused'), /^not finished: row is VERIFIED · last: append "a later note" · its last command was refused/);
  assert.equal(line('planned missing', 'closed'), 'not finished: no row in the task registry · last: status "✅ VERIFIED verifier PASS sha def5678"');
  assert.equal(line('unplanned OPEN', 'built'), "not finished: built at def5678, not checked · not in the plan's Bucket 1");
});

test('a refusal counts until an accepted status comes after it; a row minted with another status stays "added"', () => {
  const { root } = project({ rows: { 'T-1': STATUS.VERIFIED, 'T-2': '🔧 BUILT sha abc1234', 'T-3': '⏸ PARKED minted parked' }, planned: ['T-1', 'T-2'], lines: [
    { id: 'T-1', cmd: 'status', exit: 1, text: '✅ VERIFIED no report', last: 'ERR refused' }, ok('T-1', 'status', '✅ VERIFIED verifier PASS sha abc1234'),
    ok('T-2', 'status', '🔧 BUILT sha abc1234'), { id: 'T-2', cmd: 'status', exit: 1, text: '✅ VERIFIED no report', last: 'ERR refused' },
    ok('T-3', 'mint')] });
  const r = nightReport(root);
  assert.deepEqual([r.done.map((x) => x.id), r.unfinished.map((x) => x.id), r.minted.map((x) => x.id), r.parked], [['T-1'], ['T-2'], ['T-3'], []]);
  assert.equal(r.unfinished[0].line, 'not finished: built at abc1234, not checked · its last command was refused (exit 1): ERR refused');
});

test('the registry cannot be read: a minted row stays "added", and a moved row is judged by the last status the night set', () => {
  const { root } = project({ planned: ['T-1', 'T-2', 'T-3', 'T-4'], lines: [ok('T-1', 'status', '✅ VERIFIED verifier PASS sha abc1234'), ok('T-2', 'status', '⏸ PARKED needs the logo'), ok('T-3', 'status', '🔧 BUILT sha abc1234'), ok('T-9', 'mint'), ok('T-9', 'append', 'a note')] });
  fs.rmSync(path.join(root, '.claude', 'TASKS.md')); fs.mkdirSync(path.join(root, '.claude', 'TASKS.md')); // there, and not a file
  const r = nightReport(root);
  assert.match(r.notes.join('\n'), /The task registry could not be read .*every state below comes from the journal alone/);
  assert.deepEqual([r.done.map((x) => x.id), r.parked, r.unfinished.map((x) => x.id), r.never, r.minted], [['T-1'], [{ id: 'T-2', line: 'needs the logo' }], ['T-3'], [{ id: 'T-4', line: 'no record this night · row not read' }], [{ id: 'T-9', line: '' }]]);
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
