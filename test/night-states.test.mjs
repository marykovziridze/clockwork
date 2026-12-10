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
// The last two are rows that carry a PASS and an owed look from an earlier day.
const OLD_PASS = "verifier PASS sha 0000000 · reports/T-0-verify-0000000.md · the user's look owed";
const STATUS = { OPEN: '⬜ OPEN', BUILT: '🔧 BUILT sha abc1234', PARKED: '⏸ PARKED waits for the client', VERIFIED: '✅ VERIFIED verifier PASS sha abc1234',
  VOID: '✖ VOID dropped by the client', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED shipped on the user\'s say-so',
  'VERIFYING-old-pass': `🔎 VERIFYING · ${OLD_PASS}`, 'VERIFIED-old-pass': `✅ VERIFIED the user's look · ${OLD_PASS}` };
const busy = (id, cmd, text) => ({ id, cmd, exit: 4, text, last: 'ERR registry lock busy' });
const ok = (id, cmd, text) => ({ id, cmd, exit: 0, text, last: `OK ${id}` });
// What the night did, as journal lines, and the status the row has afterwards (null: as it was before).
const DID = {
  nothing: (id) => ({ lines: [ok(id, 'show')], to: null }),
  notes: (id) => ({ lines: [ok(id, 'append', 'a note'), ok(id, 'compact'), ok(id, 'dedupe')], to: null }),
  minted: (id) => ({ lines: [ok(id, 'mint'), ok(id, 'append', 'a note')], to: null }),
  built: (id) => ({ lines: [ok(id, 'status', '🔧 BUILT sha def5678')], to: '🔧 BUILT sha def5678' }),
  // (the status text of these two starts with a space, as a hand-typed one can)
  closed: (id) => ({ lines: [ok(id, 'status', '🔧 BUILT sha def5678'), ok(id, 'status', ' ✅ VERIFIED verifier PASS sha def5678')], to: '✅ VERIFIED verifier PASS sha def5678' }),
  parked: (id) => ({ lines: [ok(id, 'status', ' ⏸ PARKED Failed 2 checks. Reopen, or void it?')], to: '⏸ PARKED Failed 2 checks. Reopen, or void it?' }),
  refused: (id) => ({ lines: [ok(id, 'append', 'a note'), { id, cmd: 'status', exit: 1, text: '✅ VERIFIED no report', last: 'ERR refused' }, ok(id, 'append', 'a later note')], to: null }),
  // a command that answered "busy" and went through on the next try is not a refusal
  retried: (id) => ({ lines: [busy(id, 'append', 'a note'), ok(id, 'append', 'a note'), busy(id, 'compact'), ok(id, 'compact')], to: null }),
  closedRetried: (id) => ({ lines: [...DID.closed(id).lines, busy(id, 'append', 'closed, see the report'), ok(id, 'append', 'closed, see the report')], to: DID.closed(id).to }),
  mintedRetried: (id) => ({ lines: [ok(id, 'mint'), busy(id, 'append', 'a note'), ok(id, 'append', 'a note')], to: null }),
  // this night's own check passed and only the user's look is owed
  lookOwed: (id) => ({ lines: [ok(id, 'status', '🔧 BUILT sha def5678'), ok(id, 'status', '🔎 VERIFYING'), ok(id, 'append', "verifier PASS sha def5678 · reports/x.md · the user's look owed")], to: "🔎 VERIFYING · verifier PASS sha def5678 · the user's look owed" }),
  // …and then a later status overtook that note: a failed check, a park
  lookThenBlock: (id) => ({ lines: [...DID.lookOwed(id).lines, ok(id, 'status', '⬜ OPEN verifier BLOCK sha def5678 (failed check 1)')], to: '⬜ OPEN verifier BLOCK sha def5678 (failed check 1)' }),
  lookThenParked: (id) => ({ lines: [...DID.lookOwed(id).lines, ok(id, 'status', '⏸ PARKED the client must choose a colour')], to: '⏸ PARKED the client must choose a colour' }),
  // "PASS not reached" is not a pass
  notReached: (id) => ({ lines: [ok(id, 'status', '🔎 VERIFYING'), ok(id, 'append', "verifier PASS not reached · the user's look owed")], to: "🔎 VERIFYING · verifier PASS not reached · the user's look owed" }),
  voided: (id) => ({ lines: [ok(id, 'status', '✖ VOID a duplicate of another task')], to: '✖ VOID a duplicate of another task' }),
};
// The section each combination lands in. D done · A verified before the night · P parked by the night · U failed or
// not finished · N never reached · M added by the night · T only a note · - not listed.
// O void or shipped without a pass.
// Columns: nothing, notes, minted, built, closed, parked, refused · retried, closedRetried, mintedRetried, lookOwed ·
// lookThenBlock, lookThenParked, notReached, voided.
const EXPECTED = {
  'planned OPEN':                 'N U M U D P U  U D M D  U P U O',
  'planned BUILT':                'N U M U D P U  U D M D  U P U O',
  'planned PARKED':               'N T M U D P U  T D M D  U P U O', // parked before the night and only annotated: a note, not PARKED
  'planned VERIFIED':             'A A M U D P U  A D M D  U P U O', // verified before: its own section, unless a command on it was refused
  'planned VOID':                 'O O M U D P U  O D M D  U P U O', // dealt with before the night: not "never reached"
  'planned LIVE-UNVERIFIED':      'O O M U D P U  O D M D  U P U O',
  'planned missing':              'N U M U U U U  U U M U  U U U U', // the journal says closed or parked, but there is no row to confirm it
  'planned VERIFYING-old-pass':   'N U M U D P U  U D M D  U P U O', // an old PASS in the row is not this night's: a note does not make it done
  'planned VERIFIED-old-pass':    'A A M U D P U  A D M D  U P U O',
  'unplanned OPEN':               '- T M U D P U  T D M D  U P U O',
  'unplanned BUILT':              '- T M U D P U  T D M D  U P U O',
  'unplanned PARKED':             '- T M U D P U  T D M D  U P U O',
  'unplanned VERIFIED':           '- T M U D P U  T D M D  U P U O',
  'unplanned VOID':               '- T M U D P U  T D M D  U P U O',
  'unplanned LIVE-UNVERIFIED':    '- T M U D P U  T D M D  U P U O',
  'unplanned missing':            '- T M U U U U  T U M U  U U U U',
  'unplanned VERIFYING-old-pass': '- T M U D P U  T D M D  U P U O',
  'unplanned VERIFIED-old-pass':  '- T M U D P U  T D M D  U P U O',
};
const SECTION = { D: 'done', A: 'already', P: 'parked', O: 'out', U: 'unfinished', N: 'never', M: 'minted', T: 'touched' };

test('the state of a task, by matrix: planned × the row before the night × what the night did', () => {
  const rows = {}, planned = [], lines = [], want = [];
  let n = 0;
  for (const [key, cells] of Object.entries(EXPECTED)) {
    const [plan, before] = key.split(' ');
    cells.split(/ +/).forEach((cell, col) => {
      const id = `T-${++n}`, did = Object.keys(DID)[col], d = DID[did](id);
      if (before !== 'missing') rows[id] = d.to || STATUS[before];
      if (plan === 'planned') planned.push(id);
      lines.push(...d.lines);
      want.push({ id, cell, what: `${key}, the night: ${did}` });
    });
  }
  assert.equal(want.length, 18 * 15);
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
  assert.equal(line('planned VERIFYING-old-pass', 'notes'), 'not finished: its check was started at 0000000, no verdict recorded');
  assert.equal(line('planned OPEN', 'lookOwed'), 'passed the check · your look still owed');
  assert.equal(line('planned OPEN', 'lookThenParked'), 'the client must choose a colour', 'the parked question is kept');
  assert.equal(line('planned OPEN', 'lookThenBlock'), 'failed 1 check this night, not rebuilt since · row is OPEN');
  assert.equal(line('planned OPEN', 'notReached'), 'not finished: its check was started, no verdict recorded');
  assert.equal(line('planned VOID', 'nothing'), 'row is VOID'); assert.equal(line('planned LIVE-UNVERIFIED', 'notes'), 'row is LIVE-UNVERIFIED · the night only added a note');
  assert.equal(line('unplanned OPEN', 'voided'), 'row is VOID, set this night');
  assert.equal(line('planned OPEN', 'closedRetried'), 'verified at def5678');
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

test('planned rows that are parked, by the night or before it, count as dealt with: no "window probably stopped" for them', () => {
  const closed = [ok('T-1', 'status', '✅ VERIFIED verifier PASS sha abc1234')];
  const rows = { 'T-1': STATUS.VERIFIED, 'T-2': STATUS.PARKED, 'T-3': STATUS.PARKED };
  // T-2 was parked before the night and only got a note; T-3 was parked before it and never reached
  let r = nightReport(project({ rows, planned: ['T-1', 'T-2', 'T-3'], lines: [...closed, ok('T-2', 'append', 'a note')] }).root);
  assert.deepEqual([r.done.map((x) => x.id), r.touched.map((x) => x.id), r.never.map((x) => x.id), r.notes], [['T-1'], ['T-2'], ['T-3'], []]);
  // the session-start line accounts for every planned task: 1 done, 1 never reached, 1 only noted
  assert.match(r.brief[0], /: 1 done · 0 parked · 0 failed or not finished · 1 never reached \(T-3\) · 1 planned only noted \(T-2\) · 0 flagged by the night/);
  // the same night with one planned task left open does warn
  r = nightReport(project({ rows: { ...rows, 'T-4': STATUS.OPEN }, planned: ['T-1', 'T-2', 'T-3', 'T-4'], lines: [...closed, ok('T-2', 'append', 'a note')] }).root);
  assert.match(r.notes[0], /^Last activity \d\d:\d\d, 7 h 50 min before the stop time: the window probably stopped\./);
  // planned rows that are void or shipped without a pass are dealt with too, and are in the count, with an ellipsis past 8
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`T-${k + 10}`, k % 2 ? STATUS.VOID : STATUS['LIVE-UNVERIFIED']]));
  const noted = Object.fromEntries(Array.from({ length: 9 }, (_, k) => [`T-${k + 30}`, STATUS.PARKED]));
  r = nightReport(project({ rows: { 'T-1': STATUS.VERIFIED, ...many, ...noted }, planned: ['T-1', ...Object.keys(many), ...Object.keys(noted)], lines: [...closed, ...Object.keys(noted).map((id) => ok(id, 'append', 'a note'))] }).root);
  assert.deepEqual([r.out.length, r.never, r.notes], [10, [], []]);
  assert.match(r.text, /VOID OR SHIPPED WITHOUT A PASS — nothing left for the night \(10\)\n {2}T-10 {2}row is LIVE-UNVERIFIED\n {2}T-11 {2}row is VOID\n/);
  assert.match(r.brief[0], / · 0 never reached · 10 void or shipped without a pass \(T-10, T-11, T-12, T-13, T-14, T-15, T-16, T-17, …\) · 9 planned only noted \(T-30, T-31, T-32, T-33, T-34, T-35, T-36, T-37, …\) · /);
  // a note on a row outside the plan is not in the planned count
  r = nightReport(project({ rows, planned: ['T-1'], lines: [...closed, ok('T-2', 'append', 'a note')] }).root);
  assert.doesNotMatch(r.brief[0], /only noted/);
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
